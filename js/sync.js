// Encrypted sync between her phone (owner) and her partner's phone.
//
// Owner's data goes to two documents under spaces/{uid}/blobs/:
//   - an owner copy (everything), encrypted with ownerKey: for recovery
//   - a partner copy (only what she chooses to share), encrypted with partnerKey
// The partner phone gets { uid, docId, partnerKey } through the pairing code
// and can only read the partner copy.

import * as fb from './firebase.js';
import {
  encryptJSON, decryptJSON, newKey, randomId, packCode, unpackCode,
  newShortCode, formatShortCode, parseShortCode, shortCodeSecrets,
} from './crypto.js';
import { exportable, partnerView, normalize, cleanDays } from './store.js';
import { analyze } from './cycle.js';
import { eventsFrom } from './schedule.js';
import { todayISO } from './dates.js';

const PAIR_PREFIX = 'BP1';
const RECOVERY_PREFIX = 'BR1';

let session = null; // in-memory auth session for this page load
let pushTimer = null;
let pushing = null;
let pushAgain = false;

export const isConfigured = fb.isConfigured;
export { SyncError } from './firebase.js';

function ownerPath(sync) {
  return `spaces/${sync.uid}/blobs/${sync.ownerDocId}`;
}
function partnerPath(uid, docId) {
  return `spaces/${uid}/blobs/${docId}`;
}

// Gets a valid session for the account stored in `acct` ({uid, refreshToken}).
async function getSession(acct) {
  if (session && session.uid === acct.uid && session.expiresAt > Date.now()) return session;
  const s = await fb.refreshSession(acct.refreshToken);
  if (s.uid !== acct.uid) throw new fb.SyncError('auth', 'Account mismatch');
  acct.refreshToken = s.refreshToken;
  session = s;
  return s;
}

// A signed-in session for this phone (her account, or the partner's).
export async function sessionFor(app) {
  if (app.state.role === 'partner') return getSession(app.state.partner);
  if (!app.state.sync) throw new fb.SyncError('config', 'Sharing is off');
  return getSession(app.state.sync);
}

// ---------- Owner ----------

export async function enableSharing(app) {
  const s = await fb.signUpAnonymous();
  session = s;
  app.state.sync = {
    uid: s.uid,
    refreshToken: s.refreshToken,
    ownerDocId: randomId(18),
    ownerKey: newKey(),
    partnerDocId: randomId(18),
    partnerKey: newKey(),
    recoveryShort: newShortCode(),
    eventsId: randomId(24),
    recoverySaved: false,
    lastSyncedAt: null,
    dirty: true,
  };
  app.persist({ silent: true });
  await pushNow(app);
}

export function pairingCode(sync) {
  return packCode(PAIR_PREFIX, { u: sync.uid, d: sync.partnerDocId, k: sync.partnerKey });
}

// The short recovery code to show her (like "K7QM4-XPR2T"), or null if it
// hasn't been saved online yet.
export function recoveryCode(sync) {
  return sync && sync.recoveryShort && sync.recoverySaved ? formatShortCode(sync.recoveryShort) : null;
}

// Long-form code (older versions). Still accepted when restoring.
export function longRecoveryCode(sync) {
  return packCode(RECOVERY_PREFIX, {
    u: sync.uid, r: sync.refreshToken, o: sync.ownerDocId, k: sync.ownerKey,
    pd: sync.partnerDocId, pk: sync.partnerKey,
  });
}

function recoveryPath(docId) {
  return `recovery/${docId}`;
}

// Saves the small record her short recovery code unlocks: just what's
// needed to reach and decrypt her owner copy.
export async function saveRecovery(app) {
  const sync = app.state.sync;
  if (!sync) return;
  if (!sync.recoveryShort) {
    sync.recoveryShort = newShortCode();
    sync.recoverySaved = false;
    app.persist({ silent: true });
  }
  if (sync.recoverySaved) return;
  const s = await getSession(sync);
  const { docId, key } = await shortCodeSecrets(sync.recoveryShort);
  const path = recoveryPath(docId);
  const blob = await encryptJSON(key, {
    u: sync.uid, r: sync.refreshToken, o: sync.ownerDocId, k: sync.ownerKey,
    // Fallback only: the owner copy carries the current partner code.
    pd: sync.partnerDocId, pk: sync.partnerKey,
  }, path);
  await fb.putBlob(s, path, blob, { owner: sync.uid });
  if (app.state.sync === sync) {
    sync.recoverySaved = true;
    app.persist({ silent: true });
  }
}

