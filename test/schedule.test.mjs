import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../js/cycle.js';
import { addDays } from '../js/dates.js';
import {
  eventsFrom, dueReminders, localNow, cleanPrefs, defaultPrefs, describe, fmtTime,
} from '../js/schedule.js';

function days(starts, len = 5) {
  const d = {};
  for (const s of starts) for (let i = 0; i < len; i++) d[addDays(s, i)] = { flow: 'medium' };
  return d;
}

const at = (date, hhmm) => ({ date, minutes: Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)) });

test('events: next periods, ovulations and fertile starts from history', () => {
  const a = analyze(days(['2026-09-01', '2026-09-29', '2026-10-27', '2026-11-24']), {}, '2026-12-01');
  const ev = eventsFrom(a);
  assert.equal(ev.lastStart, '2026-11-24');
  assert.equal(ev.periods[0], '2026-12-22');
  assert.equal(ev.periods[1], '2027-01-19');
  assert.equal(ev.periods.length, 6);
  assert.equal(ev.ovulations[0], '2026-12-08'); // 14 days before the next period
  assert.equal(ev.ovulations[1], '2027-01-05');
  assert.equal(ev.fertileStarts[0], '2026-12-03');
});

test('events: when late, the expected date does not move forward', () => {
  const a = analyze(days(['2026-10-01', '2026-10-29']), {}, '2026-12-05');
  const ev = eventsFrom(a);
  assert.equal(ev.periods[0], '2026-11-26'); // in the past: no repeating "period today"
});

test('no data: no events and nothing due', () => {
  const ev = eventsFrom(analyze({}, {}, '2026-12-01'));
  assert.deepEqual(ev.periods, []);
  const due = dueReminders({ role: 'owner', prefs: defaultPrefs('owner') }, ev, at('2026-12-01', '09:30'));
  assert.deepEqual(due, []);
});

const ev = { periods: ['2026-12-22', '2027-01-19'], ovulations: ['2026-12-08'], fertileStarts: ['2026-12-03'], lastStart: '2026-11-24' };

test('built-in reminders fire on the right day, at or after the chosen time', () => {
  const p = defaultPrefs('owner');
  assert.deepEqual(dueReminders({ role: 'owner', prefs: p }, ev, at('2026-12-20', '08:59')), []);
  const due = dueReminders({ role: 'owner', prefs: p }, ev, at('2026-12-20', '09:00'));
  assert.deepEqual(due.map((d) => d.key), ['periodSoon:2026-12-20']);
  assert.match(due[0].body, /in 2 days/);
  assert.deepEqual(dueReminders({ role: 'owner', prefs: p }, ev, at('2026-12-22', '10:07')).map((d) => d.key), ['periodToday:2026-12-22']);
  assert.deepEqual(dueReminders({ role: 'owner', prefs: p }, ev, at('2026-12-08', '09:07')).map((d) => d.key), ['ovulation:2026-12-08']);
  // Fertile window is off by default for her; turned on, it fires.
  assert.deepEqual(dueReminders({ role: 'owner', prefs: p }, ev, at('2026-12-03', '09:07')), []);
  const p2 = cleanPrefs({ ...p, builtins: { ...p.builtins, fertile: true } }, 'owner');
  assert.deepEqual(dueReminders({ role: 'owner', prefs: p2 }, ev, at('2026-12-03', '09:07')).map((d) => d.key), ['fertile:2026-12-03']);
});

test('a late or skipped run still sends, but not the next day', () => {
  const p = defaultPrefs('owner');
  assert.equal(dueReminders({ role: 'owner', prefs: p }, ev, at('2026-12-20', '23:30')).length, 1);
  assert.equal(dueReminders({ role: 'owner', prefs: p }, ev, at('2026-12-21', '02:30')).length, 1); // 17.5h late
  assert.equal(dueReminders({ role: 'owner', prefs: p }, ev, at('2026-12-21', '03:30')).length, 0); // too late
});

test('reminder times can be changed', () => {
  const p = cleanPrefs({ ...defaultPrefs('owner'), time: '20:30' }, 'owner');
  assert.equal(dueReminders({ role: 'owner', prefs: p }, ev, at('2026-12-20', '20:29')).length, 0);
  assert.equal(dueReminders({ role: 'owner', prefs: p }, ev, at('2026-12-20', '20:30')).length, 1);
});

