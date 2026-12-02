'use strict';
/**
 * Phase 7 Migration (Additive Only): Notifications Center
 * Creates notif_* collections, indexes, starter templates, and Indian festivals
 * (dates left unset per year so Master Admin sets each year's date explicitly).
 * Never alters, drops, or deletes any existing collection or record.
 */
const { getCollection, connectAccounting } = require('../db');

const NOTIF_COLLECTIONS = [
  'notif_templates',
  'notif_campaigns',
  'notif_recipients',
  'notif_rules',
  'notif_festivals',
  'notif_preferences',
  'notif_dedupe_log',
  'notif_audit_log'
];

const SEED_FESTIVALS = [
  'New Year',
  'Pongal',
  'Republic Day',
  'Holi',
  'Tamil New Year',
  'Eid',
  'Independence Day',
  'Ganesh Chaturthi',
  'Onam',
  'Dussehra/Navratri',
  'Diwali',
  'Christmas'
].map((name, idx) => ({
  id: `fest_${idx + 1}`,
  name,
  year: null,
  date: '',
  message: `Warm wishes for ${name} from {company}! Wishing you and your team prosperity and success.`,
  offer_text: '',
  offer_code: '',
  offer_valid_from: '',
  offer_valid_to: '',
  image_url: '',
  audience: { scope: 'all' },
  channels: { in_app: true, email: false },
  auto_send: false,
  send_hour_ist: 9,
  days_before: 0,
  is_custom: false
}));

const SEED_TEMPLATES = [
  {
    id: 'tpl_product_update',
    name: 'Product Feature Update',
    type: 'update',
    title: 'New Feature in MR Quoter!',
    message: 'Hi {client_name}, we have released new improvements in MR Quoter to make your quoting and billing faster.',
    priority: 'normal'
  },
  {
    id: 'tpl_festival_offer',
    name: 'Festival Greeting & Offer',
    type: 'festival',
    title: 'Happy {festival_name}!',
    message: 'Wishing {client_name} and {company} a joyful {festival_name}! Use code {offer_code} for your special offer.',
    priority: 'normal'
  },
  {
    id: 'tpl_support_update',
    name: 'Support Ticket Update',
    type: 'support',
    title: 'Update on Your Support Ticket',
    message: 'Hi {client_name}, there is a new update on your support ticket.',
    priority: 'important'
  }
];

async function runNotifMigration() {
  const db = await connectAccounting();
  const now = new Date().toISOString();

  if (db) {
    for (const name of NOTIF_COLLECTIONS) {
      await db.createCollection(name).catch(() => {});
    }
    await db.collection('notif_recipients').createIndex({ user_id: 1, read: 1, created_at: -1 });
    await db.collection('notif_recipients').createIndex({ campaign_id: 1 });
    await db.collection('notif_campaigns').createIndex({ status: 1, scheduled_at: 1 });
    await db.collection('notif_preferences').createIndex({ user_id: 1 }, { unique: true });
    await db.collection('notif_dedupe_log').createIndex({ dedupe_key: 1 }, { unique: true });
  }

  for (const name of NOTIF_COLLECTIONS) {
    const col = await getCollection(name);
    if (typeof col.save === 'function') col.save();
  }

  const festCol = await getCollection('notif_festivals');
  let seededFestivals = 0;
  for (const f of SEED_FESTIVALS) {
    if (!(await festCol.findOne({ id: f.id }))) {
      await festCol.insertOne({ ...f, created_at: now, updated_at: now });
      seededFestivals++;
    }
  }

  const tplCol = await getCollection('notif_templates');
  let seededTemplates = 0;
  for (const t of SEED_TEMPLATES) {
    if (!(await tplCol.findOne({ id: t.id }))) {
      await tplCol.insertOne({ ...t, created_at: now, updated_at: now });
      seededTemplates++;
    }
  }

  return { collections: NOTIF_COLLECTIONS, seededFestivals, seededTemplates };
}

if (require.main === module) {
  runNotifMigration()
    .then(res => { console.log('[Migration 002] Notifications collections ready:', res); process.exit(0); })
    .catch(err => { console.error('[Migration 002] Failed:', err); process.exit(1); });
}

module.exports = { runNotifMigration, NOTIF_COLLECTIONS };
