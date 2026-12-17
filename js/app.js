// App controller: state, navigation and event handling.

import { load, save, wipe, normalize, cleanEntry, exportable, defaultState } from './store.js';
import { todayISO, addDays, parts } from './dates.js';
import { hashPin } from './crypto.js';
import * as sync from './sync.js';
import * as rem from './reminders.js';
import * as V from './views.js';
import {
  toast, openSheet, updateSheet, closeSheet, sheetIsOpen, confirmDialog, cancelDialog, copyText, esc, icon,
} from './ui.js';

const VERSION = '1.6.1';
const LOCK_AFTER_MS = 60 * 1000;
const PARTNER_REFRESH_MS = 5 * 60 * 1000;

const root = document.getElementById('app');

const app = {
  version: VERSION,
  state: load(),
  view: 'today',
  calMonth: null,
  locked: false,
  pin: null, // PIN pad state: { mode: 'unlock'|'set'|'confirm', entered, first, error }
  busy: false,
  refreshing: false,
  sheetDate: null,
  onboard: { step: 'welcome', name: '', lastStart: '', periodLength: 5, cycleLength: 28, offBirthControl: false, code: '', recovery: '' },

  today() {
    return todayISO();
  },

  // Days/settings to show: her own, or the partner's shared copy.
  data() {
    if (this.state.role === 'partner') {
      const d = this.state.partner && this.state.partner.data;
      return { days: (d && d.days) || {}, settings: (d && d.settings) || {} };
    }
    return { days: this.state.days, settings: this.state.settings };
  },

  partnerName() {
    const d = this.state.partner && this.state.partner.data;
    return (d && d.name) || 'Your partner';
  },

  persist({ silent = false } = {}) {
    const ok = save(this.state);
    if (!ok && !silent) toast('Could not save on this phone. Storage may be full.', 5000);
    return ok;
  },

  // Applies a change to her data, saves it and syncs it.
  change(fn) {
    fn(this.state);
    this.state.updatedAt = new Date().toISOString();
    if (this.state.sync) this.state.sync.dirty = true;
    this.persist();
    if (this.state.sync) sync.schedulePush(this);
  },

  emit(ev) {
    if (ev === 'sync') {
      const s = this.state.sync;
      if (s && s.error) {
        // Retry later; sooner when the connection comes back.
        sync.schedulePush(this, s.error === 'network' ? 30000 : 120000);
      }
      rem.refresh(this); // her dates or partner code may have changed
      if (this.view === 'settings' || this.view === 'today') bgRender();
    }
  },
};
window.__bloom = app; // handy for debugging

// ---------- Rendering ----------

function render() {
  missedRender = false;
  const st = app.state;
  document.body.dataset.role = st.role || 'none';
  if (app.locked || app.pin) {
    const p = app.pin || { mode: 'unlock', entered: '', error: '' };
    const title = p.mode === 'unlock' ? 'Enter PIN' : p.mode === 'set' ? 'Choose a 4-digit PIN' : 'Enter it again';
    const sub = p.mode === 'unlock' ? '' : p.mode === 'set' ? "Don't forget it: it can't be recovered." : '';
    root.innerHTML = `<div class="screen-center">${V.pinPad(title, sub, p.entered.length, p.error)}
      ${p.mode === 'unlock' ? '<button class="btn ghost small" data-action="forgot-pin">Forgot PIN?</button>'
        : '<button class="btn ghost small" data-action="cancel-pin">Cancel</button>'}</div>`;
    return;
  }
  if (!st.role) {
    root.innerHTML = V.onboardingView(app);
    return;
  }
  if (!app.calMonth) {
    const t = parts(app.today());
    app.calMonth = { y: t.y, m: t.m };
  }
  const partner = st.role === 'partner';
  let html;
  if (partner) {
    if (app.view === 'calendar') html = V.calendarView(app, { readOnly: true });
    else if (app.view === 'settings') html = V.partnerSettingsView(app);
    else html = V.partnerTodayView(app);
  } else if (app.view === 'calendar') html = V.calendarView(app);
  else if (app.view === 'insights') html = V.insightsView(app);
  else if (app.view === 'settings') html = V.settingsView(app);
  else html = V.todayView(app);

  const tabs = partner
    ? [['today', 'Today'], ['calendar', 'Calendar'], ['settings', 'Settings']]
    : [['today', 'Today'], ['calendar', 'Calendar'], ['insights', 'Insights'], ['settings', 'Settings']];
  root.innerHTML = `
    <main class="view view-${app.view}">${html}</main>
    <nav class="tabs" aria-label="Main">
      ${tabs.map(([v, label]) => `<button class="tab ${app.view === v ? 'on' : ''}" data-action="go" data-view="${v}" ${app.view === v ? 'aria-current="page"' : ''}>
        ${icon(v)}<span>${label}</span></button>`).join('')}
    </nav>`;
}

