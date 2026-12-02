'use strict';
/**
 * Backfill script: auto-tags any existing untagged support_conversations in batches.
 */
const { getCollection } = require('../db');

async function backfillSupportInsights(batchSize = 50) {
  const convCol = await getCollection('support_conversations');
  const msgCol = await getCollection('support_messages');
  const insCol = await getCollection('support_conversation_insights');
  const convs = await convCol.find({}).toArray();
  const taggedSet = new Set((await insCol.find({}).toArray()).map(i => i.conversation_id));

  let processed = 0;
  for (let i = 0; i < convs.length; i += batchSize) {
    const batch = convs.slice(i, i + batchSize);
    for (const c of batch) {
      if (taggedSet.has(c.id)) continue;
      const msgs = await msgCol.find({ conversation_id: c.id }).sort({ created_at: 1 }).toArray();
      const text = msgs.map(m => m.content || '').join(' ').toLowerCase();
      let category = 'Other';
      if (/login|password|otp/.test(text)) category = 'Login/Access';
      else if (/pdf|print|letterhead/.test(text)) category = 'PDF/Print';
      else if (/gst|tax|total/.test(text)) category = 'Tax/GST/Totals';
      else if (/quote|quotation/.test(text)) category = 'Quotation';
      await insCol.insertOne({
        id: 'ins_bf_' + c.id,
        conversation_id: c.id,
        company_id: c.company_id,
        category,
        sub_issue: ((msgs.find(m => m.role === 'user') || {}).content || '').slice(0, 80),
        summary: `Backfilled insight for ${category} inquiry.`,
        sentiment: c.outcome === 'resolved_by_ai' ? 'happy' : 'neutral',
        outcome: c.outcome || 'ongoing',
        software_area: category,
        created_at: new Date().toISOString()
      });
      processed++;
    }
  }
  return { processed };
}

if (require.main === module) {
  backfillSupportInsights().then(r => { console.log('[Backfill Insights]', r); process.exit(0); });
}

module.exports = { backfillSupportInsights };
