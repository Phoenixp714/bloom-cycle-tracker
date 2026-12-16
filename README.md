# Bloom: a private cycle tracker

A small installable web app for tracking periods, symptoms and moods, with
predictions for the next period and fertile window, plus an optional
read-only partner view.

- **Private by default.** Everything is stored on the phone. Partner sharing
  is opt-in. Data is encrypted on the phone (AES-256-GCM) before it's uploaded,
  so the server only ever stores scrambled data.
- **She controls sharing.** She chooses whether moods, symptoms, notes, sex and
  discharge are shared. Periods and predictions are always shared
  once sharing is on. She can reset the partner code or turn sharing off at any time.
- **Works offline**, installs to the Home Screen, and has no account, ads or tracking.
- **Backups:** a short recovery code like `K7QM4-XPR2T` (when sharing is on)
  that brings everything back on a new phone, plus backup files. The code
  finds and unlocks a small encrypted record holding her sync keys. It can
  only be checked online, one guess per request, so it can't be guessed.

Predictions are estimates based on logged history. This app is not medical
advice and must not be relied on to prevent pregnancy.

## Install on a phone

- **iPhone:** open the site in Safari, tap Share, then **Add to Home Screen**.
  Open Bloom from the Home Screen icon. On iPhone, data saved in Safari stays
  separate from the installed app.
- **Android:** open the site in Chrome, tap the menu, then **Install app**
  (or **Add to Home screen**).

## Pairing a partner

1. On her phone: **Settings → Share with partner**, then **Show partner code**.
2. On the partner's phone: scan the QR code with the camera, or open the link.
   On iPhone, first install Bloom to the Home Screen, open it, choose
   **I have a partner code** and paste the link.

## Setting up sync (one time, free)

Sync uses a free Firebase project (Google). Only encrypted data is stored there.

1. Go to <https://console.firebase.google.com>, click **Create a project**,
   give it a name (for example `bloom-cycle`), and turn Google Analytics off.
2. **Build → Authentication → Get started → Sign-in method → Anonymous →
   Enable → Save.**
3. **Build → Firestore Database → Create database.** Pick a location near you,
   choose **production mode**, and create it.
4. In Firestore, open the **Rules** tab, replace everything with the contents
   of [`firestore.rules`](firestore.rules), and click **Publish**.
   Publish again whenever `firestore.rules` changes.
5. Click the gear icon, then **Project settings → General → Your apps**.
   Click the web icon (`</>`), register an app called `Bloom` (skip hosting),
   and copy `apiKey` and `projectId` into [`config.js`](config.js).

The Firebase web API key is not a secret: it only identifies the project.
Access is limited by the security rules, and the data is encrypted.

## Reminders (one time, free)

Push reminders (period coming, ovulation, her period started, and your own
custom ones) are sent by a small job that runs every hour on GitHub Actions
([`.github/workflows/reminders.yml`](.github/workflows/reminders.yml), code in
[`server/`](server/)). It reads each phone's reminder choices and her upcoming
dates (never her logs), and sends each reminder once.

1. Publish the latest [`firestore.rules`](firestore.rules) (see step 4 above).
2. Firebase console → gear icon → **Project settings → Service accounts →
   Generate new private key**. A `.json` file downloads. Keep it private.
3. On GitHub: **Settings → Secrets and variables → Actions → New repository
   secret**. Name: `FIREBASE_SERVICE_ACCOUNT`. Value: open the `.json` file in
   a text editor and paste all of it. Save, then delete the downloaded file.
4. **Actions → Send reminders → Run workflow.** The first run creates the
   push keys. After that it runs by itself every hour.
5. On each phone: open Bloom from the Home Screen → Settings → **Turn on
   reminders** → Allow. (iPhone needs iOS 16.4 or newer.)

Reminders can arrive up to about an hour after the chosen time, since GitHub
runs the job hourly and sometimes a little late.

## Hosting

The app is plain static files, so any static host works. This repository is
set up for **GitHub Pages** (Settings → Pages → Deploy from branch → `main` / root).

When releasing changes, bump `VERSION` in `sw.js` so installed apps pick up
the new files.

## Development

```bash
npm test                       # unit tests for the cycle predictions
```

End-to-end tests run against the local Firebase emulators:

```bash
npx firebase-tools emulators:start --only auth,firestore --project demo-bloom
EMULATOR=1 node test/serve.mjs
node test/e2e.cjs
(cd server && npm ci) && node test/reminders-e2e.cjs   # needs openssl
```

The end-to-end tests need Playwright with Chromium. To run them against the real
Firebase project instead, start `node test/serve.mjs` without `EMULATOR` and run
`REAL=1 node test/e2e.cjs`.

## How predictions work

- Bleeding days (light, medium or heavy, but not spotting) are grouped into
  periods. One missed day inside a period doesn't split it.
- Cycle length is the median of the last 6 cycles. Cycles shorter than 15 days
  or longer than 90 days are treated as unusual (often a missed log) and left out.
- Until a full cycle is logged, the typical lengths from Settings are used.
- Ovulation is estimated at the luteal phase length (14 days by default)
  before the next period. The fertile window is the 5 days before ovulation
  through the day after it.
- Confidence depends on how many cycles were logged and how much they vary.