// Re-renders for background updates (sync finished, new partner data, new
// day). Never while a sheet is open, and never in the middle of typing or
// picking a time: that waits until the field is left.
let deferredRender = false;
let pointerDown = false;
document.addEventListener('pointerdown', () => { pointerDown = true; }, true);
document.addEventListener('pointerup', () => { pointerDown = false; }, true);
document.addEventListener('pointercancel', () => { pointerDown = false; }, true);

function editingField() {
  const el = document.activeElement;
  if (!el || !root.contains(el)) return false;
  if (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true;
  return el.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit'].includes(el.type);
}

let missedRender = false;
function bgRender() {
  if (app.pin) return;
  if (sheetIsOpen()) {
    missedRender = true;
    return;
  }
  if (!editingField()) {
    deferredRender = false;
    render();
    return;
  }
  if (deferredRender) return;
  deferredRender = true;
  document.activeElement.addEventListener('blur', function later() {
    // Let a tap that moved the focus finish first, so it isn't lost.
    setTimeout(() => {
      if (!deferredRender) return;
      if (pointerDown) return later();
      deferredRender = false;
      bgRender();
    }, 350);
  }, { once: true });
}

function go(view) {
  if (app.view !== view) {
    app.view = view;
    render();
    window.scrollTo(0, 0);
  } else {
    render();
  }
}

// ---------- Day editor ----------

function openDay(date) {
  flushInput();
  app.sheetDate = date;
  const html = app.state.role === 'partner' ? V.dayInfoSheet(app, date, true) : V.dayEditor(app, date);
  if (sheetIsOpen()) updateSheet(html);
  else openSheet(html, { onClose: () => { app.sheetDate = null; render(); } });
}

function refreshDaySheet() {
  flushInput();
  if (app.sheetDate) updateSheet(V.dayEditor(app, app.sheetDate));
}

function editDay(date, fn) {
  app.change((st) => {
    const e = { ...(st.days[date] || {}) };
    fn(e);
    const clean = cleanEntry(e);
    if (clean) st.days[date] = clean;
    else delete st.days[date];
  });
}

// ---------- Event handling ----------

document.addEventListener('click', async (ev) => {
  const pinBtn = ev.target.closest('[data-pin]');
  if (pinBtn) return onPinKey(pinBtn.dataset.pin);

  const el = ev.target.closest('[data-action]');
  if (!el || el.disabled) return;
  const { action } = el.dataset;
  const today = app.today();

  switch (action) {
    case 'go':
      closeSheet();
      return go(el.dataset.view);
    case 'open-guide': {
      closeSheet();
      go('insights');
      const d = document.getElementById(`phase-${el.dataset.phase}`);
      if (d) {
        document.querySelectorAll('details.phase').forEach((x) => { x.open = x === d; });
        d.scrollIntoView({ block: 'start' });
        window.scrollBy(0, -12);
      }
      return;
    }
    case 'open-day':
      return openDay(el.dataset.date);
    case 'sheet-day':
      if (el.dataset.date <= today) openDay(el.dataset.date);
      return;
    case 'close-sheet':
      flushInput();
      closeSheet();
      if (missedRender) render(); // an update arrived while the sheet was open
      return;
    case 'period-start': {
      editDay(today, (e) => { if (!e.flow || e.flow === 'spotting') e.flow = 'medium'; });
      render();
      toast('Period logged. Adjust the flow if needed.');
      return;
    }
    case 'quick': {
      const { field, value, multi } = el.dataset;
      editDay(today, (e) => {
        if (multi) {
          const list = new Set(e[field] || []);
          if (list.has(value)) list.delete(value); else list.add(value);
          e[field] = [...list];
        } else {
          e[field] = e[field] === value ? undefined : value;
        }
      });
      if (navigator.vibrate) try { navigator.vibrate(8); } catch { /* ignore */ }
      return render();
    }
    case 'pick': {
      flushInput();
      const { field, value } = el.dataset;
      editDay(app.sheetDate, (e) => { e[field] = e[field] === value ? undefined : value; });
      return refreshDaySheet();
    }
    case 'toggle': {
      flushInput();
      const { field, value } = el.dataset;
      editDay(app.sheetDate, (e) => {
        const list = new Set(e[field] || []);
        if (list.has(value)) list.delete(value); else list.add(value);
        e[field] = [...list];
      });
      return refreshDaySheet();
    }
    case 'clear-day': {
      flushInput();
      const date = app.sheetDate;
      const ok = await confirmDialog({ title: 'Clear this day?', body: 'Everything logged for this day will be removed.', ok: 'Clear', danger: true });
      if (!ok) return;
      editDay(date, (e) => { for (const k of Object.keys(e)) delete e[k]; });
      return refreshDaySheet();
    }
    case 'cal-prev':
    case 'cal-next': {
      let { y, m } = app.calMonth;
      m += action === 'cal-next' ? 1 : -1;
      if (m < 1) { m = 12; y -= 1; }
      if (m > 12) { m = 1; y += 1; }
      app.calMonth = { y, m };
      return render();
    }
    case 'cal-today': {
      const t = parts(today);
      app.calMonth = { y: t.y, m: t.m };
      return render();
    }
    case 'step': {
      const field = el.dataset.field;
      const delta = Number(el.dataset.delta);
      const limits = { cycleLength: [15, 90], periodLength: [1, 15], lutealLength: [8, 18] };
      if (field.startsWith('ob-')) {
        const k = field.slice(3);
        const [lo, hi] = limits[k];
        app.onboard[k] = Math.min(hi, Math.max(lo, app.onboard[k] + delta));
        return render();
      }
      const [lo, hi] = limits[field];
      app.change((st) => { st.settings[field] = Math.min(hi, Math.max(lo, st.settings[field] + delta)); });
      return render();
    }
    case 'onboard':
      captureOnboardInputs();
      app.onboard.step = el.dataset.step;
      render();
      window.scrollTo(0, 0);
      return;
    case 'onboard-finish':
      return finishOnboarding();
    case 'pair':
      return doPair();
    case 'restore':
      return doRestore();
    case 'enable-sharing':
      return enableSharing();
    case 'show-pairing':
      return showPairing();
    case 'copy-pairing': {
      const ok = await copyText(el.dataset.text);
      toast(ok ? 'Copied' : 'Could not copy. Press and hold the code to copy it.');
      return;
    }
    case 'share-pairing':
      return sharePairing(el.dataset.text);
    case 'reset-partner':
      return resetPartner();
    case 'disable-sharing':
      return disableSharing();
    case 'show-recovery':
      return showRecovery();
    case 'export':
      return exportBackup();
    case 'import':
      return document.getElementById('import-file').click();
    case 'set-pin':
      app.pin = { mode: 'set', entered: '', first: '', error: '' };
      return render();
    case 'cancel-pin':
      app.pin = null;
      return render();
    case 'remove-pin': {
      const ok = await confirmDialog({ title: 'Remove PIN?', body: 'The app will open without a PIN.', ok: 'Remove' });
      if (!ok) return;
      app.state.lock = null;
      app.persist();
      toast('PIN removed');
      return render();
    }
    case 'forgot-pin':
      return forgotPin();
    case 'wipe':
      return wipeAll();
    case 'partner-refresh':
      return refreshPartner(true);
    case 'partner-recode':
      return partnerRecode();
    case 'unpair':
      return unpair();
    case 'rem-on':
      return remindersOn();
    case 'rem-off': {
      const ok = await confirmDialog({ title: 'Turn off reminders?', body: 'This phone will stop getting Bloom notifications.', ok: 'Turn off' });
      if (!ok) return;
      try {
        await rem.turnOff(app);
        toast('Reminders turned off');
      } catch (err) {
        toast(syncErrorText(err), 4500);
      }
      return render();
    }
    case 'rem-add':
      return openSheet(V.reminderEditor(app));
    case 'rem-save': {
      const text = document.getElementById('rem-text').value.trim();
      if (!text) {
        toast('Type a message for the reminder.');
        document.getElementById('rem-text').focus();
        return;
      }
      const event = document.getElementById('rem-event').value;
      const offset = Number(document.getElementById('rem-offset').value);
      const time = document.getElementById('rem-time').value.slice(0, 5);
      if (rem.get(app).prefs.custom.length >= 20) {
        toast('You can have up to 20 of your own reminders.');
        return;
      }
      rem.updatePrefs(app, (p) => {
        // Left at the usual time, it follows "Send at" if that changes later.
        p.custom.push({ id: Math.random().toString(36).slice(2, 10), text, event, offset, time: time && time !== p.time ? time : null });
      });
      closeSheet();
      toast('Reminder added');
      return render();
    }
    case 'rem-delete': {
      const ok = await confirmDialog({ title: 'Delete this reminder?', ok: 'Delete', danger: true });
      if (!ok) return;
      rem.updatePrefs(app, (p) => { p.custom = p.custom.filter((c) => c.id !== el.dataset.id); });
      return render();
    }
    default:
  }
});

// Keyboard access for card-like buttons.
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && sheetIsOpen()) closeSheet();
  if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.matches('[role="button"][data-action]')) {
    ev.preventDefault();
    ev.target.click();
  }
  if (app.locked || app.pin) {
    if (/^\d$/.test(ev.key)) onPinKey(ev.key);
    if (ev.key === 'Backspace') onPinKey('del');
  }
});

