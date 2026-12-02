'use strict';
/**
 * support-widget.js — Phase 3: Floating AI Support Chat Widget
 * Purely additive UI using existing CSS purple theme tokens only.
 */
(function () {
  if (typeof window === 'undefined' || window.__qdSupportWidgetLoaded) return;
  window.__qdSupportWidgetLoaded = true;

  let conversationId = null;
  let messages = [];
  let isOpen = false;
  let isSending = false;
  let lastCapturedError = null;
  let supportEnabled = true;

  function esc(s) {
    if (s == null) return '';
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function renderSafeMarkdown(text) {
    let safe = esc(text || '');
    safe = safe.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    safe = safe.replace(/`([^`]+)`/g, '<code>$1</code>');
    safe = safe.replace(/\n/g, '<br>');
    return safe;
  }

  function injectStyles() {
    if (document.getElementById('qd-support-styles')) return;
    const st = document.createElement('style');
    st.id = 'qd-support-styles';
    st.textContent = `
      .sup-fab {
        position: fixed;
        right: 20px;
        bottom: 20px;
        z-index: 55;
        display: inline-flex;
        align-items: center;
        gap: 8px;
        padding: 10px 18px;
        border-radius: var(--r-pill, 9999px);
        background: var(--purple-500);
        color: var(--text-primary);
        border: 1px solid var(--purple-400);
        box-shadow: var(--shadow-soft);
        font: 700 0.9rem/1.2 inherit;
        cursor: pointer;
        transition: transform 0.15s ease, background 0.15s ease;
      }
      .sup-fab:hover { background: var(--purple-400); transform: translateY(-1px); }
      .sup-fab-err {
        width: 9px; height: 9px; border-radius: 50%;
        background: var(--bad); display: none;
      }
      .sup-fab.has-err .sup-fab-err { display: inline-block; }

      .sup-panel {
        position: fixed;
        right: 20px;
        bottom: 74px;
        width: 380px;
        max-width: calc(100vw - 24px);
        height: 540px;
        max-height: calc(100vh - 100px);
        z-index: 56;
        display: none;
        flex-direction: column;
        background: var(--purple-50);
        color: var(--text-primary);
        border: 2px solid var(--purple-400, #9d8bf4);
        border-radius: var(--r-lg, 24px);
        box-shadow: 0 18px 48px rgba(76, 29, 149, 0.22);
        overflow: hidden;
      }
      .sup-panel.open { display: flex; }

      .sup-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 12px 16px;
        background: var(--purple-200);
        border-bottom: 1px solid var(--purple-300);
      }
      .sup-head-title { font-weight: 700; font-size: 0.95rem; color: var(--text-primary); }
      .sup-head-acts { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
      .sup-mini-btn {
        padding: 4px 10px;
        border-radius: var(--r-pill, 9999px);
        background: var(--purple-50);
        border: 1px solid var(--purple-300);
        color: var(--text-primary);
        font-size: 0.75rem;
        font-weight: 600;
        cursor: pointer;
      }
      .sup-mini-btn:hover { background: var(--purple-300); }
      .sup-mini-btn.pri { background: var(--purple-500); border-color: var(--purple-400); }
      .sup-mini-btn.pri:hover { background: var(--purple-400); }

      .sup-notice {
        padding: 6px 14px;
        font-size: 0.72rem;
        color: var(--text-muted);
        background: var(--purple-100);
        border-bottom: 1px solid var(--purple-300);
      }

      .sup-msgs {
        flex: 1;
        overflow-y: auto;
        padding: 12px 14px;
        display: flex;
        flex-direction: column;
        gap: 10px;
        background: var(--purple-50);
      }
      .sup-msg {
        max-width: 86%;
        padding: 9px 13px;
        border-radius: 16px;
        font-size: 0.84rem;
        line-height: 1.4;
        word-break: break-word;
      }
      .sup-msg.user {
        align-self: flex-end;
        background: var(--purple-500);
        color: var(--text-primary);
        border-bottom-right-radius: 4px;
      }
      .sup-msg.assistant {
        align-self: flex-start;
        background: var(--purple-200);
        color: var(--text-primary);
        border: 1px solid var(--purple-300);
        border-bottom-left-radius: 4px;
      }

      .sup-chips {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        padding: 6px 14px 8px;
        background: var(--purple-50);
      }
      .sup-chip {
        padding: 5px 11px;
        border-radius: var(--r-pill, 9999px);
        background: var(--purple-200);
        border: 1px solid var(--purple-300);
        color: var(--text-primary);
        font-size: 0.76rem;
        font-weight: 600;
        cursor: pointer;
      }
      .sup-chip:hover { background: var(--purple-300); }

      .sup-fb {
        display: flex;
        align-items: center;
        gap: 8px;
        margin-top: 6px;
        font-size: 0.76rem;
        color: var(--text-muted);
      }
      .sup-typing {
        align-self: flex-start;
        padding: 8px 12px;
        border-radius: 14px;
        background: var(--purple-100);
        color: var(--text-muted);
        font-size: 0.78rem;
      }

      .sup-input-row {
        display: flex;
        gap: 8px;
        padding: 10px 12px;
        background: var(--purple-100);
        border-top: 1px solid var(--purple-300);
      }
      .sup-input {
        flex: 1;
        padding: 8px 12px;
        border-radius: var(--r-pill, 9999px) !important;
        background: var(--purple-200) !important;
        border: 1px solid var(--purple-300) !important;
        color: var(--text-primary) !important;
        font-size: 0.85rem;
      }
      .sup-input:focus {
        outline: none;
        border-color: var(--accent-strong) !important;
        box-shadow: var(--focus-ring);
        background: var(--purple-50) !important;
      }

      @media print {
        .sup-fab, .sup-panel { display: none !important; }
      }
    `;
    document.head.appendChild(st);
  }

  function isLoggedInView() {
    return Boolean(document.getElementById('sideNav') && document.getElementById('main'));
  }

  function ensureWidgetMounted() {
    if (!supportEnabled || !isLoggedInView()) {
      const fab = document.getElementById('supFabBtn');
      const pnl = document.getElementById('supChatPanel');
      if (fab) fab.style.display = 'none';
      if (pnl) pnl.classList.remove('open');
      return;
    }

    injectStyles();
    let fab = document.getElementById('supFabBtn');
    if (!fab) {
      fab = document.createElement('button');
      fab.id = 'supFabBtn';
      fab.type = 'button';
      fab.className = 'sup-fab';
      fab.setAttribute('aria-label', 'Open Help Assistant');
      fab.innerHTML = `<span class="sup-fab-err" aria-hidden="true"></span><span>💬 Help</span>`;
      fab.onclick = togglePanel;
      document.body.appendChild(fab);
    }
    fab.style.display = 'inline-flex';
    fab.classList.toggle('has-err', Boolean(lastCapturedError));

    if (!document.getElementById('supChatPanel')) {
      const pnl = document.createElement('section');
      pnl.id = 'supChatPanel';
      pnl.className = 'sup-panel';
      pnl.setAttribute('aria-label', 'MR Quoter Support Assistant');
      pnl.innerHTML = `
        <div class="sup-head">
          <div class="sup-head-title">💬 MR Quoter Help</div>
          <div class="sup-head-acts">
            <button type="button" class="sup-mini-btn" id="supMyTicketsBtn">My tickets</button>
            <button type="button" class="sup-mini-btn" id="supNewChatBtn">New chat</button>
            <button type="button" class="sup-mini-btn pri" id="supRaiseTicketBtn">Raise a ticket</button>
            <button type="button" class="sup-mini-btn" id="supCloseBtn" aria-label="Close help">&times;</button>
          </div>
        </div>
        <div class="sup-notice">Chats are saved to help us support you and improve the software.</div>
        <div class="sup-msgs" id="supMsgsList"></div>
        <div class="sup-chips" id="supQuickChips">
          <button type="button" class="sup-chip" data-q="Fix an error">Fix an error</button>
          <button type="button" class="sup-chip" data-q="How do I create a quotation or PDF?">How do I...?</button>
          <button type="button" class="sup-chip" data-q="Billing and GST calculation help">Billing/Quotation help</button>
          <button type="button" class="sup-chip" data-q="I need to talk to support">Talk to support</button>
        </div>
        <form class="sup-input-row" id="supChatForm">
          <input type="text" class="sup-input" id="supChatInput" placeholder="Ask a question or describe an issue..." autocomplete="off">
          <button type="submit" class="sup-mini-btn pri">Send</button>
        </form>
      `;
      document.body.appendChild(pnl);

      pnl.querySelector('#supCloseBtn').onclick = () => { isOpen = false; pnl.classList.remove('open'); };
      pnl.querySelector('#supMyTicketsBtn').onclick = openMyTicketsModal;
      pnl.querySelector('#supNewChatBtn').onclick = startNewChat;
      pnl.querySelector('#supRaiseTicketBtn').onclick = openTicketFromWidget;
      pnl.querySelectorAll('.sup-chip').forEach(btn => {
        btn.onclick = () => sendMessage(btn.getAttribute('data-q'));
      });
      pnl.querySelector('#supChatForm').onsubmit = (e) => {
        e.preventDefault();
        const inp = pnl.querySelector('#supChatInput');
        const txt = inp.value.trim();
        if (!txt) return;
        inp.value = '';
        sendMessage(txt);
      };
      renderMessages();
    }
  }

  function togglePanel() {
    const pnl = document.getElementById('supChatPanel');
    if (!pnl) return;
    isOpen = !isOpen;
    pnl.classList.toggle('open', isOpen);
    if (isOpen) {
      if (lastCapturedError && messages.length === 0) {
        const err = lastCapturedError;
        lastCapturedError = null;
        const fab = document.getElementById('supFabBtn');
        if (fab) fab.classList.remove('has-err');
        sendMessage(`I noticed this error: ${err.message || err.code || 'Unexpected error'} on ${err.route || 'current page'}`, err);
      }
      const inp = pnl.querySelector('#supChatInput');
      if (inp) setTimeout(() => inp.focus(), 50);
    }
  }

  async function startNewChat() {
    conversationId = null;
    messages = [];
    renderMessages();
    try {
      const r = await fetch('/api/support/conversations/new', { method: 'POST', credentials: 'include' });
      if (r.ok) {
        const d = await r.json();
        if (d.conversation) conversationId = d.conversation.id;
      }
    } catch (_) {}
  }

  function openTicketFromWidget() {
    if (typeof window.openSupportTicketModal === 'function') {
      window.openSupportTicketModal({
        conversationId,
        lastError: lastCapturedError,
        messages
      });
    } else if (typeof window.toast === 'function') {
      window.toast('Ticket form will be available shortly.');
    }
  }

  function renderMessages() {
    const list = document.getElementById('supMsgsList');
    const chips = document.getElementById('supQuickChips');
    if (!list) return;

    if (chips) chips.style.display = messages.length === 0 ? 'flex' : 'none';

    if (messages.length === 0 && !isSending) {
      list.innerHTML = `<div class="sup-msg assistant">Hi! I'm the MR Quoter Support Assistant. Ask me a question or pick a quick topic below.</div>`;
      return;
    }

    list.innerHTML = messages.map((m, idx) => {
      const isLastAssistant = m.role === 'assistant' && idx === messages.length - 1 && m.askSolved && !m.feedbackGiven;
      return `
        <div class="sup-msg ${m.role === 'user' ? 'user' : 'assistant'}">
          <div>${renderSafeMarkdown(m.content)}</div>
          ${isLastAssistant ? `
            <div class="sup-fb">
              <span>Did this solve your problem?</span>
              <button type="button" class="sup-mini-btn" data-sup-fb="yes" data-idx="${idx}">Yes</button>
              <button type="button" class="sup-mini-btn" data-sup-fb="no" data-idx="${idx}">No</button>
            </div>` : ''}
        </div>
      `;
    }).join('') + (isSending ? `<div class="sup-typing">Assistant is typing...</div>` : '');

    list.querySelectorAll('[data-sup-fb]').forEach(btn => {
      btn.onclick = () => submitFeedback(btn.getAttribute('data-sup-fb') === 'yes', Number(btn.getAttribute('data-idx')));
    });

    list.scrollTop = list.scrollHeight;
  }

  async function submitFeedback(solved, idx) {
    if (messages[idx]) messages[idx].feedbackGiven = true;
    renderMessages();
    if (!conversationId) return;
    try {
      const r = await fetch(`/api/support/conversations/${encodeURIComponent(conversationId)}/feedback`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ solved })
      });
      const d = await r.json();
      if (solved) {
        messages.push({ role: 'assistant', content: 'Glad that helped! Marked as resolved.' });
        renderMessages();
      } else {
        messages.push({ role: 'assistant', content: d.message || 'Please share one more detail, or raise a support ticket.' });
        renderMessages();
        if (d.showTicketForm) openTicketFromWidget();
      }
    } catch (_) {}
  }

  async function sendMessage(text, errorContext = null) {
    if (isSending) return;
    messages.push({ role: 'user', content: text });
    isSending = true;
    renderMessages();

    try {
      const r = await fetch('/api/support/chat', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId, message: text, errorContext })
      });
      const d = await r.json().catch(() => ({}));
      if (r.ok && d.reply) {
        conversationId = d.conversationId || conversationId;
        messages.push({ role: 'assistant', content: d.reply, askSolved: Boolean(d.askSolved) });
      } else {
        messages.push({ role: 'assistant', content: d.error || 'Assistant is busy, please raise a ticket.' });
      }
    } catch (_) {
      messages.push({ role: 'assistant', content: 'Assistant is busy, please raise a ticket.' });
    } finally {
      isSending = false;
      renderMessages();
    }
  }

  // Safe global error auto-capture (never captures passwords, tokens, or request bodies)
  function captureSafeError(msg, code) {
    if (!isLoggedInView()) return;
    const cleanMsg = String(msg || 'Unexpected error').slice(0, 240);
    if (/ResizeObserver/i.test(cleanMsg)) return;
    lastCapturedError = {
      message: cleanMsg,
      code: String(code || ''),
      route: location.hash || '#/',
      browser: navigator.userAgent.slice(0, 120),
      timestamp: new Date().toISOString()
    };
    const fab = document.getElementById('supFabBtn');
    if (fab) fab.classList.add('has-err');
  }

  window.addEventListener('error', (e) => captureSafeError(e.message, 'JS_ERR'));
  window.addEventListener('unhandledrejection', (e) => {
    const r = e.reason;
    captureSafeError((r && r.message) || String(r || 'Promise rejection'), 'PROMISE_ERR');
  });

  // Check feature flag once when possible and observe DOM for login/logout transitions
  fetch('/api/support/config', { credentials: 'include' })
    .then(r => r.ok ? r.json() : null)
    .then(cfg => { if (cfg && cfg.enabled === false) supportEnabled = false; ensureWidgetMounted(); })
    .catch(() => ensureWidgetMounted());

  let mountT = null;
  const obs = new MutationObserver(() => {
    clearTimeout(mountT);
    mountT = setTimeout(ensureWidgetMounted, 50);
  });
  const startObs = () => {
    if (document.body) obs.observe(document.body, { childList: true, subtree: true });
  };
  if (document.body) startObs();
  else document.addEventListener('DOMContentLoaded', startObs);
  window.addEventListener('hashchange', () => setTimeout(ensureWidgetMounted, 50));

  async function openMyTicketsModal() {
    if (typeof window.modal !== 'function') return;
    window.modal({
      title: '🎫 My Support Tickets',
      noFooter: true,
      body: `<div id="supMyTicketsBody" style="padding:12px 0;text-align:center" class="mute">⏳ Loading your tickets...</div>`
    });
    try {
      const r = await fetch('/api/support/tickets/mine', { credentials: 'include' });
      const d = await r.json();
      const host = document.getElementById('supMyTicketsBody');
      if (!host) return;
      const list = (d && d.tickets) || [];
      if (!list.length) {
        host.innerHTML = `<div class="mute" style="padding:18px">You have not raised any support tickets yet.</div>`;
        return;
      }
      host.style.textAlign = 'left';
      host.innerHTML = `<div class="scx"><table class="tbl"><thead><tr><th>Ticket #</th><th>Issue</th><th>Status</th><th>Date</th></tr></thead><tbody>${list.map(t => `
        <tr>
          <td class="nowrap"><b>${esc(t.ticket_no)}</b></td>
          <td>${esc((t.issue || '').slice(0, 90))}</td>
          <td><span class="bd">${esc(t.status)}</span></td>
          <td class="nowrap">${esc((t.created_at || '').slice(0, 10))}</td>
        </tr>`).join('')}</tbody></table></div>`;
    } catch (_) {
      const host = document.getElementById('supMyTicketsBody');
      if (host) host.innerHTML = `<div class="note bad">Could not load tickets.</div>`;
    }
  }

  async function openSupportTicketModal(ctx = {}) {
    if (typeof window.modal !== 'function') return;
    let pre = { name: '', company: '', email: '', mobile: '', issueSummary: '' };
    try {
      const q = ctx.conversationId ? `?conversationId=${encodeURIComponent(ctx.conversationId)}` : '';
      const r = await fetch('/api/support/tickets/prefill' + q, { credentials: 'include' });
      if (r.ok) {
        const d = await r.json();
        if (d.prefill) pre = d.prefill;
      }
    } catch (_) {}

    const attachedFiles = []; // { name, type, size, dataUrl }

    window.modal({
      title: '🎫 Raise a Support Ticket',
      okText: 'Submit Ticket',
      body: `
        <form id="supTicketForm" class="grid" style="gap:10px;margin:4px 0">
          <input type="text" name="_hp" tabindex="-1" autocomplete="off" style="position:absolute;left:-9999px;width:1px;height:1px">
          <div class="grid g2" style="gap:10px">
            <label class="f"><span>Client Name *</span><input id="tkt_name" value="${esc(pre.name)}" required></label>
            <label class="f"><span>Company Name *</span><input id="tkt_company" value="${esc(pre.company)}" required></label>
            <label class="f"><span>Email ID *</span><input id="tkt_email" type="email" value="${esc(pre.email)}" required></label>
            <label class="f"><span>Mobile Number (with country code) *</span><input id="tkt_mobile" value="${esc(pre.mobile)}" placeholder="+91 9876543210" required></label>
          </div>
          <label class="f"><span>Priority</span>
            <select id="tkt_priority">
              <option value="normal">Normal</option>
              <option value="high">High</option>
              <option value="urgent">Urgent</option>
              <option value="low">Low</option>
            </select>
          </label>
          <label class="f"><span>What is the issue? *</span>
            <textarea id="tkt_issue" rows="4" required placeholder="Describe the problem...">${esc(pre.issueSummary || '')}</textarea>
          </label>
          <div>
            <div class="sm" style="font-weight:600;margin-bottom:4px">Attachments (Optional — max 5 files, 10 MB each: PNG, JPG, WebP, PDF, MP4, TXT, LOG)</div>
            <div id="tkt_drop" style="border:2px dashed var(--purple-300);border-radius:12px;padding:12px;text-align:center;background:var(--purple-100);cursor:pointer">
              <div class="sm">Drag &amp; drop files here, <b>paste screenshot (Ctrl+V)</b>, or click to browse</div>
              <input type="file" id="tkt_file_inp" multiple accept=".png,.jpg,.jpeg,.webp,.pdf,.mp4,.txt,.log" style="display:none">
            </div>
            <div id="tkt_previews" style="display:flex;flex-wrap:wrap;gap:8px;margin-top:8px"></div>
          </div>
        </form>
      `,
      onOk: async () => {
        const name = (document.getElementById('tkt_name')?.value || '').trim();
        const company = (document.getElementById('tkt_company')?.value || '').trim();
        const email = (document.getElementById('tkt_email')?.value || '').trim();
        const mobile = (document.getElementById('tkt_mobile')?.value || '').trim();
        const issue = (document.getElementById('tkt_issue')?.value || '').trim();
        const priority = document.getElementById('tkt_priority')?.value || 'normal';
        const hp = document.querySelector('#supTicketForm input[name="_hp"]')?.value || '';

        if (!name || !company || !email || !mobile || !issue) {
          if (typeof window.toast === 'function') window.toast('Please fill all required fields.', 'bad');
          return false;
        }
        try {
          const r = await fetch('/api/support/tickets', {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              name, company, email, mobile, issue, priority, _hp: hp,
              conversationId: ctx.conversationId || conversationId || null,
              attachments: attachedFiles,
              techMeta: {
                pageUrl: location.href,
                browser: navigator.userAgent,
                appVersion: '1.0.0',
                lastError: ctx.lastError || lastCapturedError || null
              }
            })
          });
          const d = await r.json();
          if (!r.ok) {
            if (typeof window.toast === 'function') window.toast(d.error || 'Ticket submission failed.', 'bad');
            return false;
          }
          if (typeof window.closeModal === 'function') window.closeModal();
          if (typeof window.toast === 'function') window.toast(`✅ Ticket ${d.ticket.ticket_no} submitted!`);
          messages.push({ role: 'assistant', content: `Your support ticket **#${d.ticket.ticket_no}** has been created and sent to our team.` });
          renderMessages();
          return true;
        } catch (err) {
          if (typeof window.toast === 'function') window.toast('Network error submitting ticket.', 'bad');
          return false;
        }
      }
    });

    const drop = document.getElementById('tkt_drop');
    const fileInp = document.getElementById('tkt_file_inp');
    const prevEl = document.getElementById('tkt_previews');
    function renderPreviews() {
      if (!prevEl) return;
      prevEl.innerHTML = attachedFiles.map((f, i) => `
        <div style="display:flex;align-items:center;gap:6px;padding:4px 10px;border-radius:var(--r-pill);background:var(--purple-200);border:1px solid var(--purple-300);font-size:0.75rem">
          ${f.type.startsWith('image/') ? `<img src="${f.dataUrl}" style="width:22px;height:22px;object-fit:cover;border-radius:4px">` : '📎'}
          <span>${esc(f.name)}</span>
          <button type="button" data-rm-att="${i}" style="border:0;background:none;cursor:pointer;font-weight:700">&times;</button>
        </div>
      `).join('');
      prevEl.querySelectorAll('[data-rm-att]').forEach(b => {
        b.onclick = () => { attachedFiles.splice(Number(b.getAttribute('data-rm-att')), 1); renderPreviews(); };
      });
    }
    function addFiles(fileList) {
      for (const file of Array.from(fileList || [])) {
        if (attachedFiles.length >= 5) break;
        if (file.size > 10 * 1024 * 1024) {
          if (typeof window.toast === 'function') window.toast(`${file.name} exceeds 10 MB limit.`, 'bad');
          continue;
        }
        const rd = new FileReader();
        rd.onload = () => {
          attachedFiles.push({ name: file.name || 'screenshot.png', type: file.type || 'application/octet-stream', size: file.size, dataUrl: rd.result });
          renderPreviews();
        };
        rd.readAsDataURL(file);
      }
    }
    if (drop && fileInp) {
      drop.onclick = () => fileInp.click();
      fileInp.onchange = () => addFiles(fileInp.files);
      drop.ondragover = (e) => { e.preventDefault(); drop.style.borderColor = 'var(--accent-strong)'; };
      drop.ondragleave = () => { drop.style.borderColor = 'var(--purple-300)'; };
      drop.ondrop = (e) => { e.preventDefault(); drop.style.borderColor = 'var(--purple-300)'; addFiles(e.dataTransfer.files); };
    }
    const formEl = document.getElementById('supTicketForm');
    if (formEl) {
      formEl.addEventListener('paste', (e) => {
        const items = e.clipboardData && e.clipboardData.items;
        if (!items) return;
        for (const it of Array.from(items)) {
          if (it.kind === 'file') {
            const f = it.getAsFile();
            if (f) addFiles([f]);
          }
        }
      });
    }
  }
  window.openSupportTicketModal = openSupportTicketModal;

  window.SupportWidget = {
    open: () => { ensureWidgetMounted(); if (!isOpen) togglePanel(); },
    captureSafeError,
    getState: () => ({ conversationId, messages, lastCapturedError })
  };
})();
