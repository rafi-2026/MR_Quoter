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
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code = (((hmac[offset] & 0x7f) << 24) | (hmac[offset + 1] << 16) | (hmac[offset + 2] << 8) | hmac[offset + 3]) % 1000000;
  return String(code).padStart(6, '0');
}

test('Phase 11: Festival Calendar API, UI & Idempotent 9 AM IST Auto-Send', async ({ page }) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mrq-notif11-'));
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const serverDir = path.resolve(__dirname, '..', 'quotedesk-server', 'quotedesk-server');
  const totpSecret = 'JBSWY3DPEHPK3PXPMRQUOTER24RAFIQ7';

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

    // 1. Login as Master via /api/login + TOTP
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
    const headers = { 'Content-Type': 'application/json', Cookie: masterCookie };

    // 2. GET seeded festivals
    const listRes = await fetch(`${baseUrl}/api/notifications/admin/festivals`, { headers });
    expect(listRes.status).toBe(200);
    const listData = await listRes.json();
    expect(listData.festivals.length).toBe(12);

    // 3. Create custom occasion
    const curYear = new Date().getFullYear();
    const festDate = `${curYear}-11-01`;
    const customRes = await fetch(`${baseUrl}/api/notifications/admin/festivals`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'MR Quoter Anniversary',
        date: festDate,
        offer_code: 'ANNIV20',
        auto_send: true,
        message: 'Happy {festival_name}! Use {offer_code}.'
      })
    });
    const customData = await customRes.json();
    expect(customData.ok).toBe(true);
    const customId = customData.festival.id;

    // 4. Before 9:00 AM IST on 2026-11-01 (08:30 IST = 03:00 UTC) -> should NOT send
    const before9 = `${festDate}T03:00:00.000Z`;
    const runBefore = await (await fetch(`${baseUrl}/api/notifications/admin/festivals/run-due`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ now_iso: before9 })
    })).json();
    expect(runBefore.sent.length).toBe(0);

    // 5. At 09:05 AM IST on 2026-11-01 (03:35 UTC) -> SHOULD send once
    const at905 = `${festDate}T03:35:00.000Z`;
    const runAt9 = await (await fetch(`${baseUrl}/api/notifications/admin/festivals/run-due`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ now_iso: at905 })
    })).json();
    expect(runAt9.sent.length).toBe(1);
    expect(runAt9.sent[0].festivalId).toBe(customId);

    // 6. Second run same year -> idempotent (0 sent)
    const runAgain = await (await fetch(`${baseUrl}/api/notifications/admin/festivals/run-due`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ now_iso: at905 })
    })).json();
    expect(runAgain.sent.length).toBe(0);

    // 7. Update a seeded festival via PUT
    const putRes = await (await fetch(`${baseUrl}/api/notifications/admin/festivals/fest_11`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ year: Number(festDate.slice(0, 4)), date: festDate, offer_code: 'DIWALI25', auto_send: false })
    })).json();
    expect(putRes.ok).toBe(true);
    expect(putRes.festival.offer_code).toBe('DIWALI25');

    // 8. UI check: Festival Calendar tab in #/notifications-admin
    const cookieVal = masterCookie.split('=')[1];
    await page.context().addCookies([{ name: 'qdsession', value: cookieVal, url: baseUrl }]);
    await page.goto(`${baseUrl}/#/notifications-admin`);
    await page.waitForSelector('[data-na-tab="festivals"]');
    await page.click('[data-na-tab="festivals"]');
    await page.waitForSelector('input[data-fest-code="fest_11"]');
    const diwaliCode = await page.inputValue('input[data-fest-code="fest_11"]');
    expect(diwaliCode).toBe('DIWALI25');
  } finally {
    serverProc.kill();
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
  }
});
