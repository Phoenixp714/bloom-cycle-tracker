// Push reminders. Each phone that turns reminders on saves a small record
// online: its push address, time zone and reminder choices. The reminder
// sender (GitHub Actions, hourly) matches those against her upcoming dates
// and sends the notifications.

import * as fb from './firebase.js';
import * as sync from './sync.js';
import { randomId, b64uDecode } from './crypto.js';
import { cleanPrefs, defaultPrefs } from './schedule.js';

let saveTimer = null;
let saving = null;
let saveAgain = false;

export function role(app) {
  return app.state.role === 'partner' ? 'partner' : 'owner';
}

// The phone's reminder state, created on first use.
export function get(app) {
  if (!app.state.reminders) {
    app.state.reminders = { on: false, subId: null, prefs: defaultPrefs(role(app)), savedHash: null, error: null };
  }
  return app.state.reminders;
}

// 'ok', 'install' (iPhone, not opened from the Home Screen) or 'unsupported'.
export function support() {
  const ok = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  if (ok) return 'ok';
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = window.navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
  return ios && !standalone ? 'install' : 'unsupported';
}

export function permission() {
  return 'Notification' in window ? Notification.permission : 'default';
}

// Why reminders can't be turned on yet, or null.
export function blocker(app) {
  const s = support();
  if (s !== 'ok') return s;
  if (!sync.isConfigured()) return 'config';
  if (role(app) === 'owner' && !app.state.sync) return 'sharing';
  if (role(app) === 'partner') {
    const d = app.state.partner && app.state.partner.data;
    if (!d || !d.eventsId) return 'waiting';
  }
  return null;
}

function eventsId(app) {
  if (role(app) === 'owner') return (app.state.sync && app.state.sync.eventsId) || null;
  const d = app.state.partner && app.state.partner.data;
  return (d && d.eventsId) || null;
}

function uid(app) {
  return role(app) === 'owner' ? app.state.sync && app.state.sync.uid : app.state.partner && app.state.partner.uid;
}

function timeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

async function pushSubscription(vapidPublic, { create }) {
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  const key = b64uDecode(vapidPublic);
  if (sub && sub.options && sub.options.applicationServerKey) {
    const cur = new Uint8Array(sub.options.applicationServerKey);
    if (cur.length !== key.length || cur.some((b, i) => b !== key[i])) {
      await sub.unsubscribe();
      sub = null;
    }
  }
  if (!sub && create) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  return sub;
}

function record(app, sub) {
  const r = get(app);
  const j = sub.toJSON();
  return {
    owner: uid(app),
    role: role(app),
    eventsId: eventsId(app),
    tz: timeZone(),
    prefs: cleanPrefs(r.prefs, role(app)),
    name: role(app) === 'partner' ? app.partnerName() : '',
    push: { endpoint: j.endpoint, keys: { p256dh: j.keys.p256dh, auth: j.keys.auth } },
  };
}

let cachedKey = null;
async function vapidKey(session) {
  if (cachedKey) return cachedKey;
  try {
    const cfg = await fb.getDoc(session, 'config/push');
    if (cfg.vapidPublic) return (cachedKey = cfg.vapidPublic);
  } catch (err) {
    if (err.code !== 'notfound') throw err;
  }
  throw new fb.SyncError('notready', 'Reminders are not set up yet');
}

// Saves this phone's record if anything changed since the last save.
async function save(app, { create = false } = {}) {
  const r = get(app);
  if (!r.on && !create) return;
  const session = await sync.sessionFor(app);
  const key = await vapidKey(session);
  if (!r.on && !create) return; // turned off meanwhile
  const sub = await pushSubscription(key, { create: true });
  const rec = record(app, sub);
  const hash = JSON.stringify(rec);
  if (hash === r.savedHash && !create) return;
  if (!r.on && !create) return;
  if (!r.subId) r.subId = randomId(24);
  await fb.putDoc(session, `subs/${r.subId}`, { ...rec, updated: new Date().toISOString() });
  r.savedHash = hash;
  r.error = null;
  app.persist({ silent: true });
}

// Turns reminders on. Must be called straight from a tap (iPhone rule).
export async function turnOn(app) {
  const asked = Notification.requestPermission();
  const perm = await asked;
  if (perm !== 'granted') throw new fb.SyncError('permission', 'Notifications were not allowed');
  const r = get(app);
  await save(app, { create: true });
  r.on = true;
  app.persist({ silent: true });
}

export async function turnOff(app, { quiet = false } = {}) {
  const r = app.state.reminders;
  if (!r) return;
  clearTimeout(saveTimer);
  const wasOn = r.on;
  r.on = false; // stops any save that is in flight from writing again
  if (saving) await saving.catch(() => {});
  clearTimeout(saveTimer);
  try {
    if (r.subId && uid(app)) {
      const session = await sync.sessionFor(app);
      await fb.deleteDoc(session, `subs/${r.subId}`);
    }
  } catch (err) {
    if (!quiet) {
      r.on = wasOn;
      throw err;
    }
  }
  // Even if the record couldn't be deleted (offline), ending the push
  // subscription stops the notifications: the sender then drops the record.
  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = reg && reg.pushManager && await reg.pushManager.getSubscription();
      if (sub) await sub.unsubscribe();
    }
  } catch (err) {
    if (!quiet) {
      r.on = wasOn;
      throw err;
    }
  }
  r.on = false;
  r.subId = null;
  r.savedHash = null;
  r.error = null;
  app.persist({ silent: true });
}

// Saves changes soon (settings edits, new dates, new partner data).
export function refresh(app, delay = 800) {
  const r = app.state.reminders;
  if (!r || !r.on || blocker(app) === 'sharing') return;
  if (permission() !== 'granted') return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    if (saving) {
      saveAgain = true; // saved right after the current upload
      return;
    }
    saving = save(app);
    try {
      await saving;
    } catch (err) {
      r.error = err.code || 'server';
      app.persist({ silent: true });
      saveTimer = setTimeout(() => refresh(app, 0), err.code === 'network' ? 30000 : 120000);
    } finally {
      saving = null;
      if (saveAgain) {
        saveAgain = false;
        refresh(app, 0);
      }
    }
  }, delay);
}

export function updatePrefs(app, fn) {
  const r = get(app);
  fn(r.prefs);
  r.prefs = cleanPrefs(r.prefs, role(app));
  app.persist();
  refresh(app);
}
