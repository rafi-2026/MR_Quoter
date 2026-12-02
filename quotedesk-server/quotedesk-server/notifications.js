'use strict';
/**
 * notifications.js — Phase 8+: Notifications Center Backend
 * Purely additive module using notif_* collections only.
 */
const crypto = require('crypto');
const rateLimit = require('express-rate-limit');
const { getCollection } = require('./db');

const UNSUB_SECRET = process.env.SESSION_SECRET || process.env.MASTER_PASSWORD || crypto.createHash('sha256').update(__dirname).digest('hex');

function isNotificationsEnabled() {
  return process.env.NOTIFICATIONS_ENABLED !== 'false';
}

async function patchDoc(col, filter, fields) {
  if (typeof col.updateOne === 'function') {
    return col.updateOne(filter, { $set: fields });
  }
  const cur = await col.findOne(filter);
  if (cur) {
    Object.assign(cur, fields);
    await col.replaceOne(filter, cur);
  }
}

function sanitizeNotifText(str, maxLen = 2000) {
  return String(str == null ? '' : str)
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, '')
    .replace(/on\w+\s*=\s*(['"]).*?\1/gi, '')
    .trim()
    .slice(0, maxLen);
}

function sanitizeSafeUrl(url) {
  const s = String(url || '').trim();
  if (!s) return '';
  if (s.startsWith('#/') || s.startsWith('/')) return s;
  try {
    const u = new URL(s);
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.toString();
  } catch (_) {}
  return '';
}

function signUnsubToken(userId) {
  const sig = crypto.createHmac('sha256', UNSUB_SECRET).update(`unsub:${userId}`).digest('hex');
  return `${encodeURIComponent(userId)}.${sig}`;
}

function verifyUnsubToken(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 2) return null;
  const userId = decodeURIComponent(parts[0]);
  const expected = crypto.createHmac('sha256', UNSUB_SECRET).update(`unsub:${userId}`).digest('hex');
  try {
    const a = Buffer.from(parts[1], 'hex');
    const b = Buffer.from(expected, 'hex');
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) return userId;
  } catch (_) {}
  return null;
}