// Text inputs in the day editor save without re-rendering (keeps focus).
// Typing is saved shortly after it stops, and right away before anything
// redraws the day (so a tap on a chip can never undo what was typed).
let pendingInput = null; // { timer, date, field, value }
function flushInput() {
  if (!pendingInput) return;
  const { timer, date, field, value } = pendingInput;
  clearTimeout(timer);
  pendingInput = null;
  const cur = (app.state.days[date] || {})[field] || '';
  if (cur !== value) editDay(date, (e) => { e[field] = value; });
}

let nameTimer = null;
let pendingName = null;
function flushName() {
  if (pendingName === null) return;
  clearTimeout(nameTimer);
  const v = pendingName;
  pendingName = null;
  if (app.state.profile.name !== v) app.change((st) => { st.profile.name = v; });
}

document.addEventListener('input', (ev) => {
  const t = ev.target;
  if (t.dataset.input && app.sheetDate) {
    if (pendingInput) clearTimeout(pendingInput.timer);
    pendingInput = { date: app.sheetDate, field: t.dataset.input, value: t.value, timer: setTimeout(flushInput, 400) };
  }
  if (t.dataset.ob) captureOnboardInputs();
  if (t.dataset.setting === 'name') {
    clearTimeout(nameTimer);
    pendingName = t.value.trim().slice(0, 40);
    nameTimer = setTimeout(flushName, 400);
  }
});

