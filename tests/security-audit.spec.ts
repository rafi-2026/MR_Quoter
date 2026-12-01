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

test.describe('Security Audit Verification', () => {
  let serverProc: ChildProcess;
  let dataDir: string;
  const port = 3457;
  const baseUrl = `http://127.0.0.1:${port}`;

  test.beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qd-sec-test-'));
    const salt = 'secsalt123';
    const passHash = hashPasswordNode('Pass@1234', salt);

    const seedDb = {
      settings: { company: 'Master Co', prefix: 'QT/Q', validity: 30, gstRate: 18 },
      companies: [
        { id: 'co_alpha', name: 'Alpha Glazing Pvt Ltd', code: 'ALP', state: 'Tamil Nadu', gstin: '33AAAAA0000A1Z5', active: true },
        { id: 'co_beta', name: 'Beta Facades Pvt Ltd', code: 'BET', state: 'Karnataka', gstin: '29BBBBB1111B1Z2', active: true }
      ],
      companySettings: {
        co_alpha: { company: 'Alpha Glazing Pvt Ltd', prefix: 'ALP/Q', validity: 30, gstRate: 18 },
        co_beta: { company: 'Beta Facades Pvt Ltd', prefix: 'BET/Q', validity: 30, gstRate: 18 }
      },
      users: [
        { id: 'u_a1', username: 'alpha_admin', name: 'Alpha Admin', role: 'admin', companyId: 'co_alpha', salt, pass: passHash, active: true, access: 'rw' },
        { id: 'u_b1', username: 'beta_admin', name: 'Beta Admin', role: 'admin', companyId: 'co_beta', salt, pass: passHash, active: true, access: 'rw' },
        { id: 'u_b_ro', username: 'beta_ro', name: 'Beta ReadOnly', role: 'sales', companyId: 'co_beta', salt, pass: passHash, active: true, access: 'ro' }
      ],
      quotes: [
        {
          id: 'q_alpha_1',
          no: 'ALP/Q/001',
          date: '2026-12-01',
          status: 'draft',
          companyId: 'co_alpha',
          cust: { name: 'Alpha Client' },
          project: 'Alpha Tower',
          lines: [{ type: 'boq', name: 'Item 1', qty: 1, unit: 'nos', rate: 1000, disc: 0 }],
          pay: [],
          terms: ''
        }
      ],
      customers: [],
      products: [],
      items: [],
      profiles: [],
      materials: [],
      productTemplates: []
    };
    fs.writeFileSync(path.join(dataDir, 'quotedesk.json'), JSON.stringify(seedDb, null, 2));

    serverProc = spawn('node', ['server.js'], {
      cwd: SERVER_DIR,
      env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, MONGODB_URI: '', NODE_ENV: 'test' },
      stdio: ['ignore', 'pipe', 'pipe']
    });

    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Server startup timeout')), 15000);
      const poll = async () => {
        try {
          const res = await fetch(`${baseUrl}/api/init`);
          if (res.ok) {
            clearTimeout(timeout);
            resolve();
            return;
          }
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

  async function loginAndGetCookie(username: string): Promise<string> {
    const r = await fetch(`${baseUrl}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password: 'Pass@1234' })
    });
    expect(r.ok).toBe(true);
    const setCookie = r.headers.get('set-cookie') || '';
    const m = setCookie.match(/qdsession=[^;]+/);
    expect(m).toBeTruthy();
    return m![0];
  }

  test('security headers, CORS lockdown, unauthenticated blocks, IDOR blocks, role checks, upload validation, and bot protection', async () => {
    // 1. Security headers
    const initRes = await fetch(`${baseUrl}/api/init`);
    expect(initRes.headers.get('x-frame-options')).toBe('SAMEORIGIN');
    expect(initRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(initRes.headers.get('content-security-policy')).toContain("default-src 'self'");
    expect(initRes.headers.get('x-powered-by')).toBeNull();

    // 2. CORS lockdown
    const corsRes = await fetch(`${baseUrl}/api/init`, {
      headers: { Origin: 'https://evil-attacker.example' }
    });
    expect(corsRes.status).toBe(403);

    // 3. Unauthenticated endpoints blocked (401)
    for (const ep of [
      '/api/quotes/q_alpha_1/pdf',
      '/api/quotations/q_alpha_1/pdf',
      '/api/companies/public',
      '/api/admin/action-audit',
      '/api/db',
      '/api/realtime/stream'
    ]) {
      const r = await fetch(`${baseUrl}${ep}`);
      expect(r.status).toBe(401);
    }

    // 4. Honeypot bot protection
    const botRes = await fetch(`${baseUrl}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alpha_admin', password: 'Pass@1234', _hp: 'spam-bot' })
    });
    expect(botRes.status).toBe(400);

    // 5. IDOR protection: Beta Admin cannot access Alpha's quote endpoints
    const betaCookie = await loginAndGetCookie('beta_admin');
    for (const [method, ep] of [
      ['GET', '/api/quotes/q_alpha_1/pdf'],
      ['GET', '/api/quotations/q_alpha_1/pdf'],
      ['GET', '/api/quotes/q_alpha_1/payments'],
      ['POST', '/api/quotes/q_alpha_1/payments'],
      ['POST', '/api/quotes/q_alpha_1/share'],
      ['POST', '/api/documents/convert-from-quote/q_alpha_1']
    ]) {
      const r = await fetch(`${baseUrl}${ep}`, {
        method,
        headers: { Cookie: betaCookie, 'Content-Type': 'application/json' },
        body: method === 'POST' ? JSON.stringify({ amount: 100 }) : undefined
      });
      expect(r.status).toBe(403);
    }

    // 6. Admin role enforcement: company admin cannot access Master Admin routes
    for (const ep of ['/api/admin/action-audit', '/api/admin/login-audit', '/api/admin/registrations']) {
      const r = await fetch(`${baseUrl}${ep}`, { headers: { Cookie: betaCookie } });
      expect(r.status).toBe(403);
    }

    // 7. Read-only user cannot POST /api/db
    const roCookie = await loginAndGetCookie('beta_ro');
    const roRes = await fetch(`${baseUrl}/api/db`, {
      method: 'POST',
      headers: { Cookie: roCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ quotes: [] })
    });
    expect(roRes.status).toBe(403);

    // 8. Image upload validation blocks SVG XSS and invalid magic bytes
    const svgUploadRes = await fetch(`${baseUrl}/api/db`, {
      method: 'POST',
      headers: { Cookie: betaCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        settings: { logoImg: 'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+' },
        quotes: [],
        customers: [],
        users: []
      })
    });
    expect(svgUploadRes.status).toBe(400);

    const fakePngRes = await fetch(`${baseUrl}/api/db`, {
      method: 'POST',
      headers: { Cookie: betaCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        settings: { logoImg: 'data:image/png;base64,bm90LWEtcG5n' },
        quotes: [],
        customers: [],
        users: []
      })
    });
    expect(fakePngRes.status).toBe(400);

    // 9. Alpha Admin CAN access their own quote PDF
    const alphaCookie = await loginAndGetCookie('alpha_admin');
    const ownPdfRes = await fetch(`${baseUrl}/api/quotes/q_alpha_1/pdf`, {
      headers: { Cookie: alphaCookie }
    });
    expect(ownPdfRes.status).toBe(200);
    expect(ownPdfRes.headers.get('content-type')).toContain('application/pdf');
  });
});
