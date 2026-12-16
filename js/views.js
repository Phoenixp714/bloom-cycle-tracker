// Screen rendering. Each function returns an HTML string; app.js wires up
// events through data-action attributes.

import { analyze, dayInfo, stats, isPeriodFlow } from './cycle.js';
import {
  addDays, diffDays, fmtShort, fmtMedium, fmtLong, fmtRange, relDays, parts, weekday,
  daysInMonth, monthStart, monthName,
} from './dates.js';
import { FLOWS, SYMPTOMS, MOODS, DISCHARGE, SEX } from './store.js';
import { esc, cap, icon, plural, timeAgo, isStandalone, isIOS } from './ui.js';
import * as sync from './sync.js';
import { guideHtml, currentGuideKey } from './guide.js';
import { findPatterns } from './patterns.js';
import * as rem from './reminders.js';
import { BUILT_INS, describe } from './schedule.js';

export const PHASES = {
  menstrual: {
    label: 'Period',
    about: 'Energy is often lower during a period. Rest, warmth and staying hydrated can help.',
    partner: 'Energy is often lower now. Warmth, rest, snacks and a little extra care go a long way.',
  },
  follicular: {
    label: 'Follicular phase',
    about: 'After the period, rising estrogen often brings more energy and a lifted mood.',
    partner: 'Energy and mood often pick up in this phase.',
  },
  fertile: {
    label: 'Fertile window',
    about: 'The days around ovulation when pregnancy is most likely. This is an estimate.',
    partner: 'These are estimated to be the most fertile days of the cycle.',
  },
  ovulation: {
    label: 'Ovulation (estimated)',
    about: 'Estimated ovulation day, the peak of the fertile window. This is an estimate.',
    partner: 'Estimated ovulation day: the peak of the fertile window.',
  },
  luteal: {
    label: 'Luteal phase',
    about: 'The second half of the cycle. PMS symptoms like bloating, cravings or mood changes can show up toward the end.',
    partner: 'PMS symptoms like bloating, cravings or mood changes can show up toward the end of this phase.',
  },
  late: {
    label: 'Period is late',
    about: 'Cycles can vary, especially in the months after stopping birth control.',
    partner: 'Cycles can vary, especially in the months after stopping birth control.',
  },
};

const FLOW_LABEL = { spotting: 'Spotting', light: 'Light', medium: 'Medium', heavy: 'Heavy' };

// ---------- Shared pieces ----------

function ring(a) {
  const c = a.current;
  const size = 260;
  const r = 112;
  const cx = size / 2;
  const total = Math.max(a.cycleLength, c ? c.cycleDay : 0);
  let segs = '';
  let marker = '';
  if (c) {
    const gap = total > 40 ? 0.4 : 0.8; // degrees between days
    const per = 360 / total;
    const ovDay = diffDays(c.start, c.ovulation) + 1;
    for (let d = 1; d <= total; d++) {
      let cls = 'seg';
      if (d <= a.periodLength) cls += ' seg-period';
      else if (c.late === 0 && d >= ovDay - 5 && d <= ovDay + 1) cls += d === ovDay ? ' seg-ov' : ' seg-fertile';
      if (d > a.cycleLength) cls += ' seg-late';
      if (d < c.cycleDay) cls += ' seg-past';
      const a0 = (d - 1) * per + gap / 2 - 90;
      const a1 = d * per - gap / 2 - 90;
      segs += `<path class="${cls}" d="${arc(cx, cx, r, a0, a1)}"/>`;
    }
    const ang = ((c.cycleDay - 0.5) * per - 90) * Math.PI / 180;
    marker = `<circle class="ring-marker" cx="${cx + r * Math.cos(ang)}" cy="${cx + r * Math.sin(ang)}" r="11"/>`;
  } else {
    segs = `<circle class="seg" cx="${cx}" cy="${cx}" r="${r}" fill="none"/>`;
  }

  let big;
  let small;
  let sub;
  if (!c) {
    big = '<span class="ring-hello">Welcome</span>';
    small = 'Log a period to begin';
    sub = '';
  } else {
    big = `<span class="ring-label">Day</span><span class="ring-day">${c.cycleDay}</span>`;
    small = c.onPeriod ? `Period · day ${c.periodDay}` : PHASES[c.phase].label;
    if (c.onPeriod) sub = '';
    else if (c.late > 0) sub = `${plural(c.late, 'day')} late`;
    else if (c.daysUntilNext === 0) sub = 'Period expected today';
    else sub = `Period ${relDays(c.daysUntilNext)}`;
  }

  return `
    <div class="ring-wrap phase-${c ? c.phase : 'none'}">
      <svg class="ring" viewBox="0 0 ${size} ${size}" role="img" aria-label="${c ? `Cycle day ${c.cycleDay}` : 'No cycle data yet'}">
        ${segs}${marker}
      </svg>
      <div class="ring-center">
        <div class="ring-big">${big}</div>
        <div class="ring-phase">${esc(small)}</div>
        ${sub ? `<div class="ring-sub">${esc(sub)}</div>` : ''}
      </div>
    </div>`;
}