document.addEventListener('change', (ev) => {
  const t = ev.target;
  if (t.dataset.input && app.sheetDate) flushInput(); // the field lost focus
  if (t.dataset.toggle === 'share') {
    app.change((st) => { st.share[t.dataset.key] = t.checked; });
    toast(t.checked ? 'Now shared with your partner' : 'No longer shared');
  }
  if (t.dataset.toggle === 'rem') {
    rem.updatePrefs(app, (p) => { p.builtins[t.dataset.key] = t.checked; });
  }
  if (t.dataset.rem === 'time' && t.value) {
    rem.updatePrefs(app, (p) => { p.time = t.value.slice(0, 5); });
    // Not straight away: some phones send this while the time wheel is still open.
    bgRender();
  }
  if (t.id === 'rem-event') {
    t.closest('.rem-when').classList.toggle('daily', t.value === 'daily');
  }
  if (t.dataset.toggle === 'profile') {
    app.change((st) => { st.profile[t.dataset.key] = t.checked; });
  }
  if (t.dataset.ob) captureOnboardInputs();
  if (t.id === 'import-file' && t.files && t.files[0]) importBackup(t.files[0]);
});

function captureOnboardInputs() {
  for (const el of document.querySelectorAll('[data-ob]')) {
    const k = el.dataset.ob;
    app.onboard[k] = el.type === 'checkbox' ? el.checked : el.value;
  }
}

// ---------- Onboarding ----------

function finishOnboarding() {
  captureOnboardInputs();
  const o = app.onboard;
  const today = app.today();
  if (o.lastStart && o.lastStart > today) {
    toast("That date is in the future. Pick the day your last period started, or leave it empty.", 4500);
    return;
  }
  app.state = normalize({
    ...defaultState(),
    role: 'owner',
    profile: { name: o.name.trim(), offBirthControl: !!o.offBirthControl },
    settings: { cycleLength: o.cycleLength, periodLength: o.periodLength, lutealLength: 14 },
  });
  let added = false;
  if (o.lastStart && o.lastStart <= today) {
    for (let i = 0; i < o.periodLength; i++) {
      const d = addDays(o.lastStart, i);
      if (d > today) break;
      app.state.days[d] = { flow: 'medium' };
      added = true;
    }
  }
  app.state.updatedAt = new Date().toISOString();
  app.persist();
  app.view = 'today';
  render();
  window.scrollTo(0, 0);
  if (added) toast('Period days added. You can adjust them on the calendar.', 4000);
}

