'use strict';
/**
 * notifications-admin.js — Phase 9+: Master Admin Notifications Manager UI
 * Purely additive UI using existing CSS purple theme tokens only.
 */
(function () {
  if (typeof window === 'undefined' || window.__qdNotifAdminLoaded) return;
  window.__qdNotifAdminLoaded = true;

  let activeTab = 'compose';

  function esc(s) {
    if (s == null) return '';
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  async function viewNotificationsAdmin() {
    const main = document.getElementById('main');
    if (!main) return;
    main.innerHTML = `
      <div class="ph">
        <div>
          <h1>📢 Notifications Manager</h1>
          <div class="mute sm">Create campaigns, schedule announcements (Asia/Kolkata), manage festivals, and track delivery analytics.</div>
        </div>
      </div>

      <div class="chips" style="margin:10px 0 16px;gap:8px;flex-wrap:wrap">
        <button class="chip ${activeTab === 'compose' ? 'on' : ''}" data-na-tab="compose">✍️ Compose &amp; Send</button>
        <button class="chip ${activeTab === 'campaigns' ? 'on' : ''}" data-na-tab="campaigns">📋 History &amp; Scheduled</button>
        <button class="chip ${activeTab === 'festivals' ? 'on' : ''}" data-na-tab="festivals">🎉 Festival Calendar</button>
        <button class="chip ${activeTab === 'templates' ? 'on' : ''}" data-na-tab="templates">📄 Templates</button>
        <button class="chip ${activeTab === 'analytics' ? 'on' : ''}" data-na-tab="analytics">📊 Analytics</button>
      </div>

      <div id="naBody"><div class="card mute" style="padding:20px">Loading...</div></div>
    `;

    main.querySelectorAll('[data-na-tab]').forEach(btn => {
      btn.onclick = () => {
        activeTab = btn.getAttribute('data-na-tab');
        viewNotificationsAdmin();
      };
    });

    if (activeTab === 'compose') await renderComposeTab();
    else if (activeTab === 'campaigns') await renderCampaignsTab();
    else if (activeTab === 'festivals') await renderFestivalsTab();
    else if (activeTab === 'templates') await renderTemplatesTab();
    else await renderAnalyticsTab();
  }

  async function renderComposeTab() {
    const host = document.getElementById('naBody');
    if (!host) return;
    const companies = (window.db && window.db.companies) || [];
    host.innerHTML = `
      <div class="two">
        <div class="card">
          <h3>Create Notification</h3>
          <div class="grid" style="gap:10px;margin-top:8px">
            <div class="grid g2" style="gap:8px">
              <label class="f"><span>Type</span>
                <select id="na_type">
                  <option value="update">Product Update</option>
                  <option value="offer">Offer / Promotion</option>
                  <option value="festival">Festival Greeting</option>
                  <option value="custom">Custom Message</option>
                </select>
              </label>
              <label class="f"><span>Priority</span>
                <select id="na_priority">
                  <option value="normal">Normal</option>
                  <option value="important">Important</option>
                  <option value="urgent">Urgent</option>
                </select>
              </label>
            </div>
            <label class="f"><span>Title *</span><input id="na_title" placeholder="e.g. New Letterhead &amp; Live Sync Update"></label>
            <label class="f"><span>Message * (Variables: {client_name}, {company}, {offer_code}, {festival_name})</span><textarea id="na_msg" rows="4" placeholder="Hi {client_name}, ..."></textarea></label>
            <div class="grid g2" style="gap:8px">
              <label class="f"><span>Optional Button Label</span><input id="na_actLabel" placeholder="e.g. View Offer"></label>
              <label class="f"><span>Optional Button Link</span><input id="na_actUrl" placeholder="e.g. #/quotes or https://..."></label>
              <label class="f"><span>Optional Offer Code</span><input id="na_offerCode" placeholder="e.g. DIWALI20"></label>
              <label class="f"><span>Optional Image URL</span><input id="na_imgUrl" placeholder="https://..."></label>
            </div>
            <div class="grid g2" style="gap:8px">
              <label class="f"><span>Audience</span>
                <select id="na_scope">
                  <option value="all">All Active Clients</option>
                  <option value="company">Specific Company</option>
                </select>
              </label>
              <label class="f" id="na_coWrap" style="display:none"><span>Company</span>
                <select id="na_companyId">${companies.map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('')}</select>
              </label>
            </div>
            <div style="display:flex;gap:14px;flex-wrap:wrap;font-size:0.84rem">
              <label><input type="checkbox" checked disabled> In-App (Always)</label>
              <label><input type="checkbox" id="na_chEmail"> Email</label>
              <label class="mute" title="Provider keys &amp; DLT consent required"><input type="checkbox" disabled> WhatsApp / SMS (Disabled — no keys)</label>
            </div>
            <label class="f"><span>Schedule Date/Time (IST) — leave blank to send now</span><input type="datetime-local" id="na_sched"></label>
            <div class="acts" style="gap:8px;flex-wrap:wrap">
              <button type="button" class="btn sm" id="na_testBtn">🧪 Send Test to Myself</button>
              <button type="button" class="btn sm" id="na_draftBtn">💾 Save Draft</button>
              <button type="button" class="btn sm pri" id="na_sendBtn">🚀 Send / Schedule</button>
            </div>
          </div>
        </div>
        <div class="card">
          <h3>Client Preview</h3>
          <div id="na_preview" style="padding:14px;border-radius:14px;background:var(--purple-100);border:1px solid var(--purple-300);margin-top:8px"></div>
        </div>
      </div>
    `;

    const scopeEl = document.getElementById('na_scope');
    scopeEl.onchange = () => {
      document.getElementById('na_coWrap').style.display = scopeEl.value === 'company' ? '' : 'none';
    };

    function updatePreview() {
      const t = document.getElementById('na_title').value || 'Notification Title';
      const m = document.getElementById('na_msg').value || 'Your message preview will appear here...';
      const code = document.getElementById('na_offerCode').value;
      const act = document.getElementById('na_actLabel').value;
      document.getElementById('na_preview').innerHTML = `
        <b style="font-size:0.95rem">🔔 ${esc(t)}</b>
        <div class="sm" style="margin-top:6px;white-space:pre-wrap">${esc(m)}</div>
        ${code ? `<div class="sm" style="margin-top:6px">Code: <b>${esc(code)}</b></div>` : ''}
        ${act ? `<div style="margin-top:8px"><span class="btn sm pri">${esc(act)}</span></div>` : ''}
      `;
    }
    ['na_title', 'na_msg', 'na_offerCode', 'na_actLabel'].forEach(id => {
      document.getElementById(id).addEventListener('input', updatePreview);
    });
    updatePreview();

    function buildPayload(mode, confirmed = false) {
      return {
        mode,
        confirmed,
        type: document.getElementById('na_type').value,
        priority: document.getElementById('na_priority').value,
        title: document.getElementById('na_title').value.trim(),
        message: document.getElementById('na_msg').value.trim(),
        action_label: document.getElementById('na_actLabel').value.trim(),
        action_url: document.getElementById('na_actUrl').value.trim(),
        offer_code: document.getElementById('na_offerCode').value.trim(),
        image_url: document.getElementById('na_imgUrl').value.trim(),
        audience: {
          scope: document.getElementById('na_scope').value,
          companyId: document.getElementById('na_companyId')?.value || ''
        },
        channels: { in_app: true, email: document.getElementById('na_chEmail').checked },
        scheduled_at: document.getElementById('na_sched').value ? new Date(document.getElementById('na_sched').value + ':00+05:30').toISOString() : null
      };
    }

    document.getElementById('na_testBtn').onclick = async () => {
      const r = await fetch('/api/notifications/admin/campaigns/test', {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildPayload('test'))
      });
      if (r.ok && typeof window.toast === 'function') window.toast('✅ Test notification sent to your bell!');
      if (window.NotificationsUI) window.NotificationsUI.refresh();
    };

    document.getElementById('na_draftBtn').onclick = async () => {
      const r = await fetch('/api/notifications/admin/campaigns', {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildPayload('draft'))
      });
      if (r.ok && typeof window.toast === 'function') window.toast('✅ Draft saved.');
    };

    document.getElementById('na_sendBtn').onclick = async () => {
      const schedVal = document.getElementById('na_sched').value;
      const mode = schedVal ? 'schedule' : 'send_now';
      const r = await fetch('/api/notifications/admin/campaigns', {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildPayload(mode, false))
      });
      const d = await r.json();
      if (!r.ok) { if (typeof window.toast === 'function') window.toast(d.error || 'Failed', 'bad'); return; }
      if (d.requiresConfirmation) {
        if (!window.confirm(`This will go to ${d.recipientCount} clients. Send?`)) return;
        const r2 = await fetch('/api/notifications/admin/campaigns', {
          method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(buildPayload(mode, true))
        });
        if (r2.ok && typeof window.toast === 'function') window.toast(`✅ Sent to ${d.recipientCount} clients!`);
      } else if (typeof window.toast === 'function') {
        window.toast(mode === 'schedule' ? '✅ Scheduled!' : '✅ Notification sent!');
      }
      activeTab = 'campaigns';
      viewNotificationsAdmin();
    };
  }

  async function renderCampaignsTab() {
    const host = document.getElementById('naBody');
    if (!host) return;
    const r = await fetch('/api/notifications/admin/campaigns', { credentials: 'include' });
    if (!r.ok) { host.innerHTML = `<div class="note bad">Master Admin privileges required.</div>`; return; }
    const d = await r.json();
    const list = d.campaigns || [];
    if (!list.length) { host.innerHTML = `<div class="card mute" style="padding:20px">No campaigns yet.</div>`; return; }
    host.innerHTML = `<div class="card"><div class="scx"><table class="tbl"><thead><tr><th>Title</th><th>Type</th><th>Status</th><th>Scheduled / Sent</th><th>Stats</th><th></th></tr></thead><tbody>${list.map(c => `
      <tr>
        <td><b>${esc(c.title)}</b></td>
        <td>${esc(c.type)}</td>
        <td><span class="bd">${esc(c.status)}</span></td>
        <td class="nowrap">${esc((c.sent_at || c.scheduled_at || c.created_at || '').slice(0, 16).replace('T', ' '))}</td>
        <td class="sm">${c.stats ? `${c.stats.sentCount}/${c.stats.targetCount} sent` : '-'}</td>
        <td class="acts">
          ${c.status === 'scheduled' ? `<button class="btn sm bad" data-na-cancel="${esc(c.id)}">Cancel</button>` : ''}
          <button class="btn sm" data-na-resend="${esc(c.id)}">Resend</button>
        </td>
      </tr>`).join('')}</tbody></table></div></div>`;

    host.querySelectorAll('[data-na-cancel]').forEach(b => {
      b.onclick = async () => {
        await fetch(`/api/notifications/admin/campaigns/${encodeURIComponent(b.getAttribute('data-na-cancel'))}`, {
          method: 'PATCH', credentials: 'include', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'cancelled' })
        });
        renderCampaignsTab();
      };
    });
    host.querySelectorAll('[data-na-resend]').forEach(b => {
      b.onclick = async () => {
        await fetch(`/api/notifications/admin/campaigns/${encodeURIComponent(b.getAttribute('data-na-resend'))}/resend`, {
          method: 'POST', credentials: 'include'
        });
        if (typeof window.toast === 'function') window.toast('✅ Resent campaign!');
        renderCampaignsTab();
      };
    });
  }

  async function renderFestivalsTab() {
    const host = document.getElementById('naBody');
    if (!host) return;
    const r = await fetch('/api/notifications/admin/festivals', { credentials: 'include' });
    if (!r.ok) {
      host.innerHTML = `<div class="card mute" style="padding:20px">Festival Calendar API will be enabled in Phase 11.</div>`;
      return;
    }
    const d = await r.json();
    const curYear = new Date().getFullYear();
    const list = d.festivals || [];
    host.innerHTML = `
      <div style="display:flex;justify-content:flex-end;margin-bottom:10px">
        <button class="btn sm pri" id="naAddFestBtn">+ Add Custom Occasion</button>
      </div>
      <div class="card"><div class="scx"><table class="tbl"><thead><tr><th>Festival / Occasion</th><th>Date (${curYear})</th><th>Offer Code</th><th>Auto-Send (9 AM IST)</th><th></th></tr></thead><tbody>${list.map(f => {
        const missing = !f.date || Number(f.year) !== curYear;
        return `<tr>
          <td><b>${esc(f.name)}</b> ${missing ? `<span class="bd" style="background:var(--warn-l);color:var(--warn);font-size:0.7rem">Date not set for ${curYear}</span>` : ''}</td>
          <td><input type="date" data-fest-date="${esc(f.id)}" value="${esc(f.date || '')}" style="padding:4px 8px"></td>
          <td><input type="text" data-fest-code="${esc(f.id)}" value="${esc(f.offer_code || '')}" placeholder="Code" style="width:110px;padding:4px 8px"></td>
          <td><input type="checkbox" data-fest-auto="${esc(f.id)}" ${f.auto_send ? 'checked' : ''}></td>
          <td><button class="btn sm pri" data-fest-save="${esc(f.id)}">Save</button></td>
        </tr>`;
      }).join('')}</tbody></table></div></div>
    `;

    host.querySelectorAll('[data-fest-save]').forEach(b => {
      b.onclick = async () => {
        const id = b.getAttribute('data-fest-save');
        const dateVal = host.querySelector(`[data-fest-date="${id}"]`).value;
        const codeVal = host.querySelector(`[data-fest-code="${id}"]`).value;
        const autoVal = host.querySelector(`[data-fest-auto="${id}"]`).checked;
        await fetch(`/api/notifications/admin/festivals/${encodeURIComponent(id)}`, {
          method: 'PUT', credentials: 'include', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ year: dateVal ? curYear : null, date: dateVal, offer_code: codeVal, auto_send: autoVal })
        });
        if (typeof window.toast === 'function') window.toast('✅ Festival saved!');
        renderFestivalsTab();
      };
    });

    document.getElementById('naAddFestBtn').onclick = async () => {
      const name = window.prompt('Custom occasion name (e.g. Anniversary Sale):');
      if (!name) return;
      await fetch('/api/notifications/admin/festivals', {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name })
      });
      renderFestivalsTab();
    };
  }

  async function renderTemplatesTab() {
    const host = document.getElementById('naBody');
    if (!host) return;
    const r = await fetch('/api/notifications/admin/templates', { credentials: 'include' });
    const d = r.ok ? await r.json() : { templates: [] };
    host.innerHTML = `<div class="grid g2" style="gap:12px">${(d.templates || []).map(t => `
      <div class="card">
        <b>${esc(t.name)}</b> <span class="bd">${esc(t.type)}</span>
        <div class="sm" style="margin-top:6px"><b>${esc(t.title)}</b></div>
        <div class="mute sm" style="margin-top:4px">${esc(t.message)}</div>
      </div>`).join('')}</div>`;
  }

  async function renderAnalyticsTab() {
    const host = document.getElementById('naBody');
    if (!host) return;
    const r = await fetch('/api/notifications/admin/analytics', { credentials: 'include' });
    if (!r.ok) {
      host.innerHTML = `<div class="card mute" style="padding:20px">Notification Analytics will be enabled in Phase 12.</div>`;
      return;
    }
    const d = await r.json();
    const s = d.summary || {};
    host.innerHTML = `
      <div class="grid g3" style="gap:12px;margin-bottom:14px">
        <div class="kpi"><div class="mute sm">Total Delivered (In-App)</div><b>${s.delivered || 0}</b></div>
        <div class="kpi"><div class="mute sm">Read Rate</div><b>${s.readRate || 0}%</b></div>
        <div class="kpi"><div class="mute sm">Click Rate</div><b>${s.clickRate || 0}%</b></div>
      </div>
      <div class="card"><h3>Read Rate by Type</h3>${(d.byType || []).map(x => `<div style="display:flex;justify-content:space-between;padding:4px 0;border-bottom:1px solid var(--purple-200)"><span>${esc(x.type)}</span><span>${x.read}/${x.total} (${x.readRate}%)</span></div>`).join('') || '<div class="mute sm">No notifications sent yet.</div>'}</div>
    `;
  }

  window.viewNotificationsAdmin = viewNotificationsAdmin;
})();