test('partner: period started, with her name', () => {
  const p = defaultPrefs('partner');
  const due = dueReminders({ role: 'partner', prefs: p, name: 'Mia' }, { ...ev, lastStart: '2026-12-21' }, at('2026-12-21', '22:15'));
  assert.deepEqual(due.map((d) => d.key), ['started:2026-12-21']);
  assert.equal(due[0].body, "Mia's period started today. A little extra care goes a long way.");
  assert.match(dueReminders({ role: 'partner', prefs: p, name: 'Mia' }, ev, at('2026-12-20', '09:00'))[0].body, /^Mia's period is expected in 2 days/);
});

test('custom reminders: before/after events, every day, own time', () => {
  const prefs = cleanPrefs({
    time: '09:00',
    builtins: { periodSoon: false, periodToday: false, ovulation: false },
    custom: [
      { id: 'iron', text: 'Take iron', event: 'period', offset: -3, time: '20:00' },
      { id: 'walk', text: 'Go for a walk', event: 'ovulation', offset: 1 },
      { id: 'log', text: 'Log today', event: 'daily', offset: 5, time: '21:00' },
    ],
  }, 'owner');
  assert.equal(prefs.custom[2].offset, 0, 'daily ignores the offset');
  assert.deepEqual(dueReminders({ role: 'owner', prefs }, ev, at('2026-12-19', '20:05')).map((d) => d.key), ['c-iron:2026-12-19']);
  assert.deepEqual(dueReminders({ role: 'owner', prefs }, ev, at('2026-12-09', '09:05')).map((d) => d.key), ['c-walk:2026-12-09']);
  const daily = dueReminders({ role: 'owner', prefs }, ev, at('2026-12-15', '21:10'));
  assert.deepEqual(daily.map((d) => d.key), ['c-log:2026-12-15']);
  // Just after midnight, yesterday's daily reminder can still go out if it was missed.
  assert.deepEqual(dueReminders({ role: 'owner', prefs }, ev, at('2026-12-16', '00:30')).map((d) => d.key), ['c-log:2026-12-15']);
  // But not the next morning.
  assert.deepEqual(dueReminders({ role: 'owner', prefs }, ev, at('2026-12-16', '08:00')).map((d) => d.key), []);
});

test('"days after her period starts" counts from the real start, not the guess', () => {
  const prefs = cleanPrefs({
    builtins: { periodSoon: false, periodToday: false, ovulation: false },
    custom: [{ id: 'iron', text: 'Take iron', event: 'period', offset: 2, time: '20:00' }],
  }, 'owner');
  // Expected Dec 22 but not started: nothing on Dec 24.
  assert.deepEqual(dueReminders({ role: 'owner', prefs }, ev, at('2026-12-24', '20:05')), []);
  // Started Dec 25 (now the last start): fires Dec 27.
  const started = { ...ev, lastStart: '2026-12-25', periods: ['2027-01-22'] };
  assert.deepEqual(dueReminders({ role: 'owner', prefs }, started, at('2026-12-27', '20:05')).map((d) => d.key), ['c-iron:2026-12-27']);
});

test('preferences are cleaned up', () => {
  const p = cleanPrefs({
    time: '25:00',
    builtins: { periodSoon: 'yes', bogus: true },
    custom: [{ text: '  ', event: 'period' }, { text: 'x'.repeat(500), event: 'nope' }, { text: 'ok', event: 'period', offset: 99, time: 'bad' }],
  }, 'owner');
  assert.equal(p.time, '09:00');
  assert.equal(p.builtins.periodSoon, true);
  assert.ok(!('bogus' in p.builtins));
  assert.equal(p.custom.length, 1);
  assert.equal(p.custom[0].offset, 14);
  assert.equal(p.custom[0].time, null);
  const many = cleanPrefs({ custom: Array.from({ length: 30 }, (_, i) => ({ text: `r${i}`, event: 'daily' })) }, 'owner');
  assert.equal(many.custom.length, 20);
});

test('local time follows the time zone, including daylight saving', () => {
  const t = new Date('2026-12-16T14:30:00Z');
  assert.deepEqual(localNow('America/New_York', t), { date: '2026-12-16', minutes: 9 * 60 + 30 });
  assert.deepEqual(localNow('Asia/Tokyo', t), { date: '2026-12-16', minutes: 23 * 60 + 30 });
  assert.deepEqual(localNow('Pacific/Auckland', t), { date: '2026-12-17', minutes: 3 * 60 + 30 });
  assert.deepEqual(localNow('America/New_York', new Date('2026-07-01T13:00:00Z')), { date: '2026-07-01', minutes: 9 * 60 });
  assert.equal(localNow('Not/AZone', t).date, '2026-12-16'); // falls back to UTC
});

test('descriptions read naturally', () => {
  assert.equal(describe({ event: 'period', offset: -2, time: '20:00' }, '09:00'), '2 days before period starts · 8:00 PM');
  assert.equal(describe({ event: 'ovulation', offset: 0, time: null }, '09:00'), 'On ovulation day · 9:00 AM');
  assert.equal(describe({ event: 'daily', offset: 0, time: '00:15' }, '09:00'), 'Every day · 12:15 AM');
  assert.equal(describe({ event: 'fertile', offset: 1, time: '12:00' }, '09:00'), '1 day after fertile window starts · 12:00 PM');
  assert.equal(fmtTime('12:05'), '12:05 PM');
});