async function doPair() {
  captureOnboardInputs();
  const code = app.onboard.code.trim();
  if (!sync.parsePairingCode(code)) {
    toast("That doesn't look like a partner code. Copy the whole code and try again.", 4500);
    return;
  }
  if (!sync.isConfigured()) {
    toast('Sharing is not set up in this copy of the app.', 4000);
    return;
  }
  app.busy = true;
  render();
  try {
    const partner = await sync.pairWith(code);
    const old = app.state;
    if (old.partner && old.reminders && old.reminders.on) {
      // This phone was connected before (a new link opened over it): stop
      // the old connection's reminders so they don't arrive twice.
      old.role = 'partner';
      await rem.turnOff(app, { quiet: true });
    }
    const keptPrefs = app.keptReminderPrefs || (old.reminders && old.reminders.prefs) || null;
    app.keptReminderPrefs = null;
    app.state = normalize({
      ...defaultState(), role: 'partner', partner, lock: old.lock,
      reminders: keptPrefs ? { on: false, prefs: keptPrefs } : null,
    });
    app.state.partner = partner;
    app.persist();
    app.view = 'today';
    history.replaceState(null, '', location.pathname);
    toast(`Connected to ${app.partnerName()}'s cycle`);
  } catch (err) {
    toast(syncErrorText(err), 5000);
  } finally {
    app.busy = false;
    render();
  }
}

async function doRestore() {
  captureOnboardInputs();
  app.busy = true;
  render();
  try {
    const restored = await sync.restoreFromRecovery(app.onboard.recovery);
    app.state = restored;
    app.persist();
    app.view = 'today';
    toast('Your data is restored');
    sync.pushNow(app).catch(() => {});
  } catch (err) {
    toast(syncErrorText(err), 5000);
  } finally {
    app.busy = false;
    render();
  }
}

function syncErrorText(err) {
  switch (err && err.code) {
    case 'network': return 'No internet connection. Try again when you\'re online.';
    case 'badcode': return err.message;
    case 'revoked': return 'That code no longer works. Ask for a new one.';
    case 'notfound': return 'Nothing was found for that code.';
    case 'auth': return 'That code has expired or is not valid.';
    case 'config': return 'Sharing is not set up in this copy of the app.';
    case 'permission': return 'Notifications weren\'t allowed. You can turn them on in your phone\'s Settings → Notifications → Bloom.';
    case 'notready': return 'Reminders aren\'t switched on for this app yet. Please try again later.';
    default: return 'Something went wrong. Please try again.';
  }
}

// ---------- Sharing (owner) ----------

async function enableSharing() {
  const ok = await confirmDialog({
    title: 'Share with your partner?',
    body: 'Your data will be encrypted on this phone and backed up online. Only phones with your partner code (or your recovery code) can unlock it. You can choose what your partner sees, and turn sharing off at any time.',
    ok: 'Turn on sharing',
  });
  if (!ok) return;
  app.busy = true;
  try {
    await sync.enableSharing(app);
    app.busy = false;
    render();
    showPairing();
  } catch (err) {
    app.busy = false;
    if (app.state.sync && !app.state.sync.lastSyncedAt) {
      // Keep the set-up; it will finish uploading when back online.
      render();
      toast(syncErrorText(err), 4500);
      if (err.code === 'network' || err.code === 'server') return;
    }
    toast(syncErrorText(err), 4500);
    render();
  } finally {
    app.busy = false;
  }
}

function pairingLink(code) {
  return `${location.origin}${location.pathname}#pair=${encodeURIComponent(code)}`;
}

function qrSvg(text) {
  /* global qrcode */
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
}

function showPairing() {
  const s = app.state.sync;
  if (!s || app.locked) return;
  const code = sync.pairingCode(s);
  const link = pairingLink(code);
  openSheet(`
    <div class="sheet-head"><span></span><div class="sheet-title"><h2>Partner code</h2></div>
      <button class="icon-btn" data-action="close-sheet" aria-label="Close">${icon('close')}</button></div>
    <div class="sheet-body center">
      <p class="muted">Have your partner scan this with their phone's camera, or send them the link.</p>
      <div class="qr">${qrSvg(link)}</div>
      <div class="btn-row center">
        ${navigator.share ? `<button class="btn primary" data-action="share-pairing" data-text="${esc(link)}">${icon('share')} Send link</button>` : ''}
        <button class="btn secondary" data-action="copy-pairing" data-text="${esc(link)}">Copy link</button>
      </div>
      <details class="code-box"><summary>Show code as text</summary><code>${esc(code)}</code>
        <button class="btn ghost small" data-action="copy-pairing" data-text="${esc(code)}">Copy code</button></details>
      <p class="hint">On iPhone, your partner should add Bloom to their Home Screen, open it, choose "I have a partner code" and paste the link.</p>
      <p class="hint">Anyone with this code can see what you share. If it gets sent to the wrong person, use <b>Reset partner code</b>.</p>
    </div>`);
}

