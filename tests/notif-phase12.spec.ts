import { test, expect } from '@playwright/test';
import fs from 'fs';
import os from 'os';
import path from 'path';
import net from 'net';
import crypto from 'crypto';
import { spawn, execFileSync, ChildProcess } from 'child_process';

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => {
        if (addr && typeof addr === 'object') resolve(addr.port);
        else reject(new Error('Could not allocate port'));
      });
    });
    srv.on('error', reject);
  });
}

async function waitForServer(url: string, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {}
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error('Server did not become ready');
}

function generateTotp(secret: string): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0, val = 0;
  const out: number[] = [];
  for (const ch of secret) {
    const idx = alphabet.indexOf(ch);
    val = (val << 5) | idx;
    bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
  }
  const counter = Math.floor(Date.now() / 1000 / 30);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac('sha1', Buffer.from(out)).update(buf).digest();
  const off = hmac[hmac.length - 1] & 0x0f;
  const bin = ((hmac[off] & 0x7f) << 24) | ((hmac[off + 1] & 0xff) << 16) | ((hmac[off + 2] & 0xff) << 8) | (hmac[off + 3] & 0xff);
  return String(bin % 1000000).padStart(6, '0');
}

test('Phase 12: Notification Analytics & Support Integration', async ({ page }) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mrq-notif12-'));
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const serverDir = path.resolve(__dirname, '..', 'quotedesk-server', 'quotedesk-server');
  const totpSecret = 'JBSWY3DPEHPK3PXPMRQUOTER24RAFIQ7';

  // Seed company + user in quotedesk.json
  const salt = 'ntf12salt';
  const passHash = crypto.createHash('sha256').update(`${salt}:Pass@1234`).digest('hex');
  fs.writeFileSync(path.join(dataDir, 'quotedesk.json'), JSON.stringify({
    settings: { company: 'Master Co', prefix: 'QT/Q' },
    companies: [{ id: 'comp_alpha', name: 'Alpha Corp', code: 'ALP', state: 'Tamil Nadu', active: true }],
    companySettings: { comp_alpha: { company: 'Alpha Corp' } },
    users: [{
      id: 'usr_alpha', username: 'alpha_user', name: 'Alpha Client', email: 'alpha@example.com',
      salt, pass: passHash,
      role: 'sales', companyId: 'comp_alpha', active: true, access: 'rw'
    }],
    quotes: [], customers: [], products: [], items: [], profiles: [], materials: [], productTemplates: []
  }));

  execFileSync(process.execPath, [path.join(serverDir, 'migrations', '001_support_migrations.js')], {
    cwd: serverDir,
    env: { ...process.env, DATA_DIR: dataDir }
  });
  execFileSync(process.execPath, [path.join(serverDir, 'migrations', '002_notif_migrations.js')], {
    cwd: serverDir,
    env: { ...process.env, DATA_DIR: dataDir }
  });

  const serverProc: ChildProcess = spawn(process.execPath, ['server.js'], {
    cwd: serverDir,
    env: {
      ...process.env,
      PORT: String(port),
      DATA_DIR: dataDir,
      MONGODB_URI: '',
      NODE_ENV: 'test',
      SUPPORT_ASSISTANT_ENABLED: 'true',
      NOTIFICATIONS_ENABLED: 'true',
      MASTER_PASSWORD: 'MasterPass@123',
      MASTER_TOTP_SECRET: totpSecret
    },
    stdio: 'pipe'
  });

  try {
    await waitForServer(`${baseUrl}/api/init`);

    // 1. Login as client user
    const uLogin = await fetch(`${baseUrl}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alpha_user', password: 'Pass@1234' })
    });
    const userCookie = (uLogin.headers.get('set-cookie') || '').match(/qdsession=[^;]+/)?.[0] || '';
    expect(userCookie).toContain('qdsession=');
    const uHeaders = { 'Content-Type': 'application/json', Cookie: userCookie };

    // 2. Client creates a support ticket -> receives automatic 'support' notification
    const tktRes = await (await fetch(`${baseUrl}/api/support/tickets`, {
      method: 'POST',
      headers: uHeaders,
      body: JSON.stringify({
        name: 'Alpha Client',
        company: 'Alpha Corp',
        email: 'alpha@example.com',
        mobile: '9876543210',
        issue: 'PDF Export fails when generating quote',
        priority: 'high'
      })
    })).json();
    expect(tktRes.ok).toBe(true);
    const ticketId = tktRes.ticket.id;

    let uNotifs = await (await fetch(`${baseUrl}/api/notifications`, { headers: uHeaders })).json();
    expect(uNotifs.notifications.some((n: any) => n.type === 'support' && n.title.includes(tktRes.ticket.ticket_no))).toBe(true);

    // 3. Login as Master
    const mLogin1 = await fetch(`${baseUrl}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'master', password: 'MasterPass@123' })
    });
    let masterCookie = (mLogin1.headers.get('set-cookie') || '').match(/qdsession=[^;]+/)?.[0] || '';
    if (!masterCookie) {
      const mJson = await mLogin1.json();
      const mLogin2 = await fetch(`${baseUrl}/api/admin/verify-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ challengeId: mJson.challengeId, otp: generateTotp(totpSecret) })
      });
      masterCookie = (mLogin2.headers.get('set-cookie') || '').match(/qdsession=[^;]+/)?.[0] || '';
    }
    expect(masterCookie).toContain('qdsession=');
    const mHeaders = { 'Content-Type': 'application/json', Cookie: masterCookie };

    // 4. Master updates ticket status & adds visible note -> client receives update notification
    const patchRes = await (await fetch(`${baseUrl}/api/support/admin/tickets/${ticketId}`, {
      method: 'PATCH',
      headers: mHeaders,
      body: JSON.stringify({ status: 'in_progress', note: 'Investigating PDF export font', visibleToClient: true })
    })).json();
    expect(patchRes.ok).toBe(true);

    // 5. Master creates KB article and clicks 1-click Notify Affected Clients
    const kbRes = await (await fetch(`${baseUrl}/api/support/kb`, {
      method: 'POST',
      headers: mHeaders,
      body: JSON.stringify({
        title: 'PDF Export Fix',
        category: 'PDF Export',
        keywords: 'pdf, export',
        symptoms: 'PDF fails to render',
        solution_steps: 'Refresh and try again.'
      })
    })).json();
    expect(kbRes.ok).toBe(true);

    const notifyKbRes = await (await fetch(`${baseUrl}/api/support/kb/${kbRes.article.id}/notify`, {
      method: 'POST',
      headers: mHeaders,
      body: JSON.stringify({})
    })).json();
    expect(notifyKbRes.ok).toBe(true);
    expect(notifyKbRes.notifiedCount).toBe(1);

    // Verify client now has 3 support notifications, mark 1 read+clicked
    uNotifs = await (await fetch(`${baseUrl}/api/notifications`, { headers: uHeaders })).json();
    expect(uNotifs.notifications.length).toBeGreaterThanOrEqual(3);
    const firstId = uNotifs.notifications[0].id;
    await fetch(`${baseUrl}/api/notifications/${firstId}/click`, {
      method: 'POST',
      headers: uHeaders
    });

    // 6. Master checks analytics endpoint
    const ana = await (await fetch(`${baseUrl}/api/notifications/admin/analytics`, { headers: mHeaders })).json();
    expect(ana.ok).toBe(true);
    expect(ana.summary.delivered).toBeGreaterThanOrEqual(3);
    expect(ana.summary.read).toBeGreaterThanOrEqual(1);
    expect(ana.summary.clicked).toBeGreaterThanOrEqual(1);
    expect(ana.byType.some((t: any) => t.type === 'support')).toBe(true);

    // 7. UI check: Analytics tab in #/notifications-admin
    const cookieVal = masterCookie.split('=')[1];
    await page.context().addCookies([{ name: 'qdsession', value: cookieVal, url: baseUrl }]);
    await page.goto(`${baseUrl}/#/notifications-admin`);
    await page.waitForSelector('[data-na-tab="analytics"]');
    await page.click('[data-na-tab="analytics"]');
    await page.waitForSelector('text=Total Delivered (In-App)');
  } finally {
    serverProc.kill();
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
  }
});