function arc(cx, cy, r, a0, a1) {
  const rad = (x) => (x * Math.PI) / 180;
  const x0 = cx + r * Math.cos(rad(a0));
  const y0 = cy + r * Math.sin(rad(a0));
  const x1 = cx + r * Math.cos(rad(a1));
  const y1 = cy + r * Math.sin(rad(a1));
  const large = a1 - a0 > 180 ? 1 : 0;
  return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${r} ${r} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

function approx(a) {
  return a.uncertainty >= 2 ? ` <span class="muted">(±${a.uncertainty} days)</span>` : '';
}

function upcoming(a) {
  const c = a.current;
  if (!c) return '';
  const rows = [];
  const next = a.predictedPeriods.find((p) => !p.current);
  if (next) {
    const label = c.late > 0 ? 'Any day now' : `${fmtLong(next.start)}`;
    rows.push(`<div class="row"><span class="dot dot-period"></span><div><div class="row-title">Next period</div>
      <div class="row-sub">${esc(label)}${c.late > 0 ? '' : approx(a)}</div></div></div>`);
  }
  const fw = a.fertileWindows.find((w) => w.end >= a.today);
  if (fw) {
    const now = a.today >= fw.start;
    rows.push(`<div class="row"><span class="dot dot-fertile"></span><div><div class="row-title">Fertile window${now ? ' <span class="pill">now</span>' : ''}</div>
      <div class="row-sub">${esc(fmtRange(fw.start, fw.end))} · ovulation around ${esc(fmtShort(fw.ovulation))}</div></div></div>`);
  }
  return `<section class="card"><h2 class="card-title">Coming up</h2>${rows.join('')}</section>`;
}

function confidenceNote(a, profile, forPartner = false) {
  const notes = [];
  const her = forPartner ? 'her' : 'your';
  if (a.confidence === 'none') {
    notes.push(`Predictions use ${her} typical cycle length for now. They'll adjust as more periods are logged.`);
  } else if (a.confidence === 'low') {
    notes.push(`Predictions are rough for now: they're based on ${plural(a.usedCycles, 'cycle')}${a.variation !== null ? ` that varied by up to ${plural(a.variation, 'day')}` : ''}.`);
  }
  if (profile && profile.offBirthControl && a.confidence !== 'high') {
    notes.push('After stopping hormonal birth control, cycles often take a few months to settle into a pattern.');
  }
  if (!notes.length) return '';
  return `<p class="note">${notes.map(esc).join(' ')}</p>`;
}

function lateNote(a, forPartner) {
  const c = a.current;
  if (!c || c.late === 0) return '';
  let msg = forPartner
    ? 'Her period is later than predicted. Cycles can vary, especially in the months after stopping birth control.'
    : 'Your period is later than predicted. Cycles can vary, especially in the months after stopping birth control. If it already started, log it on the calendar.';
  if (!forPartner && c.late >= 5) msg += ' If there is any chance of pregnancy, a home test can tell you for sure.';
  return `<p class="note note-warn">${esc(msg)}</p>`;
}

function chipsList(list) {
  return list.map((x) => `<span class="chip small static">${esc(cap(x))}</span>`).join('');
}

function entrySummary(e) {
  if (!e) return '';
  const bits = [];
  if (e.flow) bits.push(`<span class="chip small static ${isPeriodFlow(e.flow) ? 'chip-period' : ''}">${FLOW_LABEL[e.flow]}${isPeriodFlow(e.flow) ? ' flow' : ''}</span>`);
  if (e.moods) bits.push(chipsList(e.moods));
  if (e.symptoms) bits.push(chipsList(e.symptoms));
  if (e.discharge) bits.push(`<span class="chip small static">Discharge: ${esc(e.discharge)}</span>`);
  if (e.sex) bits.push(`<span class="chip small static">Sex: ${esc(e.sex)}</span>`);
  let html = bits.length ? `<div class="chips">${bits.join('')}</div>` : '';
  if (e.note) html += `<p class="entry-note">${esc(e.note)}</p>`;
  return html;
}

// ---------- Today (owner) ----------

function listText(items) {
  const xs = items.map((x) => esc(x));
  if (xs.length <= 1) return xs.join('');
  return `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;
}

// Symptoms ordered by how often she logs them, so her usual ones come first.
function symptomOrder(days) {
  const counts = {};
  for (const e of Object.values(days)) for (const sy of e.symptoms || []) counts[sy] = (counts[sy] || 0) + 1;
  return [...SYMPTOMS].sort((x, y) => (counts[y] || 0) - (counts[x] || 0));
}

function quickChips(field, options, selected, multi, labels = {}) {
  return options.map((o) => {
    const on = multi ? (selected || []).includes(o) : selected === o;
    return `<button class="chip ${on ? 'on' : ''}" aria-pressed="${on}" data-action="quick" data-field="${field}"
      data-value="${esc(o)}" data-multi="${multi ? 1 : ''}">${esc(labels[o] || cap(o))}</button>`;
  }).join('');
}

function checkIn(app, a, today) {
  const st = app.state;
  const c = a.current;
  const e = st.days[today] || {};
  const onPeriod = (c && c.onPeriod) || isPeriodFlow(e.flow) || e.flow === 'spotting';
  const QUICK = 6;
  const order = symptomOrder(st.days);
  const shown = order.slice(0, QUICK);
  for (const sy of e.symptoms || []) if (!shown.includes(sy)) shown.push(sy);
  const extras = [];
  if (e.sex) extras.push('sex');
  if (e.discharge) extras.push('discharge');
  if (e.note) extras.push('a note');
  return `
    <section class="card checkin">
      <div class="card-head">
        <h2 class="card-title">How's today?</h2>
        <button class="btn ghost small" data-action="open-day" data-date="${today}">All details ${icon('right')}</button>
      </div>
      ${onPeriod ? `<h3>Flow</h3><div class="chips">${quickChips('flow', FLOWS, e.flow, false, FLOW_LABEL)}</div>`
        : '<button class="btn secondary block period-btn" data-action="period-start">My period started today</button>'}
      <h3>Mood</h3>
      <div class="chips">${quickChips('moods', MOODS, e.moods, true)}</div>
      <h3>Symptoms</h3>
      <div class="chips">${quickChips('symptoms', shown, e.symptoms, true)}
        ${order.length > shown.length ? `<button class="chip chip-more" data-action="open-day" data-date="${today}">More…</button>` : ''}</div>
      ${extras.length ? `<p class="hint">Also logged today: ${listText(extras)}.</p>` : ''}
    </section>`;
}

function headsUp(a, pat) {
  const c = a.current;
  if (!c || c.onPeriod || c.late > 0 || c.daysUntilNext < 1 || c.daysUntilNext > 5 || !pat.preTags.length) return '';
  return `<section class="card heads-up"><h2 class="card-title">Heads-up</h2>
    <p>Your period is due ${esc(relDays(c.daysUntilNext))}. Around this time you often log:</p>
    <div class="chips">${pat.preTags.slice(0, 4).map((t) => `<span class="chip small static">${esc(cap(t))}</span>`).join('')}</div></section>`;
}

export function todayView(app) {
  const st = app.state;
  const today = app.today();
  const a = analyze(st.days, st.settings, today);
  const c = a.current;
  const pat = findPatterns(a, st.days);
  const hi = st.profile.name ? `Hi, ${esc(st.profile.name)}` : 'Hi there';

  return `
    <header class="top">
      <div><div class="eyebrow">${esc(fmtLong(today))}</div><h1>${hi}</h1></div>
      ${syncBadge(app)}
    </header>
    ${ring(a)}
    ${c && c.probablyOnPeriod && !(st.days[today] && st.days[today].flow) ? '<p class="note">Still on your period? Tap today\'s flow below.</p>' : ''}
    ${lateNote(a, false)}
    ${headsUp(a, pat)}
    ${checkIn(app, a, today)}
    ${upcoming(a)}
    ${c ? `<section class="card"><h2 class="card-title">${esc(c.onPeriod ? PHASES.menstrual.label : PHASES[c.phase].label)}</h2>
      <p class="muted">${esc(PHASES[c.onPeriod ? 'menstrual' : c.phase].about)}</p>
      <button class="btn ghost small link-btn" data-action="open-guide" data-phase="${currentGuideKey(a)}">Food & movement tips ${icon('right')}</button></section>` : ''}
    ${confidenceNote(a, st.profile)}
  `;
}

function syncBadge(app) {
  const s = app.state.sync;
  if (!s) return '';
  let cls = 'ok';
  let title = 'Shared with partner';
  if (s.error) { cls = 'err'; title = 'Not synced yet'; } else if (s.dirty) { cls = 'pending'; title = 'Syncing'; }
  return `<button class="sync-badge ${cls}" data-action="go" data-view="settings" aria-label="${title}" title="${title}">${icon('cloud')}</button>`;
}

// ---------- Calendar ----------

export function calendarView(app, { readOnly = false } = {}) {
  const today = app.today();
  const { days, settings } = app.data();
  const a = analyze(days, settings, today);
  const { y, m } = app.calMonth;
  const first = monthStart(y, m);
  const lead = weekday(first);
  const n = daysInMonth(y, m);
  let cells = '';
  for (let i = 0; i < lead; i++) cells += '<div class="cal-cell empty"></div>';
  for (let d = 1; d <= n; d++) {
    const date = addDays(first, d - 1);
    const info = dayInfo(a, date, days);
    const cls = ['cal-cell'];
    if (info.period) cls.push('is-period', `flow-${info.entry.flow}`);
    if (info.spotting) cls.push('is-spotting');
    if (info.predictedPeriod) cls.push('is-predicted');
    if (info.fertile) cls.push('is-fertile');
    if (info.ovulation) cls.push('is-ovulation');
    if (date === today) cls.push('is-today');
    if (date > today) cls.push('is-future');
    const labels = [fmtLong(date)];
    if (info.period) labels.push(`${FLOW_LABEL[info.entry.flow]} flow`);
    if (info.spotting) labels.push('spotting');
    if (info.predictedPeriod) labels.push('predicted period');
    if (info.ovulation) labels.push('estimated ovulation');
    else if (info.fertile) labels.push('fertile window');
    if (info.hasLog) labels.push('has notes');
    cells += `<button class="${cls.join(' ')}" data-action="open-day" data-date="${date}" aria-label="${esc(labels.join(', '))}">
      <span class="num">${d}</span>${info.hasLog ? '<span class="log-dot"></span>' : ''}</button>`;
  }
  const isCurrentMonth = parts(today).y === y && parts(today).m === m;
  return `
    <header class="top">
      <div><div class="eyebrow">${readOnly ? esc(app.partnerName()) + "'s calendar" : 'Calendar'}</div><h1>${monthName(m)} <span class="muted-strong">${y}</span></h1></div>
      <div class="top-actions">
        ${isCurrentMonth ? '' : '<button class="btn small ghost" data-action="cal-today">Today</button>'}
        <button class="icon-btn" data-action="cal-prev" aria-label="Previous month">${icon('left')}</button>
        <button class="icon-btn" data-action="cal-next" aria-label="Next month">${icon('right')}</button>
      </div>
    </header>
    <section class="card cal-card">
      <div class="cal-grid cal-head">${['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((x) => `<div>${x}</div>`).join('')}</div>
      <div class="cal-grid" id="cal-grid">${cells}</div>
    </section>
    <div class="legend">
      <span><i class="lg lg-period"></i>Period</span>
      <span><i class="lg lg-predicted"></i>Predicted</span>
      <span><i class="lg lg-fertile"></i>Fertile</span>
      <span><i class="lg lg-ov"></i>Ovulation</span>
      <span><i class="lg lg-log"></i>Notes</span>
    </div>
    <p class="hint">${readOnly ? 'Tap a day to see details.' : 'Tap any day to log or edit it.'}</p>
  `;
}

// ---------- Day editor (owner) ----------

function chipGroup(field, options, selected, multi, labels = {}) {
  return `<div class="chips" role="group">${options.map((o) => {
    const on = multi ? (selected || []).includes(o) : selected === o;
    return `<button class="chip ${on ? 'on' : ''} ${field === 'flow' && o !== 'spotting' ? 'chip-flow' : ''}" aria-pressed="${on}"
      data-action="${multi ? 'toggle' : 'pick'}" data-field="${field}" data-value="${esc(o)}">${esc(labels[o] || cap(o))}</button>`;
  }).join('')}</div>`;
}

function sheetHeader(date, today, nav = true) {
  return `
    <div class="sheet-head">
      ${nav ? `<button class="icon-btn" data-action="sheet-day" data-date="${addDays(date, -1)}" aria-label="Previous day">${icon('left')}</button>` : '<span></span>'}
      <div class="sheet-title"><div class="eyebrow">${date === today ? 'Today' : esc(relDays(diffDays(today, date)))}</div><h2>${esc(fmtLong(date))}</h2></div>
      ${nav ? `<button class="icon-btn" data-action="sheet-day" data-date="${addDays(date, 1)}" aria-label="Next day" ${date >= today ? 'disabled' : ''}>${icon('right')}</button>` : '<span></span>'}
    </div>`;
}

export function dayEditor(app, date) {
  const st = app.state;
  const today = app.today();
  if (date > today) return dayInfoSheet(app, date, false);
  const e = st.days[date] || {};
  return `
    ${sheetHeader(date, today)}
    <div class="sheet-body">
      <h3>Period</h3>
      ${chipGroup('flow', FLOWS, e.flow, false, FLOW_LABEL)}
      <h3>Mood</h3>
      ${chipGroup('moods', MOODS, e.moods, true)}
      <h3>Symptoms</h3>
      ${chipGroup('symptoms', SYMPTOMS, e.symptoms, true)}
      <h3>Sex</h3>
      ${chipGroup('sex', SEX, e.sex, false)}
      <h3>Discharge</h3>
      ${chipGroup('discharge', DISCHARGE, e.discharge, false)}
      <h3>Notes</h3>
      <textarea rows="3" maxlength="2000" placeholder="Anything else about today…" data-input="note" aria-label="Notes">${esc(e.note || '')}</textarea>
      <div class="sheet-foot">
        ${Object.keys(e).length ? '<button class="btn ghost danger-text" data-action="clear-day">Clear this day</button>' : '<span></span>'}
        <button class="btn primary" data-action="close-sheet">Done</button>
      </div>
    </div>`;
}

// Read-only details for future days, and for the partner view.
export function dayInfoSheet(app, date, partner) {
  const today = app.today();
  const { days, settings } = app.data();
  const a = analyze(days, settings, today);
  const info = dayInfo(a, date, days);
  const lines = [];
  if (info.period) lines.push(`<p><span class="dot dot-period"></span> Period · ${FLOW_LABEL[info.entry.flow].toLowerCase()} flow</p>`);
  if (info.spotting) lines.push('<p><span class="dot dot-period light"></span> Spotting</p>');
  if (info.predictedPeriod) lines.push('<p><span class="dot dot-predicted"></span> Period predicted</p>');
  if (info.ovulation) lines.push('<p><span class="dot dot-fertile"></span> Estimated ovulation day</p>');
  else if (info.fertile) lines.push('<p><span class="dot dot-fertile"></span> Fertile window (estimated)</p>');
  if (!lines.length) {
    const c = a.current;
    if (c && date >= c.start) lines.push(`<p class="muted">Cycle day ${diffDays(c.start, date) + 1}${date > today ? ' (if the cycle goes as predicted)' : ''}</p>`);
    else lines.push('<p class="muted">Nothing logged.</p>');
  }
  const e = info.entry;
  const rest = e ? { ...e, flow: undefined } : null;
  const hasRest = rest && Object.values(rest).some((v) => v !== undefined);
  return `
    ${sheetHeader(date, today, false)}
    <div class="sheet-body">
      ${lines.join('')}
      ${hasRest ? `<h3>${partner ? 'She logged' : 'Logged'}</h3>${entrySummary(rest)}` : ''}
      ${date > today && !partner ? '<p class="hint">You can log a day once it arrives.</p>' : ''}
      <div class="sheet-foot"><span></span><button class="btn primary" data-action="close-sheet">Close</button></div>
    </div>`;
}

// ---------- Insights ----------

function patternsCard(a, days) {
  const pat = findPatterns(a, days);
  let body;
  if (pat.needMore) {
    body = '<p class="muted">Patterns show up once you\'ve logged 2 full cycles. Keep tapping your moods and symptoms on the Today screen.</p>';
  } else if (!pat.items.length) {
    body = '<p class="muted">No clear patterns yet. The more days you log, the more this can spot.</p>';
  } else {
    const rows = [];
    const chipsFor = (list) => `<div class="chips">${list.map((t) => `<span class="chip small static">${esc(cap(t.tag))} <b>${t.count}/${t.total}</b></span>`).join('')}</div>`;
    for (const it of pat.items) {
      if (it.kind === 'trend') {
        rows.push(['dot-fertile', 'Your cycles are getting more regular.',
          `Your last 3 cycles varied by ${plural(it.recentRange, 'day')}, compared with up to ${plural(it.allRange, 'day')} overall.`]);
      } else if (it.kind === 'last') {
        rows.push(['dot-fertile', `Your last cycle was ${plural(Math.abs(it.diff), 'day')} ${it.diff > 0 ? 'longer' : 'shorter'} than usual.`, `It lasted ${it.last} days.`]);
      }
    }
    const pre = pat.items.filter((t) => t.kind === 'pre');
    const per = pat.items.filter((t) => t.kind === 'period');
    let html = rows.map(([dot, main, sub]) => `<div class="row pattern"><span class="dot ${dot}"></span><div><div>${esc(main)}</div><div class="row-sub">${esc(sub)}</div></div></div>`).join('');
    if (pre.length) {
      const lead = Math.max(...pre.map((t) => t.lead));
      html += `<div class="row pattern"><span class="dot dot-pre"></span><div><div>In the ${lead === 1 ? 'day' : `${lead} days`} before your period, you often log:</div>${chipsFor(pre)}</div></div>`;
    }
    if (per.length) {
      html += `<div class="row pattern"><span class="dot dot-period"></span><div><div>During your period, you often log:</div>${chipsFor(per)}</div></div>`;
    }
    body = html + '<p class="hint">Numbers show how many of your recent cycles had it.</p>';
  }
  return `<section class="card"><h2 class="card-title">Your patterns</h2>${body}</section>`;
}

export function insightsView(app) {
  const st = app.state;
  const today = app.today();
  const a = analyze(st.days, st.settings, today);
  const s = stats(a, st.days);
  const statBox = (label, value, unit) => `<div class="stat"><div class="stat-value">${value ?? '–'}${value != null && unit ? `<span>${unit}</span>` : ''}</div><div class="stat-label">${label}</div></div>`;

  let history = '';
  const rows = [];
  if (a.current) {
    rows.push({ start: a.current.start, length: a.current.cycleDay, periodLength: a.periods[a.periods.length - 1].length, current: true, valid: true });
  }
  for (const cyc of [...a.cycles].reverse()) rows.push(cyc);
  if (rows.length) {
    const max = Math.max(...rows.map((r) => r.length), a.cycleLength);
    history = rows.slice(0, 24).map((r) => `
      <div class="hist-row ${r.valid ? '' : 'invalid'}">
        <div class="hist-label">${esc(fmtMedium(r.start))}${r.current ? ' <span class="pill">now</span>' : ''}</div>
        <div class="hist-bar" style="--w:${(r.length / max) * 100}%">
          <span class="hist-period" style="width:${(Math.min(r.periodLength, r.length) / max) * 100}%"></span>
        </div>
        <div class="hist-len">${r.length}${r.current ? '+' : ''} d</div>
      </div>`).join('');
  }

  const countList = (list) => list.length
    ? `<div class="chips">${list.map(([k, n]) => `<span class="chip small static">${esc(cap(k))} <b>${n}</b></span>`).join('')}</div>`
    : '<p class="muted">Nothing logged yet.</p>';

  const conf = {
    none: 'Not enough history yet: predictions use your settings.',
    low: 'Low: still learning your pattern.',
    medium: 'Medium: your cycles vary a bit.',
    high: 'High: your cycles are regular.',
  }[a.confidence];

  return `
    <header class="top"><div><div class="eyebrow">Your patterns</div><h1>Insights</h1></div></header>
    <div class="stats">
      ${statBox('Average cycle', s.avgCycle, 'days')}
      ${statBox('Average period', s.avgPeriod, 'days')}
      ${statBox('Cycle range', s.shortest != null ? `${s.shortest}–${s.longest}` : null, 'days')}
      ${statBox('Cycles logged', s.cyclesLogged)}
    </div>
    ${patternsCard(a, st.days)}
    <section class="card guide" id="guide">
      <h2 class="card-title">Your cycle phases</h2>
      <p class="hint">Day ranges are based on ${a.cycleSource === 'history' ? 'your logged cycles' : 'your typical cycle length'}. Tap a phase to learn more.</p>
      ${guideHtml(a)}
      <p class="hint">General guidance only. Everyone is different, so let how you feel be your guide.</p>
    </section>
    <section class="card">
      <h2 class="card-title">Prediction confidence</h2>
      <p>${esc(conf)}</p>
      <p class="muted">Predicting a ${a.cycleLength}-day cycle and ${plural(a.periodLength, 'day')} of bleeding${a.cycleSource === 'settings' ? ' (from settings)' : ''}.</p>
    </section>
    <section class="card">
      <h2 class="card-title">Cycle history</h2>
      ${history || '<p class="muted">Log your periods and your cycles will show up here.</p>'}
      ${a.cycles.some((c) => !c.valid) ? '<p class="hint">Faded cycles look unusual (often a missed log) and are left out of predictions.</p>' : ''}
    </section>
    <section class="card">
      <h2 class="card-title">Common symptoms</h2>
      <p class="hint">Last few cycles</p>
      ${countList(s.topSymptoms)}
    </section>
    <section class="card">
      <h2 class="card-title">Common moods</h2>
      <p class="hint">Last few cycles</p>
      ${countList(s.topMoods)}
    </section>
    <p class="disclaimer">Predictions are estimates based on logged history. Don't rely on this app to prevent pregnancy.</p>
  `;
}

// ---------- Reminders ----------

function remindersCard(app) {
  const role = rem.role(app);
  const r = app.state.reminders;
  const block = rem.blocker(app);
  let body;
  if (block === 'install') {
    body = '<p class="note">To get reminders, open Bloom from its Home Screen icon. (Needs iOS 16.4 or newer.)</p>';
  } else if (block === 'unsupported') {
    body = '<p class="muted">This browser can\'t show notifications.</p>';
  } else if (block === 'config') {
    body = '<p class="muted">Reminders aren\'t set up in this copy of the app.</p>';
  } else if (block === 'sharing') {
    body = '<p class="muted">Reminders use the same secure connection as partner sharing. Turn on sharing above to use them.</p>';
  } else if (block === 'waiting') {
    body = '<p class="muted">Reminders will be available once her phone has the latest version of Bloom. Ask her to open it, then tap Refresh.</p>';
  } else if (!r || !r.on) {
    const denied = rem.permission() === 'denied';
    body = `<p class="muted">${role === 'owner' ? 'Get a notification before your period, on ovulation day and more.' : 'Get a notification when her period starts, before it\'s due and more.'} You choose which ones and when.</p>
      ${denied ? '<p class="note note-warn">Notifications are turned off for Bloom. Turn them on in your phone\'s Settings → Notifications → Bloom, then try again.</p>' : ''}
      <button class="btn primary block" data-action="rem-on" ${app.busy ? 'disabled' : ''}>${icon('bell')} Turn on reminders</button>`;
  } else {
    const p = r.prefs;
    const warn = rem.permission() !== 'granted'
      ? '<p class="note note-warn">Notifications are turned off for Bloom in your phone\'s settings, so reminders can\'t show up.</p>'
      : r.error ? `<p class="sync-status err">${icon('cloud')} ${r.error === 'network' ? 'Offline: changes will be saved when you reconnect.' : 'Could not save changes. Will retry automatically.'}</p>` : '';
    const builtins = BUILT_INS[role].map((b) => toggle('rem', b.id, p.builtins[b.id], b.label)).join('');
    const custom = p.custom.map((c) => `<div class="rem-row">
        <div><div class="row-title">${esc(c.text)}</div><div class="row-sub">${esc(describe(c, p.time))}</div></div>
        <button class="icon-btn" data-action="rem-delete" data-id="${esc(c.id)}" aria-label="Delete reminder">${icon('close')}</button>
      </div>`).join('');
    body = `${warn}
      <label class="setting-row"><span>Send at</span><input type="time" class="time-input" data-rem="time" value="${esc(p.time)}"></label>
      ${builtins}
      <h3>Your own reminders</h3>
      ${custom || '<p class="muted small">Add your own, like a supplement or a "plan something nice" nudge.</p>'}
      <button class="btn secondary block" data-action="rem-add">${icon('plus')} Add a reminder</button>
      <button class="btn ghost block danger-text" data-action="rem-off">Turn off reminders</button>`;
  }
  return `<section class="card" id="reminders"><h2 class="card-title">Reminders</h2>${body}</section>`;
}

export function reminderEditor(app) {
  const role = rem.role(app);
  const p = rem.get(app).prefs;
  const her = role === 'partner';
  const offsets = [];
  for (let d = 10; d >= 1; d--) offsets.push([-d, `${d} day${d === 1 ? '' : 's'} before`]);
  offsets.push([0, 'On the day']);
  for (let d = 1; d <= 10; d++) offsets.push([d, `${d} day${d === 1 ? '' : 's'} after`]);
  const events = [
    ['period', her ? 'her period starts' : 'my period starts'],
    ['ovulation', 'ovulation day'],
    ['fertile', 'the fertile window starts'],
    ['daily', 'Every day'],
  ];
  return `
    <div class="sheet-head"><span></span><div class="sheet-title"><h2>New reminder</h2></div>
      <button class="icon-btn" data-action="close-sheet" aria-label="Close">${icon('close')}</button></div>
    <div class="sheet-body">
      <label class="field"><span>Message</span>
        <input type="text" id="rem-text" maxlength="120" placeholder="${her ? 'e.g. Pick up her favorite snacks' : 'e.g. Take your iron supplement'}"></label>
      <div class="field"><span>When</span>
        <div class="rem-when">
          <select id="rem-offset" aria-label="Days">${offsets.map(([v, l]) => `<option value="${v}" ${v === -1 ? 'selected' : ''}>${l}</option>`).join('')}</select>
          <select id="rem-event" aria-label="Event">${events.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select>
        </div>
      </div>
      <label class="field"><span>Time</span><input type="time" class="time-input" id="rem-time" value="${esc(p.time)}"></label>
      <div class="sheet-foot">
        <button class="btn ghost" data-action="close-sheet">Cancel</button>
        <button class="btn primary" data-action="rem-save">Save</button>
      </div>
    </div>`;
}

// ---------- Settings (owner) ----------

function stepper(field, value, min, max, unit) {
  return `<div class="stepper" data-field="${field}">
    <button class="icon-btn" data-action="step" data-field="${field}" data-delta="-1" aria-label="Decrease" ${value <= min ? 'disabled' : ''}>${icon('minus')}</button>
    <span class="stepper-value">${value} <small>${unit}</small></span>
    <button class="icon-btn" data-action="step" data-field="${field}" data-delta="1" aria-label="Increase" ${value >= max ? 'disabled' : ''}>${icon('plus')}</button>
  </div>`;
}

function toggle(action, key, on, label, sub = '') {
  return `<label class="toggle-row">
    <span><span class="row-title">${esc(label)}</span>${sub ? `<span class="row-sub">${esc(sub)}</span>` : ''}</span>
    <input type="checkbox" role="switch" data-toggle="${action}" data-key="${key}" ${on ? 'checked' : ''} ${key === 'period' ? 'disabled' : ''}>
  </label>`;
}

export function syncStatusText(s) {
  if (!s) return '';
  if (s.error === 'network') return 'Offline: changes will sync when you reconnect.';
  if (s.error) return 'Could not sync. Will retry automatically.';
  if (s.dirty) return 'Syncing…';
  return `Up to date · synced ${timeAgo(s.lastSyncedAt)}`;
}

export function settingsView(app) {
  const st = app.state;
  const s = st.sync;
  const configured = sync.isConfigured();

  let sharing;
  if (!configured) {
    sharing = '<p class="muted">Partner sharing isn\'t set up in this copy of the app yet.</p>';
  } else if (!s) {
    sharing = `<p class="muted">Let your partner see your cycle on their phone. Your data is encrypted on this phone before it's uploaded, and only phones with your code can unlock it. You choose what they see.</p>
      <button class="btn primary block" data-action="enable-sharing">${icon('heart')} Share with partner</button>`;
  } else {
    sharing = `
      <p class="sync-status ${s.error ? 'err' : ''}">${icon('cloud')} ${esc(syncStatusText(s))}</p>
      <button class="btn primary block" data-action="show-pairing">${icon('share')} Show partner code</button>
      <h3>What your partner can see</h3>
      ${toggle('share', 'period', true, 'Periods & predictions', 'Always shared')}
      ${toggle('share', 'moods', st.share.moods, 'Moods')}
      ${toggle('share', 'symptoms', st.share.symptoms, 'Symptoms')}
      ${toggle('share', 'notes', st.share.notes, 'Notes')}
      ${toggle('share', 'sex', st.share.sex, 'Sex')}
      ${toggle('share', 'body', st.share.body, 'Discharge')}
      <div class="btn-row">
        <button class="btn ghost" data-action="reset-partner">Reset partner code</button>
        <button class="btn ghost danger-text" data-action="disable-sharing">Stop sharing</button>
      </div>`;
  }

  return `
    <header class="top"><div><div class="eyebrow">Bloom</div><h1>Settings</h1></div></header>

    <section class="card">
      <h2 class="card-title">Partner sharing</h2>
      ${sharing}
    </section>

    ${remindersCard(app)}

    <section class="card">
      <h2 class="card-title">About you</h2>
      <label class="field"><span>Your name <small>(shown to your partner)</small></span>
        <input type="text" maxlength="40" value="${esc(st.profile.name)}" data-setting="name" placeholder="Optional" autocomplete="given-name"></label>
      ${toggle('profile', 'offBirthControl', st.profile.offBirthControl, 'Recently stopped birth control', 'Adds context to predictions')}
    </section>

    <section class="card">
      <h2 class="card-title">Your cycle</h2>
      <p class="hint">Used until you've logged enough periods. After that, predictions come from your own history.</p>
      <div class="setting-row"><span>Typical cycle length</span>${stepper('cycleLength', st.settings.cycleLength, 15, 90, 'days')}</div>
      <div class="setting-row"><span>Typical period length</span>${stepper('periodLength', st.settings.periodLength, 1, 15, 'days')}</div>
      <div class="setting-row"><span>Luteal phase <small class="muted">(ovulation to period)</small></span>${stepper('lutealLength', st.settings.lutealLength, 8, 18, 'days')}</div>
    </section>

    <section class="card">
      <h2 class="card-title">Backup</h2>
      ${s ? `<p class="muted">If you get a new phone, your recovery code brings everything back. Write it down or save it somewhere off this phone.</p>
        <button class="btn secondary block" data-action="show-recovery">Show recovery code</button>` : ''}
      <p class="muted">${s ? 'You can also save' : 'Save'} a backup file of everything you've logged.</p>
      <div class="btn-row">
        <button class="btn secondary" data-action="export">Save backup file</button>
        <button class="btn ghost" data-action="import">Restore from file</button>
      </div>
      <input type="file" id="import-file" accept="application/json,.json" hidden>
    </section>

    <section class="card">
      <h2 class="card-title">App lock</h2>
      <p class="muted">${st.lock ? 'A PIN is needed to open the app.' : 'Require a 4-digit PIN to open the app.'}</p>
      <div class="btn-row">
        <button class="btn secondary" data-action="set-pin">${icon('lock')} ${st.lock ? 'Change PIN' : 'Set a PIN'}</button>
        ${st.lock ? '<button class="btn ghost danger-text" data-action="remove-pin">Remove PIN</button>' : ''}
      </div>
    </section>

    <section class="card">
      <h2 class="card-title">About</h2>
      <p class="muted">Your data is stored on this phone${s ? ' and in an encrypted backup that only your codes can unlock' : ''}. There's no account, no ads and no tracking.</p>
      <p class="muted">Predictions are estimates based on your logged history, not medical advice. Don't rely on this app to prevent pregnancy.</p>
      ${installHint()}
      <button class="btn ghost danger-text block" data-action="wipe">Delete all data on this phone</button>
      <p class="version">Version ${esc(app.version)}</p>
    </section>
  `;
}

export function installHint() {
  if (isStandalone()) return '';
  if (isIOS()) {
    return '<p class="note">To install: tap the Share button in Safari, then <b>Add to Home Screen</b>.</p>';
  }
  return '<p class="note">To install: open your browser menu and choose <b>Install app</b> or <b>Add to Home screen</b>.</p>';
}

// ---------- Partner ----------

const SUPPORT = {
  menstrual: [
    'Offer a heating pad, a warm drink or her favorite snacks.',
    'Take something off her plate, like cooking, dishes or errands.',
    'Keep plans flexible if her energy is low.',
  ],
  follicular: [
    'A great time to plan a date or try something new together.',
    'She may enjoy being active together: a hike, a workout or a day out.',
    'Back her plans and projects: motivation is often high now.',
  ],
  fertile: [
    'Energy and mood are often high: plan something fun together.',
    "These are the most fertile days. Keep that in mind if you're not trying for a baby.",
    'She may be up for more social plans than usual.',
  ],
  ovulation: [
    'Energy and mood are often high: plan something fun together.',
    "This is the most fertile point of the cycle. Keep that in mind if you're not trying for a baby.",
    'She may be up for more social plans than usual.',
  ],
  luteal: [
    'Keep plans more relaxed toward the end of this phase.',
    'Have some comfort food around: cravings are common before a period.',
    "If she seems low or on edge, be patient and ask what would help rather than guessing.",
  ],
  late: [
    'Her period may start any day. Having pads, tampons or painkillers at home can help.',
    'Late periods are common, especially in the months after stopping birth control.',
    'Ask how she\'s feeling and follow her lead.',
  ],
};

function partnerHeadsUp(a) {
  const c = a.current;
  if (!c) return '';
  if (c.onLoggedPeriod && c.cycleDay === 1) {
    return '<section class="card heads-up"><h2 class="card-title">Her period started today</h2><p>The first days are often the hardest. A little extra care goes a long way.</p></section>';
  }
  if (!c.onPeriod && c.late === 0 && c.daysUntilNext >= 0 && c.daysUntilNext <= 2) {
    return `<section class="card heads-up"><h2 class="card-title">Heads-up</h2><p>Her period is due ${esc(c.daysUntilNext === 0 ? 'today' : relDays(c.daysUntilNext))}. PMS can peak around now, so some patience and comfort can help.</p></section>`;
  }
  return '';
}

export function partnerTodayView(app) {
  const p = app.state.partner;
  const data = p.data;
  const name = app.partnerName();
  const today = app.today();
  const top = `<header class="top"><div><div class="eyebrow">${esc(fmtLong(today))}</div><h1>${esc(name)}'s cycle</h1></div>
    <button class="icon-btn" data-action="partner-refresh" aria-label="Refresh">${icon('refresh', app.refreshing ? 'spin' : '')}</button></header>`;
  if (!data) {
    return `${top}<section class="card"><p>Couldn't load the shared data yet.</p>
      <button class="btn primary" data-action="partner-refresh">Try again</button></section>`;
  }
  const a = analyze(data.days, data.settings, today);
  const c = a.current;
  const e = data.days[today];
  const feeling = e && (e.moods || e.symptoms)
    ? `<section class="card"><h2 class="card-title">How she's feeling today</h2>${entrySummary({ moods: e.moods, symptoms: e.symptoms })}</section>`
    : '';
  const phaseKey = c ? (c.onPeriod ? 'menstrual' : c.phase) : null;
  return `
    ${top}
    ${p.revoked ? '<p class="note note-warn">Sharing was turned off or the code was reset. Showing the last data received. Ask for a new code in Settings.</p>' : ''}
    ${ring(a)}
    <p class="updated">${p.error === 'network' ? 'Offline · ' : ''}Updated ${esc(timeAgo(p.fetchedAt))}</p>
    ${lateNote(a, true)}
    ${partnerHeadsUp(a)}
    ${feeling}
    ${upcoming(a)}
    ${phaseKey ? `<section class="card"><h2 class="card-title">${esc(PHASES[phaseKey].label)}</h2><p class="muted">${esc(PHASES[phaseKey].partner)}</p>
      <h3>Ways to support her</h3><ul class="support">${SUPPORT[phaseKey].map((t) => `<li>${esc(t)}</li>`).join('')}</ul></section>` : ''}
    ${confidenceNote(a, { offBirthControl: data.offBirthControl }, true)}
  `;
}

export function partnerSettingsView(app) {
  const p = app.state.partner;
  return `
    <header class="top"><div><div class="eyebrow">Bloom</div><h1>Settings</h1></div></header>
    <section class="card">
      <h2 class="card-title">Connected</h2>
      <p class="muted">This phone shows ${esc(app.partnerName())}'s cycle. She decides what's shared and can turn it off at any time.</p>
      <p class="sync-status">${icon('cloud')} Updated ${esc(timeAgo(p.fetchedAt))}</p>
      <div class="btn-row">
        <button class="btn secondary" data-action="partner-refresh">${icon('refresh')} Refresh</button>
        <button class="btn ghost" data-action="partner-recode">Enter a new code</button>
      </div>
    </section>
    ${remindersCard(app)}
    <section class="card">
      <h2 class="card-title">App lock</h2>
      <p class="muted">${app.state.lock ? 'A PIN is needed to open the app.' : 'Require a 4-digit PIN to open the app.'}</p>
      <div class="btn-row">
        <button class="btn secondary" data-action="set-pin">${icon('lock')} ${app.state.lock ? 'Change PIN' : 'Set a PIN'}</button>
        ${app.state.lock ? '<button class="btn ghost danger-text" data-action="remove-pin">Remove PIN</button>' : ''}
      </div>
    </section>
    <section class="card">
      <h2 class="card-title">About</h2>
      <p class="muted">Predictions are estimates based on her logged history, not medical advice.</p>
      ${installHint()}
      <button class="btn ghost danger-text block" data-action="unpair">Disconnect this phone</button>
      <p class="version">Version ${esc(app.version)}</p>
    </section>
  `;
}

// ---------- Onboarding ----------

export function onboardingView(app) {
  const step = app.onboard.step;
  const brand = `<div class="brand"><div class="logo">${icon('today')}</div><h1>Bloom</h1><p class="muted">A private cycle tracker</p></div>`;
  if (step === 'welcome') {
    return `<div class="onboard">
      ${brand}
      ${!isStandalone() && isIOS() ? '<p class="note">Install Bloom first: tap the Share button in Safari, then <b>Add to Home Screen</b>, and open it from there. Data saved in Safari stays separate from the installed app.</p>' : ''}
      <div class="onboard-actions">
        <button class="btn primary block" data-action="onboard" data-step="setup">Start tracking my cycle</button>
        <button class="btn secondary block" data-action="onboard" data-step="pair">I have a partner code</button>
        <button class="btn ghost block" data-action="onboard" data-step="restore">Restore from recovery code</button>
      </div>
      <p class="disclaimer">Everything stays on your phone unless you turn on partner sharing.</p>
    </div>`;
  }
  if (step === 'setup') {
    const o = app.onboard;
    const today = app.today();
    return `<div class="onboard">
      <button class="btn ghost small back" data-action="onboard" data-step="welcome">${icon('left')} Back</button>
      <h1>Let's set things up</h1>
      <p class="muted">All of this can be changed later.</p>
      <label class="field"><span>Your name <small>(optional)</small></span>
        <input type="text" maxlength="40" data-ob="name" value="${esc(o.name)}" autocomplete="given-name"></label>
      <label class="field"><span>When did your last period start? <small>(optional)</small></span>
        <input type="date" data-ob="lastStart" max="${today}" value="${esc(o.lastStart)}"></label>
      <div class="setting-row"><span>How many days does it usually last?</span>${stepper('ob-periodLength', o.periodLength, 1, 15, 'days')}</div>
      <div class="setting-row"><span>How long is your cycle usually?</span>${stepper('ob-cycleLength', o.cycleLength, 15, 90, 'days')}</div>
      <p class="hint">Not sure? Leave it at 28. It will adjust to your real cycles.</p>
      <label class="toggle-row"><span><span class="row-title">I recently stopped hormonal birth control</span></span>
        <input type="checkbox" role="switch" data-ob="offBirthControl" ${o.offBirthControl ? 'checked' : ''}></label>
      <button class="btn primary block" data-action="onboard-finish">Start</button>
    </div>`;
  }
  if (step === 'pair') {
    return `<div class="onboard">
      <button class="btn ghost small back" data-action="onboard" data-step="welcome">${icon('left')} Back</button>
      <h1>Connect to your partner</h1>
      <p class="muted">Ask her to open Bloom, go to <b>Settings → Show partner code</b>, and send you the code or link.</p>
      ${!isStandalone() && isIOS() ? '<p class="note">On iPhone, add Bloom to your Home Screen first (Share → Add to Home Screen), open it from there, then paste the code.</p>' : ''}
      <label class="field"><span>Partner code</span>
        <textarea rows="4" data-ob="code" placeholder="Paste the code or link here" autocapitalize="off" autocorrect="off" spellcheck="false">${esc(app.onboard.code)}</textarea></label>
      <button class="btn primary block" data-action="pair" ${app.busy ? 'disabled' : ''}>${app.busy ? 'Connecting…' : 'Connect'}</button>
    </div>`;
  }
  if (step === 'restore') {
    return `<div class="onboard">
      <button class="btn ghost small back" data-action="onboard" data-step="welcome">${icon('left')} Back</button>
      <h1>Restore your data</h1>
      <p class="muted">Enter the recovery code from Settings → Backup on your old phone. Or restore a backup file.</p>
      <label class="field"><span>Recovery code</span>
        <input type="text" class="code-input" data-ob="recovery" placeholder="XXXXX-XXXXX" value="${esc(app.onboard.recovery)}"
          autocapitalize="characters" autocorrect="off" autocomplete="off" spellcheck="false"></label>
      <button class="btn primary block" data-action="restore" ${app.busy ? 'disabled' : ''}>${app.busy ? 'Restoring…' : 'Restore'}</button>
      <button class="btn ghost block" data-action="import">Restore from a backup file instead</button>
      <input type="file" id="import-file" accept="application/json,.json" hidden>
    </div>`;
  }
  return '';
}

// ---------- PIN pad ----------

export function pinPad(title, sub, entered, error) {
  const dots = [0, 1, 2, 3].map((i) => `<span class="pin-dot ${i < entered ? 'on' : ''}"></span>`).join('');
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'del'];
  return `
    <div class="pin">
      <div class="logo">${icon('lock')}</div>
      <h2>${esc(title)}</h2>
      <p class="muted ${error ? 'err-text' : ''}">${esc(error || sub || '')}</p>
      <div class="pin-dots ${error ? 'shake' : ''}">${dots}</div>
      <div class="pin-keys">
        ${keys.map((k) => k === '' ? '<span></span>'
          : k === 'del' ? `<button class="pin-key fn" data-pin="del" aria-label="Delete">${icon('backspace')}</button>`
            : `<button class="pin-key" data-pin="${k}">${k}</button>`).join('')}
      </div>
    </div>`;
}
