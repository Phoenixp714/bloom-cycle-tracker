// Local storage of all app data. Everything lives on this phone; the sync
// module only ever uploads encrypted copies.

import { isValidISO } from './dates.js';
import { cleanPrefs } from './schedule.js';

const KEY = 'bloom.state.v1';
const PREV_KEY = 'bloom.state.v1.prev';
export const SCHEMA_VERSION = 1;

export const FLOWS = ['spotting', 'light', 'medium', 'heavy'];
export const SYMPTOMS = ['cramps', 'headache', 'bloating', 'tender breasts', 'acne', 'back pain',
  'fatigue', 'nausea', 'cravings', 'insomnia'];
export const MOODS = ['happy', 'calm', 'energetic', 'sensitive', 'irritable', 'anxious', 'sad', 'low energy'];
export const DISCHARGE = ['dry', 'sticky', 'creamy', 'watery', 'egg white'];
export const SEX = ['protected', 'unprotected'];

export function defaultState() {
  return {
    version: SCHEMA_VERSION,
    role: null, // 'owner' | 'partner'
    profile: { name: '', offBirthControl: false },
    settings: { cycleLength: 28, periodLength: 5, lutealLength: 14 },
    days: {},
    share: { moods: true, symptoms: true, notes: false, sex: false, body: false },
    sync: null, // owner: { uid, refreshToken, ownerDocId, ownerKey, partnerDocId, partnerKey, lastSyncedAt, dirty }
    partner: null, // partner: { uid, refreshToken, ownerUid, docId, key, data, fetchedAt }
    lock: null, // { salt, hash }
    reminders: null, // { on, subId, prefs, savedHash }
    updatedAt: null,
  };
}

function clampInt(v, lo, hi, dflt) {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
}

function cleanList(list, allowed) {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.filter((x) => allowed.includes(x)))];
}

// Validates and normalizes one day's entry. Returns null if it is empty.
export function cleanEntry(e) {
  if (!e || typeof e !== 'object') return null;
  const out = {};
  if (FLOWS.includes(e.flow)) out.flow = e.flow;
  const symptoms = cleanList(e.symptoms, SYMPTOMS);
  if (symptoms.length) out.symptoms = symptoms;
  const moods = cleanList(e.moods, MOODS);
  if (moods.length) out.moods = moods;
  if (DISCHARGE.includes(e.discharge)) out.discharge = e.discharge;
  if (SEX.includes(e.sex)) out.sex = e.sex;
  if (typeof e.note === 'string' && e.note.trim()) out.note = e.note.slice(0, 2000);
  return Object.keys(out).length ? out : null;
}

export function cleanDays(days) {
  const out = {};
  if (!days || typeof days !== 'object') return out;
  for (const [date, e] of Object.entries(days)) {
    if (!isValidISO(date)) continue;
    const c = cleanEntry(e);
    if (c) out[date] = c;
  }
  return out;
}

// Brings any stored or imported object up to the current shape.
export function normalize(raw) {
  const s = defaultState();
  if (!raw || typeof raw !== 'object') return s;
  s.role = raw.role === 'owner' || raw.role === 'partner' ? raw.role : null;
  if (raw.profile) {
    s.profile.name = typeof raw.profile.name === 'string' ? raw.profile.name.slice(0, 40) : '';
    s.profile.offBirthControl = !!raw.profile.offBirthControl;
  }
  if (raw.settings) {
    s.settings.cycleLength = clampInt(raw.settings.cycleLength, 15, 90, 28);
    s.settings.periodLength = clampInt(raw.settings.periodLength, 1, 15, 5);
    s.settings.lutealLength = clampInt(raw.settings.lutealLength, 8, 18, 14);
  }
  s.days = cleanDays(raw.days);
  if (raw.share) for (const k of Object.keys(s.share)) if (k in raw.share) s.share[k] = !!raw.share[k];
  if (raw.sync && typeof raw.sync === 'object' && raw.sync.uid) s.sync = { ...raw.sync };
  if (raw.partner && typeof raw.partner === 'object' && raw.partner.docId) s.partner = { ...raw.partner };
  if (raw.lock && raw.lock.salt && raw.lock.hash) s.lock = { salt: raw.lock.salt, hash: raw.lock.hash };
  const r = raw.reminders;
  if (r && typeof r === 'object') {
    s.reminders = {
      on: !!r.on,
      subId: typeof r.subId === 'string' ? r.subId : null,
      prefs: cleanPrefs(r.prefs, s.role === 'partner' ? 'partner' : 'owner'),
      savedHash: typeof r.savedHash === 'string' ? r.savedHash : null,
      error: null,
    };
  }
  s.updatedAt = raw.updatedAt || null;
  return s;
}

export function load() {
  for (const k of [KEY, PREV_KEY]) {
    try {
      const txt = localStorage.getItem(k);
      if (txt) return normalize(JSON.parse(txt));
    } catch (err) {
      console.error('Could not read saved data from', k, err);
    }
  }
  return defaultState();
}

// Returns true if saved. Keeps the previous good copy as a fallback.
export function save(state) {
  try {
    const txt = JSON.stringify(state);
    const old = localStorage.getItem(KEY);
    if (old && old !== txt) localStorage.setItem(PREV_KEY, old);
    localStorage.setItem(KEY, txt);
    return true;
  } catch (err) {
    console.error('Save failed', err);
    return false;
  }
}

export function wipe() {
  localStorage.removeItem(KEY);
  localStorage.removeItem(PREV_KEY);
}

// The part of the owner's data that is backed up / synced.
export function exportable(state) {
  return {
    app: 'bloom',
    version: SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    profile: state.profile,
    settings: state.settings,
    days: state.days,
    share: state.share,
  };
}

// What the partner is allowed to see.
export function partnerView(state) {
  const sh = state.share;
  const days = {};
  for (const [date, e] of Object.entries(state.days)) {
    const o = {};
    if (e.flow) o.flow = e.flow;
    if (sh.moods && e.moods) o.moods = e.moods;
    if (sh.symptoms && e.symptoms) o.symptoms = e.symptoms;
    if (sh.notes && e.note) o.note = e.note;
    if (sh.sex && e.sex) o.sex = e.sex;
    if (sh.body && e.discharge) o.discharge = e.discharge;
    if (Object.keys(o).length) days[date] = o;
  }
  return {
    version: SCHEMA_VERSION,
    name: state.profile.name,
    offBirthControl: state.profile.offBirthControl,
    settings: state.settings,
    share: state.share,
    days,
    eventsId: (state.sync && state.sync.eventsId) || null,
    updatedAt: state.updatedAt,
  };
}
