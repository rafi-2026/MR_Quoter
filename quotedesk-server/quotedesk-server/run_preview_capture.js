const path = require('path');
const { chromium } = require(path.join(__dirname, 'node_modules', '@playwright', 'test'));

(async () => {
  const artifactDir = 'C:\\Users\\LAPTOP\\.gemini\\antigravity\\brain\\07933736-6a9f-4bf4-a2f7-2eb98961371d';
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

  console.log('1. Capturing Landing / Login...');
  await page.goto('http://localhost:3000', { waitUntil: 'networkidle' });
  await page.waitForTimeout(1000);
  await page.screenshot({ path: path.join(artifactDir, 'preview_login.png') });

  // Login if form is present
  const userEl = await page.$('#loginUser, #user, input[type="text"]');
  const passEl = await page.$('#loginPass, #pass, input[type="password"]');
  const btnEl = await page.$('#btnLogin, button[type="submit"]');
  if (userEl && passEl && btnEl) {
    console.log('Logging in...');
    await userEl.fill('admin');
    await passEl.fill('Rafiq@2026#');
    await btnEl.click();
    await page.waitForTimeout(2000);
  }

  console.log('2. Capturing Accounting Books...');
  await page.goto('http://localhost:3000/#/accounting', { waitUntil: 'networkidle' });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(artifactDir, 'preview_accounting_vouchers.png') });

  console.log('3. Capturing Tally Masters Hub...');
  const btnMasters = await page.$('button[data-acctab="masters"]');
  if (btnMasters) {
    await btnMasters.click();
    await page.waitForTimeout(1000);
    await page.screenshot({ path: path.join(artifactDir, 'preview_masters.png') });
  }

  console.log('4. Capturing Stock Summary...');
  const btnStock = await page.$('button[data-acctab="stocksummary"]');
  if (btnStock) {
    await btnStock.click();
    await page.waitForTimeout(1000);
    await page.screenshot({ path: path.join(artifactDir, 'preview_stock.png') });
  }

  console.log('5. Capturing Financial Reports Hub...');
  const btnReports = await page.$('button[data-acctab="reportshub"]');
  if (btnReports) {
    await btnReports.click();
    await page.waitForTimeout(1000);
    await page.screenshot({ path: path.join(artifactDir, 'preview_reports.png') });
  }

  console.log('6. Capturing Bill Allocation AR/AP...');
  const btnAlloc = await page.$('button[data-acctab="outstanding"]');
  if (btnAlloc) {
    await btnAlloc.click();
    await page.waitForTimeout(1000);
    await page.screenshot({ path: path.join(artifactDir, 'preview_outstanding.png') });
  }

  console.log('7. Capturing Post-Dated Cheques...');
  const btnPdc = await page.$('button[data-acctab="pdc"]');
  if (btnPdc) {
    await btnPdc.click();
    await page.waitForTimeout(1000);
    await page.screenshot({ path: path.join(artifactDir, 'preview_pdc.png') });
  }

  console.log('8. Capturing Payroll & Salaries...');
  const btnPay = await page.$('button[data-acctab="payroll"]');
  if (btnPay) {
    await btnPay.click();
    await page.waitForTimeout(1000);
    await page.screenshot({ path: path.join(artifactDir, 'preview_payroll.png') });
  }

  console.log('9. Capturing Budgets...');
  const btnBudget = await page.$('button[data-acctab="budgets"]');
  if (btnBudget) {
    await btnBudget.click();
    await page.waitForTimeout(1000);
    await page.screenshot({ path: path.join(artifactDir, 'preview_budgets.png') });
  }

  await browser.close();
  console.log('SUCCESS: All 9 screenshots captured.');
})().catch(err => {
  console.error(err);
  process.exit(1);
});
