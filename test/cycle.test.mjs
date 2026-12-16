import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addDays, diffDays, isValidISO, fmtRange } from '../js/dates.js';
import { getPeriods, analyze, dayInfo, stats } from '../js/cycle.js';

function logPeriod(days, start, len, flow = 'medium') {
  for (let i = 0; i < len; i++) days[addDays(start, i)] = { flow };
  return days;
}

test('date math crosses months, years, leap days and DST', () => {
  assert.equal(addDays('2026-12-30', 3), '2027-01-02');
  assert.equal(addDays('2028-02-28', 1), '2028-02-29');
  assert.equal(addDays('2027-03-01', -1), '2027-02-28');
  assert.equal(diffDays('2027-03-13', '2027-03-15'), 2); // US DST change
  assert.equal(diffDays('2027-11-06', '2027-11-08'), 2);
  assert.equal(diffDays('2027-01-10', '2026-12-31'), -10);
  assert.ok(isValidISO('2028-02-29'));
  assert.ok(!isValidISO('2027-02-29'));
  assert.ok(!isValidISO('2027-1-5'));
  assert.equal(fmtRange('2027-01-30', '2027-02-03'), 'Jan 30 – Feb 3');
});

test('periods group consecutive days and tolerate one missed day', () => {
  const days = {};
  logPeriod(days, '2027-01-01', 3);
  days['2027-01-05'] = { flow: 'light' }; // missed the 4th
  days['2027-01-10'] = { flow: 'spotting' }; // spotting is not a period
  logPeriod(days, '2027-01-29', 4);
  const p = getPeriods(days, '2027-02-10');
  assert.equal(p.length, 2);
  assert.deepEqual([p[0].start, p[0].end, p[0].length], ['2027-01-01', '2027-01-05', 5]);
  assert.equal(p[1].start, '2027-01-29');
});

test('future-dated entries are ignored', () => {
  const days = logPeriod({}, '2027-03-01', 4);
  logPeriod(days, '2027-05-01', 4);
  const p = getPeriods(days, '2027-04-01');
  assert.equal(p.length, 1);
});

test('no data: nothing predicted', () => {
  const a = analyze({}, {}, '2027-01-10');
  assert.equal(a.hasData, false);
  assert.equal(a.current, null);
  assert.equal(a.predictedPeriods.length, 0);
});

test('one period: uses settings for predictions', () => {
  const days = logPeriod({}, '2027-01-01', 5);
  const a = analyze(days, { cycleLength: 30, periodLength: 5 }, '2027-01-10');
  assert.equal(a.cycleSource, 'settings');
  assert.equal(a.confidence, 'none');
  assert.equal(a.current.cycleDay, 10);
  assert.equal(a.current.nextStart, '2027-01-31');
  assert.equal(a.current.daysUntilNext, 21);
  assert.equal(a.current.ovulation, '2027-01-17'); // 30 - 14 = day 17
  assert.equal(a.current.fertileStart, '2027-01-12');
  assert.equal(a.current.phase, 'follicular');
});

test('regular history: median cycle length, high confidence', () => {
  const days = {};
  let start = '2026-07-01';
  const lens = [28, 29, 27, 28, 28, 30];
  for (const l of lens) {
    logPeriod(days, start, 5);
    start = addDays(start, l);
  }
  logPeriod(days, start, 5); // latest period
  const today = addDays(start, 14); // cycle day 15 = next start (day 29) - 14
  const a = analyze(days, {}, today);
  assert.equal(a.cycleLength, 28);
  assert.equal(a.cycleSource, 'history');
  assert.equal(a.confidence, 'high');
  assert.equal(a.variation, 3);
  assert.equal(a.periodLength, 5);
  assert.equal(a.current.cycleDay, 15);
  assert.equal(a.current.phase, 'ovulation');
  assert.equal(a.predictedPeriods[0].start, addDays(start, 28));
});

test('outlier cycle (missed log) is excluded from predictions', () => {
  const days = {};
  logPeriod(days, '2027-01-01', 5);
  logPeriod(days, '2027-01-29', 5);
  logPeriod(days, '2027-02-26', 5);
  // gap of 112 days: a missed log
  logPeriod(days, '2027-06-18', 5);
  const a = analyze(days, {}, '2027-06-25');
  assert.equal(a.cycles.length, 3);
  assert.equal(a.cycles[2].valid, false);
  assert.equal(a.cycleLength, 28);
});

test('period in progress and late period', () => {
  const days = logPeriod({}, '2027-01-01', 5);
  logPeriod(days, '2027-01-31', 2);
  // logged yesterday, not today yet
  let a = analyze(days, {}, '2027-02-02');
  assert.equal(a.current.onPeriod, true);
  assert.equal(a.current.probablyOnPeriod, true);
  assert.equal(a.current.phase, 'menstrual');
  assert.equal(a.current.periodDay, 3);
  assert.ok(a.predictedPeriods[0].current);
  assert.equal(a.predictedPeriods[0].start, '2027-02-02');
  assert.equal(a.predictedPeriods[0].end, '2027-02-04');

  // 30-day cycle -> due Mar 2; on Mar 7 it is 5 days late
  a = analyze(days, {}, '2027-03-07');
  assert.equal(a.current.late, 5);
  assert.equal(a.current.phase, 'late');
  assert.equal(a.predictedPeriods[0].start, '2027-03-07');
});

