import { test, expect } from '@playwright/test';
import { spawn, ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as crypto from 'crypto';

const SERVER_DIR = path.resolve(__dirname, '..', 'quotedesk-server', 'quotedesk-server');

function hashPasswordNode(pw: string, salt: string): string {
  return crypto.createHash('sha256').update(`${salt}:${pw}`).digest('hex');
}

test.describe('Phase 2: AI Support Assistant Backend', () => {
  let serverProc: ChildProcess;
  let dataDir: string;
  const port = 3458;
  const baseUrl = `http://127.0.0.1:${port}`;

  test.beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qd-sup2-test-'));
    const salt = 'supsalt123';
    const passHash = hashPasswordNode('Pass@1234', salt);

    const seedDb = {
      settings: { company: 'Master Co', prefix: 'QT/Q' },
      companies: [
        { id: 'co_alpha', name: 'Alpha Glazing Pvt Ltd', code: 'ALP', state: 'Tamil Nadu', active: true },
        { id: 'co_beta', name: 'Beta Facades Pvt Ltd', code: 'BET', state: 'Karnataka', active: true }
      ],
      companySettings: { co_alpha: { company: 'Alpha Glazing Pvt Ltd' }, co_beta: { company: 'Beta Facades Pvt Ltd' } },
      users: [
        { id: 'u_a1', username: 'alpha_sales', name: 'Alpha Sales', role: 'sales', companyId: 'co_alpha', salt, pass: passHash, active: true, access: 'rw' },
        { id: 'u_a_admin', username: 'alpha_admin', name: 'Alpha Admin', role: 'admin', companyId: 'co_alpha', salt, pass: passHash, active: true, access: 'rw' },
        { id: 'u_b1', username: 'beta_sales', name: 'Beta Sales', role: 'sales', companyId: 'co_beta', salt, pass: passHash, active: true, access: 'rw' }
      ],
      quotes: [
        { id: 'q_a1', no: 'ALP/Q/001', date: '2026-12-01', status: 'sent', companyId: 'co_alpha', createdBy: 'u_a1', project: 'Alpha Tower' }
      ],
      customers: [], products: [], items: [], profiles: [], materials: [], productTemplates: []
    };
    fs.writeFileSync(path.join(dataDir, 'quotedesk.json'), JSON.stringify(seedDb, null, 2));

    // Run Phase 1 additive migration into temp dataDir
    const { execFileSync } = require('child_process');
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

  test('auth enforcement, KB retrieval, sensitive data masking, feedback flow, cross-tenant isolation, and admin KB CRUD', async () => {
    // 1. Unauthenticated access rejected
    expect((await fetch(`${baseUrl}/api/support/conversations`)).status).toBe(401);
    expect((await fetch(`${baseUrl}/api/support/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: 'hi' }) })).status).toBe(401);

    const alphaCookie = await login('alpha_sales');
    const betaCookie = await login('beta_sales');
    const adminCookie = await login('alpha_admin');

    // 2. Chat with sensitive data (password & fake sk-ant key) -> masked before storage
    const chatRes = await fetch(`${baseUrl}/api/support/chat`, {
      method: 'POST',
      headers: { Cookie: alphaCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: 'PDF download is not working and my password=MySecret99 sk-ant-secretkey123456',
        errorContext: { message: 'PDF failed', code: '500', route: '#/quotes' }
      })
    });
    expect(chatRes.status).toBe(200);
    const chatJson = await chatRes.json();
    expect(chatJson.ok).toBe(true);
    expect(chatJson.conversationId).toBeTruthy();
    expect(chatJson.kbArticlesUsed.length).toBeGreaterThan(0);

    // Verify stored user message is masked
    const msgRes = await fetch(`${baseUrl}/api/support/conversations/${chatJson.conversationId}/messages`, {
      headers: { Cookie: alphaCookie }
    });
    expect(msgRes.status).toBe(200);
    const msgJson = await msgRes.json();
    const storedText = msgJson.messages.map((m: any) => m.content).join('\n');
    expect(storedText).not.toContain('MySecret99');
    expect(storedText).not.toContain('sk-ant-secretkey123456');
    expect(storedText).toContain('[REDACTED]');

    // 3. Cross-tenant / other-user isolation (Beta cannot read Alpha's conversation)
    const crossRes = await fetch(`${baseUrl}/api/support/conversations/${chatJson.conversationId}/messages`, {
      headers: { Cookie: betaCookie }
    });
    expect(crossRes.status).toBe(403);

    // 4. Feedback flow: No -> No -> showTicketForm = true
    const fb1 = await (await fetch(`${baseUrl}/api/support/conversations/${chatJson.conversationId}/feedback`, {
      method: 'POST',
      headers: { Cookie: alphaCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ solved: false })
    })).json();
    expect(fb1.showTicketForm).toBe(false);

    const fb2 = await (await fetch(`${baseUrl}/api/support/conversations/${chatJson.conversationId}/feedback`, {
      method: 'POST',
      headers: { Cookie: alphaCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ solved: false })
    })).json();
    expect(fb2.showTicketForm).toBe(true);

    // 5. Non-admin cannot access KB management; Admin can
    expect((await fetch(`${baseUrl}/api/support/kb`, { headers: { Cookie: alphaCookie } })).status).toBe(403);
    const kbAdminRes = await fetch(`${baseUrl}/api/support/kb`, { headers: { Cookie: adminCookie } });
    expect(kbAdminRes.status).toBe(200);
    const kbData = await kbAdminRes.json();
    expect(kbData.articles.length).toBeGreaterThanOrEqual(11);
  });
});
