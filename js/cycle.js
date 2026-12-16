// Cycle analysis: turns logged days into periods, cycle statistics and
// predictions. Pure functions only (no DOM, no storage) so they can be
// unit-tested and shared by the owner and partner views.

import { addDays, diffDays, isValidISO } from './dates.js';

export const PERIOD_FLOWS = ['light', 'medium', 'heavy'];
export const DEFAULT_SETTINGS = { cycleLength: 28, periodLength: 5, lutealLength: 14 };

// Cycles outside this range are kept in history but not used for predictions
// (usually a missed log or an unusual cycle).
const MIN_VALID_CYCLE = 15;
const MAX_VALID_CYCLE = 90;
const RECENT_CYCLES = 6;
const PREDICT_AHEAD = 6;

function median(nums) {
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function mean(nums) {
  return nums.reduce((a, b) => a + b, 0) / nums.length;
}

function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}

export function isPeriodFlow(flow) {
  return PERIOD_FLOWS.includes(flow);
}

// Groups logged bleeding days into periods. Spotting is not counted as a
// period day. A single missed day inside a period does not split it.
export function getPeriods(days, today) {
  const dates = Object.keys(days || {})
    .filter((d) => isValidISO(d) && (!today || d <= today) && isPeriodFlow(days[d] && days[d].flow))
    .sort();
  const periods = [];
  for (const d of dates) {
    const last = periods[periods.length - 1];
    if (last && diffDays(last.end, d) <= 2) {
      last.end = d;
      last.loggedDays += 1;
    } else {
      periods.push({ start: d, end: d, loggedDays: 1 });
    }
  }
  for (const p of periods) p.length = diffDays(p.start, p.end) + 1;
  return periods;
}

function normalizeSettings(settings) {
  const s = { ...DEFAULT_SETTINGS, ...(settings || {}) };
  return {
    cycleLength: clamp(Math.round(Number(s.cycleLength) || 28), MIN_VALID_CYCLE, MAX_VALID_CYCLE),
    periodLength: clamp(Math.round(Number(s.periodLength) || 5), 1, 15),
    lutealLength: clamp(Math.round(Number(s.lutealLength) || 14), 8, 18),
  };
}

// Main entry point. Returns everything the UI needs about the cycle as of `today`.
export function analyze(days, rawSettings, today) {
  const settings = normalizeSettings(rawSettings);
  const periods = getPeriods(days, today);

  const cycles = [];
  for (let i = 0; i < periods.length - 1; i++) {
    const length = diffDays(periods[i].start, periods[i + 1].start);
    cycles.push({
      start: periods[i].start,
      end: addDays(periods[i + 1].start, -1),
      length,
      periodLength: periods[i].length,
      valid: length >= MIN_VALID_CYCLE && length <= MAX_VALID_CYCLE,
    });
  }

  const recent = cycles.filter((c) => c.valid).slice(-RECENT_CYCLES);
  const lengths = recent.map((c) => c.length);

  let cycleLength;
  let cycleSource;
  if (lengths.length >= 3) {
    cycleLength = Math.round(median(lengths));
    cycleSource = 'history';
  } else if (lengths.length > 0) {
    cycleLength = Math.round(mean(lengths));
    cycleSource = 'history';
  } else {
    cycleLength = settings.cycleLength;
    cycleSource = 'settings';
  }
  const variation = lengths.length >= 2 ? Math.max(...lengths) - Math.min(...lengths) : null;

  const last = periods[periods.length - 1] || null;
  // A period logged today or yesterday may still be going.
  const lastMayBeOngoing = !!last && diffDays(last.end, today) <= 1;
  const completedPeriods = lastMayBeOngoing ? periods.slice(0, -1) : periods;
  const periodLengths = completedPeriods.slice(-RECENT_CYCLES).map((p) => p.length).filter((l) => l <= 15);
  const periodLength = periodLengths.length ? clamp(Math.round(median(periodLengths)), 1, 15) : settings.periodLength;
  const periodSource = periodLengths.length ? 'history' : 'settings';

  // How far before the next period ovulation is estimated. Kept after the
  // end of the period so the windows never overlap on very short cycles.
  const ovulationOffset = Math.max(cycleLength - settings.lutealLength, periodLength + 1);

  let confidence;
  if (lengths.length === 0) confidence = 'none';
  else if (lengths.length < 3 || variation > 9) confidence = 'low';
  else if (variation > 4) confidence = 'medium';
  else confidence = 'high';

  // +/- days shown next to a predicted date.
  let uncertainty;
  if (lengths.length >= 2) {
    // Based on the most recent cycles, so it tightens as cycles settle down.
    const last4 = lengths.slice(-4);
    uncertainty = Math.max(1, Math.ceil((Math.max(...last4) - Math.min(...last4)) / 2));
  }
  else uncertainty = 3;

  const result = {
    today,
    settings,
    periods,
    cycles,
    cycleLength,
    cycleSource,
    periodLength,
    periodSource,
    variation,
    confidence,
    uncertainty,
    usedCycles: lengths.length,
    hasData: !!last,
    current: null,
    predictedPeriods: [],
    fertileWindows: [],
  };

  if (!last) return result;

  const cycleDay = diffDays(last.start, today) + 1;
  const nextStart = addDays(last.start, cycleLength);
  const daysUntilNext = diffDays(today, nextStart);
  const late = daysUntilNext < 0 ? -daysUntilNext : 0;
  const onLoggedPeriod = today >= last.start && today <= last.end;
  const probablyOnPeriod = !onLoggedPeriod && lastMayBeOngoing && cycleDay <= periodLength;
  const onPeriod = onLoggedPeriod || probablyOnPeriod;

  const ovulation = addDays(last.start, ovulationOffset);
  const fertileStart = addDays(ovulation, -5);
  const fertileEnd = addDays(ovulation, 1);

  let phase;
  if (onPeriod) phase = 'menstrual';
  else if (late > 0) phase = 'late';
  else if (today === ovulation) phase = 'ovulation';
  else if (today >= fertileStart && today <= fertileEnd) phase = 'fertile';
  else if (today < fertileStart) phase = 'follicular';
  else phase = 'luteal';

  result.current = {
    start: last.start,
    cycleDay,
    nextStart,
    daysUntilNext,
    late,
    onPeriod,
    onLoggedPeriod,
    probablyOnPeriod,
    periodDay: onPeriod ? cycleDay : null,
    ovulation,
    fertileStart,
    fertileEnd,
    phase,
  };

  // Rest of the current period, if it may still be going.
  if (lastMayBeOngoing && cycleDay <= periodLength) {
    const from = addDays(last.end, 1);
    const to = addDays(last.start, periodLength - 1);
    if (from <= to) result.predictedPeriods.push({ start: from, end: to, current: true });
  }

  if (late === 0) result.fertileWindows.push({ start: fertileStart, end: fertileEnd, ovulation });

  // Upcoming cycles. When the period is late, it is expected any day now.
  const base = late > 0 ? today : nextStart;
  for (let k = 0; k < PREDICT_AHEAD; k++) {
    const start = addDays(base, k * cycleLength);
    result.predictedPeriods.push({ start, end: addDays(start, periodLength - 1) });
    const ov = addDays(start, ovulationOffset);
    result.fertileWindows.push({ start: addDays(ov, -5), end: addDays(ov, 1), ovulation: ov });
  }

  return result;
}