async function sharePairing(link) {
  try {
    await navigator.share({ title: 'Bloom partner link', text: 'Open this to see my cycle in Bloom:', url: link });
  } catch { /* cancelled */ }
}

async function resetPartner() {
  const ok = await confirmDialog({
    title: 'Reset partner code?',
    body: 'The current code stops working right away. Your partner will need the new code to keep seeing your cycle.',
    ok: 'Reset code',
    danger: true,
  });
  if (!ok) return;
  try {
    await sync.resetPartnerAccess(app);
    render();
    showPairing();
  } catch (err) {
    toast(syncErrorText(err), 4500);
  }
}

async function disableSharing() {
  const ok = await confirmDialog({
    title: 'Stop sharing?',
    body: 'Your partner will lose access, and the encrypted online copy will be deleted. Everything stays on this phone. Your recovery code will stop working.',
    ok: 'Stop sharing',
    danger: true,
  });
  if (!ok) return;
  try {
    await rem.turnOff(app, { quiet: true });
    await sync.disableSharing(app);
    toast('Sharing turned off');
  } catch (err) {
    toast(syncErrorText(err), 4500);
  }
  render();
}

async function showRecovery() {
  const ok = await confirmDialog({
    title: 'Show recovery code?',
    body: 'This code unlocks <b>all</b> of your data, so keep it private.',
    ok: 'Show it',
  });
  if (!ok || app.locked || !app.state.sync) return;
  if (!sync.recoveryCode(app.state.sync)) {
    try {
      await sync.saveRecovery(app);
    } catch (err) {
      toast(err.code === 'network'
        ? 'Connect to the internet to get your recovery code.'
        : "Couldn't create your recovery code. Please try again later.", 4500);
      return;
    }
    if (app.locked || !app.state.sync) return;
  }
  const code = sync.recoveryCode(app.state.sync);
  openSheet(`
    <div class="sheet-head"><span></span><div class="sheet-title"><h2>Recovery code</h2></div>
      <button class="icon-btn" data-action="close-sheet" aria-label="Close">${icon('close')}</button></div>
    <div class="sheet-body center">
      <p class="muted">Write this down or save it somewhere off this phone. On a new phone, open Bloom and choose <b>Restore from recovery code</b>.</p>
      <div class="short-code" aria-label="${esc(code.split('').join(' '))}">${esc(code)}</div>
      <p class="hint">No zeros, ones, O's or I's, so there's nothing to mix up. Capitals don't matter.</p>
      <div class="btn-row center"><button class="btn secondary" data-action="copy-pairing" data-text="${esc(code)}">Copy code</button></div>
    </div>`);
}

// ---------- Reminders ----------

async function remindersOn() {
  app.busy = true;
  render();
  try {
    await rem.turnOn(app); // asks for permission first, while the tap still counts
    toast('Reminders are on');
  } catch (err) {
    toast(err.code ? syncErrorText(err) : "Couldn't turn on reminders on this phone.", 5000);
  } finally {
    app.busy = false;
    render();
  }
}

// ---------- Backup files ----------

