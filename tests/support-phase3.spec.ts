import { test, expect } from '@playwright/test';
import { spawn, ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as crypto from 'crypto';
import { execFileSync } from 'child_process';

const SERVER_DIR = path.resolve(__dirname, '..', 'quotedesk-server', 'quotedesk-server');

function hashPasswordNode(pw: string, salt: string): string {
  return crypto.createHash('sha256').update(`${salt}:${pw}`).digest('hex');
}

test.describe('Phase 3: Floating Support Chat Widget UI', () => {
  let serverProc: ChildProcess;
  let dataDir: string;
  const port = 3459;
  const baseUrl = `http://127.0.0.1:${port}`;

  test.beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qd-sup3-test-'));
    const salt = 'supsalt123';
    const passHash = hashPasswordNode('Pass@1234', salt);

    const seedDb = {
      settings: { company: 'Alpha Glazing Pvt Ltd', prefix: 'ALP/Q' },
      companies: [{ id: 'co_alpha', name: 'Alpha Glazing Pvt Ltd', code: 'ALP', state: 'Tamil Nadu', active: true }],
      companySettings: { co_alpha: { company: 'Alpha Glazing Pvt Ltd' } },
      users: [{ id: 'u_a1', username: 'alpha_user', name: 'Alpha User', role: 'admin', companyId: 'co_alpha', salt, pass: passHash, active: true, access: 'rw' }],
      quotes: [], customers: [], products: [], items: [], profiles: [], materials: [], productTemplates: []
    };
    fs.writeFileSync(path.join(dataDir, 'quotedesk.json'), JSON.stringify(seedDb, null, 2));

    execFileSync('node', ['migrations/001_support_migrations.js'], {
      cwd: SERVER_DIR,
      env: { ...process.env, DATA_DIR: dataDir, MONGODB_URI: '' }
    });

    serverProc = spawn('node', ['server.js'], {
      cwd: SERVER_DIR,
      env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, MONGODB_URI: '', NODE_ENV: 'test', SUPPORT_ASSISTANT_ENABLED: 'true' },
      stdio: ['ignore', 'pipe', 'pipe']
    });

    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Server startup timeout')), 15000);
      const poll = async () => {
        try {
          const res = await fetch(`${baseUrl}/api/init`);
          if (res.ok) { clearTimeout(timeout); resolve(); return; }
        } catch (_) {}
        setTimeout(poll, 250);
      };
      poll();
    });
  });

  test.afterAll(async () => {
    if (serverProc) serverProc.kill('SIGTERM');
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (_) {}
  });

  test('Help button hidden on login, visible after login, opens chat, sends quick-reply and handles Yes feedback', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));

    await page.addInitScript(() => {
      try { sessionStorage.setItem('mq_intro_played', '1'); } catch (_) {}
    });

    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#supFabBtn')).toHaveCount(0);

    // Login via API & reload into app
    await page.evaluate(async () => {
      await fetch('/api/login', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'alpha_user', password: 'Pass@1234' })
      });
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#supFabBtn', { state: 'visible', timeout: 10000 });

    // Open chat panel
    await page.click('#supFabBtn');
    await expect(page.locator('#supChatPanel')).toHaveClass(/open/);
    await expect(page.locator('#supChatPanel')).toContainText('Chats are saved to help us support you');
    await expect(page.locator('#supRaiseTicketBtn')).toBeVisible();

    // Click quick-reply chip
    await page.click('.sup-chip[data-q="How do I create a quotation or PDF?"]');
    await expect(page.locator('#supMsgsList')).toContainText('Did this solve your problem?', { timeout: 8000 });

    // Click Yes
    await page.click('[data-sup-fb="yes"]');
    await expect(page.locator('#supMsgsList')).toContainText('Marked as resolved', { timeout: 5000 });

    expect(errors).toEqual([]);
  });
});
