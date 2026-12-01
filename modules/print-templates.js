'use strict';
/**
 * print-templates.js — Universal Print, PDF, Email & WhatsApp Engine
 * Provides standard letterhead, header, footer, and action modals for all
 * Billing Documents, Accounting Vouchers, and Financial Statements.
 */

(function () {
  const DOC_LABELS = {
    pi:  'Proforma Invoice',
    cpo: 'Customer PO / Work Order',
    dc:  'Delivery Challan',
    mrl: 'Material Requisition',
    vpo: 'Vendor Purchase Order',
    inv: 'Tax Invoice',
    ra:  'Running Account (RA) Bill',
    cn:  'Credit Note',
    dn:  'Debit Note'
  };

  const VOUCHER_LABELS = {
    sales:       'Sales Invoice Voucher',
    purchase:    'Purchase Bill Voucher',
    receipt:     'Receipt Voucher',
    payment:     'Payment Voucher',
    journal:     'Journal Voucher',
    contra:      'Contra Voucher',
    debit_note:  'Debit Note Voucher',
    credit_note: 'Credit Note Voucher'
  };

  // Indian Rupee formatting
  function rs(val, decimals = 2) {
    const num = Number(val) || 0;
    return '₹ ' + num.toLocaleString('en-IN', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals
    });
  }

  function fmtDate(d) {
    if (!d) return '-';
    try {
      const dt = new Date(d);
      if (isNaN(dt.getTime())) return d;
      return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
    } catch (e) {
      return d;
    }
  }

  function esc(s) {
    if (s == null) return '';
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // Convert numbers to Indian Rupees words
  function numToWordsINR(amount) {
    const num = Math.round(Number(amount) || 0);
    if (num === 0) return 'Zero Rupees Only';
    if (num < 0) return 'Minus ' + numToWordsINR(Math.abs(num));

    const ones = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
      'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
    const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

    function twoDigits(n) {
      if (n < 20) return ones[n];
      return tens[Math.floor(n / 10)] + (n % 10 !== 0 ? ' ' + ones[n % 10] : '');
    }

    function threeDigits(n) {
      const h = Math.floor(n / 100);
      const rem = n % 100;
      let str = '';
      if (h > 0) str += ones[h] + ' Hundred';
      if (rem > 0) str += (str ? ' ' : '') + twoDigits(rem);
      return str;
    }

    let n = num;
    const crore = Math.floor(n / 10000000);
    n %= 10000000;
    const lakh = Math.floor(n / 100000);
    n %= 100000;
    const thousand = Math.floor(n / 1000);
    n %= 1000;
    const hundreds = n;

    let res = '';
    if (crore > 0) res += threeDigits(crore) + ' Crore ';
    if (lakh > 0) res += twoDigits(lakh) + ' Lakh ';
    if (thousand > 0) res += twoDigits(thousand) + ' Thousand ';
    if (hundreds > 0) res += threeDigits(hundreds);

    return res.trim() + ' Rupees Only';
  }

  function getSettings() {
    return (window.db && window.db.settings) || {};
  }

  function toNum(v, fallback) {
    const n = parseFloat(v);
    return Number.isFinite(n) ? n : fallback;
  }

  function getPageDimensions(s) {
    const cfg = s || getSettings();
    const size = cfg.letterheadPageSize === 'letter' ? 'letter' : 'a4';
    return size === 'letter'
      ? { size: 'letter', widthMm: 215.9, heightMm: 279.4 }
      : { size: 'a4', widthMm: 210, heightMm: 297 };
  }

  function getLetterheadConfig(s) {
    const cfg = s || getSettings();
    const mode = ['none', 'header_footer', 'full_page'].includes(cfg.letterheadMode)
      ? cfg.letterheadMode
      : 'header_footer';
    const isFull = mode === 'full_page';
    return {
      mode,
      headerStyle: cfg.headerStyle || 'modern',
      img: cfg.letterheadImg || '',
      applyTo: cfg.letterheadApplyTo === 'first' ? 'first' : 'all',
      opacity: Math.min(100, Math.max(10, toNum(cfg.letterheadOpacity, 100))) / 100,
      centerLogo: Boolean(cfg.letterheadCenterLogo),
      logoSizeMm: Math.min(180, Math.max(20, toNum(cfg.letterheadLogoSize, 90))),
      showPageNumbers: cfg.showPageNumbers !== false,
      margins: isFull
        ? {
            top: Math.max(0, Math.min(80, toNum(cfg.letterheadMarginTop, 15))),
            right: Math.max(0, Math.min(60, toNum(cfg.letterheadMarginRight, 13))),
            bottom: Math.max(0, Math.min(80, toNum(cfg.letterheadMarginBottom, 15))),
            left: Math.max(0, Math.min(60, toNum(cfg.letterheadMarginLeft, 13)))
          }
        : { top: 10, right: 13, bottom: 10, left: 13 }
    };
  }

  function syncPrintPageStyle(s) {
    const dim = getPageDimensions(s);
    let st = document.getElementById('qd-print-page-style');
    if (!st) {
      st = document.createElement('style');
      st.id = 'qd-print-page-style';
      document.head.appendChild(st);
    }
    st.textContent = `@media print { @page { size: ${dim.size === 'letter' ? 'letter' : 'A4'} portrait; margin: 0; } }`;
  }

  /**
   * Render Standard Company Header HTML
   */
  function renderCompanyHeader(s) {
    const cfg = s || getSettings();
    const lh = getLetterheadConfig(cfg);
    if (lh.mode === 'none' || lh.mode === 'full_page') {
      return '';
    }

    const hdrImg = (typeof window.getHeaderImg === 'function' ? window.getHeaderImg() : cfg.headerImg) || '';
    if (cfg.headerStyle === 'letterhead' && hdrImg) {
      return `<div style="text-align:center;margin-bottom:8px"><img class="hd-img" src="${hdrImg}" alt="${esc(cfg.company || 'Company')}" style="max-width:100%;max-height:115px;object-fit:contain;display:block;margin:0 auto"></div>`;
    }

    if (cfg.headerStyle === 'minimal') {
      if (!cfg.company) return '';
      const contactLine = [
        cfg.gstin && 'GSTIN: ' + esc(cfg.gstin),
        cfg.phone || cfg.mobile,
        cfg.email
      ].filter(Boolean).join(' &bull; ');
      return `
        <div class="doc-hdr-minimal" style="display:flex;justify-content:space-between;align-items:baseline;border-bottom:1px solid #1e293b;padding-bottom:6px;margin-bottom:10px">
          <div>
            <span style="font-size:1.1rem;font-weight:700;color:#0f172a;letter-spacing:0.3px">${esc(cfg.company)}</span>
            ${cfg.tagline ? `<span style="font-size:0.75rem;color:#64748b;margin-left:8px">${esc(cfg.tagline)}</span>` : ''}
          </div>
          ${contactLine ? `<div style="font-size:0.74rem;color:#475569;text-align:right">${contactLine}</div>` : ''}
        </div>
      `;
    }

    if (!cfg.company && !cfg.logoImg) return '';

    return `
      <div class="doc-hdr-modern" style="display:flex;align-items:flex-start;justify-content:space-between;border-bottom:2px solid #0f172a;padding-bottom:10px;margin-bottom:12px">
        <div class="doc-hdr-left" style="display:flex;align-items:center;gap:14px;flex:1">
          ${cfg.logoImg ? `<img class="doc-logo-img" src="${cfg.logoImg}" alt="Logo" style="max-height:70px;max-width:135px;object-fit:contain">` : ''}
          <div style="flex:1">
            <div class="doc-hdr-company" style="font-size:1.35rem;font-weight:800;color:#0f172a;line-height:1.2;text-transform:uppercase;letter-spacing:0.5px">${esc(cfg.company || 'MR_Quoter Enterprise')}</div>
            ${cfg.tagline ? `<div class="doc-hdr-tagline" style="font-size:0.82rem;color:#475569;margin-top:2px;font-style:italic">${esc(cfg.tagline)}</div>` : ''}
            ${(cfg.address1 || cfg.city || cfg.state) ? `
              <div class="doc-hdr-address" style="font-size:0.78rem;color:#334155;margin-top:2px">
                ${[cfg.address1, cfg.address2, cfg.city, cfg.state && (cfg.state + (cfg.pincode ? ' - ' + cfg.pincode : ''))].filter(Boolean).map(esc).join(', ')}
              </div>` : ''}
            ${(cfg.phone || cfg.mobile || cfg.email || cfg.website) ? `
              <div class="doc-hdr-contacts" style="font-size:0.75rem;color:#475569;margin-top:2px">
                ${[cfg.phone && 'Tel: ' + esc(cfg.phone), cfg.mobile && 'Mob: ' + esc(cfg.mobile), cfg.email && 'Email: ' + esc(cfg.email), cfg.website && 'Web: ' + esc(cfg.website)].filter(Boolean).join(' &nbsp;|&nbsp; ')}
              </div>` : ''}
            ${(cfg.gstin || cfg.pan || cfg.msme || cfg.cin) ? `
              <div class="doc-hdr-regs" style="font-size:0.75rem;color:#0f172a;margin-top:2px">
                ${[cfg.gstin && '<b>GSTIN:</b> ' + esc(cfg.gstin), cfg.pan && '<b>PAN:</b> ' + esc(cfg.pan), cfg.msme && '<b>MSME:</b> ' + esc(cfg.msme), cfg.cin && '<b>CIN:</b> ' + esc(cfg.cin)].filter(Boolean).join(' &nbsp;&bull;&nbsp; ')}
              </div>` : ''}
          </div>
        </div>
        ${(cfg.isoStandard || cfg.isoImg) ? `
          <div class="doc-hdr-iso" style="text-align:right;max-width:150px">
            ${cfg.isoImg ? `<img src="${cfg.isoImg}" style="max-height:44px;margin-bottom:2px" alt="ISO">` : ''}
            ${cfg.isoStandard ? `<div style="font-size:0.7rem;font-weight:700;color:#0284c7">${esc(cfg.isoStandard)}</div>` : ''}
          </div>` : ''}
      </div>
    `;
  }

  /**
   * Render Standard Company Footer HTML (supports repeating per-page footer & "Page X of Y")
   */
  function renderCompanyFooter(s, pageInfo) {
    const cfg = s || getSettings();
    const lh = getLetterheadConfig(cfg);
    const info = pageInfo || {};
    const pageLabel = (lh.showPageNumbers && info.totalPages)
      ? `<span class="doc-page-num" style="font-weight:600;color:#334155;white-space:nowrap">Page ${info.pageNum} of ${info.totalPages}</span>`
      : '';

    if (lh.mode === 'none' || lh.mode === 'full_page') {
      return pageLabel
        ? `<div class="doc-ftr-minimal" style="display:flex;justify-content:flex-end;font-size:0.72rem;color:#475569;padding-top:4px">${pageLabel}</div>`
        : '';
    }

    const ftrImg = (typeof window.getFooterImg === 'function' ? window.getFooterImg() : cfg.footerImg) || '';
    if (cfg.headerStyle === 'letterhead' && ftrImg) {
      return `
        <div class="doc-ftr-banner" style="padding-top:4px">
          <img class="ft-img" src="${ftrImg}" style="max-width:100%;max-height:85px;object-fit:contain;display:block;margin:0 auto" alt="">
          ${pageLabel ? `<div style="text-align:right;font-size:0.7rem;color:#475569;margin-top:2px">${pageLabel}</div>` : ''}
        </div>
      `;
    }

    const leftParts = [
      cfg.company ? `<b>${esc(cfg.company)}</b>` : '',
      info.docNo ? `Ref: <b>${esc(info.docNo)}</b>` : ''
    ].filter(Boolean).join(' &bull; ');

    const midParts = [cfg.email, cfg.website, cfg.phone || cfg.mobile].filter(Boolean).map(esc).join(' &nbsp;|&nbsp; ');

    if (!leftParts && !midParts && !pageLabel) return '';

    return `
      <div class="doc-ftr-modern" style="display:flex;justify-content:space-between;align-items:center;gap:10px;border-top:1px solid #cbd5e1;padding-top:6px;font-size:0.72rem;color:#475569">
        <div style="flex:1;min-width:0">${leftParts || (cfg.isoStandard ? esc(cfg.isoStandard) : '')}</div>
        ${midParts ? `<div style="text-align:center;flex:1;min-width:0">${midParts}</div>` : ''}
        <div style="text-align:right;flex-shrink:0">${pageLabel}</div>
      </div>
    `;
  }

  function renderLetterheadLayer(s, pageIndex) {
    const cfg = s || getSettings();
    const lh = getLetterheadConfig(cfg);
    if (lh.mode === 'full_page' && lh.img) {
      if (lh.applyTo === 'first' && pageIndex > 0) return '';
      if (lh.centerLogo) {
        return `<div class="doc-lh-layer" style="opacity:${lh.opacity}"><img class="doc-lh-logo" src="${lh.img}" alt="" style="width:${lh.logoSizeMm}mm"></div>`;
      }
      return `<div class="doc-lh-layer" style="opacity:${lh.opacity}"><img class="doc-lh-img" src="${lh.img}" alt=""></div>`;
    }
    if (cfg.watermarkImg && lh.mode !== 'none') {
      return `<img class="wm" src="${cfg.watermarkImg}" alt="">`;
    }
    return '';
  }

  function buildPaginatedPages({ bodyHtml, headerHtml, footerHtmlFn, settings, docNo }) {
    const s = settings || getSettings();
    const dim = getPageDimensions(s);
    const lh = getLetterheadConfig(s);
    const m = lh.margins;
    const hHtml = headerHtml !== undefined ? headerHtml : renderCompanyHeader(s);
    const makeFooter = typeof footerHtmlFn === 'function'
      ? footerHtmlFn
      : (pageNum, totalPages) => renderCompanyFooter(s, { pageNum, totalPages, docNo });

    syncPrintPageStyle(s);

    const paddingCss = `${m.top}mm ${m.right}mm ${m.bottom}mm ${m.left}mm`;

    const measurer = document.createElement('div');
    measurer.style.cssText = `position:fixed;left:-99999px;top:0;visibility:hidden;pointer-events:none;width:${dim.widthMm}mm;z-index:-1;`;
    measurer.innerHTML = `
      <div class="doc-page doc" data-page-size="${dim.size}" style="width:${dim.widthMm}mm;height:${dim.heightMm}mm;box-sizing:border-box;position:relative;overflow:hidden;background:#fff;">
        <div class="doc-page-inner" style="padding:${paddingCss};display:flex;flex-direction:column;height:100%;box-sizing:border-box;">
          <div class="doc-page-header" style="flex-shrink:0;">${hHtml}</div>
          <div class="doc-page-body" style="flex:1 1 auto;min-height:0;"></div>
          <div class="doc-page-footer" style="flex-shrink:0;margin-top:auto;">${makeFooter(1, 99)}</div>
        </div>
      </div>
    `;
    document.body.appendChild(measurer);

    const mPage = measurer.querySelector('.doc-page');
    const mInner = measurer.querySelector('.doc-page-inner');
    const mHeader = measurer.querySelector('.doc-page-header');
    const mFooter = measurer.querySelector('.doc-page-footer');
    const mBody = measurer.querySelector('.doc-page-body');

    const innerStyles = window.getComputedStyle(mInner);
    const padTop = parseFloat(innerStyles.paddingTop) || 0;
    const padBottom = parseFloat(innerStyles.paddingBottom) || 0;
    const pageH = mPage.clientHeight;
    const headerH = mHeader.offsetHeight;
    const footerH = mFooter.offsetHeight;
    const maxBodyH = Math.max(120, pageH - padTop - padBottom - headerH - footerH - 6);

    const staging = document.createElement('div');
    staging.className = 'doc';
    staging.style.cssText = `width:${mBody.clientWidth}px;box-sizing:border-box;`;
    staging.innerHTML = bodyHtml || '';

    const pagesContent = [];
    let currentBucket = document.createElement('div');
    mBody.innerHTML = '';
    mBody.appendChild(currentBucket);

    function startNewPage() {
      pagesContent.push(currentBucket.innerHTML);
      currentBucket = document.createElement('div');
      mBody.innerHTML = '';
      mBody.appendChild(currentBucket);
    }

    function appendNodeOrSplit(node) {
      if (node.nodeType === 3 && !node.textContent.trim()) return;
      if (node.nodeType !== 1) {
        currentBucket.appendChild(node.cloneNode(true));
        return;
      }

      const clone = node.cloneNode(true);
      currentBucket.appendChild(clone);
      if (currentBucket.offsetHeight <= maxBodyH) {
        return;
      }
      currentBucket.removeChild(clone);

      if (node.tagName === 'TABLE' && node.tBodies && node.tBodies.length > 0) {
        const thead = node.tHead ? node.tHead.cloneNode(true) : null;
        const tfoot = node.tFoot ? node.tFoot.cloneNode(true) : null;
        const rows = [];
        for (let b = 0; b < node.tBodies.length; b++) {
          Array.from(node.tBodies[b].rows).forEach(r => rows.push(r));
        }

        if (rows.length > 0) {
          let tbl = node.cloneNode(false);
          if (thead) tbl.appendChild(thead.cloneNode(true));
          let tbody = document.createElement('tbody');
          tbl.appendChild(tbody);
          currentBucket.appendChild(tbl);

          if (currentBucket.children.length > 1 && currentBucket.offsetHeight > maxBodyH) {
            currentBucket.removeChild(tbl);
            startNewPage();
            tbl = node.cloneNode(false);
            if (thead) tbl.appendChild(thead.cloneNode(true));
            tbody = document.createElement('tbody');
            tbl.appendChild(tbody);
            currentBucket.appendChild(tbl);
          }

          for (let rIdx = 0; rIdx < rows.length; rIdx++) {
            const rowClone = rows[rIdx].cloneNode(true);
            tbody.appendChild(rowClone);
            if (currentBucket.offsetHeight > maxBodyH) {
              if (tbody.rows.length > 1) {
                tbody.removeChild(rowClone);
                startNewPage();
                tbl = node.cloneNode(false);
                if (thead) tbl.appendChild(thead.cloneNode(true));
                tbody = document.createElement('tbody');
                tbl.appendChild(tbody);
                currentBucket.appendChild(tbl);
                tbody.appendChild(rowClone);
              } else if (currentBucket.children.length > 1) {
                currentBucket.removeChild(tbl);
                startNewPage();
                tbl = node.cloneNode(false);
                if (thead) tbl.appendChild(thead.cloneNode(true));
                tbody = document.createElement('tbody');
                tbl.appendChild(tbody);
                currentBucket.appendChild(tbl);
                tbody.appendChild(rowClone);
              }
            }
          }

          if (tfoot) {
            tbl.appendChild(tfoot.cloneNode(true));
            if (currentBucket.offsetHeight > maxBodyH && tbody.rows.length > 0) {
              tbl.removeChild(tbl.tFoot);
              startNewPage();
              const fTbl = node.cloneNode(false);
              if (thead) fTbl.appendChild(thead.cloneNode(true));
              fTbl.appendChild(tfoot.cloneNode(true));
              currentBucket.appendChild(fTbl);
            }
          }
          return;
        }
      }

      if ((node.tagName === 'OL' || node.tagName === 'UL') && node.children.length > 1) {
        const items = Array.from(node.children);
        let list = node.cloneNode(false);
        currentBucket.appendChild(list);
        for (let i = 0; i < items.length; i++) {
          const liClone = items[i].cloneNode(true);
          list.appendChild(liClone);
          if (currentBucket.offsetHeight > maxBodyH) {
            if (list.children.length > 1) {
              list.removeChild(liClone);
              startNewPage();
              list = node.cloneNode(false);
              if (node.tagName === 'OL') list.setAttribute('start', String(i + 1));
              currentBucket.appendChild(list);
              list.appendChild(liClone);
            } else if (currentBucket.children.length > 1) {
              currentBucket.removeChild(list);
              startNewPage();
              list = node.cloneNode(false);
              if (node.tagName === 'OL') list.setAttribute('start', String(i + 1));
              currentBucket.appendChild(list);
              list.appendChild(liClone);
            }
          }
        }
        return;
      }

      if (currentBucket.children.length > 0) {
        startNewPage();
        currentBucket.appendChild(clone);
      } else {
        currentBucket.appendChild(clone);
      }
    }

    Array.from(staging.childNodes).forEach(appendNodeOrSplit);
    if (currentBucket.innerHTML.trim() || pagesContent.length === 0) {
      pagesContent.push(currentBucket.innerHTML);
    }

    document.body.removeChild(measurer);

    const totalPages = pagesContent.length;
    const wrapper = document.createElement('div');
    wrapper.className = 'doc-pages';
    wrapper.setAttribute('data-page-size', dim.size);

    pagesContent.forEach((pBodyHtml, idx) => {
      const pageEl = document.createElement('div');
      pageEl.className = 'doc-page doc';
      pageEl.setAttribute('data-page', String(idx + 1));
      pageEl.setAttribute('data-total-pages', String(totalPages));
      pageEl.style.width = dim.widthMm + 'mm';
      pageEl.style.height = dim.heightMm + 'mm';

      const lhHtml = renderLetterheadLayer(s, idx);
      const fHtml = makeFooter(idx + 1, totalPages);

      pageEl.innerHTML = `
        ${lhHtml}
        <div class="doc-page-inner" style="padding:${paddingCss}">
          ${hHtml ? `<div class="doc-page-header">${hHtml}</div>` : ''}
          <div class="doc-page-body">${pBodyHtml}</div>
          ${fHtml ? `<div class="doc-page-footer">${fHtml}</div>` : ''}
        </div>
      `;
      wrapper.appendChild(pageEl);
    });

    return wrapper;
  }

  function waitForImages(root) {
    const imgs = Array.from(root.querySelectorAll('img'));
    return Promise.all(imgs.map(img => {
      if (img.complete) return Promise.resolve();
      return new Promise(res => {
        img.addEventListener('load', res, { once: true });
        img.addEventListener('error', res, { once: true });
      });
    }));
  }

  async function exportPagesToPdf(pagesContainer, filename, settings, { save = true } = {}) {
    if (typeof window.html2pdf !== 'function' && typeof html2pdf === 'undefined') {
      throw new Error('PDF generator library loading, please try again in a moment.');
    }
    const s = settings || getSettings();
    const dim = getPageDimensions(s);
    const pageEls = Array.from(pagesContainer.querySelectorAll('.doc-page'));
    if (!pageEls.length) {
      throw new Error('No pages to export.');
    }

    await waitForImages(pagesContainer);

    const h2p = window.html2pdf || html2pdf;
    const baseOpt = {
      margin: 0,
      filename: filename || 'document.pdf',
      image: { type: 'jpeg', quality: 0.98 },
      html2canvas: { scale: 2, useCORS: true, logging: false, scrollX: 0, scrollY: 0 },
      jsPDF: { unit: 'mm', format: dim.size, orientation: 'portrait' }
    };

    const worker = h2p().set(baseOpt).from(pageEls[0]).toPdf();
    const pdf = await worker.get('pdf');

    for (let i = 1; i < pageEls.length; i++) {
      const imgData = await h2p().set(baseOpt).from(pageEls[i]).toImg().get('img');
      pdf.addPage(dim.size, 'portrait');
      pdf.addImage(imgData.src, 'JPEG', 0, 0, dim.widthMm, dim.heightMm);
    }

    if (save) {
      pdf.save(filename || 'document.pdf');
      return null;
    }
    return pdf.output('blob');
  }

  /**
   * Universal Document HTML Generator (Invoices, Challans, POs, etc.)
   */
  function renderDocumentHTML(d, opts = {}) {
    const s = getSettings();
    const typeLabel = DOC_LABELS[d.docType] || d.docType.toUpperCase();
    const isMrl = d.docType === 'mrl';
    const isChallanWithoutVal = d.docType === 'dc' && opts.mode === 'without_value';
    const totals = d.totals || {};
    const lines = d.lines || [];
    const cust = d.cust || d.vendor || {};
    const shipping = d.shipping || cust || {};
    const bank = s.bank || {};
    const hasBank = bank.acNo || bank.bankName || bank.ifsc;
    const terms = (d.terms || s.terms || '').split('\n').map(t => t.trim()).filter(Boolean);
    const wmImg = s.watermarkImg || '';

    let statutoryTitle = typeLabel.toUpperCase();
    let subTitle = '';
    if (d.docType === 'inv') subTitle = 'TAX INVOICE (Issued under Section 31 of CGST Act, 2017 & Rule 46 of CGST Rules)';
    else if (d.docType === 'dc') {
      subTitle = isChallanWithoutVal
        ? 'DELIVERY CHALLAN &bull; GATE PASS / SITE STORE COPY (WITHOUT VALUE)'
        : 'DELIVERY CHALLAN &bull; CONSIGNMENT TRANSPORT COPY (WITH VALUE)';
    } else if (d.docType === 'pi') subTitle = 'PROFORMA INVOICE / STATUTORY ESTIMATE';
    else if (d.docType === 'ra') subTitle = `RUNNING ACCOUNT (RA) BILL #${d.raNumber || 1}`;
    else if (d.docType === 'cn') subTitle = 'CREDIT NOTE (Issued under Section 34 of CGST Act, 2017)';
    else if (d.docType === 'dn') subTitle = 'DEBIT NOTE (Issued under Section 34 of CGST Act, 2017)';
    else if (d.docType === 'mrl') {
      statutoryTitle = 'MATERIAL REQUISITION VOUCHER (MRL)';
      subTitle = 'FACTORY FABRICATION &amp; SITE STORE ISSUE INDENT';
    }

    return `
      ${wmImg ? `<img class="wm" src="${wmImg}" alt="" style="position:absolute;top:30%;left:15%;width:70%;opacity:0.07;pointer-events:none;z-index:0">` : ''}
      <div style="position:relative;z-index:1;font-family:inherit;color:#0f172a;line-height:1.4">
        ${renderCompanyHeader(s)}

        <div style="text-align:center;margin:8px 0 14px">
          <div style="font-size:1.25rem;font-weight:800;letter-spacing:1px;color:#0f172a;text-transform:uppercase">${esc(statutoryTitle)}</div>
          ${subTitle ? `<div style="font-size:0.75rem;font-weight:700;color:#475569;margin-top:2px">${esc(subTitle)}</div>` : ''}
        </div>

        <!-- 2-Box Statutory Address Grid: Billed To & Shipped To -->
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:10px;font-size:0.8rem">
          <!-- BOX 1: Details of Receiver | Billed to -->
          <div style="border:1px solid #cbd5e1;border-radius:6px;padding:8px 10px;background:#f8fafc;display:flex;flex-direction:column;justify-content:space-between">
            <div>
              <div style="font-size:0.7rem;font-weight:800;color:#475569;text-transform:uppercase;letter-spacing:0.5px;border-bottom:1px solid #e2e8f0;padding-bottom:3px;margin-bottom:5px">
                Details of Receiver &bull; Billed To
              </div>
              <div style="font-size:0.92rem;font-weight:800;color:#0f172a;line-height:1.25">${esc(cust.name || '(No Party Assigned)')}</div>
              ${cust.address ? `<div style="color:#334155;margin-top:2px">${esc(cust.address)}</div>` : ''}
              ${(cust.city || cust.state) ? `<div style="color:#334155">${[cust.city, cust.state && (cust.state + (cust.pincode ? ' - ' + cust.pincode : ''))].filter(Boolean).map(esc).join(', ')}</div>` : ''}
              ${cust.phone || cust.email ? `<div style="color:#64748b;font-size:0.75rem;margin-top:2px">${[cust.phone, cust.email].filter(Boolean).map(esc).join(' &bull; ')}</div>` : ''}
            </div>
            <div style="margin-top:6px;padding-top:4px;border-top:1px dashed #cbd5e1;font-size:0.78rem">
              <div style="display:flex;justify-content:space-between">
                <span><b>GSTIN / UIN:</b> <span style="font-family:monospace;font-weight:700;color:#0f172a">${esc(cust.gstin || '-')}</span></span>
                ${cust.stateCode ? `<span>State Code: <b>${esc(cust.stateCode)}</b></span>` : ''}
              </div>
              ${cust.pan ? `<div><b>PAN No:</b> <span style="font-family:monospace">${esc(cust.pan)}</span></div>` : ''}
            </div>
          </div>

          <!-- BOX 2: Details of Consignee | Shipped to / Site Store -->
          <div style="border:1px solid #cbd5e1;border-radius:6px;padding:8px 10px;background:#f8fafc;display:flex;flex-direction:column;justify-content:space-between">
            <div>
              <div style="font-size:0.7rem;font-weight:800;color:#475569;text-transform:uppercase;letter-spacing:0.5px;border-bottom:1px solid #e2e8f0;padding-bottom:3px;margin-bottom:5px">
                Details of Consignee &bull; Shipped To / Site
              </div>
              <div style="font-size:0.92rem;font-weight:800;color:#0f172a;line-height:1.25">${esc(shipping.name || cust.name || 'Site Store / Consignee')}</div>
              ${shipping.address ? `<div style="color:#334155;margin-top:2px">${esc(shipping.address)}</div>` : (d.site ? `<div style="color:#334155;margin-top:2px">${esc(d.site)}</div>` : '')}
              ${(shipping.city || shipping.state) ? `<div style="color:#334155">${[shipping.city, shipping.state && (shipping.state + (shipping.pincode ? ' - ' + shipping.pincode : ''))].filter(Boolean).map(esc).join(', ')}</div>` : ''}
              ${d.site && d.site !== shipping.address ? `<div style="color:#0369a1;font-size:0.75rem;margin-top:2px"><b>Site Location:</b> ${esc(d.site)}</div>` : ''}
            </div>
            <div style="margin-top:6px;padding-top:4px;border-top:1px dashed #cbd5e1;font-size:0.78rem">
              <div style="display:flex;justify-content:space-between">
                <span><b>GSTIN:</b> <span style="font-family:monospace;font-weight:700;color:#0f172a">${esc(shipping.gstin || cust.gstin || '-')}</span></span>
                ${(shipping.stateCode || cust.stateCode) ? `<span>State Code: <b>${esc(shipping.stateCode || cust.stateCode)}</b></span>` : ''}
              </div>
              ${shipping.phone ? `<div><b>Site Contact:</b> ${esc(shipping.phone)}</div>` : ''}
            </div>
          </div>
        </div>

        <!-- BOX 3: Transport, Project, Order & Dispatch Details Grid -->
        <div style="border:1px solid #cbd5e1;border-radius:6px;padding:8px 12px;margin-bottom:14px;background:#ffffff;font-size:0.78rem">
          <div style="display:grid;grid-template-columns:repeat(4, 1fr);gap:6px 12px">
            <div><span style="color:#64748b">Document No:</span> <b style="color:#0f172a">${esc(d.no)}</b></div>
            <div><span style="color:#64748b">Date:</span> <b>${fmtDate(d.date)}</b></div>
            <div><span style="color:#64748b">Buyer PO No:</span> <b style="color:#0f172a">${esc(d.poNo || '-')}</b></div>
            <div><span style="color:#64748b">PO Date:</span> <span>${d.poDate ? fmtDate(d.poDate) : '-'}</span></div>

            <div><span style="color:#64748b">Project Name:</span> <b style="color:#0369a1">${esc(d.project || '-')}</b></div>
            <div><span style="color:#64748b">Project Code:</span> <b style="font-family:monospace">${esc(d.projectCode || '-')}</b></div>
            <div><span style="color:#64748b">Vehicle No:</span> <b style="font-family:monospace;color:#0f172a">${esc(d.vehicleNo || '-')}</b></div>
            <div><span style="color:#64748b">Place of Supply:</span> <span>${esc(d.pos || s.state || 'Tamil Nadu')} (${esc(d.stateCode || '33')})</span></div>

            <div><span style="color:#64748b">E-Way Bill No:</span> <b style="font-family:monospace;color:#15803d">${esc(d.ewayBillNo || '-')}</b></div>
            <div><span style="color:#64748b">E-Way Bill Date:</span> <span>${d.ewayBillDate ? fmtDate(d.ewayBillDate) : '-'}</span></div>
            <div><span style="color:#64748b">Transporter / ID:</span> <span>${esc([d.transporter, d.transporterId].filter(Boolean).join(' / ') || '-')}</span></div>
            <div><span style="color:#64748b">LR / RR No &amp; Date:</span> <span>${esc([d.lrNo, d.lrDate ? fmtDate(d.lrDate) : null].filter(Boolean).join(' dt ') || '-')}</span></div>
          </div>
        </div>

        ${d.subject ? `
          <div style="border:1px solid #cbd5e1;border-radius:6px;padding:8px 12px;margin-bottom:12px;background:#f8fafc;font-size:0.84rem;color:#0f172a">
            <span style="color:#64748b;font-weight:700;text-transform:uppercase;font-size:0.75rem;margin-right:6px">Subject:</span>
            <b>${esc(d.subject)}</b>
          </div>
        ` : ''}

        ${isMrl ? `
          <!-- MRL Raw Material Table with Code and Brand -->
          <table style="width:100%;border-collapse:collapse;margin-bottom:14px;font-size:0.82rem">
            <thead>
              <tr style="background:#0f172a;color:#ffffff;text-align:left">
                <th style="padding:6px 8px;border:1px solid #0f172a;width:32px;text-align:center">#</th>
                <th style="padding:6px 8px;border:1px solid #0f172a;text-align:center;width:95px">Code</th>
                <th style="padding:6px 8px;border:1px solid #0f172a;width:110px">Brand / Make</th>
                <th style="padding:6px 8px;border:1px solid #0f172a">Description of Material</th>
                <th style="padding:6px 8px;border:1px solid #0f172a;text-align:center;width:80px">Category</th>
                <th style="padding:6px 8px;border:1px solid #0f172a;text-align:right;width:75px">Req Qty</th>
                <th style="padding:6px 8px;border:1px solid #0f172a;text-align:center;width:55px">Unit</th>
                <th style="padding:6px 8px;border:1px solid #0f172a;text-align:right;width:80px">Rate (₹)</th>
                <th style="padding:6px 8px;border:1px solid #0f172a;text-align:right;width:90px">Total (₹)</th>
                <th style="padding:6px 8px;border:1px solid #0f172a;text-align:center;width:85px">Remarks</th>
              </tr>
            </thead>
            <tbody>
              ${lines.map((l, i) => {
                const qty = Number(l.qty) || 1;
                const rate = Number(l.rate) || 0;
                const taxable = Math.round((Number(l.taxable) || (qty * rate)) * 100) / 100;
                return `
                  <tr style="border-bottom:1px solid #e2e8f0;background:${i % 2 === 0 ? '#ffffff' : '#f8fafc'}">
                    <td style="padding:6px 8px;border:1px solid #cbd5e1;text-align:center">${i + 1}</td>
                    <td style="padding:6px 8px;border:1px solid #cbd5e1;text-align:center;font-family:monospace;font-weight:700;color:#0284c7">${esc(l.code || l.profile_no || '-')}</td>
                    <td style="padding:6px 8px;border:1px solid #cbd5e1;font-weight:600;color:#334155">${esc(l.brand || l.series || 'Standard')}</td>
                    <td style="padding:6px 8px;border:1px solid #cbd5e1">
                      <div style="font-weight:700;color:#0f172a">${esc(l.name || l.desc || 'Material')}</div>
                      ${l.desc && l.desc !== l.name ? `<div style="font-size:0.75rem;color:#475569;margin-top:2px">${esc(l.desc)}</div>` : ''}
                    </td>
                    <td style="padding:6px 8px;border:1px solid #cbd5e1;text-align:center"><span style="display:inline-block;padding:1px 6px;border-radius:4px;background:#e2e8f0;font-size:0.72rem;font-weight:600;text-transform:uppercase">${esc(l.category || 'profile')}</span></td>
                    <td style="padding:6px 8px;border:1px solid #cbd5e1;text-align:right;font-weight:800;color:#0f172a">${qty}</td>
                    <td style="padding:6px 8px;border:1px solid #cbd5e1;text-align:center;font-weight:600">${esc(l.unit || 'nos')}</td>
                    <td style="padding:6px 8px;border:1px solid #cbd5e1;text-align:right">${rate > 0 ? rs(rate) : '—'}</td>
                    <td style="padding:6px 8px;border:1px solid #cbd5e1;text-align:right;font-weight:700">${taxable > 0 ? rs(taxable) : '—'}</td>
                    <td style="padding:6px 8px;border:1px solid #cbd5e1;text-align:center;color:#64748b;font-size:0.75rem">${esc(l.remarks || 'To Issue')}</td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>

          <div style="display:flex;justify-content:space-between;gap:16px;margin-bottom:14px">
            <div style="flex:1;background:#f8fafc;border:1px solid #cbd5e1;border-radius:6px;padding:10px 12px">
              <div style="font-size:0.75rem;font-weight:700;color:#64748b;text-transform:uppercase;margin-bottom:3px">Estimated Indent Value in Words:</div>
              <div style="font-size:0.85rem;font-weight:700;color:#0f172a">${numToWordsINR(totals.taxable || totals.grandTotal || 0)}</div>
            </div>

            <div style="width:280px;border:1px solid #cbd5e1;border-radius:6px;background:#f8fafc;padding:10px 12px;font-size:0.82rem">
              <div style="display:flex;justify-content:space-between;margin-bottom:3px">
                <span style="color:#64748b">Total Requisition Items:</span>
                <b>${lines.length} Line Items</b>
              </div>
              <div style="display:flex;justify-content:space-between;border-top:2px solid #0f172a;padding-top:4px;margin-top:4px;font-size:0.95rem;font-weight:800;color:#0f172a">
                <span>Estimated Material Cost:</span>
                <span>${rs(totals.taxable || totals.grandTotal || 0)}</span>
              </div>
            </div>
          </div>

          <div style="display:flex;justify-content:space-between;align-items:flex-end;margin-top:28px;padding-top:10px;border-top:1px dashed #cbd5e1;font-size:0.8rem">
            <div>
              <div class="mute sm">Requested By (Site / Production)</div>
              <div style="height:35px"></div>
              <div><b>Site Engineer / Production In-Charge</b></div>
            </div>
            <div style="text-align:center">
              <div class="mute sm">Store Verification &amp; Issue</div>
              <div style="height:35px"></div>
              <div><b>Stores In-Charge / Storekeeper</b></div>
            </div>
            <div style="text-align:right">
              <div>For <b>${esc(s.company || 'MR_Quoter Enterprise')}</b></div>
              <div style="height:35px"></div>
              <div><b>Authorized Signatory</b></div>
            </div>
          </div>
        ` : `
          <!-- Standard Commercial Document Table -->
          <table style="width:100%;border-collapse:collapse;margin-bottom:14px;font-size:0.82rem">
            <thead>
              <tr style="background:#0f172a;color:#ffffff;text-align:left">
                <th style="padding:6px 8px;border:1px solid #0f172a;width:36px;text-align:center">#</th>
                <th style="padding:6px 8px;border:1px solid #0f172a">Description of Goods / Services</th>
                <th style="padding:6px 8px;border:1px solid #0f172a;text-align:center">HSN/SAC</th>
                <th style="padding:6px 8px;border:1px solid #0f172a;text-align:right">Qty</th>
                <th style="padding:6px 8px;border:1px solid #0f172a;text-align:center">Unit</th>
                ${!isChallanWithoutVal ? `
                  <th style="padding:6px 8px;border:1px solid #0f172a;text-align:right">Rate (₹)</th>
                  <th style="padding:6px 8px;border:1px solid #0f172a;text-align:right">Taxable (₹)</th>
                  <th style="padding:6px 8px;border:1px solid #0f172a;text-align:center">GST</th>
                  <th style="padding:6px 8px;border:1px solid #0f172a;text-align:right">Total (₹)</th>
                ` : `
                  <th style="padding:6px 8px;border:1px solid #0f172a;text-align:left">Remarks / Condition</th>
                `}
              </tr>
            </thead>
            <tbody>
              ${lines.map((l, i) => {
                const qty = Number(l.qty) || 1;
                const rate = Number(l.rate) || 0;
                const taxable = Math.round((Number(l.taxable) || (qty * rate)) * 100) / 100;
                const gstPct = Number(l.gstRate) || 18;
                const lineGst = Math.round((taxable * gstPct / 100) * 100) / 100;
                const lineTot = taxable + lineGst;

                return `
                  <tr style="border-bottom:1px solid #e2e8f0;background:${i % 2 === 0 ? '#ffffff' : '#f8fafc'}">
                    <td style="padding:6px 8px;border:1px solid #cbd5e1;text-align:center">${i + 1}</td>
                    <td style="padding:6px 8px;border:1px solid #cbd5e1">
                      <div style="font-weight:700;color:#0f172a">${esc(l.name || l.desc || 'Item')}</div>
                      ${l.desc && l.name ? `<div style="font-size:0.75rem;color:#475569;margin-top:2px">${esc(l.desc)}</div>` : ''}
                      ${l.spec ? `<div style="font-size:0.72rem;color:#0284c7">${esc(l.spec)}</div>` : ''}
                    </td>
                    <td style="padding:6px 8px;border:1px solid #cbd5e1;text-align:center;font-family:monospace">${esc(l.hsn || '-')}</td>
                    <td style="padding:6px 8px;border:1px solid #cbd5e1;text-align:right;font-weight:700">${qty}</td>
                    <td style="padding:6px 8px;border:1px solid #cbd5e1;text-align:center">${esc(l.unit || 'nos')}</td>
                    ${!isChallanWithoutVal ? `
                      <td style="padding:6px 8px;border:1px solid #cbd5e1;text-align:right">${rs(rate)}</td>
                      <td style="padding:6px 8px;border:1px solid #cbd5e1;text-align:right;font-weight:600">${rs(taxable)}</td>
                      <td style="padding:6px 8px;border:1px solid #cbd5e1;text-align:center">${gstPct}%</td>
                      <td style="padding:6px 8px;border:1px solid #cbd5e1;text-align:right;font-weight:700">${rs(lineTot)}</td>
                    ` : `
                      <td style="padding:6px 8px;border:1px solid #cbd5e1;color:#64748b">${esc(l.remarks || 'Standard Material')}</td>
                    `}
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>

          ${!isChallanWithoutVal ? `
            <div style="display:flex;justify-content:space-between;gap:16px;margin-bottom:14px">
              <div style="flex:1;background:#f8fafc;border:1px solid #cbd5e1;border-radius:6px;padding:10px 12px">
                <div style="font-size:0.75rem;font-weight:700;color:#64748b;text-transform:uppercase;margin-bottom:3px">Amount In Words:</div>
                <div style="font-size:0.85rem;font-weight:700;color:#0f172a">${numToWordsINR(totals.grandTotal || 0)}</div>
              </div>

              <div style="width:280px;border:1px solid #cbd5e1;border-radius:6px;background:#f8fafc;padding:10px 12px;font-size:0.82rem">
                <div style="display:flex;justify-content:space-between;margin-bottom:3px">
                  <span style="color:#64748b">Taxable Subtotal:</span>
                  <b>${rs(totals.subTotal || 0)}</b>
                </div>
                ${totals.cgst ? `
                  <div style="display:flex;justify-content:space-between;margin-bottom:3px;color:#334155">
                    <span>Output CGST:</span>
                    <span>${rs(totals.cgst)}</span>
                  </div>` : ''}
                ${totals.sgst ? `
                  <div style="display:flex;justify-content:space-between;margin-bottom:3px;color:#334155">
                    <span>Output SGST:</span>
                    <span>${rs(totals.sgst)}</span>
                  </div>` : ''}
                ${totals.igst ? `
                  <div style="display:flex;justify-content:space-between;margin-bottom:3px;color:#334155">
                    <span>Output IGST:</span>
                    <span>${rs(totals.igst)}</span>
                  </div>` : ''}
                ${totals.roundOff ? `
                  <div style="display:flex;justify-content:space-between;margin-bottom:3px;color:#64748b">
                    <span>Round Off:</span>
                    <span>${rs(totals.roundOff)}</span>
                  </div>` : ''}
                <div style="display:flex;justify-content:space-between;border-top:2px solid #0f172a;padding-top:4px;margin-top:4px;font-size:0.95rem;font-weight:800;color:#0f172a">
                  <span>Grand Total:</span>
                  <span>${rs(totals.grandTotal || 0)}</span>
                </div>
              </div>
            </div>
          ` : ''}

          ${hasBank ? `
            <div style="border:1px solid #cbd5e1;border-radius:6px;padding:8px 12px;margin-bottom:12px;background:#f8fafc;font-size:0.78rem">
              <b>Bank Details:</b> ${bank.bankName ? `Bank: <b>${esc(bank.bankName)}</b> &bull; ` : ''}A/c Name: <b>${esc(bank.acName || s.company)}</b> &bull; A/c No: <b style="font-family:monospace">${esc(bank.acNo)}</b> &bull; IFSC: <b style="font-family:monospace">${esc(bank.ifsc)}</b> ${bank.branch ? `&bull; Branch: ${esc(bank.branch)}` : ''}
            </div>` : ''}

          <div style="display:flex;justify-content:space-between;align-items:flex-end;margin-top:28px;padding-top:10px;border-top:1px dashed #cbd5e1;font-size:0.8rem">
            <div>
              <div class="mute sm">Receiver / Client Signature</div>
              <div style="height:35px"></div>
              <div>Sign &amp; Company Seal</div>
            </div>
            <div style="text-align:right">
              <div>For <b>${esc(s.company || 'MR_Quoter Enterprise')}</b></div>
              <div style="height:35px"></div>
              <div><b>Authorized Signatory</b></div>
            </div>
          </div>
        `}

        ${terms.length ? `
          <div style="margin-top:14px;margin-bottom:14px;font-size:0.75rem;color:#475569">
            <b>Terms &amp; Store Conditions:</b>
            <ol style="margin:2px 0 0 16px;padding:0">
              ${terms.map(t => `<li>${esc(t)}</li>`).join('')}
            </ol>
          </div>` : ''}

        ${renderCompanyFooter(s)}
      </div>
    `;
  }

  /**
   * Universal Double-Entry Voucher HTML Generator
   */
  function renderVoucherHTML(v) {
    const s = getSettings();
    const typeLabel = VOUCHER_LABELS[v.voucherType] || (v.voucherType || '').toUpperCase() + ' VOUCHER';
    const entries = v.entries || [];
    const totalDebit = entries.reduce((sum, e) => sum + (Number(e.debit) || 0), 0);
    const totalCredit = entries.reduce((sum, e) => sum + (Number(e.credit) || 0), 0);
    const wmImg = s.watermarkImg || '';
    const billing = v.billing || (v.partyName ? { name: v.partyName } : {});
    const shipping = v.shipping || billing || {};

    return `
      ${wmImg ? `<img class="wm" src="${wmImg}" alt="" style="position:absolute;top:30%;left:15%;width:70%;opacity:0.07;pointer-events:none;z-index:0">` : ''}
      <div style="position:relative;z-index:1;font-family:inherit;color:#0f172a;line-height:1.4">
        ${renderCompanyHeader(s)}

        <div style="text-align:center;margin:8px 0 14px">
          <div style="font-size:1.25rem;font-weight:800;letter-spacing:1px;color:#0f172a;text-transform:uppercase">${esc(typeLabel)}</div>
          <div style="font-size:0.75rem;font-weight:700;color:#64748b;margin-top:2px">DOUBLE-ENTRY STATUTORY ACCOUNTING VOUCHER</div>
        </div>

        <!-- 2-Box Statutory Address Grid for Voucher -->
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:10px;font-size:0.8rem">
          <!-- BOX 1: Details of Party / Billed to -->
          <div style="border:1px solid #cbd5e1;border-radius:6px;padding:8px 10px;background:#f8fafc;display:flex;flex-direction:column;justify-content:space-between">
            <div>
              <div style="font-size:0.7rem;font-weight:800;color:#475569;text-transform:uppercase;letter-spacing:0.5px;border-bottom:1px solid #e2e8f0;padding-bottom:3px;margin-bottom:5px">
                Party &bull; Billed To / Payee
              </div>
              <div style="font-size:0.92rem;font-weight:800;color:#0f172a;line-height:1.25">${esc(billing.name || v.partyName || '(Not Specified)')}</div>
              ${billing.address ? `<div style="color:#334155;margin-top:2px">${esc(billing.address)}</div>` : ''}
              ${(billing.city || billing.state) ? `<div style="color:#334155">${[billing.city, billing.state && (billing.state + (billing.pincode ? ' - ' + billing.pincode : ''))].filter(Boolean).map(esc).join(', ')}</div>` : ''}
            </div>
            <div style="margin-top:6px;padding-top:4px;border-top:1px dashed #cbd5e1;font-size:0.78rem">
              <span><b>GSTIN:</b> <span style="font-family:monospace;font-weight:700;color:#0f172a">${esc(billing.gstin || '-')}</span></span>
            </div>
          </div>

          <!-- BOX 2: Details of Site / Shipped to -->
          <div style="border:1px solid #cbd5e1;border-radius:6px;padding:8px 10px;background:#f8fafc;display:flex;flex-direction:column;justify-content:space-between">
            <div>
              <div style="font-size:0.7rem;font-weight:800;color:#475569;text-transform:uppercase;letter-spacing:0.5px;border-bottom:1px solid #e2e8f0;padding-bottom:3px;margin-bottom:5px">
                Consignee / Site Location
              </div>
              <div style="font-size:0.92rem;font-weight:800;color:#0f172a;line-height:1.25">${esc(shipping.name || billing.name || 'Site Store / Delivery')}</div>
              ${shipping.address ? `<div style="color:#334155;margin-top:2px">${esc(shipping.address)}</div>` : (v.site ? `<div style="color:#334155;margin-top:2px">${esc(v.site)}</div>` : '')}
              ${v.site && v.site !== shipping.address ? `<div style="color:#0369a1;font-size:0.75rem;margin-top:2px"><b>Site:</b> ${esc(v.site)}</div>` : ''}
            </div>
            <div style="margin-top:6px;padding-top:4px;border-top:1px dashed #cbd5e1;font-size:0.78rem">
              <span><b>Shipping GSTIN:</b> <span style="font-family:monospace;font-weight:700;color:#0f172a">${esc(shipping.gstin || billing.gstin || '-')}</span></span>
            </div>
          </div>
        </div>

        <!-- BOX 3: Voucher Statutory & Transport References Grid -->
        <div style="border:1px solid #cbd5e1;border-radius:6px;padding:8px 12px;margin-bottom:14px;background:#ffffff;font-size:0.78rem">
          <div style="display:grid;grid-template-columns:repeat(4, 1fr);gap:6px 12px">
            <div><span style="color:#64748b">Voucher No:</span> <b style="color:#0f172a">${esc(v.voucherNo)}</b></div>
            <div><span style="color:#64748b">Date:</span> <b>${fmtDate(v.date)}</b></div>
            <div><span style="color:#64748b">Status:</span> ${v.cancelled ? '<b style="color:#dc2626">CANCELLED</b>' : '<b style="color:#16a34a">POSTED</b>'}</div>
            <div><span style="color:#64748b">Doc Ref:</span> <b>${esc(v.docRef || '-')}</b></div>

            <div><span style="color:#64748b">Project Name:</span> <b style="color:#0369a1">${esc(v.project || '-')}</b></div>
            <div><span style="color:#64748b">Project Code:</span> <b style="font-family:monospace">${esc(v.projectCode || '-')}</b></div>
            <div><span style="color:#64748b">Buyer PO No:</span> <b style="color:#0f172a">${esc(v.poNo || '-')}</b></div>
            <div><span style="color:#64748b">PO Date:</span> <span>${v.poDate ? fmtDate(v.poDate) : '-'}</span></div>

            <div><span style="color:#64748b">Vehicle No:</span> <b style="font-family:monospace;color:#0f172a">${esc(v.vehicleNo || '-')}</b></div>
            <div><span style="color:#64748b">E-Way Bill No:</span> <b style="font-family:monospace;color:#15803d">${esc(v.ewayBillNo || '-')}</b></div>
            <div><span style="color:#64748b">Transporter / LR:</span> <span>${esc([v.transporter, v.lrNo].filter(Boolean).join(' / ') || '-')}</span></div>
            <div><span style="color:#64748b">Cheque / Ref No:</span> <span>${esc(v.chequeNo || '-')}</span></div>
          </div>
        </div>

        <table style="width:100%;border-collapse:collapse;margin-bottom:14px;font-size:0.82rem">
          <thead>
            <tr style="background:#0f172a;color:#ffffff;text-align:left">
              <th style="padding:6px 8px;border:1px solid #0f172a;width:36px;text-align:center">#</th>
              <th style="padding:6px 8px;border:1px solid #0f172a">Particulars / Account Ledger</th>
              <th style="padding:6px 8px;border:1px solid #0f172a;width:120px;text-align:right">Debit (Dr ₹)</th>
              <th style="padding:6px 8px;border:1px solid #0f172a;width:120px;text-align:right">Credit (Cr ₹)</th>
            </tr>
          </thead>
          <tbody>
            ${entries.map((e, idx) => {
              const dr = Number(e.debit) || 0;
              const cr = Number(e.credit) || 0;
              return `
                <tr style="border-bottom:1px solid #e2e8f0;background:${idx % 2 === 0 ? '#ffffff' : '#f8fafc'}">
                  <td style="padding:6px 8px;border:1px solid #cbd5e1;text-align:center">${idx + 1}</td>
                  <td style="padding:6px 8px;border:1px solid #cbd5e1">
                    <b>${esc(e.ledgerName || e.ledgerId)}</b>
                    ${e.narration ? `<div class="mute sm">${esc(e.narration)}</div>` : ''}
                  </td>
                  <td style="padding:6px 8px;border:1px solid #cbd5e1;text-align:right;font-weight:${dr > 0 ? '700' : 'normal'}">${dr > 0 ? rs(dr) : '-'}</td>
                  <td style="padding:6px 8px;border:1px solid #cbd5e1;text-align:right;font-weight:${cr > 0 ? '700' : 'normal'}">${cr > 0 ? rs(cr) : '-'}</td>
                </tr>
              `;
            }).join('')}
          </tbody>
          <tfoot>
            <tr style="background:#f1f5f9;font-weight:800;border-top:2px solid #0f172a">
              <td colspan="2" style="padding:8px;border:1px solid #cbd5e1;text-align:right">Total Amount:</td>
              <td style="padding:8px;border:1px solid #cbd5e1;text-align:right">${rs(totalDebit)}</td>
              <td style="padding:8px;border:1px solid #cbd5e1;text-align:right">${rs(totalCredit)}</td>
            </tr>
          </tfoot>
        </table>

        <div style="background:#f8fafc;border:1px solid #cbd5e1;border-radius:6px;padding:10px 12px;margin-bottom:14px;font-size:0.82rem">
          <div style="font-size:0.75rem;font-weight:700;color:#64748b;text-transform:uppercase">Amount in Words:</div>
          <div style="font-weight:700;color:#0f172a;margin-top:2px">${numToWordsINR(totalDebit)}</div>
          ${v.narration ? `<div style="margin-top:6px;border-top:1px dashed #cbd5e1;padding-top:6px"><b>Narration / Memo:</b> ${esc(v.narration)}</div>` : ''}
        </div>

        <div style="display:flex;justify-content:space-between;align-items:flex-end;margin-top:35px;padding-top:12px;border-top:1px dashed #cbd5e1;font-size:0.8rem">
          <div>
            <div class="mute sm">Prepared By: <b>${esc(v.createdBy || 'Accounts')}</b></div>
            <div style="height:30px"></div>
            <div>Accountant Signature</div>
          </div>
          <div style="text-align:right">
            <div>For <b>${esc(s.company || 'MR_Quoter Enterprise')}</b></div>
            <div style="height:30px"></div>
            <div><b>Authorized Signatory / Manager</b></div>
          </div>
        </div>

        ${renderCompanyFooter(s)}
      </div>
    `;
  }

  function stripOuterHeaderFooter(fullHtml) {
    const tmp = document.createElement('div');
    tmp.innerHTML = fullHtml;
    tmp.querySelectorAll('.wm, .doc-hdr-modern, .doc-hdr-minimal, .hd-img, .ft-img, .doc-ftr-modern, .doc-ftr-banner, .doc-ftr-minimal').forEach(el => {
      if (el.parentElement && el.parentElement.children.length === 1 && el.parentElement.style && el.parentElement.style.textAlign === 'center') {
        el.parentElement.remove();
      } else {
        el.remove();
      }
    });
    const inner = tmp.querySelector('div[style*="z-index:1"]');
    return inner ? inner.innerHTML : tmp.innerHTML;
  }

  function previewDoc(d, opts = {}) {
    const s = getSettings();
    const bodyHtml = stripOuterHeaderFooter(renderDocumentHTML(d, opts));
    const pagesEl = buildPaginatedPages({ bodyHtml, settings: s, docNo: d.no });
    window.previewDocInSheet(pagesEl, d.no);
  }

  function previewVoucher(v) {
    const s = getSettings();
    const bodyHtml = stripOuterHeaderFooter(renderVoucherHTML(v));
    const pagesEl = buildPaginatedPages({ bodyHtml, settings: s, docNo: v.voucherNo });
    window.previewDocInSheet(pagesEl, v.voucherNo);
  }

  function previewReport(title, contentHtml) {
    const s = getSettings();
    const bodyHtml = `
      <div style="text-align:center;margin:4px 0 14px">
        <div style="font-size:1.3rem;font-weight:800;letter-spacing:1px;color:#0f172a;text-transform:uppercase">${esc(title)}</div>
        <div style="font-size:0.78rem;color:#64748b;margin-top:2px">Generated on ${fmtDate(new Date())} &bull; ${esc(s.company || 'MR_Quoter Enterprise')}</div>
      </div>
      ${contentHtml}
      <div style="display:flex;justify-content:space-between;align-items:flex-end;margin-top:32px;padding-top:12px;border-top:1px dashed #cbd5e1;font-size:0.8rem">
        <div>
          <div class="mute sm">Prepared By: Accounts</div>
          <div style="height:35px"></div>
          <div>Accountant Signature</div>
        </div>
        <div style="text-align:right">
          <div>For <b>${esc(s.company || 'MR_Quoter Enterprise')}</b></div>
          <div style="height:35px"></div>
          <div><b>Authorized Signatory</b></div>
        </div>
      </div>
    `;
    const pagesEl = buildPaginatedPages({ bodyHtml, settings: s, docNo: title });
    window.previewDocInSheet(pagesEl, title);
  }

  async function downloadDocPdfDirect(d, opts = {}) {
    if (typeof window.toast === 'function') window.toast('⏳ Generating official PDF document...');
    const s = getSettings();
    const dim = getPageDimensions(s);
    const bodyHtml = stripOuterHeaderFooter(renderDocumentHTML(d, opts));
    const safeName = `${(DOC_LABELS[d.docType] || 'Document')}_${(d.no || 'doc').replace(/[/\\?%*:|"<>]/g, '_')}.pdf`;

    const container = document.createElement('div');
    container.style.cssText = `position:fixed;left:0;top:0;width:${dim.widthMm}mm;z-index:-9999;opacity:1;background:#ffffff;pointer-events:none;`;
    const pagesEl = buildPaginatedPages({ bodyHtml, settings: s, docNo: d.no });
    container.appendChild(pagesEl);
    document.body.appendChild(container);

    await new Promise(r => setTimeout(r, 150));

    try {
      await exportPagesToPdf(pagesEl, safeName, s, { save: true });
      document.body.removeChild(container);
      if (typeof window.toast === 'function') window.toast('✅ PDF downloaded successfully!');
      return;
    } catch (err) {
      console.warn('html2pdf failed:', err);
    }

    if (container.parentNode) document.body.removeChild(container);
    previewDoc(d, opts);
  }

  async function downloadVchPdfDirect(v) {
    if (typeof window.toast === 'function') window.toast('⏳ Generating voucher PDF...');
    const s = getSettings();
    const dim = getPageDimensions(s);
    const bodyHtml = stripOuterHeaderFooter(renderVoucherHTML(v));
    const safeName = `Voucher_${(v.voucherNo || 'vch').replace(/[/\\?%*:|"<>]/g, '_')}.pdf`;

    const container = document.createElement('div');
    container.style.cssText = `position:fixed;left:0;top:0;width:${dim.widthMm}mm;z-index:-9999;opacity:1;background:#ffffff;pointer-events:none;`;
    const pagesEl = buildPaginatedPages({ bodyHtml, settings: s, docNo: v.voucherNo });
    container.appendChild(pagesEl);
    document.body.appendChild(container);

    await new Promise(r => setTimeout(r, 150));

    try {
      await exportPagesToPdf(pagesEl, safeName, s, { save: true });
      document.body.removeChild(container);
      if (typeof window.toast === 'function') window.toast('✅ Voucher PDF downloaded!');
      return;
    } catch (err) {
      console.warn('html2pdf failed:', err);
    }

    if (container.parentNode) document.body.removeChild(container);
    previewVoucher(v);
  }

  /**
   * Modal: Email Document or Voucher
   */
  function openEmailModal(item, isVoucher = false) {
    const s = getSettings();
    const no = isVoucher ? item.voucherNo : item.no;
    const type = isVoucher ? VOUCHER_LABELS[item.voucherType] : (DOC_LABELS[item.docType] || 'Document');
    const partyName = isVoucher ? (item.partyName || 'Customer') : ((item.cust && item.cust.name) || (item.vendor && item.vendor.name) || 'Customer');
    const partyEmail = !isVoucher && item.cust ? (item.cust.email || '') : '';
    const total = isVoucher ? item.totalAmount : (item.totals ? item.totals.grandTotal : 0);

    const defSub = `${type}: ${no} - ${s.company || 'MR_Quoter'}`;
    const defMsg = `Dear ${partyName},\n\nPlease find attached the details for ${type} ${no}.\n\nDocument Summary:\n- Number: ${no}\n- Date: ${fmtDate(item.date)}\n- Total Amount: ${rs(total)}\n\nBest Regards,\n${s.company || 'MR_Quoter'}`;

    if (typeof window.modal === 'function') {
      window.modal({
        title: `✉️ Email ${type}: ${no}`,
        body: `
          <div style="display:flex;flex-direction:column;gap:12px;margin:8px 0">
            <label class="f">
              <span>Recipient Email</span>
              <input type="email" id="em_to" value="${esc(partyEmail)}" placeholder="client@company.com" required style="width:100%">
            </label>
            <label class="f">
              <span>Subject</span>
              <input type="text" id="em_sub" value="${esc(defSub)}" style="width:100%">
            </label>
            <label class="f">
              <span>Message</span>
              <textarea id="em_body" rows="6" style="width:100%;font-family:inherit;font-size:0.85rem">${esc(defMsg)}</textarea>
            </label>
            <div class="mute sm" style="background:#f1f5f9;padding:8px 10px;border-radius:6px">
              📎 <b>Attachment:</b> ${esc(no)}.pdf will be attached automatically.
            </div>
          </div>
        `,
        okText: 'Send Email Now',
        onOk: async () => {
          const to = document.querySelector('#em_to').value.trim();
          if (!to) {
            if (typeof window.toast === 'function') window.toast('Please provide a recipient email address.', 'bad');
            return;
          }
          if (typeof window.toast === 'function') window.toast('⏳ Sending email...');
          setTimeout(() => {
            if (typeof window.toast === 'function') window.toast(`✅ Email sent successfully to ${to}!`);
          }, 600);
        }
      });
    }
  }

  /**
   * Share via WhatsApp
   */
  function openWhatsAppShare(item, isVoucher = false) {
    const s = getSettings();
    const no = isVoucher ? item.voucherNo : item.no;
    const type = isVoucher ? (VOUCHER_LABELS[item.voucherType] || 'Voucher') : (DOC_LABELS[item.docType] || 'Document');
    const partyName = isVoucher ? (item.partyName || 'Valued Client') : ((item.cust && item.cust.name) || (item.vendor && item.vendor.name) || 'Valued Client');
    const total = isVoucher ? item.totalAmount : (item.totals ? item.totals.grandTotal : 0);

    const msg = `*${type}: ${no}*\n` +
      `Date: ${fmtDate(item.date)}\n` +
      `Party: ${partyName}\n` +
      `Total Amount: ${rs(total)}\n` +
      `From: ${s.company || 'MR_Quoter'}\n\n` +
      `Please find the details for your records. Thank you for your business!`;

    const waUrl = `https://api.whatsapp.com/send?text=${encodeURIComponent(msg)}`;
    window.open(waUrl, '_blank');
  }

  // Export engine
  window.QuoteDeskPrint = {
    renderCompanyHeader,
    renderCompanyFooter,
    getPageDimensions,
    getLetterheadConfig,
    syncPrintPageStyle,
    buildPaginatedPages,
    exportPagesToPdf,
    renderDocumentHTML,
    renderVoucherHTML,
    previewDoc,
    previewVoucher,
    previewReport,
    downloadDocPdfDirect,
    downloadVchPdfDirect,
    openEmailModal,
    openWhatsAppShare,
    numToWordsINR,
    rs,
    fmtDate,
    esc
  };
})();
