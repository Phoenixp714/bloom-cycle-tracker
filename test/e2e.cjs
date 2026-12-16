// End-to-end test: drives the app in a phone-sized browser against the
// local Firebase emulators. Run test/serve.mjs with EMULATOR=1 first.
const { chromium } = require('playwright');
const fs = require('fs');
const assert = require('assert/strict');

const BASE = process.env.BASE || 'http://127.0.0.1:8765/';
const SHOTS = process.env.SHOTS || '/tmp/bloom-shots';
fs.mkdirSync(SHOTS, { recursive: true });

const errors = [];
function watch(page, who) {
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`${who}: ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`${who} pageerror: ${e.message}`));
}

async function newPhone(browser, opts = {}) {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
    acceptDownloads: true, colorScheme: opts.dark ? 'dark' : 'light', serviceWorkers: opts.sw ? 'allow' : 'block',
  });
  await ctx.addInitScript(([sw, REAL]) => {
    if (!REAL) window.__BLOOM_EMULATOR__ = { auth: 'http://127.0.0.1:9099', firestore: 'http://127.0.0.1:8080' };
    if (!sw) window.__BLOOM_NO_SW__ = true;
  }, [!!opts.sw, !!process.env.REAL]);
  return ctx;
}

const shot = (page, name) => page.screenshot({ path: `${SHOTS}/${name}.png` });
const tap = (page, sel) => page.locator(sel).first().click();
async function confirm(page) { await page.locator('[data-dlg="1"]').click(); }
function isoAdd(iso, n) { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }

(async () => {
  const browser = await chromium.launch();
  const today = await (async () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })();

  // ---------- Owner onboarding ----------
  console.log('step: Owner onboarding');
  const ownerCtx = await newPhone(browser);
  const owner = await ownerCtx.newPage();
  watch(owner, 'owner');
  await owner.goto(BASE);
  await shot(owner, '01-welcome');
  await tap(owner, '[data-step="setup"]');
  await owner.fill('[data-ob="name"]', 'Mia');
  await owner.fill('[data-ob="lastStart"]', isoAdd(today, 5));
  await tap(owner, '[data-action="onboard-finish"]');
  assert.match(await owner.textContent('#toast'), /in the future/, 'future start date refused');
  assert.ok(await owner.locator('[data-action="onboard-finish"]').count(), 'still on setup');
  await owner.fill('[data-ob="lastStart"]', isoAdd(today, -9));
  await tap(owner, '[data-ob="offBirthControl"]');
  await shot(owner, '02-setup');
  await tap(owner, '[data-action="onboard-finish"]');
  await owner.waitForSelector('.ring-day');
  assert.equal(await owner.textContent('.ring-day'), '10');
  await shot(owner, '03-today');

  // Add history: two earlier periods so stats show up.
  await owner.evaluate(({ today }) => {
    const add = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
    const app = window.__bloom;
    app.change((st) => {
      for (const [off, len] of [[-9 - 31, 5], [-9 - 31 - 33, 6]]) {
        for (let i = 0; i < len; i++) st.days[add(today, off + i)] = { flow: i === 0 ? 'heavy' : i > 3 ? 'light' : 'medium' };
      }
      st.days[add(today, -9)].symptoms = ['cramps', 'fatigue'];
      st.days[add(today, -8)].symptoms = ['cramps'];
      st.days[add(today, -9 - 31)].symptoms = ['cramps', 'headache'];
    });
  }, { today });
  await owner.reload();
  await owner.waitForSelector('.ring-day');
  assert.equal(await owner.textContent('.ring-day'), '10', 'data persisted across reload');

  // Log today through the UI.
  await tap(owner, `[data-action="open-day"][data-date="${today}"]`);
  await owner.waitForSelector('.sheet [data-field="moods"]');
  await tap(owner, '.sheet [data-field="moods"][data-value="happy"]');
  await tap(owner, '.sheet [data-field="symptoms"][data-value="bloating"]');
  await owner.fill('.sheet [data-input="note"]', 'Felt good, went for a run');
  await owner.locator('.sheet [data-input="note"]').blur();
  assert.equal(await owner.locator('.sheet [data-input="temp"]').count(), 0, 'no temperature field');
  await owner.waitForTimeout(500);
  await shot(owner, '04-day-editor');
  // Type, then tap a chip at once (before the typing auto-save): nothing is lost.
  await owner.locator('.sheet [data-input="note"]').pressSequentially(' today', { delay: 0 });
  await owner.evaluate(() => document.querySelector('.sheet [data-field="moods"][data-value="calm"]').click());
  assert.equal(await owner.inputValue('.sheet [data-input="note"]'), 'Felt good, went for a run today', 'note kept after chip tap');
  await owner.evaluate(() => document.querySelector('.sheet [data-field="moods"][data-value="calm"]').click());
  await owner.locator('.sheet [data-input="note"]').focus();
  await owner.keyboard.press('End');
  await owner.locator('.sheet [data-input="note"]').pressSequentially('!', { delay: 0 });
  await owner.evaluate(() => document.querySelector('.sheet [data-action="close-sheet"]').click());
  await owner.waitForTimeout(300);
  assert.equal((await owner.evaluate((t) => window.__bloom.state.days[t], today)).note, 'Felt good, went for a run today!', 'note saved on close');
  await owner.evaluate((t) => window.__bloom.change((st) => { st.days[t].note = 'Felt good, went for a run'; }), today);
  const saved = await owner.evaluate((t) => window.__bloom.state.days[t], today);
  assert.deepEqual(saved.moods, ['happy']);
  assert.equal(saved.note, 'Felt good, went for a run');
  await shot(owner, '05-today-logged');

  // Quick check-in on the Today screen.
  await tap(owner, '.checkin [data-field="moods"][data-value="calm"]');
  await tap(owner, '.checkin [data-field="symptoms"][data-value="cramps"]');
  let quick = await owner.evaluate((t) => window.__bloom.state.days[t], today);
  assert.deepEqual(quick.moods, ['happy', 'calm']);
  assert.ok(quick.symptoms.includes('cramps'));
  await tap(owner, '.checkin [data-field="moods"][data-value="calm"]');
  quick = await owner.evaluate((t) => window.__bloom.state.days[t], today);
  assert.deepEqual(quick.moods, ['happy']);
  assert.ok((await owner.textContent('.checkin')).includes('Also logged today'));
  await shot(owner, '05b-checkin');

  // Future day cannot be edited.
  await tap(owner, '[data-view="calendar"]');
  await owner.waitForSelector('#cal-grid');
  await shot(owner, '06-calendar');
  const future = isoAdd(today, 3);
  if (await owner.locator(`[data-date="${future}"]`).count()) {
    await tap(owner, `#cal-grid [data-date="${future}"]`);
    assert.equal(await owner.locator('.sheet [data-field="flow"]').count(), 0, 'future day is read-only');
    await tap(owner, '.sheet [data-action="close-sheet"]');
    await owner.waitForTimeout(300);
  }
  await tap(owner, '[data-action="cal-prev"]');
  await shot(owner, '07-calendar-prev');

  await tap(owner, '[data-view="insights"]');
  await owner.waitForSelector('.stats');
  await shot(owner, '08-insights');
  assert.equal(await owner.locator('details.phase').count(), 4, 'four phases in the guide');
  assert.equal(await owner.locator('details.phase[open]').getAttribute('id'), 'phase-follicular', 'current phase open');
  await owner.locator('#phase-menstrual summary').click();
  await owner.locator('#phase-menstrual').scrollIntoViewIfNeeded();
  await shot(owner, '08b-guide');
  await tap(owner, '[data-view="today"]');
  await tap(owner, '[data-action="open-guide"]');
  await owner.waitForSelector('#phase-follicular[open]');
  await shot(owner, '08c-guide-from-today');
  const avg = await owner.textContent('.stat .stat-value');
  assert.match(avg, /32/, 'average cycle of 33 and 31 is 32');

  // ---------- Sharing ----------
  console.log('step: Sharing');
  await tap(owner, '[data-view="settings"]');
  await shot(owner, '09-settings');
  await tap(owner, '[data-action="enable-sharing"]');
  await confirm(owner);
  await owner.waitForSelector('.qr svg', { timeout: 15000 });
  await shot(owner, '10-pairing');
  const link = await owner.getAttribute('[data-action="copy-pairing"]', 'data-text');
  assert.match(link, /#pair=BP1\./);
  await tap(owner, '.sheet [data-action="close-sheet"]');
  await owner.waitForTimeout(300);
  const st1 = await owner.evaluate(() => window.__bloom.state.sync);
  assert.ok(st1.lastSyncedAt, 'synced');
  assert.equal(st1.dirty, false);

  // ---------- Partner ----------
  console.log('step: Partner');
  const partnerCtx = await newPhone(browser);
  const partner = await partnerCtx.newPage();
  watch(partner, 'partner');
  await partner.goto(link);
  await partner.waitForSelector('[data-action="pair"]');
  await shot(partner, '11-partner-pair');
  await tap(partner, '[data-action="pair"]');
  await partner.waitForSelector('.ring-day', { timeout: 15000 });
  assert.equal(await partner.textContent('.ring-day'), '10');
  assert.match(await partner.textContent('h1'), /Mia's cycle/);
  const pText = await partner.textContent('main');
  assert.ok(pText.includes('Happy') && pText.includes('Bloating'), 'moods and symptoms shared by default');
  assert.ok(pText.includes('Ways to support her'), 'partner support tips');
  assert.ok(!pText.includes('went for a run'), 'notes are private by default');
  await shot(partner, '12-partner-today');
  await tap(partner, '[data-view="calendar"]');
  await tap(partner, `#cal-grid [data-date="${today}"]`);
  await partner.waitForSelector('.sheet');
  const sheetText = await partner.textContent('.sheet');
  assert.ok(!sheetText.includes('run'), 'notes hidden');
  await shot(partner, '13-partner-day');
  await tap(partner, '.sheet [data-action="close-sheet"]');

  // Owner hides moods; partner refreshes.
  await owner.locator('[data-toggle="share"][data-key="moods"]').click();
  await owner.locator('[data-toggle="share"][data-key="notes"]').click();
  await owner.waitForFunction(() => !window.__bloom.state.sync.dirty, null, { timeout: 15000 });
  await tap(partner, '[data-view="today"]');
  await tap(partner, '[data-action="partner-refresh"]');
  await partner.waitForTimeout(1500);
  const pText2 = await partner.textContent('main');
  assert.ok(!pText2.includes('Happy'), 'mood hidden after owner turned it off');
  assert.ok(pText2.includes('Bloating'), 'symptoms still shared');
  const notes = await partner.evaluate((t) => window.__bloom.state.partner.data.days[t].note, today);
  assert.equal(notes, 'Felt good, went for a run');

  // New period logged by owner shows up for partner.
  await owner.evaluate((t) => window.__bloom.change((st) => { st.days[t] = { ...st.days[t], flow: 'medium' }; }), today);
  await owner.waitForFunction(() => !window.__bloom.state.sync.dirty, null, { timeout: 15000 });
  await tap(partner, '[data-action="partner-refresh"]');
  await partner.waitForTimeout(1500);
  assert.equal(await partner.textContent('.ring-day'), '1', 'partner sees new period');
  await owner.evaluate((t) => window.__bloom.change((st) => { delete st.days[t].flow; }), today);
  await owner.waitForFunction(() => !window.__bloom.state.sync.dirty, null, { timeout: 15000 });

  // ---------- Recovery on a new phone ----------
  console.log('step: Recovery on a new phone');
  await owner.waitForFunction(() => window.__bloom.state.sync.recoverySaved, null, { timeout: 15000 });
  // Shown in Settings as a short code.
  await tap(owner, '[data-view="settings"]');
  await tap(owner, '[data-action="show-recovery"]');
  await confirm(owner);
  await owner.waitForSelector('.sheet .short-code');
  const recovery = (await owner.textContent('.sheet .short-code')).trim();
  assert.match(recovery, /^[2-9A-HJKMNP-Z]{5}-[2-9A-HJKMNP-Z]{5}$/, 'short recovery code');
  await shot(owner, '12b-recovery-code');
  await tap(owner, '.sheet [data-action="close-sheet"]');
  await owner.waitForTimeout(300);
  const longRecovery = await owner.evaluate(async () => {
    const m = await import('./js/sync.js');
    return m.longRecoveryCode(window.__bloom.state.sync);
  });
  const newCtx = await newPhone(browser);
  const fresh = await newCtx.newPage();
  watch(fresh, 'restored');
  await fresh.goto(BASE);
  await tap(fresh, '[data-step="restore"]');
  // A wrong code is refused nicely.
  await fresh.fill('[data-ob="recovery"]', 'ABCDE-FGHJK');
  await tap(fresh, '[data-action="restore"]');
  await fresh.waitForFunction(() => /wasn't found/.test(document.getElementById('toast').textContent), null, { timeout: 15000 });
  // Typed the way she'd copy it from paper: lower case, a space instead of the dash.
  await fresh.fill('[data-ob="recovery"]', recovery.toLowerCase().replace('-', ' '));
  await shot(fresh, '12c-restore');
  await tap(fresh, '[data-action="restore"]');
  await fresh.waitForSelector('.ring-day', { timeout: 15000 });
  const counts = await Promise.all([owner, fresh].map((p) => p.evaluate(() => Object.keys(window.__bloom.state.days).length)));
  assert.equal(counts[0], counts[1], 'restored all days');
  assert.equal(await fresh.evaluate(() => window.__bloom.state.profile.name), 'Mia');
  // Restored phone can still update the partner.
  await fresh.evaluate(() => window.__bloom.change((st) => { st.profile.name = 'Mia R'; }));
  await fresh.waitForFunction(() => !window.__bloom.state.sync.dirty && !window.__bloom.state.sync.error, null, { timeout: 15000 });
  await tap(partner, '[data-action="partner-refresh"]');
  await partner.waitForTimeout(1500);
  assert.match(await partner.textContent('h1'), /Mia R's cycle/);
  await newCtx.close();

  // ---------- Reset partner code ----------
  console.log('step: Reset partner code');
  await tap(owner, '[data-action="reset-partner"]');
  await confirm(owner);
  await owner.waitForSelector('.qr svg', { timeout: 15000 });
  await tap(owner, '.sheet [data-action="close-sheet"]');
  await tap(partner, '[data-action="partner-refresh"]');
  await partner.waitForTimeout(1500);
  assert.ok((await partner.textContent('main')).includes('Sharing was turned off'), 'old code revoked');
  await shot(partner, '14-partner-revoked');

  // Restoring from a recovery code saved before the reset keeps the NEW partner code.
  await owner.waitForFunction(() => !window.__bloom.state.sync.dirty, null, { timeout: 15000 });
  const oldRecCtx = await newPhone(browser);
  const oldRec = await oldRecCtx.newPage();
  watch(oldRec, 'old-recovery');
  await oldRec.goto(BASE);
  await tap(oldRec, '[data-step="restore"]');
  await oldRec.fill('[data-ob="recovery"]', longRecovery); // codes from older versions still work
  await tap(oldRec, '[data-action="restore"]');
  await oldRec.waitForSelector('.ring-day', { timeout: 15000 });
  const [ownPd, recPd] = await Promise.all([owner, oldRec].map((p) => p.evaluate(() => window.__bloom.state.sync.partnerDocId)));
  assert.equal(recPd, ownPd, 'old recovery code does not bring back the reset partner code');
  await oldRec.waitForFunction(() => !window.__bloom.state.sync.dirty, null, { timeout: 15000 });
  await oldRecCtx.close();
  await tap(partner, '[data-action="partner-refresh"]');
  await partner.waitForTimeout(1500);
  assert.ok((await partner.textContent('main')).includes('Sharing was turned off'), 'old code still revoked');

  // Wrong code is rejected nicely.
  const strangerCtx = await newPhone(browser);
  const stranger = await strangerCtx.newPage();
  watch(stranger, 'stranger');
  await stranger.goto(link);
  await tap(stranger, '[data-action="pair"]');
  await stranger.waitForTimeout(2000);
  assert.ok(await stranger.locator('[data-action="pair"]').count(), 'still on pair screen');
  assert.match(await stranger.textContent('#toast'), /no longer works/);
  await strangerCtx.close();

  // ---------- Backup file ----------
  console.log('step: Backup file');
  const [download] = await Promise.all([owner.waitForEvent('download'), tap(owner, '[data-action="export"]')]);
  const backup = JSON.parse(fs.readFileSync(await download.path(), 'utf8'));
  assert.equal(backup.app, 'bloom');
  assert.equal(Object.keys(backup.days).length, counts[0]);

  // Import into a fresh phone.
  const impCtx = await newPhone(browser);
  const imp = await impCtx.newPage();
  watch(imp, 'import');
  await imp.goto(BASE);
  await tap(imp, '[data-step="restore"]');
  fs.writeFileSync('/tmp/bloom-backup.json', JSON.stringify(backup));
  await imp.setInputFiles('#import-file', '/tmp/bloom-backup.json');
  await confirm(imp);
  await imp.waitForSelector('.ring-day');
  assert.equal(await imp.evaluate(() => Object.keys(window.__bloom.state.days).length), counts[0]);
  await impCtx.close();

  // ---------- PIN lock ----------
  console.log('step: PIN lock');
  await tap(owner, '[data-action="set-pin"]');
  for (const k of '1234') await tap(owner, `[data-pin="${k}"]`);
  await owner.waitForTimeout(200);
  for (const k of '1234') await tap(owner, `[data-pin="${k}"]`);
  await owner.waitForTimeout(300);
  await owner.reload();
  await owner.waitForSelector('.pin');
  await shot(owner, '15-lock');
  for (const k of '1111') await tap(owner, `[data-pin="${k}"]`);
  await owner.waitForSelector('.err-text');
  for (const k of '1234') await tap(owner, `[data-pin="${k}"]`);
  await owner.waitForSelector('.tabs');
  // Leaving the app with a dialog open: the lock must not leave it usable.
  await tap(owner, '[data-view="settings"]');
  await tap(owner, '[data-action="show-recovery"]');
  await owner.waitForSelector('[data-dlg="1"]');
  await owner.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
    const real = Date.now; Date.now = () => real() + 120000;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
    Date.now = real;
  });
  await owner.waitForSelector('.pin');
  assert.equal(await owner.locator('[data-dlg]').count(), 0, 'dialog closed on lock');
  assert.equal(await owner.locator('.sheet .short-code').count(), 0, 'recovery code not shown');
  for (const k of '1234') await tap(owner, `[data-pin="${k}"]`);
  await owner.waitForSelector('.tabs');

  // ---------- Stop sharing ----------
  console.log('step: Stop sharing');
  await tap(owner, '[data-view="settings"]');
  await tap(owner, '[data-action="disable-sharing"]');
  await confirm(owner);
  await owner.waitForSelector('[data-action="enable-sharing"]');
  // The recovery code stops working once sharing is off.
  const goneCtx = await newPhone(browser);
  const gone = await goneCtx.newPage();
  watch(gone, 'gone');
  await gone.goto(BASE);
  await tap(gone, '[data-step="restore"]');
  await gone.fill('[data-ob="recovery"]', recovery);
  await tap(gone, '[data-action="restore"]');
  await gone.waitForFunction(() => /wasn't found/.test(document.getElementById('toast').textContent), null, { timeout: 15000 });
  await goneCtx.close();

  // ---------- Dark mode + offline ----------
  console.log('step: Dark mode + offline');
  const darkCtx = await newPhone(browser, { dark: true, sw: true });
  const dark = await darkCtx.newPage();
  watch(dark, 'dark');
  await dark.goto(BASE);
  await dark.evaluate((b) => localStorage.setItem('bloom.state.v1', b), await owner.evaluate(() => localStorage.getItem('bloom.state.v1')));
  await dark.evaluate(() => { const s = JSON.parse(localStorage.getItem('bloom.state.v1')); s.lock = null; localStorage.setItem('bloom.state.v1', JSON.stringify(s)); });
  await dark.reload();
  await dark.waitForSelector('.ring-day');
  await dark.evaluate(() => navigator.serviceWorker.ready);
  await dark.reload();
  await dark.waitForSelector('.ring-day');
  await shot(dark, '16-dark-today');
  await darkCtx.setOffline(true);
  await dark.reload();
  await dark.waitForSelector('.ring-day');
  await tap(dark, '[data-view="calendar"]');
  await shot(dark, '17-dark-calendar-offline');

  await browser.close();
  // 404s are expected: the revoked partner document no longer exists.
  const real = errors.filter((e) => !/Failed to load resource|ERR_INTERNET_DISCONNECTED|net::/.test(e));
  if (real.length) {
    console.log('Console errors:\n' + real.join('\n'));
    process.exit(1);
  }
  console.log('ALL E2E CHECKS PASSED');
})().catch((e) => { console.error(e); console.log(errors.join('\n')); process.exit(1); });
