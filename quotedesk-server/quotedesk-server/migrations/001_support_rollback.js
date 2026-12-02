'use strict';
/**
 * Rollback for Phase 1 Migration: Support Assistant & Ticket System
 * Drops ONLY the new support_* collections. Never touches any existing collection.
 */
const fs = require('fs');
const path = require('path');
const { connectAccounting } = require('../db');
const { SUPPORT_COLLECTIONS } = require('./001_support_migrations');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');

async function rollbackMigration() {
  const db = await connectAccounting();
  if (db) {
    for (const name of SUPPORT_COLLECTIONS) {
      await db.collection(name).drop().catch(() => {});
    }
  }
  for (const name of SUPPORT_COLLECTIONS) {
    const f = path.join(DATA_DIR, `${name}.json`);
    if (fs.existsSync(f)) fs.unlinkSync(f);
  }
  return { dropped: SUPPORT_COLLECTIONS };
}

if (require.main === module) {
  rollbackMigration()
    .then(res => {
      console.log('[Rollback 001] Dropped support_* collections:', res.dropped);
      process.exit(0);
    })
    .catch(err => {
      console.error('[Rollback 001] Failed:', err);
      process.exit(1);
    });
}

module.exports = { rollbackMigration };
