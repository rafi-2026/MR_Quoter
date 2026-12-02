const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  const consoleErrors = [];
  page.on('console', msg => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });

  try {
    console.log('Navigating to http://localhost:3000...');
    await page.goto('http://localhost:3000', { waitUntil: 'networkidle', timeout: 15000 });

    // Check if login inputs are present
    const loginBtn = await page.$('#login_btn');
    if (loginBtn) {
      console.log('Logging in with rafiq / Rafiq@2026#...');
      await page.fill('#l_un', 'rafiq');
      await page.fill('#l_pw', 'Rafiq@2026#');
      await page.click('#login_btn');
      await page.waitForTimeout(2000);
    }

    console.log('Clicking New quotation button...');
    const newQBtn = await page.$('button[data-act="newQuote"]');
    if (newQBtn) {
      await newQBtn.click();
      await page.waitForTimeout(1000);
    } else {
      console.log('Navigating to hash #/quote/new');
      await page.goto('http://localhost:3000/#/quote/new', { waitUntil: 'networkidle' });
      await page.waitForTimeout(1000);
    }

    console.log('Current URL in quote editor:', page.url());

    // 1. Add Window Item
    const addSizeBtn = await page.$('button[data-act="addSize"]');
    console.log('Add Size Button exists:', !!addSizeBtn);
    if (addSizeBtn) {
      await addSizeBtn.click();
      await page.waitForTimeout(600);
      const blankBtn = await page.$('button[data-pk="blank"]');
      console.log('Blank Size Button exists in modal:', !!blankBtn);
      if (blankBtn) {
        await blankBtn.click();
        await page.waitForTimeout(600);
      }
    }

    // 2. Add BOQ Item
    const addBoqBtn = await page.$('button[data-act="addBoq"]');
    console.log('Add BOQ Button exists:', !!addBoqBtn);
    if (addBoqBtn) {
      await addBoqBtn.click();
      await page.waitForTimeout(600);
      const blankBoqBtn = await page.$('button[data-pk="blank"]');
      console.log('Blank BOQ Button exists in modal:', !!blankBoqBtn);
      if (blankBoqBtn) {
        await blankBoqBtn.click();
        await page.waitForTimeout(600);
      }
    }

    // Check lines count
    const lineCards = await page.$$('[data-lid]');
    console.log('Total Line Cards created:', lineCards.length);

    // 3. Test Continuous Typing Focus Retention in Width input
    const widthInput = await page.$('[data-l="w"]');
    if (widthInput) {
      await widthInput.focus();
      await page.keyboard.type('1200', { delay: 50 });
      const activeIsWidth = await page.evaluate(() => {
        const active = document.activeElement;
        return active && active.getAttribute('data-l') === 'w' && active.value === '1200';
      });
      console.log('Quotation Width typing retained focus continuously:', activeIsWidth);
    }

    // 4. Test Image Size buttons presence on line items
    const imgSizeButtons = await page.$$('[data-act="setLineImgSize"]');
    console.log('Image Size control buttons found:', imgSizeButtons.length);

    // 5. Test Site Measurement Sheet Focus Retention
    const mSheetBtn = await page.$('#btnSiteMeasurement');
    console.log('Site Measurement button exists:', !!mSheetBtn);
    if (mSheetBtn) {
      await mSheetBtn.click();
      await page.waitForTimeout(800);

      const mWidthInput = await page.$('input[data-col="w"]');
      console.log('M-Sheet width input exists:', !!mWidthInput);
      if (mWidthInput) {
        await mWidthInput.focus();
        await page.keyboard.type('1500', { delay: 50 });
        const activeIsMWidth = await page.evaluate(() => {
          const active = document.activeElement;
          return active && active.getAttribute('data-col') === 'w' && active.value === '1500';
        });
        console.log('Site Measurement Sheet continuous typing retained focus:', activeIsMWidth);
      }

      // Close modal
      const closeMBtn = await page.$('.modal-close, button[data-act="closeModal"], .m-close');
      if (closeMBtn) await closeMBtn.click();
      await page.waitForTimeout(400);
    }

    // 6. Test Documents UI line addition (Delivery Challan / Invoice)
    console.log('Testing Document UI line addition...');
    await page.goto('http://localhost:3000/#/documents', { waitUntil: 'networkidle', timeout: 15000 });
    await page.waitForTimeout(1000);

    const newDocBtn = await page.$('#btnNewDocument');
    console.log('New Document button exists:', !!newDocBtn);
    if (newDocBtn) {
      await newDocBtn.click();
      await page.waitForTimeout(800);
      const addDocLineBtn = await page.$('#btnAddDocLine');
      console.log('Add Doc Line button exists:', !!addDocLineBtn);
      if (addDocLineBtn) {
        await addDocLineBtn.click();
        await page.waitForTimeout(500);
        const docLines = await page.$$('#docLinesTable tbody tr');
        console.log('Doc lines count after clicking Add Line:', docLines.length);
        console.log('Document line added successfully without error!');
      }
    }

    console.log('Console Errors caught during test:', consoleErrors.filter(e => !e.includes('favicon') && !e.includes('ERR_NAME_NOT_RESOLVED')));

  } catch (err) {
    console.error('Test execution error:', err);
  } finally {
    await browser.close();
  }
})();
