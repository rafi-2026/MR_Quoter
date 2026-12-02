import { test, expect } from '@playwright/test';
import { spawn, ChildProcess, execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as crypto from 'crypto';

const SERVER_DIR = path.resolve(__dirname, '..', 'quotedesk-server', 'quotedesk-server');

function hashPasswordNode(pw: string, salt: string): string {
  return crypto.createHash('sha256').update(`${salt}:${pw}`).digest('hex');
}

test.describe('Phase 8: Notifications Bell, Dropdown, Page & Preferences', () => {
  let serverProc: ChildProcess;
  let dataDir: string;
  const port = 3463;
  const baseUrl = `http://127.0.0.1:${port}`;

  test.beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qd-ntf8-test-'));
    const salt = 'ntfsalt123';
    const passHash = hashPasswordNode('Pass@1234', salt);

    const seedDb = {
      settings: { company: 'Alpha Glazing Pvt Ltd', prefix: 'ALP/Q' },
      companies: [{ id: 'co_alpha', name: 'Alpha Glazing Pvt Ltd', code: 'ALP', state: 'Tamil Nadu', active: true }],
      companySettings: { co_alpha: { company: 'Alpha Glazing Pvt Ltd' } },
      users: [
        { id: 'u_a1', username: 'alpha_user', name: 'Alpha User', role: 'sales', companyId: 'co_alpha', salt, pass: passHash, active: true, access: 'rw' },
        { id: 'u_a2', username: 'alpha_other', name: 'Alpha Other', role: 'sales', companyId: 'co_alpha', salt, pass: passHash, active: true, access: 'rw' }
      ],
      quotes: [], customers: [], products: [], items: [], profiles: [], materials: [], productTemplates: []
    };
    fs.writeFileSync(path.join(dataDir, 'quotedesk.json'), JSON.stringify(seedDb, null, 2));

    execFileSync('node', ['migrations/002_notif_migrations.js'], {
      cwd: SERVER_DIR,
      env: { ...process.env, DATA_DIR: dataDir, MONGODB_URI: '' }
    });

    // Seed 2 notifications for u_a1 only
    const recFile = path.join(dataDir, 'notif_recipients.json');
    fs.writeFileSync(recFile, JSON.stringify([
      { id: 'ntf_1', user_id: 'u_a1', company_id: 'co_alpha', type: 'update', title: 'Welcome to MR Quoter', message: 'New features live!', read: false, created_at: new Date().toISOString() },
      { id: 'ntf_2', user_id: 'u_a1', company_id: 'co_alpha', type: 'offer', title: 'Festive Offer', message: 'Use code DIWALI20', offer_code: 'DIWALI20', read: false, created_at: new Date().toISOString() }
    ], null, 2));

    serverProc = spawn('node', ['server.js'], {
      cwd: SERVER_DIR,
      env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, MONGODB_URI: '', NODE_ENV: 'test', NOTIFICATIONS_ENABLED: 'true' },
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

  test('bell badge shows unread count, dropdown marks read, preferences save, and other user cannot access', async ({ page }) => {
    await page.addInitScript(() => {
      try { sessionStorage.setItem('mq_intro_played', '1'); } catch (_) {}
    });

    // Other user cannot mark u_a1's notification read
    const otherLogin = await fetch(`${baseUrl}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alpha_other', password: 'Pass@1234' })
    });
    const otherCookie = (otherLogin.headers.get('set-cookie') || '').match(/qdsession=[^;]+/)![0];
    expect((await fetch(`${baseUrl}/api/notifications/ntf_1/read`, { method: 'POST', headers: { Cookie: otherCookie } })).status).toBe(403);

    // Login as alpha_user in browser
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await page.evaluate(async () => {
      await fetch('/api/login', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'alpha_user', password: 'Pass@1234' })
      });
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#notifBellBtn', { state: 'visible', timeout: 10000 });
    await expect(page.locator('#notifBellBtn .ntf-badge')).toHaveText('2', { timeout: 5000 });

    // Open dropdown, verify content, mark all read
    await page.click('#notifBellBtn');
    await expect(page.locator('#ntfDropdown')).toHaveClass(/open/);
    await expect(page.locator('#ntfDdList')).toContainText('Welcome to MR Quoter');
    await page.click('#ntfMarkAllBtn');
    await expect(page.locator('#notifBellBtn .ntf-badge')).not.toHaveClass(/on/, { timeout: 5000 });

    // Go to full Notifications page and save preferences
    await page.click('#ntfViewAllBtn');
    await expect(page.locator('#ntfPrefsCard')).toContainText('Notification Preferences', { timeout: 5000 });
    await page.uncheck('#prefPromoEmail');
    await page.click('#saveNotifPrefsBtn');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.goto(`${baseUrl}/#/notifications`);
    await expect(page.locator('#prefPromoEmail')).not.toBeChecked({ timeout: 5000 });
  });
});
