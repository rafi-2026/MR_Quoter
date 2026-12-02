'use strict';
/**
 * support-admin.js — Phase 5+: Admin Tickets, Client Conversations & KB Manager
 * Purely additive UI using existing CSS purple theme tokens only.
 */
(function () {
  if (typeof window === 'undefined' || window.__qdSupportAdminLoaded) return;
  window.__qdSupportAdminLoaded = true;

  let activeTab = 'tickets';
  let ticketFilter = { status: 'all', q: '' };
  let chatFilter = { outcome: 'all', category: 'all', q: '', sort: 'newest', hasTicket: 'all', hasError: 'all' };

  function esc(s) {
    if (s == null) return '';
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function outcomeBadge(o) {
    const map = {
      resolved_by_ai: ['Resolved by AI', 'background:var(--ok-l);color:var(--ok)'],
      not_resolved: ['Not resolved', 'background:var(--bad-l);color:var(--bad)'],
      ticket_raised: ['Ticket raised', 'background:var(--warn-l);color:var(--warn)'],
      abandoned: ['Abandoned', 'background:var(--purple-200);color:var(--text-muted)'],
      ongoing: ['Ongoing', 'background:var(--blue-l);color:var(--blue)']
    };
    const [label, st] = map[o] || [o || 'Ongoing', 'background:var(--purple-200);color:var(--text-primary)'];
    return `<span class="bd" style="${st};border-radius:var(--r-pill)">${esc(label)}</span>`;
  }

  async function viewSupportAdmin() {
    const main = document.getElementById('main');
    if (!main) return;

    main.innerHTML = `
      <div class="ph">
        <div>
          <h1>🛟 Support, Client Conversations &amp; Insights</h1>
          <div class="mute sm">Manage client support tickets, inspect AI conversations, and maintain the Knowledge Base.</div>
        </div>
      </div>

      <div class="chips" style="margin:10px 0 16px;gap:8px;flex-wrap:wrap">
        <button class="chip ${activeTab === 'tickets' ? 'on' : ''}" data-sup-tab="tickets">🎫 Tickets</button>
        <button class="chip ${activeTab === 'chats' ? 'on' : ''}" data-sup-tab="chats">💬 Client Chats</button>
        <button class="chip ${activeTab === 'insights' ? 'on' : ''}" data-sup-tab="insights">📊 Insights</button>
        <button class="chip ${activeTab === 'kb' ? 'on' : ''}" data-sup-tab="kb">📚 Knowledge Base</button>
      </div>

      <div id="supAdminBody"><div class="card mute" style="padding:24px;text-align:center">⏳ Loading...</div></div>
    `;

    main.querySelectorAll('[data-sup-tab]').forEach(btn => {
      btn.onclick = () => {
        activeTab = btn.getAttribute('data-sup-tab');
        viewSupportAdmin();
      };
    });

    if (activeTab === 'tickets') await renderTicketsTab();
    else if (activeTab === 'chats') await renderChatsTab();
    else if (activeTab === 'insights') await renderInsightsTab();
    else await renderKbTab();
  }

  async function renderTicketsTab() {
    const host = document.getElementById('supAdminBody');
    if (!host) return;
    host.innerHTML = `
      <div class="tools" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">
        <input type="search" id="supTktSearch" placeholder="Search ticket #, client, company, issue..." value="${esc(ticketFilter.q)}" style="flex:1;min-width:200px">
        <select id="supTktStatus" style="max-width:180px">
          <option value="all" ${ticketFilter.status === 'all' ? 'selected' : ''}>All Statuses</option>
          <option value="open" ${ticketFilter.status === 'open' ? 'selected' : ''}>Open</option>
          <option value="in_progress" ${ticketFilter.status === 'in_progress' ? 'selected' : ''}>In Progress</option>
          <option value="resolved" ${ticketFilter.status === 'resolved' ? 'selected' : ''}>Resolved</option>
          <option value="closed" ${ticketFilter.status === 'closed' ? 'selected' : ''}>Closed</option>
        </select>
      </div>
      <div class="card"><div class="scx" id="supTktTable">Loading tickets...</div></div>
    `;

    async function load() {
      const r = await fetch(`/api/support/admin/tickets?status=${encodeURIComponent(ticketFilter.status)}&q=${encodeURIComponent(ticketFilter.q)}`, { credentials: 'include' });
      const tbl = document.getElementById('supTktTable');
      if (!tbl) return;
      if (!r.ok) { tbl.innerHTML = `<div class="note bad">Admin access required (${r.status}).</div>`; return; }
      const d = await r.json();
      const rows = d.tickets || [];
      if (!rows.length) { tbl.innerHTML = `<div class="mute" style="padding:18px">No tickets found.</div>`; return; }
      tbl.innerHTML = `
        <table class="tbl">
          <thead><tr><th>Ticket #</th><th>Client</th><th>Company</th><th>Issue</th><th>Status</th><th>Email</th><th>Created</th><th></th></tr></thead>
          <tbody>${rows.map(t => `
            <tr>
              <td class="nowrap"><b>${esc(t.ticket_no)}</b></td>
              <td>${esc(t.name)}</td>
              <td>${esc(t.company)}</td>
              <td>${esc((t.issue || '').slice(0, 80))}</td>
              <td><span class="bd">${esc(t.status)}</span></td>
              <td>${t.email_status === 'failed' ? '<span class="bd" style="background:var(--bad-l);color:var(--bad)">Failed</span>' : esc(t.email_status || 'sent')}</td>
              <td class="nowrap">${esc((t.created_at || '').slice(0, 10))}</td>
              <td><button class="btn sm" data-open-tkt="${esc(t.id)}">Open</button></td>
            </tr>`).join('')}</tbody>
        </table>
      `;
      tbl.querySelectorAll('[data-open-tkt]').forEach(b => {
        b.onclick = () => openTicketDetailModal(b.getAttribute('data-open-tkt'));
      });
    }

    document.getElementById('supTktSearch').oninput = (e) => { ticketFilter.q = e.target.value; load(); };
    document.getElementById('supTktStatus').onchange = (e) => { ticketFilter.status = e.target.value; load(); };
    await load();
  }

  async function openTicketDetailModal(ticketId) {
    const r = await fetch(`/api/support/admin/tickets/${encodeURIComponent(ticketId)}`, { credentials: 'include' });
    if (!r.ok) return;
    const d = await r.json();
    const t = d.ticket;
    const atts = d.attachments || [];
    window.modal({
      title: `🎫 Ticket ${esc(t.ticket_no)} — ${esc(t.company)}`,
      okText: 'Save Update',
      body: `
        <div class="grid" style="gap:10px">
          <div style="padding:10px;border-radius:12px;background:var(--purple-100);border:1px solid var(--purple-300);font-size:0.84rem">
            <b>Client:</b> ${esc(t.name)} &bull; <b>Email:</b> ${esc(t.email)} &bull; <b>Mobile:</b> ${esc(t.mobile)}<br>
            <b>Issue:</b> ${esc(t.issue)}
          </div>
          ${atts.length ? `<div class="sm"><b>Attachments:</b> ${atts.map(a => `<a href="${esc(a.url)}" target="_blank" style="margin-right:10px">📎 ${esc(a.original_name)}</a>`).join('')}</div>` : ''}
          ${(t.transcript && t.transcript.length) ? `<div style="max-height:160px;overflow-y:auto;padding:8px;border-radius:12px;background:var(--purple-200);font-size:0.78rem">${t.transcript.map(m => `<div><b>${esc(m.role)}:</b> ${esc(m.content)}</div>`).join('')}</div>` : ''}
          <div class="grid g2" style="gap:8px">
            <label class="f"><span>Status</span>
              <select id="admTktStatus">
                ${['open', 'in_progress', 'resolved', 'closed'].map(st => `<option value="${st}" ${t.status === st ? 'selected' : ''}>${st}</option>`).join('')}
              </select>
            </label>
            <label class="f"><span>Priority</span>
              <select id="admTktPriority">
                ${['low', 'normal', 'high', 'urgent'].map(pr => `<option value="${pr}" ${t.priority === pr ? 'selected' : ''}>${pr}</option>`).join('')}
              </select>
            </label>
          </div>
          <label class="f"><span>Add Note</span><textarea id="admTktNote" rows="3" placeholder="Internal note or reply..."></textarea></label>
          <label style="display:flex;align-items:center;gap:8px;font-size:0.82rem"><input type="checkbox" id="admTktVisible"> Visible to client (creates Support notification)</label>
        </div>
      `,
      onOk: async () => {
        await fetch(`/api/support/admin/tickets/${encodeURIComponent(t.id)}`, {
          method: 'PATCH',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            status: document.getElementById('admTktStatus').value,
            priority: document.getElementById('admTktPriority').value,
            note: document.getElementById('admTktNote').value,
            visibleToClient: document.getElementById('admTktVisible').checked
          })
        });
        if (typeof window.closeModal === 'function') window.closeModal();
        renderTicketsTab();
      }
    });
  }

  async function renderChatsTab() {
    const host = document.getElementById('supAdminBody');
    if (!host) return;
    host.innerHTML = `
      <div class="tools" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">
        <input type="search" id="supChatSearch" placeholder="Search messages or client name..." value="${esc(chatFilter.q)}" style="flex:1;min-width:200px">
        <select id="supChatOutcome" style="max-width:170px">
          <option value="all">All Outcomes</option>
          <option value="resolved_by_ai">Resolved by AI</option>
          <option value="not_resolved">Not resolved</option>
          <option value="ticket_raised">Ticket raised</option>
          <option value="abandoned">Abandoned</option>
          <option value="ongoing">Ongoing</option>
        </select>
        <select id="supChatSort" style="max-width:160px">
          <option value="newest">Sort: Newest</option>
          <option value="longest">Sort: Longest</option>
          <option value="unresolved">Sort: Unresolved first</option>
        </select>
      </div>
      <div class="card"><div class="scx" id="supChatTable">Loading conversations...</div></div>
    `;

    async function load() {
      const qs = new URLSearchParams({
        q: chatFilter.q,
        outcome: chatFilter.outcome,
        sort: chatFilter.sort
      }).toString();
      const r = await fetch(`/api/support/admin/conversations?${qs}`, { credentials: 'include' });
      const tbl = document.getElementById('supChatTable');
      if (!tbl) return;
      if (!r.ok) { tbl.innerHTML = `<div class="note bad">Admin access required.</div>`; return; }
      const d = await r.json();
      const rows = d.conversations || [];
      if (!rows.length) { tbl.innerHTML = `<div class="mute" style="padding:18px">No client conversations yet.</div>`; return; }
      tbl.innerHTML = `
        <table class="tbl">
          <thead><tr><th>Client</th><th>Company</th><th>Email</th><th>Started</th><th>Last Msg</th><th>Msgs</th><th>Category</th><th>Outcome</th><th>Ticket #</th><th></th></tr></thead>
          <tbody>${rows.map(c => `
            <tr>
              <td><b>${esc(c.client_name || '-')}</b></td>
              <td>${esc(c.company_name || c.company_id)}</td>
              <td>${esc(c.client_email || '-')}</td>
              <td class="nowrap">${esc((c.created_at || '').slice(0, 10))}</td>
              <td class="nowrap">${esc((c.last_message_at || '').slice(11, 19))}</td>
              <td class="r">${c.message_count}</td>
              <td>${esc(c.category || 'Other')}</td>
              <td>${outcomeBadge(c.outcome)}</td>
              <td class="nowrap">${esc(c.ticket_no || '-')}</td>
              <td><button class="btn sm" data-open-conv="${esc(c.id)}">View</button></td>
            </tr>`).join('')}</tbody>
        </table>
      `;
      tbl.querySelectorAll('[data-open-conv]').forEach(b => {
        b.onclick = () => openConversationDetailModal(b.getAttribute('data-open-conv'));
      });
    }

    document.getElementById('supChatSearch').oninput = (e) => { chatFilter.q = e.target.value; load(); };
    document.getElementById('supChatOutcome').onchange = (e) => { chatFilter.outcome = e.target.value; load(); };
    document.getElementById('supChatSort').onchange = (e) => { chatFilter.sort = e.target.value; load(); };
    await load();
  }

  async function openConversationDetailModal(convId) {
    const r = await fetch(`/api/support/admin/conversations/${encodeURIComponent(convId)}`, { credentials: 'include' });
    if (!r.ok) return;
    const d = await r.json();
    const c = d.conversation;
    const msgs = d.messages || [];
    const kbArts = d.kbArticles || [];

    window.modal({
      title: `💬 Conversation — ${esc(c.client_name)} (${esc(c.company_name || c.company_id)})`,
      okText: 'Save Review',
      body: `
        <div class="grid" style="gap:10px">
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;font-size:0.8rem">
            ${outcomeBadge(c.outcome)}
            <span><b>Email:</b> ${esc(c.client_email || '-')}</span>
            <span><b>KB Used:</b> ${kbArts.map(k => esc(k.title)).join(', ') || 'None'}</span>
          </div>
          <div style="max-height:240px;overflow-y:auto;padding:10px;border-radius:14px;background:var(--purple-100);border:1px solid var(--purple-300);display:flex;flex-direction:column;gap:8px">
            ${msgs.map(m => `
              <div style="padding:8px 10px;border-radius:12px;background:${m.role === 'user' ? 'var(--purple-200)' : 'var(--purple-50)'};border:1px solid var(--purple-300);font-size:0.82rem">
                <div style="font-size:0.72rem;color:var(--text-muted)"><b>${esc(m.role)}</b> &bull; ${esc((m.created_at || '').slice(0, 19).replace('T', ' '))}</div>
                <div>${esc(m.content)}</div>
              </div>`).join('')}
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <label style="font-size:0.82rem"><input type="checkbox" id="convReviewed" ${c.reviewed ? 'checked' : ''}> Reviewed</label>
            <label style="font-size:0.82rem"><input type="checkbox" id="convNeedsFix" ${c.flag_needs_fix ? 'checked' : ''}> Needs software fix</label>
            <label style="font-size:0.82rem"><input type="checkbox" id="convNeedsKb" ${c.flag_needs_kb ? 'checked' : ''}> Needs new KB article</label>
            <button type="button" class="btn sm" id="convCreateKbBtn">📚 Create KB from chat</button>
            <button type="button" class="btn sm" id="convExportTxtBtn">⬇ Export Text</button>
          </div>
          <label class="f"><span>Internal Note</span><textarea id="convNote" rows="2">${esc(c.internal_note || '')}</textarea></label>
        </div>
      `,
      onOk: async () => {
        await fetch(`/api/support/admin/conversations/${encodeURIComponent(c.id)}`, {
          method: 'PATCH',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            reviewed: document.getElementById('convReviewed').checked,
            flag_needs_fix: document.getElementById('convNeedsFix').checked,
            flag_needs_kb: document.getElementById('convNeedsKb').checked,
            internal_note: document.getElementById('convNote').value
          })
        });
        if (typeof window.closeModal === 'function') window.closeModal();
        renderChatsTab();
      }
    });

    const expBtn = document.getElementById('convExportTxtBtn');
    if (expBtn) {
      expBtn.onclick = () => {
        const txt = msgs.map(m => `[${m.created_at}] ${m.role.toUpperCase()}: ${m.content}`).join('\n\n');
        const blob = new Blob([txt], { type: 'text/plain' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `chat_${c.id}.txt`;
        a.click();
      };
    }

    const kbBtn = document.getElementById('convCreateKbBtn');
    if (kbBtn) {
      kbBtn.onclick = () => {
        const firstUser = (msgs.find(m => m.role === 'user') || {}).content || '';
        const lastAst = ([...msgs].reverse().find(m => m.role === 'assistant') || {}).content || '';
        openKbEditorModal({ title: firstUser.slice(0, 80), symptoms: firstUser, solution_steps: lastAst });
      };
    }
  }

  async function renderInsightsTab() {
    const host = document.getElementById('supAdminBody');
    if (!host) return;
    host.innerHTML = `<div class="card mute" style="padding:20px">Loading insights...</div>`;
    const r = await fetch('/api/support/admin/insights', { credentials: 'include' });
    if (!r.ok) {
      host.innerHTML = `<div class="card mute" style="padding:20px">Insights analytics will appear here once Phase 6 tagging is enabled.</div>`;
      return;
    }
    const d = await r.json();
    const k = d.kpis || {};
    host.innerHTML = `
      <div style="display:flex;justify-content:flex-end;gap:8px;margin-bottom:12px">
        <button class="btn sm" id="supRunTagBtn">🏷️ Run Auto-Tagging</button>
        <a class="btn sm pri" href="/api/support/admin/insights/export.csv" target="_blank" style="text-decoration:none">⬇ Export CSV</a>
      </div>
      <div class="grid g3" style="gap:12px;margin-bottom:14px">
        <div class="kpi"><div class="mute sm">Total Chats</div><b>${k.totalChats || 0}</b></div>
        <div class="kpi"><div class="mute sm">Auto-Resolved %</div><b>${k.autoResolvedPct || 0}%</b></div>
        <div class="kpi"><div class="mute sm">Tickets Raised</div><b>${k.ticketsRaised || 0}</b></div>
        <div class="kpi"><div class="mute sm">Unresolved Count</div><b>${k.unresolvedCount || 0}</b></div>
        <div class="kpi"><div class="mute sm">Avg Messages / Resolve</div><b>${k.avgMessages || 0}</b></div>
        <div class="kpi"><div class="mute sm">Avg First-Response</div><b>${k.avgResponseSec || 1}s</b></div>
      </div>
      ${d.weeklySummary ? `<div class="card" style="margin-bottom:14px"><h3>Weekly AI Summary</h3><p class="sm">${esc(d.weeklySummary)}</p></div>` : ''}
      <div class="grid g2" style="gap:12px;margin-bottom:14px">
        <div class="card"><h3>Top Recurring Categories</h3>${(d.topCategories || []).map(c => `<div style="display:flex;justify-content:space-between;padding:4px 0;border-bottom:1px solid var(--purple-200)"><span>${esc(c.category)}</span><b>${c.count}</b></div>`).join('') || '<div class="mute sm">No tagged chats yet.</div>'}</div>
        <div class="card"><h3>Biggest Friction Points</h3>${(d.biggestFrictionPoints || []).map(f => `<div style="display:flex;justify-content:space-between;padding:4px 0;border-bottom:1px solid var(--purple-200)"><span>${esc(f.area)}</span><b>${f.count}</b></div>`).join('') || '<div class="mute sm">No friction points detected.</div>'}</div>
      </div>
      <div class="grid g2" style="gap:12px">
        <div class="card"><h3>Knowledge Gaps (Unanswered)</h3>${(d.knowledgeGaps || []).map(g => `<div style="display:flex;justify-content:space-between;align-items:center;padding:4px 0;border-bottom:1px solid var(--purple-200)"><span class="sm">${esc(g.question.slice(0, 80))}</span><button class="btn sm" data-gap-kb="${esc(g.question)}">+ KB</button></div>`).join('') || '<div class="mute sm">No unanswered gaps recorded.</div>'}</div>
        <div class="card"><h3>Client Health</h3>${(d.clientHealth || []).map(ch => `<div style="display:flex;justify-content:space-between;padding:4px 0;border-bottom:1px solid var(--purple-200)"><span>${esc(ch.client)}</span><span class="sm">${ch.chats} chats (${ch.unresolved} unresolved)</span></div>`).join('') || '<div class="mute sm">No client data yet.</div>'}</div>
      </div>
    `;
    const tagBtn = document.getElementById('supRunTagBtn');
    if (tagBtn) {
      tagBtn.onclick = async () => {
        await fetch('/api/support/admin/insights/run-tagging', { method: 'POST', credentials: 'include' });
        renderInsightsTab();
      };
    }
    host.querySelectorAll('[data-gap-kb]').forEach(b => {
      b.onclick = () => openKbEditorModal({ title: b.getAttribute('data-gap-kb').slice(0, 80), symptoms: b.getAttribute('data-gap-kb'), solution_steps: '' });
    });
  }

  async function renderKbTab() {
    const host = document.getElementById('supAdminBody');
    if (!host) return;
    const r = await fetch('/api/support/kb', { credentials: 'include' });
    if (!r.ok) { host.innerHTML = `<div class="note bad">Admin access required.</div>`; return; }
    const d = await r.json();
    const list = d.articles || [];
    host.innerHTML = `
      <div style="display:flex;justify-content:flex-end;margin-bottom:10px">
        <button class="btn pri sm" id="supAddKbBtn">+ Add KB Article</button>
      </div>
      <div class="card"><div class="scx">
        <table class="tbl">
          <thead><tr><th>Title</th><th>Category</th><th>Status</th><th></th></tr></thead>
          <tbody>${list.map(a => `
            <tr>
              <td><b>${esc(a.title)}</b></td>
              <td>${esc(a.category)}</td>
              <td>${a.active ? 'Active' : 'Disabled'}</td>
              <td>
                <button class="btn sm" data-edit-kb="${esc(a.id)}">Edit</button>
                <button class="btn sm pri" data-notify-kb="${esc(a.id)}" style="margin-left:4px">📢 Notify Affected</button>
              </td>
            </tr>`).join('')}</tbody>
        </table>
      </div></div>
    `;
    document.getElementById('supAddKbBtn').onclick = () => openKbEditorModal({});
    host.querySelectorAll('[data-edit-kb]').forEach(b => {
      b.onclick = () => {
        const art = list.find(x => x.id === b.getAttribute('data-edit-kb'));
        if (art) openKbEditorModal(art);
      };
    });
    host.querySelectorAll('[data-notify-kb]').forEach(b => {
      b.onclick = async () => {
        const id = b.getAttribute('data-notify-kb');
        const r = await fetch(`/api/support/kb/${encodeURIComponent(id)}/notify`, {
          method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({})
        });
        const resJson = await r.json();
        if (typeof window.toast === 'function') window.toast(`✅ Notified ${resJson.notifiedCount || 0} affected client(s).`);
      };
    });
  }

  function openKbEditorModal(art = {}) {
    window.modal({
      title: art.id ? 'Edit KB Article' : 'New KB Article',
      okText: 'Save Article',
      body: `
        <div class="grid" style="gap:10px">
          <label class="f"><span>Title *</span><input id="kb_title" value="${esc(art.title || '')}"></label>
          <label class="f"><span>Category</span><input id="kb_cat" value="${esc(art.category || 'Other')}"></label>
          <label class="f"><span>Symptoms / Keywords</span><textarea id="kb_sym" rows="2">${esc(art.symptoms || '')}</textarea></label>
          <label class="f"><span>Solution Steps *</span><textarea id="kb_steps" rows="5">${esc(art.solution_steps || '')}</textarea></label>
          <label style="font-size:0.84rem"><input type="checkbox" id="kb_active" ${art.active !== false ? 'checked' : ''}> Active</label>
        </div>
      `,
      onOk: async () => {
        const payload = {
          title: document.getElementById('kb_title').value.trim(),
          category: document.getElementById('kb_cat').value.trim(),
          symptoms: document.getElementById('kb_sym').value.trim(),
          solution_steps: document.getElementById('kb_steps').value.trim(),
          active: document.getElementById('kb_active').checked
        };
        const url = art.id ? `/api/support/kb/${encodeURIComponent(art.id)}` : '/api/support/kb';
        const method = art.id ? 'PUT' : 'POST';
        const res = await fetch(url, { method, credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
        if (!res.ok) return false;
        if (typeof window.closeModal === 'function') window.closeModal();
        activeTab = 'kb';
        viewSupportAdmin();
      }
    });
  }

  window.viewSupportAdmin = viewSupportAdmin;
})();
