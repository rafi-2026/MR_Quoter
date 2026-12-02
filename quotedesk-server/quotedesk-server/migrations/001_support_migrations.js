'use strict';
/**
 * Phase 1 Migration (Additive Only): Support Assistant & Ticket System
 * Creates support_* collections, indexes, and seeds 11 default MR Quoter KB articles.
 * Never alters, drops, or deletes any existing collection or record.
 */
const { getCollection, connectAccounting } = require('../db');

const SUPPORT_COLLECTIONS = [
  'support_kb_articles',
  'support_conversations',
  'support_messages',
  'support_tickets',
  'support_ticket_attachments',
  'support_conversation_insights',
  'support_audit_log'
];

const SEED_KB_ARTICLES = [
  {
    id: 'kb_login_issues',
    title: 'Cannot log in or invalid credentials',
    category: 'Login/Access',
    symptoms: 'login failed, invalid username, invalid password, account locked, cannot sign in',
    keywords: ['login', 'sign in', 'password', 'locked', 'company code', 'otp'],
    error_codes: ['401', '429'],
    solution_steps: '1. Verify you are entering the exact username or email assigned by your Company Admin.\n2. Check Caps Lock and re-enter your password.\n3. If you see a rate-limit alert (429), wait 15 minutes before retrying.\n4. Ask your Company Admin or Master Admin to reset your password if needed.',
    active: true
  },
  {
    id: 'kb_forgot_password',
    title: 'Forgot password or need password reset',
    category: 'Login/Access',
    symptoms: 'forgot password, reset password, lost password, cannot remember password',
    keywords: ['forgot', 'reset', 'password', 'admin'],
    error_codes: [],
    solution_steps: '1. Click "Forgot Password?" on the login card.\n2. Contact your Company Admin (or Master Admin for company admin accounts) to trigger a password reset.\n3. Sign in with the new temporary password and immediately use "Change password" in the sidebar.',
    active: true
  },
  {
    id: 'kb_quote_not_saving',
    title: 'Quotation not saving or changes lost',
    category: 'Quotation',
    symptoms: 'quote not saving, save failed, draft lost, read-only user cannot save',
    keywords: ['save', 'quotation', 'draft', 'read-only', '403'],
    error_codes: ['403', '500'],
    solution_steps: '1. Check the Live connection pill in the sidebar; if it says "Reconnecting...", wait until it turns green ("Live").\n2. Click "Save draft" or "Save quotation" explicitly before closing the tab.\n3. Confirm your user access level is Read & Write (Read-only users receive a 403 error on save).\n4. Ensure any uploaded line-item images are PNG/JPG/WebP under 6 MB.',
    active: true
  },
  {
    id: 'kb_pdf_not_generating',
    title: 'PDF not generating or downloading',
    category: 'PDF/Print',
    symptoms: 'pdf failed, download pdf not working, blank pdf, cut off page, letterhead missing in pdf',
    keywords: ['pdf', 'download', 'html2pdf', 'letterhead', 'export'],
    error_codes: ['429', '500'],
    solution_steps: '1. Wait a few seconds if the PDF library is still loading from the CDN, then click Download PDF again.\n2. Check Settings -> Letterhead & Page Layout and verify any uploaded letterhead image is PNG/JPG.\n3. As an instant fallback, click "Print / Save as PDF Window" and choose "Save as PDF" in your browser print dialog with "Headers and footers" turned off.',
    active: true
  },
  {
    id: 'kb_wrong_totals_gst',
    title: 'Wrong quotation totals, discount, or GST calculation',
    category: 'Tax/GST/Totals',
    symptoms: 'wrong total, gst wrong, cgst sgst igst mismatch, discount calculation wrong, rounding',
    keywords: ['gst', 'cgst', 'sgst', 'igst', 'tax', 'total', 'discount', 'round'],
    error_codes: [],
    solution_steps: '1. Check Place of Supply (POS) on the quotation vs your Company State in Settings (same state = CGST + SGST; different state = IGST).\n2. Verify whether GST is toggled ON and check the GST % rate.\n3. Check item-level discount % vs overall quote discount and minimum area rules on size-based items.',
    active: true
  },
  {
    id: 'kb_email_not_sending',
    title: 'Quotation or document email not sending',
    category: 'Email',
    symptoms: 'email failed, smtp error, client did not receive email, mail not delivered',
    keywords: ['email', 'smtp', 'mail', 'send', 'bounce'],
    error_codes: ['500'],
    solution_steps: '1. Verify the recipient email address has no typos or extra spaces.\n2. Ask your administrator to confirm SMTP / Resend / Brevo credentials are configured in the server environment.\n3. Check the client spam/junk folder or use "Download Official PDF" and share via WhatsApp/email.',
    active: true
  },
  {
    id: 'kb_data_not_syncing',
    title: 'Data not loading or not syncing across users',
    category: 'Data Sync/Loading',
    symptoms: 'not syncing, stale data, other user changes not visible, reconnecting, offline',
    keywords: ['sync', 'live', 'reconnecting', 'refresh', 'loading', 'sse'],
    error_codes: ['401'],
    solution_steps: '1. Check the Live indicator in the sidebar. If it says "Reconnecting...", check your internet connection.\n2. Remember that while you have a modal open or are typing in an input, live UI updates pause so your work is not overwritten — close the modal or click outside the input to apply pending updates.\n3. If your session expired (401), sign out and sign back in.',
    active: true
  },
  {
    id: 'kb_slow_loading',
    title: 'Slow loading or sluggish performance',
    category: 'Performance',
    symptoms: 'slow, lag, freezing, large images, taking long time',
    keywords: ['slow', 'lag', 'performance', 'image', 'size'],
    error_codes: [],
    solution_steps: '1. Compress large letterhead, logo, or item images before uploading (recommended under 1–2 MB).\n2. Close unused browser tabs or run a JSON backup from Settings if your local cache is very large.\n3. Use search and status filters on Quotes and Documents lists.',
    active: true
  },
  {
    id: 'kb_permission_denied',
    title: 'Permission denied or missing Settings / Admin menu',
    category: 'Permissions',
    symptoms: 'permission denied, 403, cannot see settings, cannot approve quote, read only',
    keywords: ['permission', '403', 'role', 'admin', 'approval', 'settings'],
    error_codes: ['403'],
    solution_steps: '1. Settings and Users pages are restricted to Company Admin / Master Admin roles.\n2. Quote approval requires Manager/Admin/MD role or the "Can Approve" permission.\n3. Ask your Company Admin to update your role or access level in the Users page.',
    active: true
  },
  {
    id: 'kb_export_problems',
    title: 'Excel (XLSX), CSV, or JSON export issues',
    category: 'Export/Import',
    symptoms: 'xlsx not downloading, excel export failed, csv broken, backup restore failed',
    keywords: ['export', 'xlsx', 'excel', 'csv', 'json', 'backup'],
    error_codes: [],
    solution_steps: '1. Ensure your browser allows file downloads from this site.\n2. Wait for the SheetJS library to finish loading before clicking "Download Excel (XLSX)".\n3. For JSON restore, make sure you select a valid QuoteDesk backup file exported from Settings.',
    active: true
  },
  {
    id: 'kb_printing_problems',
    title: 'Printing layout, margins, or missing header/footer',
    category: 'PDF/Print',
    symptoms: 'print cut off, header missing on page 2, footer overlapping, blank page on print, letterhead not printing',
    keywords: ['print', 'header', 'footer', 'page number', 'letterhead', 'margins'],
    error_codes: [],
    solution_steps: '1. In the browser Print dialog, enable "Background graphics" so full-page letterhead and table header colors print.\n2. Turn OFF browser "Headers and footers" and set Margins to "None" / "Default" (the app handles safe-area margins inside each page).\n3. Adjust Top/Bottom/Left/Right safe-area margins (mm) in Settings -> Letterhead & Page Layout if text touches your artwork.',
    active: true
  }
];

