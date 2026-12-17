// End-to-end test of reminders: both phones turn reminders on, the real
// reminder sender runs against the Firebase emulators, and a stand-in push
// service receives and decrypts the notifications.
//
// Needs: Firebase emulators (auth 9099, firestore 8080), `EMULATOR=1 node
// test/serve.mjs`, `npm install` in server/, and openssl.
const { chromium } = require('playwright');
const https = require('https');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, execFile } = require('child_process');
const assert = require('assert/strict');

const ROOT = path.resolve(__dirname, '..');
const ece = require(path.join(ROOT, 'server/node_modules/http_ece'));
const BASE = process.env.BASE || 'http://127.0.0.1:8765/';
const SHOTS = process.env.SHOTS || '/tmp/bloom-shots';
const PUSH_PORT = 9911;
const TZ = 'America/New_York';
const FS = 'http://127.0.0.1:8080/v1/projects/demo-bloom/databases/(default)/documents';
fs.mkdirSync(SHOTS, { recursive: true });

// ---------- Stand-in push service ----------
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-push-'));
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${tmp}/key.pem`, '-out', `${tmp}/cert.pem`,
  '-days', '1', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'ignore' });
const received = [];
const goneEndpoints = new Set();
const pushServer = https.createServer({ key: fs.readFileSync(`${tmp}/key.pem`), cert: fs.readFileSync(`${tmp}/cert.pem`) }, (req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const endpoint = `https://127.0.0.1:${PUSH_PORT}${req.url}`;
    if (goneEndpoints.has(endpoint)) { res.writeHead(410); return res.end(); }
    received.push({ endpoint, headers: req.headers, body: Buffer.concat(chunks) });
    res.writeHead(201); res.end();
  });
});

function phoneKeys(name) {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = crypto.randomBytes(16);
  return {
    ecdh, auth,
    endpoint: `https://127.0.0.1:${PUSH_PORT}/push/${name}-${crypto.randomBytes(4).toString('hex')}`,
    p256dh: ecdh.getPublicKey().toString('base64url'),
    authB64: auth.toString('base64url'),
  };
}

function decrypt(msg, keys) {
  return JSON.parse(ece.decrypt(msg.body, { version: 'aes128gcm', privateKey: keys.ecdh, authSecret: keys.auth }).toString());
}

// Runs the real sender as its own process (asynchronously, so the
// stand-in push service in this process can answer it).
function runSender() {
  return new Promise((resolve, reject) => execFile('node', ['send-reminders.mjs'], {
    cwd: path.join(ROOT, 'server'),
    env: {
      ...process.env,
      FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080', GCLOUD_PROJECT: 'demo-bloom',
      BLOOM_TEST_ENDPOINT_PREFIX: `https://127.0.0.1:${PUSH_PORT}/`, NODE_EXTRA_CA_CERTS: `${tmp}/cert.pem`,
      BLOOM_SITE_URL: 'https://example.github.io/bloom/',
    },
    timeout: 60000,
  }, (err, stdout, stderr) => (err ? reject(new Error(`${err.message}\n${stderr}`)) : resolve(stdout.trim()))));
}

// Admin read straight from the emulator (bypasses the security rules).
async function adminGet(docPath) {
  const r = await fetch(`${FS}/${docPath}`, { headers: { Authorization: 'Bearer owner' } });
  return r.status === 200 ? r.json() : null;
}

const errors = [];
function watch(page, who) {
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`${who}: ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`${who} pageerror: ${e.message}`));
}

async function newPhone(browser, keys) {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
    serviceWorkers: 'allow', timezoneId: TZ,
  });
  await ctx.grantPermissions(['notifications'], { origin: new URL(BASE).origin });
  await ctx.addInitScript((k) => {
    window.__BLOOM_EMULATOR__ = { auth: 'http://127.0.0.1:9099', firestore: 'http://127.0.0.1:8080' };
    // Headless Chromium reports notifications as blocked even once allowed;
    // a real phone reports "granted" after she taps Allow.
    let perm = 'default';
    Object.defineProperty(Notification, 'permission', { configurable: true, get: () => perm });
    Notification.requestPermission = async () => (perm = 'granted');
    // Headless Chromium has no push service: hand out this phone's test address instead.
    let current = null;
    const make = (appKey) => ({
      endpoint: k.endpoint,
      options: { applicationServerKey: appKey },
      toJSON() { return { endpoint: k.endpoint, keys: { p256dh: k.p256dh, auth: k.authB64 } }; },
      async unsubscribe() { current = null; return true; },
    });
    if (window.PushManager) {
      PushManager.prototype.subscribe = async function (opts) {
        const key = opts.applicationServerKey;
        current = make(key instanceof ArrayBuffer ? key : key.buffer.slice(key.byteOffset, key.byteOffset + key.byteLength));
        return current;
      };
      PushManager.prototype.getSubscription = async function () { return current; };
    }
  }, { endpoint: keys.endpoint, p256dh: keys.p256dh, authB64: keys.authB64 });
  return ctx;
}

const tap = (page, sel) => page.locator(sel).first().click();
async function confirm(page) { await page.locator('[data-dlg="1"]').click(); }
async function waitToast(page, re) {
  await page.waitForFunction((src) => new RegExp(src).test(document.getElementById('toast').textContent), re.source, { timeout: 15000 });
}
// "HH:MM" a couple of minutes ago in the phones' time zone.
function minutesAgo(n) {
  const d = new Date(Date.now() - n * 60000);
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.hour}:${p.minute}`;
}