test('logging today ends the "late" state', () => {
  const days = logPeriod({}, '2027-01-01', 5);
  logPeriod(days, '2027-01-31', 5);
  days['2027-03-12'] = { flow: 'heavy' };
  const a = analyze(days, {}, '2027-03-12');
  assert.equal(a.current.late, 0);
  assert.equal(a.current.cycleDay, 1);
  assert.equal(a.current.phase, 'menstrual');
});

test('irregular post-pill cycles give low confidence and wide range', () => {
  const days = {};
  let start = '2027-01-01';
  for (const l of [45, 33, 38]) {
    logPeriod(days, start, 5);
    start = addDays(start, l);
  }
  logPeriod(days, start, 5);
  const a = analyze(days, {}, addDays(start, 3));
  assert.equal(a.cycleLength, 38);
  assert.equal(a.confidence, 'low');
  assert.equal(a.uncertainty, 6);
});

test('very short cycles keep fertile window after the period', () => {
  const days = {};
  logPeriod(days, '2027-01-01', 6);
  logPeriod(days, '2027-01-19', 6);
  logPeriod(days, '2027-02-06', 6);
  const a = analyze(days, { lutealLength: 14 }, '2027-02-20');
  assert.equal(a.cycleLength, 18);
  assert.ok(a.current.ovulation > addDays(a.current.start, a.periodLength - 1));
});

test('dayInfo marks logged, predicted and fertile days', () => {
  const days = logPeriod({}, '2027-01-01', 5);
  days['2027-01-03'].symptoms = ['cramps'];
  const a = analyze(days, {}, '2027-01-10');
  assert.equal(dayInfo(a, '2027-01-03', days).period, true);
  assert.equal(dayInfo(a, '2027-01-03', days).hasLog, true);
  assert.equal(dayInfo(a, '2027-01-15', days).ovulation, true);
  assert.equal(dayInfo(a, '2027-01-12', days).fertile, true);
  assert.equal(dayInfo(a, '2027-01-29', days).predictedPeriod, true);
  assert.equal(dayInfo(a, '2027-01-20', days).predictedPeriod, false);
});

test('stats summarize history', () => {
  const days = {};
  logPeriod(days, '2027-01-01', 4);
  logPeriod(days, '2027-01-30', 6);
  logPeriod(days, '2027-02-27', 5);
  days['2027-02-27'].symptoms = ['cramps'];
  days['2027-02-28'].symptoms = ['cramps', 'fatigue'];
  const a = analyze(days, {}, '2027-03-10');
  const s = stats(a, days);
  assert.equal(s.cyclesLogged, 2);
  assert.equal(s.avgCycle, 28.5);
  assert.equal(s.avgPeriod, 5);
  assert.deepEqual(s.topSymptoms[0], ['cramps', 2]);
});

test('phase guide day ranges cover the whole cycle without overlap', async () => {
  const { phaseRanges } = await import('../js/guide.js');
  for (const [cycleLength, periodLength] of [[28, 5], [35, 6], [21, 4], [18, 6], [45, 7]]) {
    const days = logPeriod({}, '2027-01-01', periodLength);
    const a = analyze(days, { cycleLength, periodLength }, '2027-01-03');
    const r = phaseRanges(a);
    const covered = [];
    for (const k of ['menstrual', 'follicular', 'ovulation', 'luteal']) {
      if (r[k]) for (let d = r[k][0]; d <= r[k][1]; d++) covered.push(d);
    }
    assert.deepEqual(covered, Array.from({ length: cycleLength }, (_, i) => i + 1), `cycle ${cycleLength}`);
  }
  const a = analyze(logPeriod({}, '2027-01-01', 5), {}, '2027-01-03');
  assert.deepEqual(phaseRanges(a), { menstrual: [1, 5], follicular: [6, 9], ovulation: [10, 16], luteal: [17, 28] });
});

test('patterns: symptoms before and during periods, and trends', async () => {
  const { findPatterns } = await import('../js/patterns.js');
  const days = {};
  let start = '2027-01-01';
  const lens = [40, 36, 29, 28, 29];
  const starts = [];
  for (const l of lens) { starts.push(start); start = addDays(start, l); }
  starts.push(start);
  for (const s0 of starts) logPeriod(days, s0, 5);
  for (let i = 1; i < starts.length; i++) {
    // headaches 2 days before most periods, cramps on day 1
    if (i !== 2) days[addDays(starts[i], -2)] = { symptoms: ['headache'], moods: ['irritable'] };
    days[starts[i - 1]].symptoms = ['cramps'];
  }
  const a = analyze(days, {}, addDays(start, 3));
  const p = findPatterns(a, days);
  assert.equal(p.needMore, false);
  assert.ok(p.preTags.includes('headache'));
  assert.ok(p.preTags.includes('irritable'));
  assert.ok(p.periodTags.includes('cramps'));
  const head = p.items.find((x) => x.tag === 'headache');
  assert.equal(head.lead, 2);
  assert.equal(head.count, 4);
  assert.ok(p.items.some((x) => x.kind === 'trend'), 'cycles became more regular');

  const few = analyze(logPeriod({}, '2027-01-01', 5), {}, '2027-01-10');
  assert.equal(findPatterns(few, {}).needMore, true);
});
