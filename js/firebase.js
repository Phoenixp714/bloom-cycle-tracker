// Minimal Firebase client over REST (anonymous auth + Firestore documents).
// No SDK needed, which keeps the app small and fully cacheable offline.

import { FIREBASE } from '../config.js';

// Tests can point the app at the local Firebase emulators.
const EMU = globalThis.__BLOOM_EMULATOR__ || null;

export class SyncError extends Error {
  constructor(code, message) {
    super(message || code);
    this.code = code; // 'config' | 'network' | 'auth' | 'denied' | 'notfound' | 'server'
  }
}

export function isConfigured() {
  return !!(FIREBASE.apiKey && FIREBASE.projectId);
}

function authUrl(path) {
  const base = EMU ? `${EMU.auth}/identitytoolkit.googleapis.com` : 'https://identitytoolkit.googleapis.com';
  return `${base}/v1/${path}?key=${encodeURIComponent(FIREBASE.apiKey)}`;
}

function tokenUrl() {
  const base = EMU ? `${EMU.auth}/securetoken.googleapis.com` : 'https://securetoken.googleapis.com';
  return `${base}/v1/token?key=${encodeURIComponent(FIREBASE.apiKey)}`;
}

function docUrl(path) {
  const base = EMU ? EMU.firestore : 'https://firestore.googleapis.com';
  return `${base}/v1/projects/${encodeURIComponent(FIREBASE.projectId)}/databases/(default)/documents/${path}`;
}

async function request(url, opts) {
  if (!isConfigured()) throw new SyncError('config', 'Sync is not set up');
  let res;
  try {
    res = await fetch(url, { cache: 'no-store', ...opts });
  } catch (err) {
    throw new SyncError('network', 'No connection');
  }
  if (res.ok) return res.status === 204 ? null : res.json();
  let detail = '';
  try {
    const body = await res.json();
    detail = (body.error && (body.error.message || body.error.status)) || '';
  } catch { /* ignore */ }
  if (res.status === 404) throw new SyncError('notfound', detail);
  if (res.status === 401) throw new SyncError('auth', detail);
  if (res.status === 403) throw new SyncError('denied', detail);
  if (res.status === 400 && /TOKEN|USER|CREDENTIAL/i.test(detail)) throw new SyncError('auth', detail);
  throw new SyncError('server', `${res.status} ${detail}`);
}

function sessionFrom(uid, idToken, refreshToken, expiresIn) {
  return {
    uid,
    idToken,
    refreshToken,
    // Refresh a minute early.
    expiresAt: Date.now() + (Number(expiresIn) || 3600) * 1000 - 60000,
  };
}

export async function signUpAnonymous() {
  const r = await request(authUrl('accounts:signUp'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ returnSecureToken: true }),
  });
  return sessionFrom(r.localId, r.idToken, r.refreshToken, r.expiresIn);
}

export async function refreshSession(refreshToken) {
  const r = await request(tokenUrl(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=refresh_token&refresh_token=${encodeURIComponent(refreshToken)}`,
  });
  return sessionFrom(r.user_id, r.id_token, r.refresh_token, r.expires_in);
}

// Documents hold one encrypted blob: { v, iv, ct, updated }.
export async function putBlob(session, path, blob, extra = {}) {
  const body = {
    fields: {
      v: { integerValue: '1' },
      iv: { stringValue: blob.iv },
      ct: { stringValue: blob.ct },
      updated: { timestampValue: new Date().toISOString() },
    },
  };
  for (const [k, v] of Object.entries(extra)) body.fields[k] = { stringValue: v };
  await request(docUrl(path), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.idToken}` },
    body: JSON.stringify(body),
  });
}

export async function getBlob(session, path) {
  const r = await request(docUrl(path), {
    headers: { Authorization: `Bearer ${session.idToken}` },
  });
  const f = r.fields || {};
  if (!f.iv || !f.ct) throw new SyncError('server', 'Unexpected data');
  return { iv: f.iv.stringValue, ct: f.ct.stringValue, updated: f.updated && f.updated.timestampValue };
}

export async function deleteBlob(session, path) {
  try {
    await request(docUrl(path), {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${session.idToken}` },
    });
  } catch (err) {
    if (err.code !== 'notfound') throw err;
  }
}

// ---------- Plain (unencrypted) documents, used for reminders ----------

function toValue(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'string') return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toValue) } };
  return { mapValue: { fields: toFields(v) } };
}

function toFields(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) if (v !== undefined) out[k] = toValue(v);
  return out;
}

function fromValue(v) {
  if ('stringValue' in v) return v.stringValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromValue);
  if ('mapValue' in v) return fromFields(v.mapValue.fields || {});
  return null;
}

function fromFields(fields) {
  const out = {};
  for (const [k, v] of Object.entries(fields)) out[k] = fromValue(v);
  return out;
}

// Writes only the given top-level fields, leaving any others in place.
export async function putDoc(session, path, obj) {
  const mask = Object.keys(obj).map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&');
  await request(`${docUrl(path)}?${mask}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.idToken}` },
    body: JSON.stringify({ fields: toFields(obj) }),
  });
}

export async function getDoc(session, path) {
  const r = await request(docUrl(path), {
    headers: { Authorization: `Bearer ${session.idToken}` },
  });
  return fromFields(r.fields || {});
}

// Deleting something that's already gone is fine. (The rules answer a
// delete of a missing reminder document with "denied", since they check
// who owns it.)
export async function deleteDoc(session, path) {
  try {
    await deleteBlob(session, path);
  } catch (err) {
    if (err.code !== 'denied') throw err;
  }
}
