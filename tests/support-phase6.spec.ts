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

test.describe('Phase 6: Auto-Tagging & Insights Dashboard', () => {
  let serverProc: ChildProcess;
  let dataDir: string;
  const port = 3462;
  const baseUrl = `http://127.0.0.1:${port}`;

  test.beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qd-sup6-test-'));
    const salt = 'supsalt123';
    const passHash = hashPasswordNode('Pass@1234', salt);

    const seedDb = {
      settings: { company: 'Alpha Glazing Pvt Ltd', prefix: 'ALP/Q' },
      companies: [{ id: 'co_alpha', name: 'Alpha Glazing Pvt Ltd', code: 'ALP', state: 'Tamil Nadu', active: true }],
      companySettings: { co_alpha: { company: 'Alpha Glazing Pvt Ltd' } },
      users: [
        { id: 'u_a1', username: 'alpha_sales', name: 'Alpha Sales', role: 'sales', companyId: 'co_alpha', salt, pass: passHash, active: true, access: 'rw' },
        { id: 'u_a_admin', username: 'alpha_admin', name: 'Alpha Admin', role: 'admin', companyId: 'co_alpha', salt, pass: passHash, active: true, access: 'rw' }
      ],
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

  async function login(username: string): Promise<string> {
    const r = await fetch(`${baseUrl}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password: 'Pass@1234' })
    });
    expect(r.ok).toBe(true);
    return (r.headers.get('set-cookie') || '').match(/qdsession=[^;]+/)![0];
  }

  test('auto-tagging classifies conversations and populates insights KPIs + CSV export', async () => {
    const salesCookie = await login('alpha_sales');
    const adminCookie = await login('alpha_admin');

    // Create 2 chats: one resolved PDF chat, one GST chat
    const c1 = await (await fetch(`${baseUrl}/api/support/chat`, {
      method: 'POST',
      headers: { Cookie: salesCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'My PDF print is cut off' })
    })).json();
    await fetch(`${baseUrl}/api/support/conversations/${c1.conversationId}/feedback`, {
      method: 'POST',
      headers: { Cookie: salesCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ solved: true })
    });

    await fetch(`${baseUrl}/api/support/chat`, {
      method: 'POST',
      headers: { Cookie: salesCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'GST IGST total is wrong on quote' })
    });

    // Run auto-tagging
    const tagRes = await (await fetch(`${baseUrl}/api/support/admin/insights/run-tagging`, {
      method: 'POST',
      headers: { Cookie: adminCookie }
    })).json();
    expect(tagRes.taggedCount).toBe(2);

    // Verify insights KPIs
    const insRes = await (await fetch(`${baseUrl}/api/support/admin/insights`, {
      headers: { Cookie: adminCookie }
    })).json();
    expect(insRes.kpis.totalChats).toBe(2);
    expect(insRes.kpis.autoResolvedPct).toBe(50);
    expect(insRes.topCategories.length).toBeGreaterThanOrEqual(2);

    // Verify CSV export
    const csvRes = await fetch(`${baseUrl}/api/support/admin/insights/export.csv`, {
      headers: { Cookie: adminCookie }
    });
    expect(csvRes.status).toBe(200);
    const csvText = await csvRes.text();
    expect(csvText).toContain('PDF/Print');
    expect(csvText).toContain('Tax/GST/Totals');
  });
});
