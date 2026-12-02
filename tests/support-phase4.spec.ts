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

test.describe('Phase 4: Support Ticket System & Private Attachments', () => {
  let serverProc: ChildProcess;
  let dataDir: string;
  const port = 3460;
  const baseUrl = `http://127.0.0.1:${port}`;

  test.beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qd-sup4-test-'));
    const salt = 'supsalt123';
    const passHash = hashPasswordNode('Pass@1234', salt);

    const seedDb = {
      settings: { company: 'Alpha Glazing Pvt Ltd', prefix: 'ALP/Q' },
      companies: [
        { id: 'co_alpha', name: 'Alpha Glazing Pvt Ltd', code: 'ALP', state: 'Tamil Nadu', active: true },
        { id: 'co_beta', name: 'Beta Facades Pvt Ltd', code: 'BET', state: 'Karnataka', active: true }
      ],
      companySettings: { co_alpha: { company: 'Alpha Glazing Pvt Ltd' }, co_beta: { company: 'Beta Facades Pvt Ltd' } },
      users: [
        { id: 'u_a1', username: 'alpha_sales', name: 'Alpha Sales', email: 'sales@alpha.example', role: 'sales', companyId: 'co_alpha', salt, pass: passHash, active: true, access: 'rw' },
        { id: 'u_a_admin', username: 'alpha_admin', name: 'Alpha Admin', email: 'admin@alpha.example', role: 'admin', companyId: 'co_alpha', salt, pass: passHash, active: true, access: 'rw' },
        { id: 'u_b1', username: 'beta_sales', name: 'Beta Sales', email: 'sales@beta.example', role: 'sales', companyId: 'co_beta', salt, pass: passHash, active: true, access: 'rw' }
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

  test('validates ticket fields and attachments, stores private signed attachments, enforces My Tickets & Admin Tickets isolation', async () => {
    const salesCookie = await login('alpha_sales');
    const adminCookie = await login('alpha_admin');
    const betaCookie = await login('beta_sales');

    // 1. Reject invalid email/mobile
    const badRes = await fetch(`${baseUrl}/api/support/tickets`, {
      method: 'POST',
      headers: { Cookie: salesCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'A', company: 'B', email: 'not-an-email', mobile: '123', issue: 'help' })
    });
    expect(badRes.status).toBe(400);

    // 2. Reject invalid attachment (.exe / SVG)
    const badAttRes = await fetch(`${baseUrl}/api/support/tickets`, {
      method: 'POST',
      headers: { Cookie: salesCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Alpha Sales', company: 'Alpha Glazing', email: 'sales@alpha.example', mobile: '+91 9876543210', issue: 'Bug',
        attachments: [{ name: 'evil.svg', type: 'image/svg+xml', dataUrl: 'data:image/svg+xml;base64,PHN2Zz4=' }]
      })
    });
    expect(badAttRes.status).toBe(400);

    // 3. Submit valid ticket with PNG attachment
    const validPngB64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]).toString('base64');
    const okRes = await fetch(`${baseUrl}/api/support/tickets`, {
      method: 'POST',
      headers: { Cookie: salesCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Alpha Sales',
        company: 'Alpha Glazing Pvt Ltd',
        email: 'sales@alpha.example',
        mobile: '+91 9876543210',
        issue: 'PDF download fails with password=Secret123',
        attachments: [{ name: 'screenshot.png', type: 'image/png', dataUrl: `data:image/png;base64,${validPngB64}` }]
      })
    });
    expect(okRes.status).toBe(200);
    const okJson = await okRes.json();
    expect(okJson.ticket.ticket_no).toMatch(/^MRQ-\d{4}-0001$/);

    // 4. My Tickets shows it to alpha_sales, NOT to beta_sales
    const myAlpha = await (await fetch(`${baseUrl}/api/support/tickets/mine`, { headers: { Cookie: salesCookie } })).json();
    expect(myAlpha.tickets.length).toBe(1);
    expect(myAlpha.tickets[0].issue).not.toContain('Secret123');

    const myBeta = await (await fetch(`${baseUrl}/api/support/tickets/mine`, { headers: { Cookie: betaCookie } })).json();
    expect(myBeta.tickets.length).toBe(0);

    // 5. Non-admin cannot access admin tickets; Admin can view detail & download signed attachment
    expect((await fetch(`${baseUrl}/api/support/admin/tickets`, { headers: { Cookie: salesCookie } })).status).toBe(403);

    const adminList = await (await fetch(`${baseUrl}/api/support/admin/tickets`, { headers: { Cookie: adminCookie } })).json();
    expect(adminList.tickets.length).toBe(1);

    const detail = await (await fetch(`${baseUrl}/api/support/admin/tickets/${okJson.ticket.id}`, { headers: { Cookie: adminCookie } })).json();
    expect(detail.attachments.length).toBe(1);
    const signedUrl = detail.attachments[0].url;
    expect(signedUrl).toContain('sig=');

    // Signed download works for admin, rejected without valid sig or by beta user
    expect((await fetch(`${baseUrl}${signedUrl}`, { headers: { Cookie: adminCookie } })).status).toBe(200);
    expect((await fetch(`${baseUrl}${signedUrl}`, { headers: { Cookie: betaCookie } })).status).toBe(403);
    expect((await fetch(`${baseUrl}${signedUrl}bad`, { headers: { Cookie: adminCookie } })).status).toBe(403);
  });
});
