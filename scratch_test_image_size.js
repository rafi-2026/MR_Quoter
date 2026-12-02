const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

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

  const res = await page.evaluate(() => {
    const l = document.querySelector('[data-lid]');
    if (!l) return { error: 'no line card' };
    const lid = l.dataset.lid;
    
    // Attach dummy image to test size controls
    const lineObj = window.Q.lines.find(x => x.id === lid);
    lineObj.img = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    window.touch();
    window.drawLines();
    window.refreshCalc();

    const updatedCard = document.querySelector(`[data-lid="${lid}"]`);
    const chips = Array.from(updatedCard.querySelectorAll('.chips button')).map(b => ({
      text: b.textContent.trim(),
      sz: b.dataset.sz,
      on: b.classList.contains('on')
    }));

    // Test clicking "Big / Large"
    const bigBtn = updatedCard.querySelector('[data-sz="large"]');
    if (bigBtn) bigBtn.click();

    return {
      chipsBeforeClick: chips,
      imgSizeAfterLargeClick: lineObj.imgSize
    };
  });

  console.log('Image Size control evaluation:', JSON.stringify(res, null, 2));

  // Test preview docHTML
  const previewTest = await page.evaluate(() => {
    const previewHtml = window.docHTML(window.Q);
    const hasDocImgLg = previewHtml.includes('doc-img-lg');
    const hasDocImgWrap = previewHtml.includes('doc-img-wrap');
    return { hasDocImgLg, hasDocImgWrap };
  });

  console.log('Quotation preview docHTML check:', previewTest);

  await browser.close();
})();
