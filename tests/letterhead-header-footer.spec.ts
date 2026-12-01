import { test, expect } from '@playwright/test';
import * as http from 'http';
import * as fs from 'fs';
import * as path from 'path';

const PUBLIC_DIR = path.resolve(__dirname, '..', 'quotedesk-server', 'quotedesk-server', 'public');

function startStaticServer(): Promise<{ server: http.Server; baseUrl: string }> {
  return new Promise((resolve) => {
    const mimeTypes: Record<string, string> = {
      '.html': 'text/html; charset=utf-8',
      '.js': 'application/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.svg': 'image/svg+xml',
      '.json': 'application/json'
    };
    const server = http.createServer((req, res) => {
      const reqPath = (req.url || '/').split('?')[0];
      let filePath = path.join(PUBLIC_DIR, reqPath === '/' ? 'index.html' : reqPath);
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(PUBLIC_DIR, 'index.html');
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { 'Content-Type': mimeTypes[ext] || 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

// 1x100 PNG data URL helper created in browser canvas
async function createSamplePngBuffer(page: any): Promise<Buffer> {
  const b64: string = await page.evaluate(() => {
    const cv = document.createElement('canvas');
    cv.width = 400;
    cv.height = 400;
    const ctx = cv.getContext('2d')!;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, 400, 400);
    ctx.fillStyle = '#2a7880';
    ctx.beginPath();
    ctx.arc(200, 200, 90, 0, Math.PI * 2);
    ctx.fill();
    return cv.toDataURL('image/png').split(',')[1];
  });
  return Buffer.from(b64, 'base64');
}

test.describe('Header, Footer & Full-Page Letterhead', () => {
  let server: http.Server;
  let baseUrl: string;

  test.beforeAll(async () => {
    const started = await startStaticServer();
    server = started.server;
    baseUrl = started.baseUrl;
  });

  test.afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  test('3+ page document repeats header/footer with Page X of Y, no overlap, and full-page letterhead works in preview, print, PDF, and reload', async ({ page }) => {
    const consoleErrors: string[] = [];
    page.on('pageerror', (err) => consoleErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const txt = msg.text();
        // Ignore offline/CDN resource warnings if any, track app JS errors
        if (!txt.includes('Failed to load resource')) {
          consoleErrors.push(txt);
        }
      }
    });

    // Force local mode (non-cloud) so we can test full UI + localStorage persistence without MongoDB
    await page.addInitScript(() => {
      try { sessionStorage.setItem('mq_intro_played', '1'); } catch (_) { }
      Object.defineProperty(window, '__CLOUD_MODE__', { get: () => false, set: () => { }, configurable: true });
    });

    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof (window as any).QuoteDeskPrint !== 'undefined' && typeof (window as any).seedData === 'function');

    // Initialize local session & company settings + 28-item quotation to span 3+ pages
    await page.evaluate(() => {
      // Seed company & user if needed
      const w = window as any;
      if (typeof w.seedData === 'function' && (!w.db || !w.db.settings)) {
        w.db = w.seedData();
      }
      w.db.settings.company = 'Apex Architectural Systems Pvt Ltd';
      w.db.settings.tagline = 'Precision Glazing & Facade Engineering';
      w.db.settings.address1 = 'Plot 42, Industrial Estate';
      w.db.settings.city = 'Chennai';
      w.db.settings.gstin = '33AAAAA0000A1Z5';
      w.db.settings.email = 'sales@apex.example';
      w.db.settings.letterheadMode = 'header_footer';
      w.db.settings.headerStyle = 'modern';
      w.db.settings.showPageNumbers = true;

      const longQuote = {
        id: 'q-multipage-test',
        no: 'QT/Q/2026-099',
        date: '2026-12-01',
        status: 'approved',
        cust: { name: 'Skyline Developers', address: 'Anna Salai, Chennai', phone: '9876543210', gstin: '33BBBBB1111B1Z2' },
        project: 'Tower B Facade Works',
        site: 'OMR Chennai',
        pos: 'Tamil Nadu',
        subject: 'Supply and Installation of Aluminium Windows & Curtain Wall',
        lines: Array.from({ length: 28 }, (_, i) => ({
          type: 'boq',
          name: `Facade & Glazing System Item #${i + 1}`,
          desc: `High-performance thermally broken aluminium profile with 6mm+12A+6mm DGU toughened glass, EPDM gaskets, and SS304 hardware.`,
          qty: 12 + i,
          unit: 'sqft',
          rate: 550 + i * 10,
          disc: 0
        })),
        pay: [{ label: 'Advance', pct: 50 }, { label: 'Completion', pct: 50 }],
        terms: '1. Validity 30 days.\n2. GST extra as applicable.\n3. Delivery within 4 weeks.',
        gst: true,
        gstRate: 18
      };
      w.db.quotes = [longQuote];
      if (typeof w.persist === 'function') w.persist(true);
      if (typeof w.previewQuote === 'function') w.previewQuote(longQuote);
    });

    // 1. Verify 3+ pages in preview with repeating header, footer, Page X of Y, and zero overlap
    const pageStats = await page.evaluate(() => {
      const pages = Array.from(document.querySelectorAll('#preview .doc-page'));
      return pages.map((p) => {
        const hdr = p.querySelector('.doc-page-header') as HTMLElement | null;
        const body = p.querySelector('.doc-page-body') as HTMLElement | null;
        const ftr = p.querySelector('.doc-page-footer') as HTMLElement | null;
        const hRect = hdr?.getBoundingClientRect();
        const bRect = body?.getBoundingClientRect();
        const fRect = ftr?.getBoundingClientRect();
        return {
          page: p.getAttribute('data-page'),
          total: p.getAttribute('data-total-pages'),
          headerText: hdr?.innerText.trim() || '',
          footerText: ftr?.innerText.trim() || '',
          noOverlapHeader: hRect && bRect ? bRect.top >= hRect.bottom - 1 : false,
          noOverlapFooter: fRect && bRect ? bRect.bottom <= fRect.top + 1 : false
        };
      });
    });

    expect(pageStats.length).toBeGreaterThanOrEqual(3);
    for (let i = 0; i < pageStats.length; i++) {
      expect(pageStats[i].headerText).toContain('Apex Architectural Systems');
      expect(pageStats[i].footerText).toContain(`Page ${i + 1} of ${pageStats.length}`);
      expect(pageStats[i].noOverlapHeader).toBe(true);
      expect(pageStats[i].noOverlapFooter).toBe(true);
    }

    // 2. Verify Print media rules
    await page.emulateMedia({ media: 'print' });
    const printCheck = await page.evaluate(() => {
      const p = document.querySelector('#preview .doc-page') as HTMLElement;
      const cs = window.getComputedStyle(p);
      return {
        breakAfter: cs.breakAfter || cs.pageBreakAfter,
        colorAdjust: (cs as any).printColorAdjust || (cs as any).webkitPrintColorAdjust
      };
    });
    expect(printCheck.breakAfter).toBe('page');
    expect(printCheck.colorAdjust).toBe('exact');
    await page.emulateMedia({ media: 'screen' });

    // Close preview
    await page.keyboard.press('Escape');

    // 3. Verify QuoteDeskPrint.previewDoc (Documents module) also paginates with header & footer
    await page.evaluate(() => {
      const w = window as any;
      w.QuoteDeskPrint.previewDoc({
        docType: 'inv',
        no: 'INV-2026-001',
        date: '2026-12-01',
        cust: { name: 'Skyline Developers', address: 'Chennai', state: 'Tamil Nadu' },
        lines: Array.from({ length: 24 }, (_, i) => ({
          name: `Invoice Item ${i + 1}`,
          description: 'Supply of architectural glazing',
          qty: 10,
          unit: 'nos',
          rate: 1200,
          amount: 12000
        })),
        totals: { subtotal: 288000, grandTotal: 339840 }
      });
    });
    const invPages = await page.locator('#preview .doc-page').count();
    expect(invPages).toBeGreaterThanOrEqual(2);
    const invFtr1 = await page.locator('#preview .doc-page').first().locator('.doc-page-footer').innerText();
    expect(invFtr1).toContain(`Page 1 of ${invPages}`);
    await page.keyboard.press('Escape');

    // 4. Test Settings Letterhead Panel UI, PNG upload, live mini-preview, Center Logo mode, Apply to First/All, Opacity, Safe Margins, and Persistence
    const samplePng = await createSamplePngBuffer(page);
    await page.evaluate(() => {
      const w = window as any;
      if (typeof w.viewSettings === 'function') w.viewSettings();
    });
    await page.waitForSelector('#set_letterhead');

    // Switch to full_page mode
    await page.selectOption('#lh_mode', 'full_page');
    await expect(page.locator('#lh_full_panel')).toBeVisible();

    // Upload PNG via filechooser triggered by Upload button
    const [fc] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.click('button[data-act="letterheadUpload"]')
    ]);
    await fc.setFiles({
      name: 'letterhead-center-logo.png',
      mimeType: 'image/png',
      buffer: samplePng
    });

    await expect(page.locator('#lh_thumb_wrap img')).toBeVisible();
    await expect(page.locator('button[data-act="imgReset"][data-k="letterheadImg"]')).toBeVisible();

    // Adjust opacity to 35%, enable Center logo only, set logo size 110mm, set safe margins 22/20/15/15
    await page.locator('#lh_opacity').fill('35');
    await page.locator('#lh_opacity').dispatchEvent('input');
    await expect(page.locator('#lh_opacity_val')).toHaveText('35%');

    await page.check('#lh_centerLogo');
    await expect(page.locator('#lh_logoSize_wrap')).toBeVisible();
    await page.locator('#lh_logoSize').fill('110');
    await page.locator('#lh_logoSize').dispatchEvent('input');
    await expect(page.locator('#lh_logoSize_val')).toHaveText('110 mm');

    await page.fill('#lh_mTop', '22');
    await page.locator('#lh_mTop').dispatchEvent('input');
    await page.fill('#lh_mBottom', '20');
    await page.locator('#lh_mBottom').dispatchEvent('input');

    // Live mini-preview should reflect opacity 0.35 immediately
    const miniOpacity = await page.locator('#lh_live_preview img').evaluate((el) => el.parentElement?.style.opacity);
    expect(miniOpacity).toBe('0.35');

    // Reload page and verify persistence in localStorage
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof (window as any).QuoteDeskPrint !== 'undefined' && (window as any).db && (window as any).db.settings);

    const persisted = await page.evaluate(() => {
      const s = (window as any).db.settings;
      return {
        mode: s.letterheadMode,
        hasImg: Boolean(s.letterheadImg && s.letterheadImg.startsWith('data:image/')),
        opacity: s.letterheadOpacity,
        centerLogo: s.letterheadCenterLogo,
        logoSize: s.letterheadLogoSize,
        mTop: s.letterheadMarginTop,
        mBottom: s.letterheadMarginBottom
      };
    });
    expect(persisted.mode).toBe('full_page');
    expect(persisted.hasImg).toBe(true);
    expect(persisted.opacity).toBe(35);
    expect(persisted.centerLogo).toBe(true);
    expect(persisted.logoSize).toBe(110);
    expect(persisted.mTop).toBe(22);
    expect(persisted.mBottom).toBe(20);

    // 5. Preview the 3+ page quotation with full-page center-logo letterhead on ALL pages
    await page.evaluate(() => {
      const w = window as any;
      w.previewQuote(w.db.quotes[0]);
    });
    const lhPages = await page.evaluate(() => {
      const pages = Array.from(document.querySelectorAll('#preview .doc-page'));
      return pages.map((p) => {
        const layer = p.querySelector('.doc-lh-layer') as HTMLElement | null;
        const logo = p.querySelector('.doc-lh-logo') as HTMLElement | null;
        const inner = p.querySelector('.doc-page-inner') as HTMLElement | null;
        return {
          hasLayer: Boolean(layer),
          layerZ: layer ? window.getComputedStyle(layer).zIndex : null,
          pointerEvents: layer ? window.getComputedStyle(layer).pointerEvents : null,
          opacity: layer ? layer.style.opacity : null,
          logoWidth: logo ? logo.style.width : null,
          innerZ: inner ? window.getComputedStyle(inner).zIndex : null,
          padTop: inner ? inner.style.paddingTop : null
        };
      });
    });

    expect(lhPages.length).toBeGreaterThanOrEqual(3);
    for (const lp of lhPages) {
      expect(lp.hasLayer).toBe(true);
      expect(lp.layerZ).toBe('0');
      expect(lp.pointerEvents).toBe('none');
      expect(lp.opacity).toBe('0.35');
      expect(lp.logoWidth).toBe('110mm');
      expect(lp.innerZ).toBe('1');
      expect(lp.padTop).toBe('22mm');
    }

    // 6. Test "First page only" option
    await page.evaluate(() => {
      const w = window as any;
      w.db.settings.letterheadApplyTo = 'first';
      w.previewQuote(w.db.quotes[0]);
    });
    const firstOnlyLayers = await page.evaluate(() =>
      Array.from(document.querySelectorAll('#preview .doc-page')).map((p) => Boolean(p.querySelector('.doc-lh-layer')))
    );
    expect(firstOnlyLayers[0]).toBe(true);
    expect(firstOnlyLayers.slice(1).every((x) => x === false)).toBe(true);

    // 7. Test PDF generation (generateQuotePdfBlob) if html2pdf loaded from CDN
    const pdfResult = await page.evaluate(async () => {
      const w = window as any;
      if (typeof w.html2pdf === 'undefined') return { skipped: true };
      const blob = await w.generateQuotePdfBlob(w.db.quotes[0]);
      const buf = new Uint8Array(await blob.slice(0, 8).arrayBuffer());
      const header = String.fromCharCode(...buf.slice(0, 5));
      return { skipped: false, size: blob.size, header };
    });
    if (!pdfResult.skipped) {
      expect(pdfResult.header).toBe('%PDF-');
      expect(pdfResult.size).toBeGreaterThan(5000);
    }

    expect(consoleErrors).toEqual([]);
  });
});