(async () => {
  await new Promise((r) => pushServer.listen(PUSH_PORT, '127.0.0.1', r));
  const browser = await chromium.launch();
  const herKeys = phoneKeys('her');
  const myKeys = phoneKeys('partner');

  // ---------- Her phone ----------
  console.log('step: Her phone turns on reminders');
  const herCtx = await newPhone(browser, herKeys);
  const her = await herCtx.newPage();
  watch(her, 'her');
  await her.goto(BASE);
  await tap(her, '[data-step="setup"]');
  await her.fill('[data-ob="name"]', 'Mia');
  await tap(her, '[data-action="onboard-finish"]');
  await her.waitForSelector('.ring');
  await tap(her, '[data-view="settings"]');
  assert.match(await her.textContent('#reminders'), /Turn on sharing above/, 'needs sharing first');
  await tap(her, '[data-action="enable-sharing"]');
  await confirm(her);
  await her.waitForSelector('.qr svg', { timeout: 15000 });
  await tap(her, '.sheet [data-action="close-sheet"]');
  await her.waitForTimeout(300);
  await her.evaluate(() => navigator.serviceWorker.ready);

  // Before the sender has ever run, the app explains instead of failing.
  if (!(await adminGet('config/push'))) {
    await tap(her, '[data-action="rem-on"]');
    await waitToast(her, /aren't switched on/);
  }
  console.log('  sender (first run):', await runSender());
  assert.ok(await adminGet('config/push'), 'push key published');
  assert.ok(await adminGet('private/vapid'), 'private key stored');

  await tap(her, '[data-action="rem-on"]');
  await waitToast(her, /Reminders are on/);
  await her.waitForSelector('[data-rem="time"]');
  const herSubId = await her.evaluate(() => window.__bloom.state.reminders.subId);
  const herSub = await adminGet(`subs/${herSubId}`);
  assert.ok(herSub, 'her reminder record saved');
  assert.equal(herSub.fields.tz.stringValue, TZ);
  assert.equal(herSub.fields.role.stringValue, 'owner');
  await her.screenshot({ path: `${SHOTS}/r1-reminders-on.png` });

  // A custom daily reminder due a couple of minutes ago.
  await tap(her, '[data-action="rem-add"]');
  await her.waitForSelector('#rem-text');
  await her.fill('#rem-text', 'Drink some water');
  await her.selectOption('#rem-event', 'daily');
  assert.ok(await her.locator('.rem-when.daily').count(), 'days picker hidden for every-day reminders');
  await her.fill('#rem-time', minutesAgo(2));
  await her.screenshot({ path: `${SHOTS}/r2-new-reminder.png` });
  await tap(her, '[data-action="rem-save"]');
  await her.waitForSelector('.rem-row');
  assert.match(await her.textContent('.rem-row'), /Drink some water.*Every day/s);
  // A built-in turned off, and the time changed.
  await her.locator('label.toggle-row:has([data-key="ovulation"])').click();
  await her.fill('[data-rem="time"]', '08:15');
  await her.locator('[data-rem="time"]').dispatchEvent('change');
  await her.waitForTimeout(2500);
  const herSub2 = await adminGet(`subs/${herSubId}`);
  const prefs = herSub2.fields.prefs.mapValue.fields;
  assert.equal(prefs.time.stringValue, '08:15');
  assert.equal(prefs.builtins.mapValue.fields.ovulation.booleanValue, false);
  assert.equal(prefs.custom.arrayValue.values.length, 1);
  await her.screenshot({ path: `${SHOTS}/r3-reminders-settings.png`, fullPage: true });

  // ---------- Partner phone ----------
  console.log('step: Partner turns on reminders');
  const link = await her.evaluate(async () => {
    const m = await import('./js/sync.js');
    return `${location.origin}${location.pathname}#pair=${encodeURIComponent(m.pairingCode(window.__bloom.state.sync))}`;
  });
  const myCtx = await newPhone(browser, myKeys);
  const me = await myCtx.newPage();
  watch(me, 'partner');
  await me.goto(link);
  await tap(me, '[data-action="pair"]');
  await me.waitForSelector('.ring', { timeout: 15000 });
  await me.evaluate(() => navigator.serviceWorker.ready);
  await tap(me, '[data-view="settings"]');
  await tap(me, '[data-action="rem-on"]');
  await waitToast(me, /Reminders are on/);
  await me.fill('[data-rem="time"]', minutesAgo(1));
  await me.locator('[data-rem="time"]').dispatchEvent('change');
  await me.waitForTimeout(2500);
  let mySubId = await me.evaluate(() => window.__bloom.state.reminders.subId);
  const mySub = await adminGet(`subs/${mySubId}`);
  assert.equal(mySub.fields.role.stringValue, 'partner');
  assert.equal(mySub.fields.name.stringValue, 'Mia');
  assert.ok(mySub.fields.eventsId.stringValue, 'partner knows her schedule id');
  await me.screenshot({ path: `${SHOTS}/r4-partner-reminders.png`, fullPage: true });

  // ---------- Sending ----------
  console.log('step: Her period starts; sender runs');
  await tap(her, '[data-view="today"]');
  await tap(her, '[data-action="period-start"]');
  await her.waitForFunction(() => !window.__bloom.state.sync.dirty, null, { timeout: 15000 });
  const evId = await her.evaluate(() => window.__bloom.state.sync.eventsId);
  const evDoc = await adminGet(`events/${evId}`);
  assert.ok(evDoc, 'her dates published');
  assert.ok(!JSON.stringify(evDoc).includes('medium'), 'no logs in the dates record');

  // A leftover record for the same phone (e.g. from an earlier connection)
  // must not make anything arrive twice.
  const dup = JSON.parse(JSON.stringify(mySub));
  dup.fields.updated = { stringValue: '2020-01-01T00:00:00.000Z' };
  delete dup.name; delete dup.createTime; delete dup.updateTime;
  const dupId = 'leftover-record-for-the-same-phone';
  const put = await fetch(`${FS}/subs/${dupId}`, { method: 'PATCH', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' }, body: JSON.stringify(dup) });
  assert.ok(put.ok, 'leftover record written');

  received.length = 0;
  console.log('  sender:', await runSender());
  assert.equal(await adminGet(`subs/${dupId}`), null, 'leftover duplicate removed');
  assert.ok(await adminGet(`subs/${mySubId}`), 'current record kept');
  const toHer = received.filter((m) => m.endpoint === herKeys.endpoint).map((m) => decrypt(m, herKeys));
  const toMe = received.filter((m) => m.endpoint === myKeys.endpoint).map((m) => decrypt(m, myKeys));
  assert.deepEqual(toHer.map((m) => m.body), ['Drink some water'], 'her custom reminder');
  assert.deepEqual(toMe.map((m) => m.body), ["Mia's period started today. A little extra care goes a long way."], 'partner told her period started');
  assert.equal(toHer[0].title, 'Bloom');
  for (const m of received) {
    assert.match(m.headers.authorization || '', /^vapid t=.+, k=.+/, 'signed with the push key');
    assert.ok(Number(m.headers.ttl) > 0);
  }

  console.log('step: No repeats');
  received.length = 0;
  await runSender();
  assert.equal(received.length, 0, 'nothing sent twice');

  console.log('step: The phone shows the notification');
  // Headless Chromium can't display notifications, so record what the
  // service worker asks to show.
  const sw = herCtx.serviceWorkers()[0] || await herCtx.waitForEvent('serviceworker');
  await sw.evaluate(() => {
    self.__shown = [];
    self.registration.showNotification = async (title, opts) => { self.__shown.push([title, opts.body, opts.tag]); };
  });
  const cdp = await herCtx.newCDPSession(her);
  const regIds = [];
  cdp.on('ServiceWorker.workerRegistrationUpdated', (e) => { for (const r of e.registrations) if (!r.isDeleted) regIds.push(r.registrationId); });
  await cdp.send('ServiceWorker.enable');
  await her.waitForTimeout(500);
  await cdp.send('ServiceWorker.deliverPushMessage', {
    origin: new URL(BASE).origin, registrationId: regIds[regIds.length - 1],
    data: JSON.stringify({ title: 'Bloom', body: 'Test reminder body', tag: 'test:1' }),
  });
  await her.waitForTimeout(1000);
  assert.deepEqual(await sw.evaluate(() => self.__shown), [['Bloom', 'Test reminder body', 'test:1']]);

  console.log('step: Partner connects again with a new code');
  const myTime = await me.evaluate(() => window.__bloom.state.reminders.prefs.time);
  await tap(her, '[data-view="settings"]');
  await tap(her, '[data-action="reset-partner"]');
  await confirm(her);
  await her.waitForSelector('.qr svg', { timeout: 15000 });
  await tap(her, '.sheet [data-action="close-sheet"]');
  const link2 = await her.evaluate(async () => {
    const m = await import('./js/sync.js');
    return `${location.origin}${location.pathname}#pair=${encodeURIComponent(m.pairingCode(window.__bloom.state.sync))}`;
  });
  await me.goto('about:blank');
  await me.goto(link2);
  await tap(me, '[data-action="pair"]');
  await me.waitForSelector('.ring', { timeout: 15000 });
  assert.equal(await adminGet(`subs/${mySubId}`), null, 'old connection\'s reminder record removed');
  const r2 = await me.evaluate(() => window.__bloom.state.reminders);
  assert.equal(r2.on, false);
  assert.equal(r2.prefs.time, myTime, 'reminder choices kept');
  await tap(me, '[data-view="settings"]');
  await tap(me, '[data-action="rem-on"]');
  await waitToast(me, /Reminders are on/);
  mySubId = await me.evaluate(() => window.__bloom.state.reminders.subId);
  assert.ok(await adminGet(`subs/${mySubId}`));

  console.log('step: Typing is not interrupted by a sync');
  await tap(her, '[data-view="settings"]');
  const nameBox = her.locator('[data-setting="name"]');
  await nameBox.click();
  await nameBox.press('End');
  await her.keyboard.type('ssy', { delay: 150 });
  // The name is saved and synced while the box still has focus.
  await her.waitForFunction(() => window.__bloom.state.profile.name === 'Miassy', null, { timeout: 5000 });
  await her.waitForFunction(() => !window.__bloom.state.sync.dirty && !window.__bloom.state.sync.error, null, { timeout: 15000 });
  await her.waitForTimeout(400);
  await her.keyboard.type(' R', { delay: 100 });
  assert.equal(await her.evaluate(() => document.activeElement && document.activeElement.dataset.setting), 'name', 'still typing');
  assert.equal(await nameBox.inputValue(), 'Miassy R');
  await her.locator('h1').first().click();
  await her.waitForTimeout(800);
  assert.equal(await her.evaluate(() => window.__bloom.state.profile.name), 'Miassy R');

  console.log('step: Partner turns reminders off');
  await tap(me, '[data-action="rem-off"]');
  await confirm(me);
  await waitToast(me, /turned off/);
  assert.equal(await adminGet(`subs/${mySubId}`), null, 'partner record deleted');
  assert.ok(await me.locator('[data-action="rem-on"]').count());

  console.log('step: An expired phone is cleaned up');
  goneEndpoints.add(herKeys.endpoint);
  await her.evaluate((t) => {
    const app = window.__bloom;
    app.state.reminders.prefs.custom.push({ id: 'again', text: 'Again', event: 'daily', offset: 0, time: t });
    app.persist();
  }, minutesAgo(1));
  await her.evaluate(async () => (await import('./js/reminders.js')).refresh(window.__bloom, 0));
  await her.waitForTimeout(2500);
  await runSender();
  assert.equal(await adminGet(`subs/${herSubId}`), null, 'expired record removed');
  goneEndpoints.clear();

  console.log('step: Stop sharing removes her dates');
  await tap(her, '[data-view="settings"]');
  await tap(her, '[data-action="disable-sharing"]');
  await confirm(her);
  await her.waitForSelector('[data-action="enable-sharing"]');
  assert.equal(await adminGet(`events/${evId}`), null, 'dates record deleted');
  assert.equal(await her.evaluate(() => window.__bloom.state.reminders.on), false);

  await browser.close();
  pushServer.close();
  const real = errors.filter((e) => !/404|403/.test(e));
  if (real.length) {
    console.log('Console errors:\n' + real.join('\n'));
    process.exit(1);
  }
  console.log('ALL REMINDER CHECKS PASSED');
})().catch((e) => { console.error(e); console.log(errors.join('\n')); process.exit(1); });