async function runMigration() {
  const db = await connectAccounting();
  const now = new Date().toISOString();

  // Create MongoDB indexes if connected to MongoDB
  if (db) {
    for (const name of SUPPORT_COLLECTIONS) {
      await db.createCollection(name).catch(() => {});
    }
    await db.collection('support_kb_articles').createIndex({ active: 1, category: 1 });
    await db.collection('support_kb_articles').createIndex({ title: 'text', symptoms: 'text', error_codes: 'text' }).catch(() => {});
    await db.collection('support_conversations').createIndex({ company_id: 1, user_id: 1, last_message_at: -1 });
    await db.collection('support_conversations').createIndex({ outcome: 1, created_at: -1 });
    await db.collection('support_messages').createIndex({ conversation_id: 1, created_at: 1 });
    await db.collection('support_messages').createIndex({ content: 'text' }).catch(() => {});
    await db.collection('support_tickets').createIndex({ ticket_no: 1 }, { unique: true });
    await db.collection('support_tickets').createIndex({ company_id: 1, user_id: 1, created_at: -1 });
    await db.collection('support_tickets').createIndex({ status: 1 });
    await db.collection('support_ticket_attachments').createIndex({ ticket_id: 1 });
    await db.collection('support_conversation_insights').createIndex({ conversation_id: 1 }, { unique: true });
    await db.collection('support_conversation_insights').createIndex({ category: 1, sentiment: 1, created_at: -1 });
    await db.collection('support_audit_log').createIndex({ created_at: -1 });
  }

  // Ensure collections exist in LocalCollection/Mongo and idempotently seed KB articles
  for (const name of SUPPORT_COLLECTIONS) {
    const col = await getCollection(name);
    if (typeof col.save === 'function') col.save();
  }
  const kbCol = await getCollection('support_kb_articles');
  let seededCount = 0;
  for (const art of SEED_KB_ARTICLES) {
    const existing = await kbCol.findOne({ id: art.id });
    if (!existing) {
      await kbCol.insertOne({ ...art, created_at: now, updated_at: now });
      seededCount++;
    }
  }

  return { collections: SUPPORT_COLLECTIONS, seededCount };
}

if (require.main === module) {
  runMigration()
    .then(res => {
      console.log('[Migration 001] Support collections ready:', res);
      process.exit(0);
    })
    .catch(err => {
      console.error('[Migration 001] Failed:', err);
      process.exit(1);
    });
}

module.exports = { runMigration, SUPPORT_COLLECTIONS, SEED_KB_ARTICLES };
