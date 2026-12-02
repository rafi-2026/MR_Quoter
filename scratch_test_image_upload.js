const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');

(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  // Create a sample 1x1 png image
  const sampleImgPath = path.join(__dirname, 'test_sample.png');
  fs.writeFileSync(sampleImgPath, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));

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

  // Upload file to file input
  const fileInput = await page.$('.boq-img-input');
  console.log('File input found:', !!fileInput);
  if (fileInput) {
    await fileInput.setInputFiles(sampleImgPath);
    await page.waitForTimeout(800);
  }

  // Inspect the image editor after upload
  const result = await page.evaluate(() => {
    const card = document.querySelector('[data-lid]');
    if (!card) return 'no card';
    const chips = Array.from(card.querySelectorAll('.chips button')).map(b => ({
      text: b.textContent.trim(),
      sz: b.dataset.sz,
      on: b.classList.contains('on')
    }));
    const previewBtn = card.querySelector('[data-act="previewLineImg"], .boq-thumb');
    const removeBtn = card.querySelector('[data-act="removeLineImg"]');

    // Click Large
    const largeBtn = card.querySelector('[data-sz="large"]');
    if (largeBtn) largeBtn.click();

    return {
      chips,
      hasPreview: !!previewBtn,
      hasRemove: !!removeBtn,
      clickedLarge: !!largeBtn
    };
  });
  console.log('Upload & Controls result:', JSON.stringify(result, null, 2));

  await page.waitForTimeout(500);

  // Verify Large is active after click
  const activeSize = await page.evaluate(() => {
    const card = document.querySelector('[data-lid]');
    const onChip = card.querySelector('.chips button.on');
    return onChip ? onChip.dataset.sz : null;
  });
  console.log('Active size chip after clicking Large:', activeSize);

  // Verify Preview and Print
  const previewBtn = await page.$('button[data-act="preview"]');
  if (previewBtn) {
    await previewBtn.click();
    await page.waitForTimeout(500);
    const hasDocImgLg = await page.evaluate(() => {
      const p = document.getElementById('preview');
      return p ? p.innerHTML.includes('doc-img-lg') : false;
    });
    console.log('Print / Preview sheet contains .doc-img-lg:', hasDocImgLg);
  }

  // Clean up sample file
  if (fs.existsSync(sampleImgPath)) fs.unlinkSync(sampleImgPath);

  await browser.close();
})();
