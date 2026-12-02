const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');

(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  const imgPath = path.join(__dirname, 'test_sample.png');
  fs.writeFileSync(imgPath, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));

  await page.goto('http://localhost:3000');
  await page.fill('#l_un', 'rafiq');
  await page.fill('#l_pw', 'Rafiq@2026#');
  await page.click('#login_btn');
  await page.waitForTimeout(2000);

  await page.click('button[data-act="newQuote"]');
  await page.waitForTimeout(1000);

  await page.click('button[data-act="addSize"]');
  await page.waitForTimeout(500);
  await page.click('button[data-pk="blank"]');
  await page.waitForTimeout(500);

  const fileInput = await page.$('.boq-img-input');
  await fileInput.setInputFiles(imgPath);
  await page.waitForTimeout(1200);

  const selectors = await page.evaluate(() => {
    const sel = document.querySelector('.img-size-selector');
    const buttons = sel ? Array.from(sel.querySelectorAll('button')).map(x => ({
      text: x.textContent.trim(),
      sz: x.dataset.sz,
      act: x.dataset.act,
      cls: x.className
    })) : 'no selector';
    return { sel: !!sel, buttons };
  });

  console.log('Selector inspect:\n', JSON.stringify(selectors, null, 2));

  if (fs.existsSync(imgPath)) fs.unlinkSync(imgPath);
  await browser.close();
})();