export function schedulePush(app, delay = 1500) {
  if (!app.state.sync) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => {
    pushNow(app).catch(() => { /* status is shown in the UI */ });
  }, delay);
}

// Uploads the latest data. Safe to call often; concurrent calls are merged.
export async function pushNow(app) {
  if (!app.state.sync || !fb.isConfigured()) return;
  if (pushing) {
    pushAgain = true;
    return pushing;
  }
  pushing = (async () => {
    try {
      do {
        pushAgain = false;
        const sync = app.state.sync;
        if (!sync) return;
        const before = app.state.updatedAt;
        if (!sync.eventsId) sync.eventsId = randomId(24);
        const s = await getSession(sync);
        // The owner copy also carries the current partner code, so restoring
        // from an older recovery code can't bring back a code she has reset.
        const ownerData = { ...exportable(app.state), partnerAccess: { d: sync.partnerDocId, k: sync.partnerKey, e: sync.eventsId } };
        const ownerBlob = await encryptJSON(sync.ownerKey, JSON.parse(JSON.stringify(ownerData)), ownerPath(sync));
        await fb.putBlob(s, ownerPath(sync), ownerBlob);
        const pPath = partnerPath(sync.uid, sync.partnerDocId);
        const partnerBlob = await encryptJSON(sync.partnerKey, partnerView(app.state), pPath);
        await fb.putBlob(s, pPath, partnerBlob);
        // Anything changed while uploading goes up in another round.
        if (app.state.updatedAt !== before) pushAgain = true;
        try { await saveEvents(app, s); } catch { /* retried on the next push */ }
        if (!sync.recoverySaved) {
          // Never let this hold up syncing; it's retried on the next push.
          try { await saveRecovery(app); } catch { /* retried later */ }
        }
        if (app.state.sync === sync) {
          sync.lastSyncedAt = new Date().toISOString();
          sync.dirty = pushAgain;
          sync.error = null;
          app.persist({ silent: true });
        }
      } while (pushAgain);
    } catch (err) {
      if (app.state.sync) {
        app.state.sync.error = err.code || 'server';
        app.persist({ silent: true });
      }
      throw err;
    } finally {
      pushing = null;
      app.emit('sync');
    }
  })();
  return pushing;
}

// Upcoming dates for reminders (not encrypted: the reminder sender reads
// them). Only written when they change.
export async function saveEvents(app, session) {
  const sync = app.state.sync;
  if (!sync) return;
  if (!sync.eventsId) sync.eventsId = randomId(24);
  const ev = eventsFrom(analyze(app.state.days, app.state.settings, todayISO()));
  const hash = JSON.stringify([sync.eventsId, ev]);
  if (hash === sync.eventsHash) return;
  const s = session || await getSession(sync);
  await fb.putDoc(s, `events/${sync.eventsId}`, { owner: sync.uid, ...ev, updated: new Date().toISOString() });
  if (app.state.sync === sync) {
    sync.eventsHash = hash;
    app.persist({ silent: true });
  }
}

// New partner code; the old one stops working.
export async function resetPartnerAccess(app) {
  const sync = app.state.sync;
  const s = await getSession(sync);
  await fb.deleteBlob(s, partnerPath(sync.uid, sync.partnerDocId));
  // A new reminder schedule id too, so the old code's reminders stop.
  if (sync.eventsId) await fb.deleteDoc(s, `events/${sync.eventsId}`);
  sync.eventsId = randomId(24);
  sync.eventsHash = null;
  sync.partnerDocId = randomId(18);
  sync.partnerKey = newKey();
  sync.dirty = true;
  app.persist({ silent: true });
  await pushNow(app);
}

export async function disableSharing(app) {
  const sync = app.state.sync;
  if (!sync) return;
  const s = await getSession(sync);
  if (sync.recoveryShort) {
    const { docId } = await shortCodeSecrets(sync.recoveryShort);
    try {
      await fb.deleteBlob(s, recoveryPath(docId));
    } catch (err) {
      if (err.code !== 'denied') throw err;
    }
  }
  if (sync.eventsId) await fb.deleteDoc(s, `events/${sync.eventsId}`);
  await fb.deleteBlob(s, partnerPath(sync.uid, sync.partnerDocId));
  await fb.deleteBlob(s, ownerPath(sync));
  app.state.sync = null;
  session = null;
  app.persist({ silent: true });
}

