'use strict';
/**
 * Rollback for Phase 7 Migration: Notifications Center
 * Drops ONLY the new notif_* collections. Never touches any existing collection.
 */
const fs = require('fs');
const path = require('path');
const { connectAccounting } = require('../db');
const { NOTIF_COLLECTIONS } = require('./002_notif_migrations');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');

async function rollbackNotifMigration() {
  const db = await connectAccounting();
  if (db) {
    for (const name of NOTIF_COLLECTIONS) {
      await db.collection(name).drop().catch(() => {});
    }
  }
  for (const name of NOTIF_COLLECTIONS) {
    const f = path.join(DATA_DIR, `${name}.json`);
    if (fs.existsSync(f)) fs.unlinkSync(f);
  }
  return { dropped: NOTIF_COLLECTIONS };
}

if (require.main === module) {
  rollbackNotifMigration()
    .then(res => { console.log('[Rollback 002] Dropped notif_* collections:', res.dropped); process.exit(0); })
    .catch(err => { console.error('[Rollback 002] Failed:', err); process.exit(1); });
}

module.exports = { rollbackNotifMigration };
