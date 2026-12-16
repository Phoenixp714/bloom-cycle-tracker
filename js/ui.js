// Small UI helpers: escaping, icons, toasts, bottom sheets, dialogs.

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);
}

export function cap(s) {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

export function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

export function timeAgo(iso) {
  if (!iso) return 'never';
  const sec = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (sec < 45) return 'just now';
  const min = Math.round(sec / 60);
  if (min < 60) return `${plural(min, 'minute')} ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${plural(hr, 'hour')} ago`;
  return `${plural(Math.round(hr / 24), 'day')} ago`;
}

const PATHS = {
  today: '<path d="M12 3.5c3.2 4 6 7.4 6 10.6a6 6 0 0 1-12 0c0-3.2 2.8-6.6 6-10.6Z"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="3"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  insights: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/>',
  left: '<path d="m15 18-6-6 6-6"/>',
  right: '<path d="m9 18 6-6-6-6"/>',
  close: '<path d="M18 6 6 18M6 6l12 12"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-2.6-6.4L21 8"/><path d="M21 3v5h-5"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  heart: '<path d="M19 14c1.5-1.5 3-3.2 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.8 0-3 .5-4.5 2-1.5-1.5-2.7-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4 3 5.5l7 7Z"/>',
  share: '<path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7M16 6l-4-4-4 4M12 2v13"/>',
  cloud: '<path d="M17.5 19H9a7 7 0 1 1 6.7-9h1.8a4.5 4.5 0 1 1 0 9Z"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
  backspace: '<path d="M21 4H8l-7 8 7 8h13a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2Z"/><path d="m18 9-6 6M12 9l6 6"/>',
};

export function icon(name, cls = '') {
  return `<svg class="icon ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PATHS[name] || ''}</svg>`;
}

// ---------- Toast ----------
let toastTimer = null;
export function toast(msg, ms = 2600) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

// ---------- Bottom sheet ----------
let sheetOnClose = null;
export function openSheet(html, { onClose, cls = '' } = {}) {
  const wrap = document.getElementById('sheet-wrap');
  const sheet = document.getElementById('sheet');
  sheet.className = `sheet ${cls}`;
  sheet.innerHTML = html;
  sheet.scrollTop = 0;
  sheetOnClose = onClose || null;
  wrap.hidden = false;
  requestAnimationFrame(() => wrap.classList.add('open'));
  document.body.classList.add('no-scroll');
}

export function updateSheet(html) {
  const sheet = document.getElementById('sheet');
  const top = sheet.scrollTop;
  sheet.innerHTML = html;
  sheet.scrollTop = top;
}

export function sheetIsOpen() {
  return !document.getElementById('sheet-wrap').hidden;
}

export function closeSheet() {
  const wrap = document.getElementById('sheet-wrap');
  if (wrap.hidden) return;
  wrap.classList.remove('open');
  document.body.classList.remove('no-scroll');
  setTimeout(() => {
    if (!wrap.classList.contains('open')) {
      wrap.hidden = true;
      document.getElementById('sheet').innerHTML = '';
    }
  }, 220);
  const cb = sheetOnClose;
  sheetOnClose = null;
  if (cb) cb();
}

// ---------- Dialog ----------
let dialogDone = null;

// Dismisses an open dialog as if Cancel was tapped (used when the app locks).
export function cancelDialog() {
  if (dialogDone) dialogDone(false);
}

export function confirmDialog({ title, body = '', ok = 'OK', cancel = 'Cancel', danger = false }) {
  cancelDialog();
  return new Promise((resolve) => {
    const wrap = document.getElementById('dialog-wrap');
    wrap.innerHTML = `
      <div class="dialog" role="alertdialog" aria-modal="true" aria-labelledby="dlg-title">
        <h2 id="dlg-title">${esc(title)}</h2>
        ${body ? `<p>${body}</p>` : ''}
        <div class="dialog-actions">
          ${cancel ? `<button class="btn ghost" data-dlg="0">${esc(cancel)}</button>` : ''}
          <button class="btn ${danger ? 'danger' : 'primary'}" data-dlg="1">${esc(ok)}</button>
        </div>
      </div>`;
    wrap.hidden = false;
    const done = (v) => {
      dialogDone = null;
      wrap.hidden = true;
      wrap.innerHTML = '';
      wrap.removeEventListener('click', onClick);
      resolve(v);
    };
    const onClick = (e) => {
      const b = e.target.closest('[data-dlg]');
      if (b) done(b.dataset.dlg === '1');
      else if (e.target === wrap && cancel) done(false);
    };
    wrap.addEventListener('click', onClick);
    dialogDone = done;
  });
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { /* ignore */ }
    ta.remove();
    return ok;
  }
}

export function isStandalone() {
  return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
}

export function isIOS() {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}