function registerNotificationRoutes(app, { auth, getDb, getClientIp, getTransporter, broadcastTenantEvent }) {
  const notifGuard = (req, res, next) => {
    if (!isNotificationsEnabled()) {
      return res.status(503).json({ error: 'Notifications center is currently disabled.' });
    }
    next();
  };

  async function deliverInAppNotification({
    userId, companyId, campaignId = null, type = 'update',
    title, message, priority = 'normal',
    actionLabel = '', actionUrl = '', imageUrl = '', offerCode = '', offerValidTo = ''
  }) {
    if (!isNotificationsEnabled()) return null;
    const recCol = await getCollection('notif_recipients');
    const now = new Date().toISOString();
    const doc = {
      id: 'ntf_' + crypto.randomBytes(8).toString('hex'),
      campaign_id: campaignId,
      user_id: userId,
      company_id: companyId || 'master',
      type,
      title: sanitizeNotifText(title, 200),
      message: sanitizeNotifText(message, 2000),
      priority: ['normal', 'important', 'urgent'].includes(priority) ? priority : 'normal',
      action_label: sanitizeNotifText(actionLabel, 50),
      action_url: sanitizeSafeUrl(actionUrl),
      image_url: sanitizeSafeUrl(imageUrl),
      offer_code: sanitizeNotifText(offerCode, 40),
      offer_valid_to: sanitizeNotifText(offerValidTo, 40),
      in_app_status: 'delivered',
      read: false,
      read_at: null,
      clicked_at: null,
      email_status: 'skipped',
      created_at: now
    };
    await recCol.insertOne(doc);
    if (typeof broadcastTenantEvent === 'function') {
      broadcastTenantEvent(companyId || 'master', {
        type: 'sync',
        resource: 'notifications',
        action: 'insert',
        userId,
        id: doc.id,
        ts: Date.now()
      });
    }
    return doc;
  }

  app.get('/api/notifications/config', auth, (req, res) => {
    res.json({ enabled: isNotificationsEnabled() });
  });

  // List current user's notifications (strictly own user_id)
  app.get('/api/notifications', auth, notifGuard, async (req, res) => {
    const recCol = await getCollection('notif_recipients');
    const allOwn = await recCol.find({ user_id: req.userId }).sort({ created_at: -1 }).toArray();
    const unreadCount = allOwn.filter(n => !n.read).length;

    let filtered = allOwn;
    const filter = String(req.query.filter || 'all');
    if (filter === 'unread') filtered = filtered.filter(n => !n.read);
    else if (filter !== 'all') filtered = filtered.filter(n => n.type === filter);

    const page = Math.max(1, parseInt(req.query.page || '1', 10));
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit || '20', 10)));
    res.json({
      ok: true,
      unreadCount,
      total: filtered.length,
      page,
      notifications: filtered.slice((page - 1) * limit, page * limit)
    });
  });

  // Mark one notification read (only own)
  app.post('/api/notifications/:id/read', auth, notifGuard, async (req, res) => {
    const recCol = await getCollection('notif_recipients');
    const n = await recCol.findOne({ id: req.params.id });
    if (!n) return res.status(404).json({ error: 'Notification not found' });
    if (n.user_id !== req.userId) return res.status(403).json({ error: 'Forbidden' });
    await patchDoc(recCol, { id: n.id }, { read: true, read_at: n.read_at || new Date().toISOString() });
    res.json({ ok: true });
  });

  // Track action click (only own)
  app.post('/api/notifications/:id/click', auth, notifGuard, async (req, res) => {
    const recCol = await getCollection('notif_recipients');
    const n = await recCol.findOne({ id: req.params.id });
    if (!n) return res.status(404).json({ error: 'Notification not found' });
    if (n.user_id !== req.userId) return res.status(403).json({ error: 'Forbidden' });
    const now = new Date().toISOString();
    await patchDoc(recCol, { id: n.id }, { read: true, read_at: n.read_at || now, clicked_at: now });
    res.json({ ok: true });
  });

  // Mark all own notifications read
  app.post('/api/notifications/read-all', auth, notifGuard, async (req, res) => {
    const recCol = await getCollection('notif_recipients');
    const ownUnread = (await recCol.find({ user_id: req.userId }).toArray()).filter(n => !n.read);
    const now = new Date().toISOString();
    for (const n of ownUnread) {
      await patchDoc(recCol, { id: n.id }, { read: true, read_at: now });
    }
    res.json({ ok: true, marked: ownUnread.length });
  });

  // Delete one own notification
  app.delete('/api/notifications/:id', auth, notifGuard, async (req, res) => {
    const recCol = await getCollection('notif_recipients');
    const n = await recCol.findOne({ id: req.params.id });
    if (!n) return res.status(404).json({ error: 'Notification not found' });
    if (n.user_id !== req.userId) return res.status(403).json({ error: 'Forbidden' });
    await recCol.deleteOne({ id: n.id });
    res.json({ ok: true });
  });

  // Per-user notification preferences (Payment, Security, Support are mandatory)
  app.get('/api/notifications/preferences', auth, notifGuard, async (req, res) => {
    const prefCol = await getCollection('notif_preferences');
    const pref = (await prefCol.findOne({ user_id: req.userId })) || {
      user_id: req.userId,
      promo_in_app: true,
      promo_email: true
    };
    res.json({ ok: true, preferences: pref });
  });

  app.put('/api/notifications/preferences', auth, notifGuard, async (req, res) => {
    const b = req.body || {};
    const prefCol = await getCollection('notif_preferences');
    const existing = await prefCol.findOne({ user_id: req.userId });
    const next = {
      user_id: req.userId,
      promo_in_app: b.promo_in_app !== undefined ? Boolean(b.promo_in_app) : (existing ? existing.promo_in_app : true),
      promo_email: b.promo_email !== undefined ? Boolean(b.promo_email) : (existing ? existing.promo_email : true),
      updated_at: new Date().toISOString()
    };
    if (existing) await patchDoc(prefCol, { user_id: req.userId }, next);
    else await prefCol.insertOne(next);
    res.json({ ok: true, preferences: next });
  });

  // Public signed one-click unsubscribe for promotional emails
  app.get('/api/notifications/unsubscribe', async (req, res) => {
    const userId = verifyUnsubToken(req.query.token);
    if (!userId) return res.status(400).send('Invalid unsubscribe link.');
    const prefCol = await getCollection('notif_preferences');
    const existing = await prefCol.findOne({ user_id: userId });
    if (existing) await patchDoc(prefCol, { user_id: userId }, { promo_email: false, updated_at: new Date().toISOString() });
    else await prefCol.insertOne({ user_id: userId, promo_in_app: true, promo_email: false, updated_at: new Date().toISOString() });
    res.type('text/html').send('<h3>You have been unsubscribed from promotional &amp; festival emails.</h3><p>Important payment, security, and support notifications remain active.</p>');
  });

  // ── Phase 9: Master Admin Notifications Manager & Scheduler ──────────────
  const requireMaster = (req, res, next) => {
    if (req.userId !== 'master') {
      return res.status(403).json({ error: 'Master Admin privileges required.' });
    }
    next();
  };

  const sendLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    skip: () => process.env.NODE_ENV === 'test',
    keyGenerator: (req) => req.userId || (getClientIp ? getClientIp(req) : req.ip),
    message: { error: 'Notification send rate limit reached. Please wait a minute.' },
    validate: { trustProxy: false, xForwardedForHeader: false }
  });

  function resolveAudienceUsers(audience = {}) {
    const data = getDb() || {};
    const users = (data.users || []).filter(u => u && u.active !== false);
    const companies = new Map((data.companies || []).map(c => [c.id, c]));
    const scope = audience.scope || 'all';

    let matched = users;
    if (scope === 'selected' && Array.isArray(audience.userIds)) {
      const set = new Set(audience.userIds);
      matched = users.filter(u => set.has(u.id));
    } else if (scope === 'company' && audience.companyId) {
      matched = users.filter(u => u.companyId === audience.companyId);
    } else if (scope === 'state' && audience.state) {
      const st = String(audience.state).toLowerCase();
      matched = users.filter(u => {
        const co = companies.get(u.companyId);
        return co && String(co.state || '').toLowerCase() === st;
      });
    }
    return matched.map(u => ({
      user: u,
      company: companies.get(u.companyId) || {}
    }));
  }

  function interpolateVars(tpl, vars = {}) {
    return String(tpl || '')
      .replace(/\{client_name\}/g, vars.client_name || 'Customer')
      .replace(/\{company\}/g, vars.company || 'Your Company')
      .replace(/\{offer_code\}/g, vars.offer_code || '')
      .replace(/\{festival_name\}/g, vars.festival_name || '')
      .replace(/\{plan\}/g, vars.plan || '')
      .replace(/\{expiry_date\}/g, vars.expiry_date || '')
      .replace(/\{amount_due\}/g, vars.amount_due || '')
      .replace(/\{invoice_no\}/g, vars.invoice_no || '');
  }

  async function sendCampaignEmail(toEmail, userId, subject, htmlBody, isPromo) {
    if (!toEmail || process.env.NODE_ENV === 'test') return { ok: true, skipped: true };
    const baseUrl = process.env.BASE_URL || '';
    const unsubHtml = isPromo
      ? `<hr style="margin:18px 0;border:0;border-top:1px solid #eee"><p style="font-size:12px;color:#666">Don't want promotional emails? <a href="${baseUrl}/api/notifications/unsubscribe?token=${signUnsubToken(userId)}">Unsubscribe</a></p>`
      : '';
    const transporter = typeof getTransporter === 'function' ? getTransporter() : null;
    if (transporter) {
      await transporter.sendMail({
        from: `"MR Quoter" <${process.env.SMTP_USER || 'noreply@mrquoter.in'}>`,
        to: toEmail,
        subject,
        html: htmlBody + unsubHtml
      });
      return { ok: true };
    }
    return { ok: false, error: 'No SMTP transporter' };
  }

  async function executeCampaignSend(campaign, actorId = 'master') {
    const campCol = await getCollection('notif_campaigns');
    const prefCol = await getCollection('notif_preferences');
    const auditCol = await getCollection('notif_audit_log');

    const targets = resolveAudienceUsers(campaign.audience || {});
    const isPromo = ['offer', 'festival'].includes(campaign.type);
    const channels = campaign.channels || { in_app: true, email: false };
    let sentCount = 0;
    let emailSent = 0;
    let failedCount = 0;

    // Process in batches of 25
    for (let i = 0; i < targets.length; i += 25) {
      const batch = targets.slice(i, i + 25);
      for (const { user, company } of batch) {
        const pref = (await prefCol.findOne({ user_id: user.id })) || { promo_in_app: true, promo_email: true };
        const vars = {
          client_name: user.name || user.username || 'Valued Client',
          company: company.name || 'Your Company',
          offer_code: campaign.offer_code || '',
          festival_name: campaign.festival_name || ''
        };
        const title = interpolateVars(campaign.title, vars);
        const message = interpolateVars(campaign.message, vars);

        if (!isPromo || pref.promo_in_app !== false) {
          await deliverInAppNotification({
            userId: user.id,
            companyId: user.companyId || 'master',
            campaignId: campaign.id,
            type: campaign.type,
            title,
            message,
            priority: campaign.priority || 'normal',
            actionLabel: campaign.action_label || '',
            actionUrl: campaign.action_url || '',
            imageUrl: campaign.image_url || '',
            offerCode: campaign.offer_code || '',
            offerValidTo: campaign.offer_valid_to || ''
          });
          sentCount++;
        }

        if (channels.email && user.email && (!isPromo || pref.promo_email !== false)) {
          try {
            await sendCampaignEmail(user.email, user.id, title, `<p>${message.replace(/\n/g, '<br>')}</p>`, isPromo);
            emailSent++;
          } catch (_) {
            failedCount++;
          }
        }
      }
    }

    const now = new Date().toISOString();
    await patchDoc(campCol, { id: campaign.id }, {
      status: 'sent',
      sent_at: now,
      stats: { targetCount: targets.length, sentCount, emailSent, failedCount }
    });

    await auditCol.insertOne({
      id: 'ntf_aud_' + crypto.randomBytes(8).toString('hex'),
      actor_user_id: actorId,
      campaign_id: campaign.id,
      action: 'send_campaign',
      target_count: targets.length,
      sent_count: sentCount,
      created_at: now
    });

    return { targetCount: targets.length, sentCount, emailSent, failedCount };
  }

  // Scheduled campaign runner (idempotent, timezone-aware via ISO timestamps)
  async function runScheduledCampaigns() {
    if (!isNotificationsEnabled()) return;
    const campCol = await getCollection('notif_campaigns');
    const scheduled = await campCol.find({ status: 'scheduled' }).toArray();
    const nowMs = Date.now();
    for (const c of scheduled) {
      const schedMs = new Date(c.scheduled_at || 0).getTime();
      if (schedMs && schedMs <= nowMs) {
        await patchDoc(campCol, { id: c.id }, { status: 'sending' });
        try {
          await executeCampaignSend(c, 'scheduler');
        } catch (err) {
          await patchDoc(campCol, { id: c.id }, { status: 'failed', error: String(err.message || 'Send failed') });
        }
      }
    }
  }
  const schedTimer = setInterval(() => { runScheduledCampaigns().catch(() => {}); }, 30 * 1000);
  if (schedTimer.unref) schedTimer.unref();

  app.get('/api/notifications/admin/templates', auth, notifGuard, requireMaster, async (req, res) => {
    const tplCol = await getCollection('notif_templates');
    res.json({ ok: true, templates: await tplCol.find({}).toArray() });
  });

  app.post('/api/notifications/admin/templates', auth, notifGuard, requireMaster, async (req, res) => {
    const b = req.body || {};
    if (!b.name || !b.title || !b.message) return res.status(400).json({ error: 'Name, title, and message required' });
    const tplCol = await getCollection('notif_templates');
    const tpl = {
      id: 'tpl_' + crypto.randomBytes(6).toString('hex'),
      name: sanitizeNotifText(b.name, 80),
      type: String(b.type || 'custom'),
      title: sanitizeNotifText(b.title, 200),
      message: sanitizeNotifText(b.message, 2000),
      priority: b.priority || 'normal',
      created_at: new Date().toISOString()
    };
    await tplCol.insertOne(tpl);
    res.json({ ok: true, template: tpl });
  });

  app.get('/api/notifications/admin/campaigns', auth, notifGuard, requireMaster, async (req, res) => {
    const campCol = await getCollection('notif_campaigns');
    const list = await campCol.find({}).sort({ created_at: -1 }).toArray();
    res.json({ ok: true, campaigns: list });
  });

  app.post('/api/notifications/admin/campaigns/test', auth, notifGuard, requireMaster, sendLimiter, async (req, res) => {
    const b = req.body || {};
    const doc = await deliverInAppNotification({
      userId: 'master',
      companyId: 'master',
      type: b.type || 'update',
      title: '[TEST] ' + (b.title || 'Test Notification'),
      message: b.message || 'Test message preview',
      priority: b.priority || 'normal',
      actionLabel: b.action_label || '',
      actionUrl: b.action_url || '',
      imageUrl: b.image_url || '',
      offerCode: b.offer_code || ''
    });
    res.json({ ok: true, notification: doc });
  });

  app.post('/api/notifications/admin/campaigns', auth, notifGuard, requireMaster, sendLimiter, async (req, res) => {
    const b = req.body || {};
    const title = sanitizeNotifText(b.title, 200);
    const message = sanitizeNotifText(b.message, 2000);
    if (!title || !message) return res.status(400).json({ error: 'Title and message are required.' });

    const mode = ['draft', 'schedule', 'send_now'].includes(b.mode) ? b.mode : 'draft';
    const targets = resolveAudienceUsers(b.audience || {});
    if (mode === 'send_now' && targets.length > 1 && !b.confirmed) {
      return res.json({ ok: true, requiresConfirmation: true, recipientCount: targets.length });
    }

    const campCol = await getCollection('notif_campaigns');
    const now = new Date().toISOString();
    const camp = {
      id: 'cmp_' + crypto.randomBytes(8).toString('hex'),
      title,
      message,
      type: ['update', 'payment', 'offer', 'festival', 'support', 'custom'].includes(b.type) ? b.type : 'custom',
      priority: ['normal', 'important', 'urgent'].includes(b.priority) ? b.priority : 'normal',
      image_url: sanitizeSafeUrl(b.image_url),
      action_label: sanitizeNotifText(b.action_label, 50),
      action_url: sanitizeSafeUrl(b.action_url),
      offer_code: sanitizeNotifText(b.offer_code, 40),
      offer_valid_to: sanitizeNotifText(b.offer_valid_to, 40),
      audience: b.audience || { scope: 'all' },
      channels: {
        in_app: true,
        email: Boolean(b.channels && b.channels.email),
        whatsapp_sms: false // Disabled placeholder until provider keys & consent are configured
      },
      scheduled_at: mode === 'schedule' ? String(b.scheduled_at || '') : null,
      status: mode === 'schedule' ? 'scheduled' : (mode === 'send_now' ? 'sending' : 'draft'),
      created_at: now
    };
    await campCol.insertOne(camp);

    if (mode === 'send_now') {
      const result = await executeCampaignSend(camp, req.userId);
      return res.json({ ok: true, campaign: { ...camp, status: 'sent' }, result });
    }
    res.json({ ok: true, campaign: camp, recipientCount: targets.length });
  });

  app.patch('/api/notifications/admin/campaigns/:id', auth, notifGuard, requireMaster, async (req, res) => {
    const campCol = await getCollection('notif_campaigns');
    const c = await campCol.findOne({ id: req.params.id });
    if (!c) return res.status(404).json({ error: 'Campaign not found' });
    if (c.status !== 'scheduled' && c.status !== 'draft') {
      return res.status(400).json({ error: 'Only draft or scheduled campaigns can be edited/cancelled.' });
    }
    const b = req.body || {};
    const updates = {};
    if (b.status === 'cancelled') updates.status = 'cancelled';
    if (b.title !== undefined) updates.title = sanitizeNotifText(b.title, 200);
    if (b.message !== undefined) updates.message = sanitizeNotifText(b.message, 2000);
    if (b.scheduled_at !== undefined) updates.scheduled_at = String(b.scheduled_at);
    await patchDoc(campCol, { id: c.id }, updates);
    res.json({ ok: true, campaign: { ...c, ...updates } });
  });

  app.post('/api/notifications/admin/campaigns/:id/resend', auth, notifGuard, requireMaster, sendLimiter, async (req, res) => {
    const campCol = await getCollection('notif_campaigns');
    const c = await campCol.findOne({ id: req.params.id });
    if (!c) return res.status(404).json({ error: 'Campaign not found' });
    const result = await executeCampaignSend(c, req.userId);
    res.json({ ok: true, result });
  });

  // ── Phase 11: Festival Calendar & Auto-Send ──
  function getIstParts(dateInput) {
    const d = dateInput ? new Date(dateInput) : new Date();
    const ist = new Date(d.getTime() + 5.5 * 3600 * 1000);
    const year = ist.getUTCFullYear();
    const month = String(ist.getUTCMonth() + 1).padStart(2, '0');
    const day = String(ist.getUTCDate()).padStart(2, '0');
    return {
      year,
      dateStr: `${year}-${month}-${day}`,
      hour: ist.getUTCHours()
    };
  }

  function shiftDateStr(dateStr, deltaDays) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ''));
    if (!m) return '';
    const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    dt.setUTCDate(dt.getUTCDate() + Number(deltaDays || 0));
    const y = dt.getUTCFullYear();
    const mo = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const da = String(dt.getUTCDate()).padStart(2, '0');
    return `${y}-${mo}-${da}`;
  }

  async function runFestivalAutoSend(nowOverride) {
    if (!isNotificationsEnabled()) return { checked: 0, sent: [] };
    const festCol = await getCollection('notif_festivals');
    const dedupeCol = await getCollection('notif_dedupe_log');
    const campCol = await getCollection('notif_campaigns');
    const ist = getIstParts(nowOverride);
    const allFests = await festCol.find({}).toArray();
    const sent = [];

    for (const f of allFests) {
      if (!f.auto_send || !f.date) continue;
      const festYear = f.year ? Number(f.year) : Number(String(f.date).slice(0, 4));
      if (festYear !== ist.year) continue;
      const targetDate = shiftDateStr(f.date, -(Number(f.days_before || 0)));
      const sendHour = f.send_hour_ist != null ? Number(f.send_hour_ist) : 9;
      if (targetDate !== ist.dateStr || ist.hour < sendHour) continue;

      const dedupeKey = `fest:${f.id}:${ist.year}`;
      if (await dedupeCol.findOne({ dedupe_key: dedupeKey })) continue;

      const nowIso = new Date().toISOString();
      try {
        await dedupeCol.insertOne({
          id: 'dd_' + crypto.randomBytes(6).toString('hex'),
          dedupe_key: dedupeKey,
          festival_id: f.id,
          year: ist.year,
          created_at: nowIso
        });
      } catch (_) {
        continue; // Already claimed by concurrent worker
      }

      const title = f.offer_code
        ? `Happy ${f.name}! Use code ${f.offer_code}`
        : `Happy ${f.name}!`;
      const camp = {
        id: 'cmp_' + crypto.randomBytes(8).toString('hex'),
        title: sanitizeNotifText(title, 200),
        message: sanitizeNotifText(f.message || `Warm wishes for ${f.name} from {company}!`, 2000),
        type: 'festival',
        festival_name: f.name,
        priority: 'normal',
        image_url: sanitizeSafeUrl(f.image_url),
        action_label: f.offer_code ? 'Apply Offer' : '',
        action_url: '',
        offer_code: sanitizeNotifText(f.offer_code || '', 40),
        offer_valid_to: sanitizeNotifText(f.offer_valid_to || '', 40),
        audience: f.audience || { scope: 'all' },
        channels: { in_app: true, email: Boolean(f.channels && f.channels.email), whatsapp_sms: false },
        scheduled_at: null,
        status: 'sending',
        created_at: nowIso
      };
      await campCol.insertOne(camp);
      const resSend = await executeCampaignSend(camp, 'festival_scheduler');
      sent.push({ festivalId: f.id, campaignId: camp.id, ...resSend });
    }
    return { checked: allFests.length, sent };
  }

  const festTimer = setInterval(() => { runFestivalAutoSend().catch(() => {}); }, 60 * 1000);
  if (festTimer.unref) festTimer.unref();

  app.get('/api/notifications/admin/festivals', auth, notifGuard, requireMaster, async (req, res) => {
    const festCol = await getCollection('notif_festivals');
    const list = await festCol.find({}).toArray();
    list.sort((a, b) => {
      if (!a.date && !b.date) return String(a.name).localeCompare(String(b.name));
      if (!a.date) return 1;
      if (!b.date) return -1;
      return String(a.date).localeCompare(String(b.date));
    });
    res.json({ ok: true, festivals: list });
  });

  app.post('/api/notifications/admin/festivals', auth, notifGuard, requireMaster, async (req, res) => {
    const b = req.body || {};
    const name = sanitizeNotifText(b.name, 80);
    if (!name) return res.status(400).json({ error: 'Festival name is required.' });
    const festCol = await getCollection('notif_festivals');
    const now = new Date().toISOString();
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(b.date || '')) ? String(b.date) : '';
    const year = b.year != null ? Number(b.year) : (date ? Number(date.slice(0, 4)) : null);
    const fest = {
      id: 'fest_' + crypto.randomBytes(6).toString('hex'),
      name,
      year,
      date,
      message: sanitizeNotifText(b.message || `Warm wishes for ${name} from {company}!`, 2000),
      offer_text: sanitizeNotifText(b.offer_text || '', 200),
      offer_code: sanitizeNotifText(b.offer_code || '', 40),
      offer_valid_from: sanitizeNotifText(b.offer_valid_from || '', 40),
      offer_valid_to: sanitizeNotifText(b.offer_valid_to || '', 40),
      image_url: sanitizeSafeUrl(b.image_url),
      audience: b.audience || { scope: 'all' },
      channels: { in_app: true, email: Boolean(b.channels && b.channels.email) },
      auto_send: Boolean(b.auto_send),
      send_hour_ist: b.send_hour_ist != null ? Number(b.send_hour_ist) : 9,
      days_before: b.days_before != null ? Number(b.days_before) : 0,
      is_custom: true,
      created_at: now,
      updated_at: now
    };
    await festCol.insertOne(fest);
    res.json({ ok: true, festival: fest });
  });

  app.put('/api/notifications/admin/festivals/:id', auth, notifGuard, requireMaster, async (req, res) => {
    const festCol = await getCollection('notif_festivals');
    const f = await festCol.findOne({ id: req.params.id });
    if (!f) return res.status(404).json({ error: 'Festival not found' });
    const b = req.body || {};
    const updates = { updated_at: new Date().toISOString() };
    if (b.name !== undefined) updates.name = sanitizeNotifText(b.name, 80);
    if (b.date !== undefined) {
      updates.date = /^\d{4}-\d{2}-\d{2}$/.test(String(b.date || '')) ? String(b.date) : '';
    }
    if (b.year !== undefined) updates.year = b.year === null ? null : Number(b.year);
    if (b.message !== undefined) updates.message = sanitizeNotifText(b.message, 2000);
    if (b.offer_text !== undefined) updates.offer_text = sanitizeNotifText(b.offer_text, 200);
    if (b.offer_code !== undefined) updates.offer_code = sanitizeNotifText(b.offer_code, 40);
    if (b.offer_valid_from !== undefined) updates.offer_valid_from = sanitizeNotifText(b.offer_valid_from, 40);
    if (b.offer_valid_to !== undefined) updates.offer_valid_to = sanitizeNotifText(b.offer_valid_to, 40);
    if (b.image_url !== undefined) updates.image_url = sanitizeSafeUrl(b.image_url);
    if (b.audience !== undefined) updates.audience = b.audience;
    if (b.channels !== undefined) updates.channels = { in_app: true, email: Boolean(b.channels && b.channels.email) };
    if (b.auto_send !== undefined) updates.auto_send = Boolean(b.auto_send);
    if (b.send_hour_ist !== undefined) updates.send_hour_ist = Number(b.send_hour_ist);
    if (b.days_before !== undefined) updates.days_before = Number(b.days_before);
    await patchDoc(festCol, { id: f.id }, updates);
    res.json({ ok: true, festival: { ...f, ...updates } });
  });

  app.post('/api/notifications/admin/festivals/run-due', auth, notifGuard, requireMaster, async (req, res) => {
    const nowIso = req.body && req.body.now_iso ? String(req.body.now_iso) : undefined;
    const out = await runFestivalAutoSend(nowIso);
    res.json({ ok: true, ...out });
  });

  // ── Phase 12: Notification Analytics ──
  app.get('/api/notifications/admin/analytics', auth, notifGuard, requireMaster, async (req, res) => {
    const recCol = await getCollection('notif_recipients');
    const campCol = await getCollection('notif_campaigns');
    const recs = await recCol.find({}).toArray();
    const camps = await campCol.find({}).toArray();

    const delivered = recs.length;
    let read = 0;
    let clicked = 0;
    let dismissed = 0;
    const typeMap = new Map();
    const weekMap = new Map();

    for (const r of recs) {
      if (r.read) read++;
      if (r.clicked_at) clicked++;
      if (r.dismissed) dismissed++;
      const t = r.type || 'custom';
      if (!typeMap.has(t)) typeMap.set(t, { type: t, total: 0, read: 0, clicked: 0 });
      const tm = typeMap.get(t);
      tm.total++;
      if (r.read) tm.read++;
      if (r.clicked_at) tm.clicked++;

      const dt = new Date(r.created_at || Date.now());
      const day = dt.getUTCDay();
      const diff = (day === 0 ? -6 : 1 - day);
      const mon = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate() + diff));
      const weekKey = mon.toISOString().slice(0, 10);
      if (!weekMap.has(weekKey)) weekMap.set(weekKey, { week: weekKey, sent: 0, read: 0 });
      const wm = weekMap.get(weekKey);
      wm.sent++;
      if (r.read) wm.read++;
    }

    const failed = camps.reduce((sum, c) => sum + ((c.stats && Number(c.stats.failedCount)) || 0), 0);
    const byType = Array.from(typeMap.values()).map(x => ({
      ...x,
      readRate: x.total ? Math.round((x.read / x.total) * 100) : 0,
      clickRate: x.total ? Math.round((x.clicked / x.total) * 100) : 0
    }));
    const weekly = Array.from(weekMap.values()).sort((a, b) => a.week.localeCompare(b.week));

    res.json({
      ok: true,
      summary: {
        delivered,
        read,
        clicked,
        dismissed,
        failed,
        readRate: delivered ? Math.round((read / delivered) * 100) : 0,
        clickRate: delivered ? Math.round((clicked / delivered) * 100) : 0
      },
      byType,
      weekly
    });
  });

  return { deliverInAppNotification, signUnsubToken, executeCampaignSend, runScheduledCampaigns, runFestivalAutoSend };
}

module.exports = {
  registerNotificationRoutes,
  sanitizeNotifText,
  sanitizeSafeUrl,
  signUnsubToken
};