// What a calendar day should show. `a` is the result of analyze().
export function dayInfo(a, date, days) {
  const entry = (days && days[date]) || null;
  const info = {
    date,
    entry,
    period: !!entry && isPeriodFlow(entry.flow),
    spotting: !!entry && entry.flow === 'spotting',
    predictedPeriod: false,
    fertile: false,
    ovulation: false,
    hasLog: false,
  };
  if (entry) {
    info.hasLog = !!(
      (entry.symptoms && entry.symptoms.length) ||
      (entry.moods && entry.moods.length) ||
      entry.note || entry.sex || entry.temp || entry.discharge
    );
  }
  if (!info.period && date >= a.today) {
    info.predictedPeriod = a.predictedPeriods.some((p) => date >= p.start && date <= p.end);
  }
  if (!info.period && !info.predictedPeriod) {
    for (const w of a.fertileWindows) {
      if (date >= w.start && date <= w.end) {
        info.fertile = true;
        if (date === w.ovulation) info.ovulation = true;
        break;
      }
    }
  }
  return info;
}

// Summary numbers for the insights screen.
export function stats(a, days) {
  const valid = a.cycles.filter((c) => c.valid);
  const lengths = valid.map((c) => c.length);
  const periodLens = a.periods
    .filter((p, i) => i < a.periods.length - 1 || diffDays(p.end, a.today) > 1)
    .map((p) => p.length)
    .filter((l) => l <= 15);

  const symptomCounts = {};
  const moodCounts = {};
  const since = a.periods.length >= 4 ? a.periods[a.periods.length - 4].start : null;
  for (const [date, e] of Object.entries(days || {})) {
    if (since && date < since) continue;
    if (date > a.today) continue;
    for (const s of e.symptoms || []) symptomCounts[s] = (symptomCounts[s] || 0) + 1;
    for (const m of e.moods || []) moodCounts[m] = (moodCounts[m] || 0) + 1;
  }
  const top = (obj) => Object.entries(obj).sort((x, y) => y[1] - x[1]).slice(0, 5);

  return {
    cyclesLogged: a.cycles.length,
    avgCycle: lengths.length ? Math.round(mean(lengths) * 10) / 10 : null,
    shortest: lengths.length ? Math.min(...lengths) : null,
    longest: lengths.length ? Math.max(...lengths) : null,
    avgPeriod: periodLens.length ? Math.round(mean(periodLens) * 10) / 10 : null,
    topSymptoms: top(symptomCounts),
    topMoods: top(moodCounts),
  };
}
