// Sends Bloom reminder notifications. Runs hourly on GitHub Actions.
//
// Reads each phone's reminder record (subs/*) and her upcoming dates
// (events/*), works out which reminders are due in that phone's time zone,
// and sends them as Web Push notifications. Each reminder is sent once.
//
// Never logs anything personal: the Actions log of a public repo is public.

import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import webpush from 'web-push';
import { dueReminders, localNow } from '../js/schedule.js';
import { diffDays } from '../js/dates.js';

// Push services phones actually use. Anything else is ignored, so a made-up
// record can't make this job call arbitrary addresses.
const PUSH_HOSTS = [/^web\.push\.apple\.com$/, /^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/,
  /\.notify\.windows\.com$/, /^push\.services\.mozilla\.com$/];
const TEST_ENDPOINT = process.env.BLOOM_TEST_ENDPOINT_PREFIX || null; // local tests only

function allowedEndpoint(url) {
  if (TEST_ENDPOINT && typeof url === 'string' && url.startsWith(TEST_ENDPOINT)) return true;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && PUSH_HOSTS.some((re) => re.test(u.hostname));
  } catch {
    return false;
  }
}

function siteUrl() {
  if (process.env.BLOOM_SITE_URL) return process.env.BLOOM_SITE_URL;
  const repo = process.env.GITHUB_REPOSITORY; // "Owner/name"
  if (repo) {
    const [owner, name] = repo.split('/');
    return `https://${owner.toLowerCase()}.github.io/${name}/`;
  }
  return 'https://example.com/';
}

function init() {
  if (process.env.FIRESTORE_EMULATOR_HOST) {
    initializeApp({ projectId: process.env.GCLOUD_PROJECT || 'demo-bloom' });
  } else {
    const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
    if (!raw) throw new Error('FIREBASE_SERVICE_ACCOUNT is not set. See README: Reminders.');
    let sa;
    try {
      sa = JSON.parse(raw);
    } catch {
      throw new Error('FIREBASE_SERVICE_ACCOUNT is not valid JSON. Paste the whole key file.');
    }
    initializeApp({ credential: cert(sa), projectId: sa.project_id });
  }
  return getFirestore();
}

// The push key pair is made on the first run and kept in Firestore
// (private/vapid is closed to phones by the security rules).
async function vapidKeys(db) {
  const ref = db.doc('private/vapid');
  let snap = await ref.get();
  if (!snap.exists) {
    const keys = webpush.generateVAPIDKeys();
    try {
      await ref.create({ publicKey: keys.publicKey, privateKey: keys.privateKey, created: new Date().toISOString() });
      console.log('Created push keys (first run).');
    } catch {
      /* another run created them first */
    }
    snap = await ref.get();
  }
  const { publicKey, privateKey } = snap.data();
  const cfg = await db.doc('config/push').get();
  if (!cfg.exists || cfg.data().vapidPublic !== publicKey) {
    await db.doc('config/push').set({ vapidPublic: publicKey });
  }
  return { publicKey, privateKey };
}

export async function run({ now = new Date(), db = init() } = {}) {
  const keys = await vapidKeys(db);
  const vapid = { subject: siteUrl(), publicKey: keys.publicKey, privateKey: keys.privateKey };
  const subs = await db.collection('subs').get();
  const eventsCache = new Map();
  const stats = { phones: subs.size, sent: 0, removed: 0, failed: 0 };

  // One phone should have one record. If it has more (it was connected
  // again without turning reminders off first), keep only the newest so
  // nothing arrives twice.
  const newest = new Map();
  const docs = [];
  for (const doc of subs.docs) {
    const sub = doc.data();
    if (!sub.push || !allowedEndpoint(sub.push.endpoint) || !sub.push.keys) continue;
    const prev = newest.get(sub.push.endpoint);
    if (prev && String(prev.data().updated || '') >= String(sub.updated || '')) {
      await doc.ref.delete().catch(() => {});
      stats.removed += 1;
      continue;
    }
    if (prev) {
      await prev.ref.delete().catch(() => {});
      stats.removed += 1;
    }
    newest.set(sub.push.endpoint, doc);
  }
  for (const doc of subs.docs) if (newest.get((doc.data().push || {}).endpoint) === doc) docs.push(doc);

  for (const doc of docs) {
    try {
      await sendFor(doc, { db, vapid, eventsCache, now, stats });
    } catch {
      stats.failed += 1; // one bad record never stops the others
    }
  }
  console.log(`Checked ${stats.phones} phone(s): sent ${stats.sent}, removed ${stats.removed} expired or duplicate, ${stats.failed} failed.`);
  return stats;
}

async function sendFor(doc, { db, vapid, eventsCache, now, stats }) {
  const sub = doc.data();
  if (!sub.eventsId || typeof sub.eventsId !== 'string') return;
  if (!eventsCache.has(sub.eventsId)) {
    const ev = await db.doc(`events/${sub.eventsId}`).get();
    eventsCache.set(sub.eventsId, ev.exists ? ev.data() : null);
  }
  const events = eventsCache.get(sub.eventsId);
  if (!events) return; // sharing turned off or partner code reset

  const local = localNow(sub.tz, now);
  const sent = { ...(sub.sent || {}) };
  const due = dueReminders({ role: sub.role === 'partner' ? 'partner' : 'owner', prefs: sub.prefs, name: sub.name }, events, local)
    .filter((r) => !sent[r.key]);
  let gone = false;
  let changed = false;
  for (const r of due) {
    try {
      await webpush.sendNotification(
        { endpoint: sub.push.endpoint, keys: sub.push.keys },
        JSON.stringify({ title: 'Bloom', body: r.body, tag: r.key }),
        { TTL: 6 * 3600, urgency: 'normal', vapidDetails: vapid, timeout: 15000 },
      );
      sent[r.key] = local.date;
      changed = true;
      stats.sent += 1;
    } catch (err) {
      if (err && (err.statusCode === 404 || err.statusCode === 410)) {
        gone = true; // the phone unsubscribed or the app was removed
        break;
      }
      stats.failed += 1; // try again next hour
    }
  }
  if (gone) {
    await doc.ref.delete();
    stats.removed += 1;
    return;
  }
  // Forget sent markers after a month.
  for (const [k, d] of Object.entries(sent)) {
    if (typeof d !== 'string' || diffDays(d, local.date) > 31) {
      delete sent[k];
      changed = true;
    }
  }
  if (changed) await doc.ref.update({ sent });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  run().catch((err) => {
    console.error(err.message || 'Failed');
    process.exit(1);
  });
}
