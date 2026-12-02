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

test.describe('Phase 5: Admin Client Conversations & Audit Log', () => {
  let serverProc: ChildProcess;
  let dataDir: string;
  const port = 3461;
  const baseUrl = `http://127.0.0.1:${port}`;

  test.beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qd-sup5-test-'));
    const salt = 'supsalt123';
    const passHash = hashPasswordNode('Pass@1234', salt);

    const seedDb = {
      settings: { company: 'Alpha Glazing Pvt Ltd', prefix: 'ALP/Q' },
      companies: [{ id: 'co_alpha', name: 'Alpha Glazing Pvt Ltd', code: 'ALP', state: 'Tamil Nadu', active: true }],
      companySettings: { co_alpha: { company: 'Alpha Glazing Pvt Ltd' } },
      users: [
        { id: 'u_a1', username: 'alpha_sales', name: 'Alpha Sales', email: 'sales@alpha.example', role: 'sales', companyId: 'co_alpha', salt, pass: passHash, active: true, access: 'rw' },
        { id: 'u_a_admin', username: 'alpha_admin', name: 'Alpha Admin', email: 'admin@alpha.example', role: 'admin', companyId: 'co_alpha', salt, pass: passHash, active: true, access: 'rw' }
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

  test('non-admin blocked from admin conversations, admin sees masked chat + logs audit trail', async () => {
    const salesCookie = await login('alpha_sales');
    const adminCookie = await login('alpha_admin');

    const chatRes = await (await fetch(`${baseUrl}/api/support/chat`, {
      method: 'POST',
      headers: { Cookie: salesCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'Login fails with password=TopSecret77' })
    })).json();
    expect(chatRes.ok).toBe(true);

    // Non-admin blocked
    expect((await fetch(`${baseUrl}/api/support/admin/conversations`, { headers: { Cookie: salesCookie } })).status).toBe(403);

    // Admin lists conversations
    const listRes = await (await fetch(`${baseUrl}/api/support/admin/conversations`, { headers: { Cookie: adminCookie } })).json();
    expect(listRes.conversations.length).toBe(1);
    expect(listRes.conversations[0].client_name).toBe('Alpha Sales');

    // Admin views detail -> masked + audit logged
    const detRes = await (await fetch(`${baseUrl}/api/support/admin/conversations/${chatRes.conversationId}`, { headers: { Cookie: adminCookie } })).json();
    expect(detRes.messages[0].content).not.toContain('TopSecret77');
    expect(detRes.messages[0].content).toContain('[REDACTED]');

    const auditFile = path.join(dataDir, 'support_audit_log.json');
    const audits = JSON.parse(fs.readFileSync(auditFile, 'utf8'));
    expect(audits.some((a: any) => a.conversation_id === chatRes.conversationId && a.action === 'view_conversation')).toBe(true);

    // Admin flags conversation
    const patchRes = await fetch(`${baseUrl}/api/support/admin/conversations/${chatRes.conversationId}`, {
      method: 'PATCH',
      headers: { Cookie: adminCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ reviewed: true, flag_needs_fix: true, internal_note: 'Investigating login issue' })
    });
    expect(patchRes.status).toBe(200);
  });
});
