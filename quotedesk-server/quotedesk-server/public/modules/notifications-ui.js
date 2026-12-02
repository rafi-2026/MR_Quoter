'use strict';
/**
 * notifications-ui.js — Phase 8: Bell Icon, Dropdown, Notifications Page & User Preferences
 * Purely additive UI using existing CSS purple theme tokens only.
 */
(function () {
  if (typeof window === 'undefined' || window.__qdNotifUiLoaded) return;
  window.__qdNotifUiLoaded = true;

  let notifEnabled = true;
  let dropdownOpen = false;
  let activeFilter = 'all';
  let cachedList = [];
  let unreadCount = 0;

  function esc(s) {
    if (s == null) return '';
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function typeIcon(type) {
    return { update: '🚀', payment: '💳', offer: '🎁', festival: '🎉', support: '🎫', custom: '📢' }[type] || '🔔';
  }

  function timeAgo(iso) {
    const ms = Date.now() - new Date(iso || 0).getTime();
    if (!Number.isFinite(ms) || ms < 60000) return 'just now';
    const min = Math.floor(ms / 60000);
    if (min < 60) return `${min}m ago`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr}h ago`;
    return `${Math.floor(hr / 24)}d ago`;
  }

  function injectStyles() {
    if (document.getElementById('qd-notif-styles')) return;
    const st = document.createElement('style');
    st.id = 'qd-notif-styles';
    st.textContent = `
      .ntf-bell-btn {
        position: relative;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 34px;
        height: 34px;
        border-radius: var(--r-pill, 9999px);
        background: var(--purple-50);
        border: 1px solid var(--purple-300);
        color: var(--text-primary);
        cursor: pointer;
        font-size: 1rem;
      }
      .ntf-bell-btn:hover { background: var(--purple-300); }
      .ntf-badge {
        position: absolute;
        top: -5px;
        right: -5px;
        min-width: 18px;
        height: 18px;
        padding: 0 5px;
        border-radius: var(--r-pill, 9999px);
        background: var(--accent-strong);
        color: var(--purple-50);
        font-size: 0.68rem;
        font-weight: 700;
        display: none;
        align-items: center;
        justify-content: center;
      }
      .ntf-badge.on { display: inline-flex; }

      .ntf-dropdown {
        position: fixed;
        top: 60px;
        left: 250px;
        width: 360px;
        max-width: calc(100vw - 24px);
        max-height: 480px;
        z-index: 65;
        display: none;
        flex-direction: column;
        background: var(--purple-50);
        color: var(--text-primary);
        border: 1px solid var(--purple-300);
        border-radius: var(--r-lg, 24px);
        box-shadow: var(--shadow-soft);
        overflow: hidden;
      }
      .ntf-dropdown.open { display: flex; }
      @media (max-width: 900px) {
        .ntf-dropdown { left: auto; right: 12px; top: 58px; }
      }
      .ntf-dd-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 12px 16px;
        background: var(--purple-200);
        border-bottom: 1px solid var(--purple-300);
        font-weight: 700;
      }
      .ntf-dd-list { flex: 1; overflow-y: auto; }
      .ntf-item {
        display: flex;
        gap: 10px;
        padding: 10px 14px;
        border-bottom: 1px solid var(--purple-200);
        background: var(--purple-50);
      }
      .ntf-item.unread { background: var(--purple-100); }
      .ntf-dot {
        width: 8px; height: 8px; border-radius: 50%;
        background: var(--accent-strong);
        margin-top: 6px; flex-shrink: 0;
      }
      .ntf-dd-foot {
        padding: 10px 14px;
        background: var(--purple-100);
        border-top: 1px solid var(--purple-300);
        display: flex;
        justify-content: space-between;
        align-items: center;
      }
      @media print {
        .ntf-bell-btn, .ntf-dropdown { display: none !important; }
      }
    `;
    document.head.appendChild(st);
  }

  function updateBadges() {
    const label = unreadCount > 9 ? '9+' : String(unreadCount);
    document.querySelectorAll('.ntf-badge').forEach(b => {
      b.textContent = label;
      b.classList.toggle('on', unreadCount > 0);
    });
  }

  async function refreshNotifications() {
    if (!notifEnabled || !document.getElementById('sideNav')) return;
    try {
      const r = await fetch('/api/notifications?limit=15', { credentials: 'include' });
      if (!r.ok) return;
      const d = await r.json();
      unreadCount = d.unreadCount || 0;
      cachedList = d.notifications || [];
      updateBadges();
      if (dropdownOpen) renderDropdownList();
      if (document.getElementById('ntfPageList')) renderFullNotificationsList();
    } catch (_) {}
  }

  function renderDropdownList() {
    const listEl = document.getElementById('ntfDdList');
    if (!listEl) return;
    if (!cachedList.length) {
      listEl.innerHTML = `<div class="mute sm" style="padding:24px;text-align:center">No notifications yet.</div>`;
      return;
    }
    listEl.innerHTML = cachedList.slice(0, 10).map(n => `
      <div class="ntf-item ${n.read ? '' : 'unread'}">
        ${!n.read ? `<span class="ntf-dot" aria-label="Unread"></span>` : ''}
        <div style="flex:1;min-width:0">
          <div style="display:flex;justify-content:space-between;gap:6px;align-items:center">
            <b style="font-size:0.84rem">${typeIcon(n.type)} ${esc(n.title)}</b>
            <span style="font-size:0.7rem;color:var(--text-muted);white-space:nowrap">${timeAgo(n.created_at)}</span>
          </div>
          <div style="font-size:0.78rem;color:var(--text-muted);margin-top:2px">${esc((n.message || '').slice(0, 120))}</div>
          ${n.offer_code ? `<div style="margin-top:4px;font-size:0.75rem">Code: <b>${esc(n.offer_code)}</b> <button type="button" class="btn sm" data-ntf-copy="${esc(n.offer_code)}" style="padding:2px 8px;font-size:0.7rem">Copy</button></div>` : ''}
          <div style="display:flex;gap:6px;margin-top:6px;flex-wrap:wrap">
            ${n.action_url ? `<button type="button" class="btn sm pri" data-ntf-act="${esc(n.id)}" data-url="${esc(n.action_url)}" style="padding:2px 10px;font-size:0.72rem">${esc(n.action_label || 'Open')}</button>` : ''}
            ${!n.read ? `<button type="button" class="btn sm" data-ntf-read="${esc(n.id)}" style="padding:2px 8px;font-size:0.72rem">Mark read</button>` : ''}
            <button type="button" class="btn sm" data-ntf-del="${esc(n.id)}" style="padding:2px 8px;font-size:0.72rem">Delete</button>
          </div>
        </div>
      </div>
    `).join('');

    listEl.querySelectorAll('[data-ntf-copy]').forEach(b => {
      b.onclick = () => {
        navigator.clipboard?.writeText(b.getAttribute('data-ntf-copy'));
        if (typeof window.toast === 'function') window.toast('Offer code copied!');
      };
    });
    listEl.querySelectorAll('[data-ntf-read]').forEach(b => {
      b.onclick = async () => {
        await fetch(`/api/notifications/${encodeURIComponent(b.getAttribute('data-ntf-read'))}/read`, { method: 'POST', credentials: 'include' });
        refreshNotifications();
      };
    });
    listEl.querySelectorAll('[data-ntf-del]').forEach(b => {
      b.onclick = async () => {
        await fetch(`/api/notifications/${encodeURIComponent(b.getAttribute('data-ntf-del'))}`, { method: 'DELETE', credentials: 'include' });
        refreshNotifications();
      };
    });
    listEl.querySelectorAll('[data-ntf-act]').forEach(b => {
      b.onclick = async () => {
        const id = b.getAttribute('data-ntf-act');
        const url = b.getAttribute('data-url');
        await fetch(`/api/notifications/${encodeURIComponent(id)}/click`, { method: 'POST', credentials: 'include' });
        dropdownOpen = false;
        document.getElementById('ntfDropdown')?.classList.remove('open');
        if (url && url.startsWith('#/')) location.hash = url;
        else if (url) window.open(url, '_blank');
        refreshNotifications();
      };
    });
  }

  function ensureBellMounted() {
    if (!notifEnabled || !document.getElementById('sideNav')) return;
    injectStyles();

    const sideSlot = document.querySelector('#sideNav .me > div:first-child');
    if (sideSlot && !document.getElementById('notifBellBtn')) {
      const btn = document.createElement('button');
      btn.id = 'notifBellBtn';
      btn.type = 'button';
      btn.className = 'ntf-bell-btn';
      btn.setAttribute('aria-label', 'Notifications');
      btn.innerHTML = `🔔<span class="ntf-badge">0</span>`;
      btn.onclick = toggleDropdown;
      sideSlot.appendChild(btn);
    }

    const mobRight = document.querySelector('.mob-header .mob-right');
    if (mobRight && !document.getElementById('mobNotifBellBtn')) {
      const btn = document.createElement('button');
      btn.id = 'mobNotifBellBtn';
      btn.type = 'button';
      btn.className = 'ntf-bell-btn';
      btn.setAttribute('aria-label', 'Notifications');
      btn.innerHTML = `🔔<span class="ntf-badge">0</span>`;
      btn.onclick = toggleDropdown;
      mobRight.insertBefore(btn, mobRight.firstChild);
    }

    if (!document.getElementById('ntfDropdown')) {
      const dd = document.createElement('div');
      dd.id = 'ntfDropdown';
      dd.className = 'ntf-dropdown';
      dd.setAttribute('role', 'dialog');
      dd.setAttribute('aria-label', 'Notifications');
      dd.innerHTML = `
        <div class="ntf-dd-head">
          <span>🔔 Notifications</span>
          <button type="button" class="btn sm" id="ntfMarkAllBtn">Mark all read</button>
        </div>
        <div class="ntf-dd-list" id="ntfDdList"></div>
        <div class="ntf-dd-foot">
          <button type="button" class="btn sm pri" id="ntfViewAllBtn">View all</button>
          <button type="button" class="btn sm" id="ntfCloseDdBtn">Close</button>
        </div>
      `;
      document.body.appendChild(dd);
      dd.querySelector('#ntfMarkAllBtn').onclick = async () => {
        await fetch('/api/notifications/read-all', { method: 'POST', credentials: 'include' });
        refreshNotifications();
      };
      dd.querySelector('#ntfViewAllBtn').onclick = () => {
        dropdownOpen = false;
        dd.classList.remove('open');
        location.hash = '#/notifications';
      };
      dd.querySelector('#ntfCloseDdBtn').onclick = () => {
        dropdownOpen = false;
        dd.classList.remove('open');
      };
    }

    updateBadges();
  }

  function toggleDropdown() {
    const dd = document.getElementById('ntfDropdown');
    if (!dd) return;
    dropdownOpen = !dropdownOpen;
    dd.classList.toggle('open', dropdownOpen);
    if (dropdownOpen) refreshNotifications();
  }

  async function viewNotifications() {
    const main = document.getElementById('main');
    if (!main) return;
    main.innerHTML = `
      <div class="ph">
        <div>
          <h1>🔔 Notifications Center</h1>
          <div class="mute sm">Updates, offers, support replies, and your notification preferences.</div>
        </div>
        <div class="acts"><button class="btn sm pri" id="ntfPageReadAll">Mark all as read</button></div>
      </div>
      <div class="chips" style="margin:10px 0 14px;gap:8px;flex-wrap:wrap">
        ${[['all', 'All'], ['unread', 'Unread'], ['update', 'Updates'], ['payment', 'Payments'], ['offer', 'Offers'], ['support', 'Support']].map(([k, lbl]) =>
          `<button class="chip ${activeFilter === k ? 'on' : ''}" data-ntf-flt="${k}">${lbl}</button>`
        ).join('')}
      </div>
      <div class="two">
        <div class="card" id="ntfPageList">Loading notifications...</div>
        <div class="card" id="ntfPrefsCard">Loading preferences...</div>
      </div>
    `;
    main.querySelectorAll('[data-ntf-flt]').forEach(b => {
      b.onclick = () => { activeFilter = b.getAttribute('data-ntf-flt'); viewNotifications(); };
    });
    document.getElementById('ntfPageReadAll').onclick = async () => {
      await fetch('/api/notifications/read-all', { method: 'POST', credentials: 'include' });
      refreshNotifications();
    };
    await renderFullNotificationsList();
    await renderPreferencesCard();
  }

  async function renderFullNotificationsList() {
    const host = document.getElementById('ntfPageList');
    if (!host) return;
    const r = await fetch(`/api/notifications?filter=${encodeURIComponent(activeFilter)}&limit=30`, { credentials: 'include' });
    if (!r.ok) { host.innerHTML = `<div class="note bad">Could not load notifications.</div>`; return; }
    const d = await r.json();
    const list = d.notifications || [];
    if (!list.length) {
      host.innerHTML = `<div class="mute sm" style="padding:20px">No notifications in this category.</div>`;
      return;
    }
    host.innerHTML = list.map(n => `
      <div class="ntf-item ${n.read ? '' : 'unread'}" style="border-radius:12px;margin-bottom:8px;border:1px solid var(--purple-300)">
        <div style="flex:1">
          <div style="display:flex;justify-content:space-between;align-items:center">
            <b>${typeIcon(n.type)} ${esc(n.title)}</b>
            <span class="mute sm">${timeAgo(n.created_at)}</span>
          </div>
          <div class="sm" style="margin-top:4px">${esc(n.message)}</div>
          ${n.image_url ? `<img src="${esc(n.image_url)}" alt="" style="max-width:100%;max-height:140px;border-radius:10px;margin-top:8px">` : ''}
          ${n.offer_code ? `<div class="sm" style="margin-top:6px">Offer Code: <b>${esc(n.offer_code)}</b></div>` : ''}
        </div>
      </div>
    `).join('');
  }

  async function renderPreferencesCard() {
    const host = document.getElementById('ntfPrefsCard');
    if (!host) return;
    const r = await fetch('/api/notifications/preferences', { credentials: 'include' });
    const d = r.ok ? await r.json() : { preferences: { promo_in_app: true, promo_email: true } };
    const p = d.preferences;
    host.innerHTML = `
      <h3>Notification Preferences</h3>
      <div class="mute sm" style="margin-bottom:12px">Payment, security, and support notifications are mandatory and remain enabled.</div>
      <label style="display:flex;align-items:center;gap:8px;margin-bottom:10px;cursor:pointer">
        <input type="checkbox" id="prefPromoInApp" ${p.promo_in_app !== false ? 'checked' : ''}>
        <span>Promotional &amp; Festival notifications (In-App)</span>
      </label>
      <label style="display:flex;align-items:center;gap:8px;margin-bottom:14px;cursor:pointer">
        <input type="checkbox" id="prefPromoEmail" ${p.promo_email !== false ? 'checked' : ''}>
        <span>Promotional &amp; Festival notifications (Email)</span>
      </label>
      <button type="button" class="btn sm pri" id="saveNotifPrefsBtn">Save Preferences</button>
    `;
    document.getElementById('saveNotifPrefsBtn').onclick = async () => {
      await fetch('/api/notifications/preferences', {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          promo_in_app: document.getElementById('prefPromoInApp').checked,
          promo_email: document.getElementById('prefPromoEmail').checked
        })
      });
      if (typeof window.toast === 'function') window.toast('✅ Notification preferences saved!');
    };
  }

  // Real-time SSE updates for bell badge & dropdown
  window.addEventListener('qd:realtime-sync', (e) => {
    const res = e && e.detail && e.detail.resource;
    if (res === 'notifications' || res === 'support_tickets') {
      refreshNotifications();
    }
  });

  fetch('/api/notifications/config', { credentials: 'include' })
    .then(r => r.ok ? r.json() : null)
    .then(cfg => {
      if (cfg && cfg.enabled === false) notifEnabled = false;
      ensureBellMounted();
      refreshNotifications();
    })
    .catch(() => ensureBellMounted());

  let obsT = null;
  const obs = new MutationObserver(() => {
    clearTimeout(obsT);
    obsT = setTimeout(() => {
      const hadBell = Boolean(document.getElementById('notifBellBtn'));
      ensureBellMounted();
      if (!hadBell && document.getElementById('notifBellBtn')) refreshNotifications();
    }, 60);
  });
  const startObs = () => { if (document.body) obs.observe(document.body, { childList: true, subtree: true }); };
  if (document.body) startObs();
  else document.addEventListener('DOMContentLoaded', startObs);

  window.viewNotifications = viewNotifications;
  window.NotificationsUI = { refresh: refreshNotifications };
})();