async function exportBackup() {
  const data = JSON.stringify(exportable(app.state), null, 1);
  const name = `bloom-backup-${app.today()}.json`;
  const file = new File([data], name, { type: 'application/json' });
  if (navigator.canShare && navigator.canShare({ files: [file] }) && /iPhone|iPad|Android/i.test(navigator.userAgent)) {
    try {
      await navigator.share({ files: [file], title: 'Bloom backup' });
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  toast('Backup saved');
}

async function importBackup(file) {
  let raw;
  try {
    raw = JSON.parse(await file.text());
  } catch {
    toast("That file isn't a Bloom backup.", 4000);
    return;
  }
  if (!raw || raw.app !== 'bloom' || typeof raw.days !== 'object') {
    toast("That file isn't a Bloom backup.", 4000);
    return;
  }
  const incoming = normalize({ ...raw, role: 'owner' });
  const n = Object.keys(incoming.days).length;
  const had = app.state.role === 'owner' && Object.keys(app.state.days).length > 0;
  const ok = await confirmDialog({
    title: 'Restore this backup?',
    body: `It has ${n} logged day${n === 1 ? '' : 's'}${raw.exportedAt ? ` and was saved on ${esc(new Date(raw.exportedAt).toLocaleDateString())}` : ''}.${had ? ' It will <b>replace</b> what is on this phone now.' : ''}`,
    ok: 'Restore',
    danger: had,
  });
  document.getElementById('import-file').value = '';
  if (!ok) return;
  const keep = app.state.role === 'owner'
    ? { sync: app.state.sync, lock: app.state.lock, reminders: app.state.reminders }
    : { sync: null, lock: app.state.lock };
  app.state = { ...incoming, ...keep, role: 'owner', partner: null };
  app.change(() => {});
  app.view = 'today';
  closeSheet();
  render();
  toast('Backup restored');
}

// ---------- PIN ----------

async function onPinKey(k) {
  const p = app.pin || (app.locked ? (app.pin = { mode: 'unlock', entered: '', error: '' }) : null);
  if (!p || p.checking) return;
  if (k === 'del') {
    p.entered = p.entered.slice(0, -1);
    p.error = '';
    return render();
  }
  if (p.entered.length >= 4) return;
  p.entered += k;
  p.error = '';
  render();
  if (p.entered.length < 4) return;

  if (p.mode === 'unlock') {
    p.checking = true;
    const { hash } = await hashPin(p.entered, app.state.lock.salt);
    p.checking = false;
    if (hash === app.state.lock.hash) {
      app.locked = false;
      app.pin = null;
      render();
      afterUnlock();
    } else {
      p.entered = '';
      p.error = 'Wrong PIN. Try again.';
      render();
    }
  } else if (p.mode === 'set') {
    app.pin = { mode: 'confirm', entered: '', first: p.entered, error: '' };
    setTimeout(render, 120);
  } else if (p.mode === 'confirm') {
    if (p.entered !== p.first) {
      app.pin = { mode: 'set', entered: '', first: '', error: "PINs didn't match. Try again." };
      return render();
    }
    p.checking = true;
    app.state.lock = await hashPin(p.entered);
    app.persist();
    app.pin = null;
    render();
    toast('PIN set');
  }
}

async function forgotPin() {
  const ok = await confirmDialog({
    title: 'Forgot your PIN?',
    body: 'The PIN can\'t be recovered. You can reset the app, which <b>deletes all data on this phone</b>. If you turned on sharing, you can then bring everything back with your recovery code.',
    ok: 'Delete & reset',
    danger: true,
  });
  if (!ok) return;
  const ok2 = await confirmDialog({ title: 'Are you sure?', body: 'This can\'t be undone.', ok: 'Delete everything', danger: true });
  if (!ok2) return;
  await rem.turnOff(app, { quiet: true });
  resetApp();
}

// ---------- Danger zone ----------

async function wipeAll() {
  const ok = await confirmDialog({
    title: 'Delete all data?',
    body: `Everything logged on this phone will be erased.${app.state.sync ? ' Partner sharing will also be turned off and the online copy deleted.' : ''} Consider saving a backup file first.`,
    ok: 'Delete everything',
    danger: true,
  });
  if (!ok) return;
  if (app.state.sync) {
    try {
      await sync.disableSharing(app);
    } catch {
      const anyway = await confirmDialog({
        title: "Couldn't reach the internet",
        body: 'Sharing could not be turned off online, so your partner would keep seeing the last shared data. Delete from this phone anyway?',
        ok: 'Delete anyway',
        danger: true,
      });
      if (!anyway) return;
    }
  }
  await rem.turnOff(app, { quiet: true });
  resetApp();
}

function resetApp() {
  clearTimeout(nameTimer);
  pendingName = null;
  if (pendingInput) clearTimeout(pendingInput.timer);
  pendingInput = null;
  wipe();
  sync.forgetSession();
  app.state = defaultState();
  app.locked = false;
  app.pin = null;
  app.view = 'today';
  app.onboard.step = 'welcome';
  closeSheet();
  render();
}

// ---------- Partner ----------

async function refreshPartner(manual = false) {
  const p = app.state.partner;
  if (!p || app.refreshing) return;
  app.refreshing = true;
  if (manual) render();
  try {
    await sync.fetchPartnerData(p);
    p.error = null;
    rem.refresh(app); // her schedule or name may have changed
    if (manual) toast('Up to date');
  } catch (err) {
    p.error = err.code;
    if (manual || err.code === 'revoked') toast(syncErrorText(err), 4500);
  } finally {
    app.refreshing = false;
    app.persist({ silent: true });
    bgRender();
  }
}

async function partnerRecode() {
  const ok = await confirmDialog({
    title: 'Enter a new code?',
    body: 'Use this if she reset her partner code.',
    ok: 'Continue',
  });
  if (!ok) return;
  await rem.turnOff(app, { quiet: true });
  // Her reminder choices carry over to the new connection.
  app.keptReminderPrefs = (app.state.reminders && app.state.reminders.prefs) || null;
  const lock = app.state.lock;
  app.state = defaultState();
  app.state.lock = lock;
  app.persist();
  app.onboard.step = 'pair';
  app.onboard.code = '';
  render();
}

async function unpair() {
  const ok = await confirmDialog({
    title: 'Disconnect this phone?',
    body: "You'll stop seeing her cycle here. She can send you a new code later.",
    ok: 'Disconnect',
    danger: true,
  });
  if (!ok) return;
  await rem.turnOff(app, { quiet: true });
  resetApp();
}

// ---------- Startup & lifecycle ----------

function afterUnlock() {
  if (app.state.role === 'partner') refreshPartner();
  else if (app.state.sync && app.state.sync.dirty) sync.pushNow(app).catch(() => {});
  else if (app.state.sync) sync.saveEvents(app).catch(() => {});
  rem.refresh(app, 2000);
}

function handlePairLink() {
  const m = location.hash.match(/pair=([^&]+)/);
  if (!m) return;
  const code = decodeURIComponent(m[1]);
  if (app.state.role === 'owner') {
    toast('This phone is already tracking a cycle. Partner codes are for your partner\'s phone.', 5000);
    history.replaceState(null, '', location.pathname);
    return;
  }
  if (app.state.role === 'partner' && app.state.partner && sync.parsePairingCode(code)?.docId === app.state.partner.docId) {
    history.replaceState(null, '', location.pathname);
    return;
  }
  app.state.role = null;
  app.onboard.step = 'pair';
  app.onboard.code = code;
}

let hiddenAt = null;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    hiddenAt = Date.now();
    // Save anything half-typed: the phone may close the app in the background.
    flushInput();
    flushName();
    if (app.state.sync && app.state.sync.dirty) sync.pushNow(app).catch(() => {});
    return;
  }
  const away = hiddenAt ? Date.now() - hiddenAt : 0;
  hiddenAt = null;
  // A new version was downloaded while the app was open: load it now,
  // between uses, rather than in the middle of logging something.
  if (updateReady && away > 1000 && !sheetIsOpen()) {
    flushInput();
    flushName();
    location.reload();
    return;
  }
  if (app.state.lock && away > LOCK_AFTER_MS) {
    app.locked = true;
    app.pin = { mode: 'unlock', entered: '', error: '' };
    cancelDialog();
    flushInput();
    closeSheet();
  }
  if (!app.locked) {
    if (app.state.role === 'partner') {
      const p = app.state.partner;
      if (!p.fetchedAt || Date.now() - new Date(p.fetchedAt).getTime() > 60000) refreshPartner();
    }
  }
  if (app.locked) render();
  else bgRender();
});

