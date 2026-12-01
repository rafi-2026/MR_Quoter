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

test.describe('Real-Time Multi-User Auto-Sync (SSE)', () => {
  let serverProc: ChildProcess;
  let dataDir: string;
  const port = 3456;
  const baseUrl = `http://127.0.0.1:${port}`;

  test.beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qd-rt-test-'));
    const salt = 'testsalt123';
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
        { id: 'u_a1', username: 'alpha_user1', name: 'Alpha User One', role: 'admin', companyId: 'co_alpha', salt, pass: passHash, active: true, access: 'rw' },
        { id: 'u_a2', username: 'alpha_user2', name: 'Alpha User Two', role: 'manager', companyId: 'co_alpha', salt, pass: passHash, active: true, access: 'rw' },
        { id: 'u_b1', username: 'beta_user1', name: 'Beta User One', role: 'admin', companyId: 'co_beta', salt, pass: passHash, active: true, access: 'rw' }
      ],
      quotes: [
        {
          id: 'q_initial_1',
          no: 'ALP/Q/001',
          date: '2026-12-01',
          status: 'draft',
          companyId: 'co_alpha',
          cust: { name: 'Initial Client' },
          project: 'Initial Project',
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

    // Wait for server to listen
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

  test('unauthenticated SSE stream is rejected with 401', async () => {
    const res = await fetch(`${baseUrl}/api/realtime/stream`);
    expect(res.status).toBe(401);
  });

  test('User A changes sync live to User B without refresh, preserve modals/inputs, and isolate from User C', async ({ browser }) => {
    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    const ctxC = await browser.newContext();
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();
    const pageC = await ctxC.newPage();

    const errors: string[] = [];
    [pageA, pageB, pageC].forEach((p, idx) => {
      p.on('pageerror', (e) => errors.push(`page${idx}: ${e.message}`));
    });

    async function loginUser(page: any, username: string) {
      await page.addInitScript(() => {
        try { sessionStorage.setItem('mq_intro_played', '1'); } catch (_) {}
      });
      await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
      const loginRes = await page.evaluate(async (un: string) => {
        const r = await fetch('/api/login', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: un, password: 'Pass@1234' })
        });
        return { ok: r.ok, status: r.status };
      }, username);
      expect(loginRes.ok).toBe(true);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#rtStatusPill', { timeout: 10000 });
      await expect(page.locator('#rtStatusPill')).toContainText('Live', { timeout: 10000 });
    }

    await Promise.all([
      loginUser(pageA, 'alpha_user1'),
      loginUser(pageB, 'alpha_user2'),
      loginUser(pageC, 'beta_user1')
    ]);

    // Navigate User B and User C to Quotes list
    await pageB.goto(`${baseUrl}/#/quotes`);
    await pageC.goto(`${baseUrl}/#/quotes`);
    await expect(pageB.locator('#qtable')).toContainText('ALP/Q/001');
    await expect(pageC.locator('#qtable')).not.toContainText('ALP/Q/001');

    // 1. User A inserts a new quotation -> User B sees it live without refresh; User C does NOT
    await pageA.evaluate(async () => {
      const w = window as any;
      w.db.quotes.push({
        id: 'q_live_insert',
        no: 'ALP/Q/LIVE-002',
        date: '2026-12-01',
        status: 'sent',
        cust: { name: 'Realtime Skyscrapers' },
        project: 'Live Tower',
        lines: [{ type: 'boq', name: 'Glazing', qty: 5, unit: 'sqft', rate: 800, disc: 0 }],
        pay: [],
        terms: ''
      });
      await w.persist(true);
    });

    await expect(pageB.locator('#qtable')).toContainText('ALP/Q/LIVE-002', { timeout: 8000 });
    await pageB.waitForTimeout(400);
    await expect(pageC.locator('#qtable')).not.toContainText('ALP/Q/LIVE-002');

    // 2. User A updates status -> User B sees updated status in place
    await pageA.evaluate(async () => {
      const w = window as any;
      const q = w.db.quotes.find((x: any) => x.id === 'q_live_insert');
      q.status = 'won';
      await w.persist(true);
    });
    await expect(pageB.locator('#qtable')).toContainText(/won/i, { timeout: 8000 });

    // 3. Verify open input / modal on User B is NOT clobbered while editing
    await pageB.focus('#qsearch, input[type="search"]');
    await pageB.keyboard.type('Realtime');
    await pageA.evaluate(async () => {
      const w = window as any;
      w.db.quotes.push({
        id: 'q_live_deferred',
        no: 'ALP/Q/DEF-003',
        date: '2026-12-01',
        status: 'draft',
        cust: { name: 'Deferred Client' },
        project: 'Deferred',
        lines: [],
        pay: [],
        terms: ''
      });
      await w.persist(true);
    });
    await pageB.waitForTimeout(700);
    // Input value must still be intact
    const searchVal = await pageB.locator('#qsearch, input[type="search"]').first().inputValue();
    expect(searchVal).toBe('Realtime');

    // Blur input -> deferred refresh applies
    await pageB.fill('#qsearch, input[type="search"]', '');
    await pageB.locator('#qsearch, input[type="search"]').first().dispatchEvent('input');
    await pageB.locator('#qsearch, input[type="search"]').first().blur();
    await pageB.evaluate(() => (document.activeElement as HTMLElement)?.blur?.());

    // 4. User A deletes quotation -> User B sees it removed live
    await pageA.evaluate(async () => {
      const w = window as any;
      w.db.quotes = w.db.quotes.filter((x: any) => x.id !== 'q_live_insert');
      await w.persist(true);
    });
    await expect(pageB.locator('#qtable')).not.toContainText('ALP/Q/LIVE-002', { timeout: 8000 });

    expect(errors).toEqual([]);
    await ctxA.close();
    await ctxB.close();
    await ctxC.close();
  });
});