// Restores her data on a new phone from the recovery code.
export async function restoreFromRecovery(code) {
  const short = parseShortCode(code);
  let c;
  if (short) {
    const { docId, key } = await shortCodeSecrets(short);
    const path = recoveryPath(docId);
    const guest = await fb.signUpAnonymous();
    let blob;
    try {
      blob = await fb.getBlob(guest, path);
    } catch (err) {
      if (err.code === 'notfound') throw new fb.SyncError('badcode', "That recovery code wasn't found. Check each character and try again.");
      throw err;
    }
    try {
      c = await decryptJSON(key, blob, path);
    } catch {
      throw new fb.SyncError('badcode', 'Could not unlock the data with that code');
    }
  } else {
    c = unpackCode(RECOVERY_PREFIX, code);
  }
  if (!c || !c.u || !c.r || !c.o || !c.k) {
    throw new fb.SyncError('badcode', 'That code is not valid. Recovery codes look like K7QM4-XPR2T.');
  }
  const acct = { uid: c.u, refreshToken: c.r };
  const s = await getSession(acct);
  const sync = {
    uid: c.u, refreshToken: acct.refreshToken, ownerDocId: c.o, ownerKey: c.k,
    partnerDocId: c.pd || randomId(18), partnerKey: c.pk || newKey(),
    recoveryShort: short || null, recoverySaved: !!short,
    lastSyncedAt: null, dirty: true,
  };
  const blob = await fb.getBlob(s, ownerPath(sync));
  let data;
  try {
    data = await decryptJSON(sync.ownerKey, blob, ownerPath(sync));
  } catch {
    throw new fb.SyncError('badcode', 'Could not unlock the data with that code');
  }
  const pa = data && data.partnerAccess;
  if (pa && typeof pa.d === 'string' && typeof pa.k === 'string') {
    sync.partnerDocId = pa.d;
    sync.partnerKey = pa.k;
    if (typeof pa.e === 'string') sync.eventsId = pa.e;
  }
  const restored = normalize({ ...data, role: 'owner' });
  restored.sync = sync;
  return restored;
}

// ---------- Partner ----------

export function parsePairingCode(code) {
  const c = unpackCode(PAIR_PREFIX, code);
  if (!c || !c.u || !c.d || !c.k) return null;
  return { ownerUid: c.u, docId: c.d, key: c.k };
}

export async function pairWith(code) {
  const p = parsePairingCode(code);
  if (!p) throw new fb.SyncError('badcode', 'That code is not valid');
  const s = await fb.signUpAnonymous();
  session = s;
  const partner = { uid: s.uid, refreshToken: s.refreshToken, ...p, data: null, fetchedAt: null };
  await fetchPartnerData(partner);
  return partner;
}

// Downloads and decrypts the shared data into partner.data.
export async function fetchPartnerData(partner) {
  const s = await getSession(partner);
  const path = partnerPath(partner.ownerUid, partner.docId);
  let blob;
  try {
    blob = await fb.getBlob(s, path);
  } catch (err) {
    if (err.code === 'notfound') {
      partner.revoked = true;
      throw new fb.SyncError('revoked', 'Sharing was turned off or the code was reset');
    }
    throw err;
  }
  let data;
  try {
    data = await decryptJSON(partner.key, blob, path);
  } catch {
    throw new fb.SyncError('badcode', 'Could not unlock the shared data');
  }
  // Only keep what the app knows how to show.
  const clean = normalize({ settings: data && data.settings, profile: { name: data && data.name } });
  partner.data = {
    name: clean.profile.name,
    offBirthControl: !!(data && data.offBirthControl),
    settings: clean.settings,
    days: cleanDays(data && data.days),
    eventsId: data && typeof data.eventsId === 'string' && /^[\w-]{20,64}$/.test(data.eventsId) ? data.eventsId : null,
    updatedAt: (data && data.updatedAt) || null,
  };
  partner.revoked = false;
  partner.fetchedAt = new Date().toISOString();
  return partner;
}

export function forgetSession() {
  session = null;
}