window.addEventListener('online', () => {
  if (app.state.sync && app.state.sync.dirty) sync.pushNow(app).catch(() => {});
  if (app.state.role === 'partner') refreshPartner();
});

setInterval(() => {
  if (!document.hidden && !app.locked && app.state.role === 'partner') refreshPartner();
}, PARTNER_REFRESH_MS);

// Keep "today" right if the app is left open past midnight.
let shownDay = todayISO();
setInterval(() => {
  const t = todayISO();
  if (t === shownDay) return;
  shownDay = t;
  bgRender();
}, 30 * 1000);

function start() {
  handlePairLink();
  if (app.state.lock) {
    app.locked = true;
    app.pin = { mode: 'unlock', entered: '', error: '' };
  }
  render();
  if (!app.locked) afterUnlock();
  try {
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  } catch { /* not available (e.g. in a sandboxed preview) */ }
  try {
    registerServiceWorker();
  } catch { /* not available (e.g. in a sandboxed preview) */ }
}

let updateReady = false;
function registerServiceWorker() {
  if ('serviceWorker' in navigator && location.protocol !== 'file:' && !window.__BLOOM_NO_SW__) {
    navigator.serviceWorker.register('sw.js').then((reg) => {
      reg.addEventListener('updatefound', () => {
        const nw = reg.installing;
        if (!nw) return;
        nw.addEventListener('statechange', () => {
          if (nw.state === 'installed' && navigator.serviceWorker.controller) updateReady = true;
        });
      });
    }).catch(() => {});
  }
}

start();
