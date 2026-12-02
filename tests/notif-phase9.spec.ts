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

test.describe('Phase 9: Master Admin Notifications Manager', () => {
  let serverProc: ChildProcess;
  let dataDir: string;
  const port = 3464;
  const baseUrl = `http://127.0.0.1:${port}`;

  test.beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qd-ntf9-test-'));
    const salt = 'ntfsalt123';
    const passHash = hashPasswordNode('Pass@1234', salt);

    const seedDb = {
      settings: { company: 'Master Co', prefix: 'QT/Q' },
      companies: [{ id: 'co_alpha', name: 'Alpha Glazing Pvt Ltd', code: 'ALP', state: 'Tamil Nadu', active: true }],
      companySettings: { co_alpha: { company: 'Alpha Glazing Pvt Ltd' } },
      users: [
        { id: 'u_a1', username: 'alpha_user', name: 'Alpha User', email: 'u1@alpha.example', role: 'admin', companyId: 'co_alpha', salt, pass: passHash, active: true, access: 'rw' },
        { id: 'u_a2', username: 'alpha_sales', name: 'Alpha Sales', email: 'u2@alpha.example', role: 'sales', companyId: 'co_alpha', salt, pass: passHash, active: true, access: 'rw' }
      ],
      quotes: [], customers: [], products: [], items: [], profiles: [], materials: [], productTemplates: []
    };
    fs.writeFileSync(path.join(dataDir, 'quotedesk.json'), JSON.stringify(seedDb, null, 2));

    execFileSync('node', ['migrations/002_notif_migrations.js'], {
      cwd: SERVER_DIR,
      env: { ...process.env, DATA_DIR: dataDir, MONGODB_URI: '' }
    });

    serverProc = spawn('node', ['server.js'], {
      cwd: SERVER_DIR,
      env: {
        ...process.env,
        PORT: String(port),
        DATA_DIR: dataDir,
        MONGODB_URI: '',
        NODE_ENV: 'test',
        MASTER_PASSWORD: 'MasterPass@123',
        MASTER_TOTP_SECRET: 'JBSWY3DPEHPK3PXPMRQUOTER24RAFIQ7',
        NOTIFICATIONS_ENABLED: 'true'
      },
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

  test('non-master blocked from Notifications Manager, master bulk confirmation & variable substitution work', async () => {
    // 1. Normal/company admin user blocked (403)
    const userLogin = await fetch(`${baseUrl}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alpha_user', password: 'Pass@1234' })
    });
    const userCookie = (userLogin.headers.get('set-cookie') || '').match(/qdsession=[^;]+/)![0];
    expect((await fetch(`${baseUrl}/api/notifications/admin/campaigns`, { headers: { Cookie: userCookie } })).status).toBe(403);

    // 2. Login as master (using TOTP from server default or test bypass? Let's check master login response)
    const mLogin = await fetch(`${baseUrl}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'master', password: 'MasterPass@123' })
    });
    const mJson = await mLogin.json();
    let masterCookie = (mLogin.headers.get('set-cookie') || '').match(/qdsession=[^;]+/)?.[0] || '';
    if (!masterCookie) {
      // Generate valid TOTP for MASTER_TOTP_SECRET
      const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
      const secret = 'JBSWY3DPEHPK3PXPMRQUOTER24RAFIQ7';
      let bits = 0, val = 0, out: number[] = [];
      for (const ch of secret) {
        const idx = alphabet.indexOf(ch);
        val = (val << 5) | idx; bits += 5;
        if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
      }
      const counter = Math.floor(Date.now() / 1000 / 30);
      const buf = Buffer.alloc(8); buf.writeBigUInt64BE(BigInt(counter));
      const hmac = crypto.createHmac('sha1', Buffer.from(out)).update(buf).digest();
      const off = hmac[hmac.length - 1] & 0x0f;
      const bin = ((hmac[off] & 0x7f) << 24) | ((hmac[off + 1] & 0xff) << 16) | ((hmac[off + 2] & 0xff) << 8) | (hmac[off + 3] & 0xff);
      const otp = String(bin % 1000000).padStart(6, '0');
      const vRes = await fetch(`${baseUrl}/api/admin/verify-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ challengeId: mJson.challengeId, otp })
      });
      masterCookie = (vRes.headers.get('set-cookie') || '').match(/qdsession=[^;]+/)?.[0] || '';
    }
    expect(masterCookie).toBeTruthy();

    // 3. Unconfirmed bulk send returns requiresConfirmation: true
    const preRes = await (await fetch(`${baseUrl}/api/notifications/admin/campaigns`, {
      method: 'POST',
      headers: { Cookie: masterCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'send_now',
        confirmed: false,
        type: 'update',
        title: 'Hello {client_name}',
        message: 'Welcome {company}!',
        audience: { scope: 'all' }
      })
    })).json();
    expect(preRes.requiresConfirmation).toBe(true);
    expect(preRes.recipientCount).toBe(2);

    // 4. Confirmed bulk send delivers personalized notifications to both users
    const sendRes = await (await fetch(`${baseUrl}/api/notifications/admin/campaigns`, {
      method: 'POST',
      headers: { Cookie: masterCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'send_now',
        confirmed: true,
        type: 'update',
        title: 'Hello {client_name}',
        message: 'Welcome {company}!',
        audience: { scope: 'all' }
      })
    })).json();
    expect(sendRes.result.sentCount).toBe(2);

    // 5. Verify alpha_user received personalized notification
    const uNotifs = await (await fetch(`${baseUrl}/api/notifications`, { headers: { Cookie: userCookie } })).json();
    expect(uNotifs.notifications.length).toBe(1);
    expect(uNotifs.notifications[0].title).toBe('Hello Alpha User');
    expect(uNotifs.notifications[0].message).toBe('Welcome Alpha Glazing Pvt Ltd!');
  });
});
