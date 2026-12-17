// Reminder rules, shared by the app (settings screen, upcoming dates) and
// the reminder sender that runs on GitHub Actions. Pure functions only.

import { addDays, diffDays, isValidISO } from './dates.js';

export const EVENTS = {
  period: 'period starts',
  ovulation: 'ovulation day',
  fertile: 'fertile window starts',
  daily: 'every day',
};

// Built-in reminders. `offset` is days relative to the event (-2 = two days before).
export const BUILT_INS = {
  owner: [
    { id: 'periodSoon', label: 'Period in 2 days', event: 'period', offset: -2, on: true,
      body: () => 'Your period is expected in 2 days.' },
    { id: 'periodToday', label: 'Period expected today', event: 'period', offset: 0, on: true,
      body: () => "Your period is expected today. Log it in Bloom when it starts." },
    { id: 'fertile', label: 'Fertile window starts', event: 'fertile', offset: 0, on: false,
      body: () => 'Your fertile window starts today.' },
    { id: 'ovulation', label: 'Ovulation day', event: 'ovulation', offset: 0, on: true,
      body: () => 'Estimated ovulation is today.' },
    { id: 'daily', label: 'Daily check-in', event: 'daily', offset: 0, on: false,
      body: () => "How's today? Tap to log your mood and symptoms." },
  ],
  partner: [
    { id: 'started', label: 'Her period started', event: 'started', offset: 0, on: true,
      body: (n) => `${n}'s period started today. A little extra care goes a long way.` },
    { id: 'periodSoon', label: 'Her period in 2 days', event: 'period', offset: -2, on: true,
      body: (n) => `${n}'s period is expected in 2 days.` },
    { id: 'periodToday', label: 'Her period expected today', event: 'period', offset: 0, on: true,
      body: (n) => `${n}'s period is expected today.` },
    { id: 'fertile', label: 'Fertile window starts', event: 'fertile', offset: 0, on: false,
      body: (n) => `${n}'s fertile window starts today.` },
    { id: 'ovulation', label: 'Ovulation day', event: 'ovulation', offset: 0, on: true,
      body: (n) => `${n}'s estimated ovulation is today.` },
  ],
};

export const MAX_CUSTOM = 20;
export const MAX_TEXT = 120;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
// How long after its time a reminder may still go out (covers a late or
// skipped hourly run, and dates that change during the day).
export const SEND_WINDOW_MIN = 18 * 60;
// Daily reminders are only worth sending close to their time.
export const DAILY_WINDOW_MIN = 4 * 60;

export function defaultPrefs(role) {
  const builtins = {};
  for (const b of BUILT_INS[role] || []) builtins[b.id] = b.on;
  return { time: '09:00', builtins, custom: [] };
}

function cleanCustom(c) {
  if (!c || typeof c !== 'object') return null;
  const text = typeof c.text === 'string' ? c.text.trim().slice(0, MAX_TEXT) : '';
  if (!text || !(c.event in EVENTS)) return null;
  const offset = c.event === 'daily' ? 0 : Math.max(-14, Math.min(14, Math.round(Number(c.offset) || 0)));
  return {
    id: typeof c.id === 'string' && /^[\w-]{1,32}$/.test(c.id) ? c.id : Math.random().toString(36).slice(2, 10),
    text,
    event: c.event,
    offset,
    time: TIME_RE.test(c.time) ? c.time : null,
  };
}

// Validates reminder preferences (used on both sides).
export function cleanPrefs(raw, role) {
  const p = defaultPrefs(role);
  if (!raw || typeof raw !== 'object') return p;
  if (TIME_RE.test(raw.time)) p.time = raw.time;
  if (raw.builtins && typeof raw.builtins === 'object') {
    for (const id of Object.keys(p.builtins)) if (id in raw.builtins) p.builtins[id] = !!raw.builtins[id];
  }
  if (Array.isArray(raw.custom)) p.custom = raw.custom.map(cleanCustom).filter(Boolean).slice(0, MAX_CUSTOM);
  return p;
}

// Upcoming cycle dates for reminders, from analyze(). When the period is
// late, the expected date stays where it was (so "period today" isn't
// repeated every day).
export function eventsFrom(a) {
  const ev = { periods: [], ovulations: [], fertileStarts: [], lastStart: null };
  const c = a && a.current;
  if (!c) return ev;
  const ovOffset = diffDays(c.start, c.ovulation);
  for (let k = 0; k < 6; k++) ev.periods.push(addDays(c.nextStart, k * a.cycleLength));
  ev.ovulations = [c.ovulation, ...ev.periods.map((p) => addDays(p, ovOffset))];
  ev.fertileStarts = ev.ovulations.map((o) => addDays(o, -5));
  ev.lastStart = c.start;
  return ev;
}

function eventDates(events, event, today, offset) {
  if (event === 'daily') return [today, addDays(today, -1)];
  // "N days after her period starts" counts from the day it really started
  // (the expected date has passed by then, and may have been wrong).
  if (event === 'period' && offset > 0) return [events.lastStart].filter(isValidISO);
  const list = event === 'period' ? events.periods
    : event === 'ovulation' ? events.ovulations
      : event === 'fertile' ? events.fertileStarts
        : event === 'started' ? [events.lastStart] : [];
  return (list || []).filter(isValidISO);
}

// Current local date and minutes-after-midnight in a time zone.
export function localNow(tz, now = new Date()) {
  let fmt;
  try {
    fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    });
  } catch {
    fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    });
  }
  const p = Object.fromEntries(fmt.formatToParts(now).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
}

function toMin(time) {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
}

// All reminders (built-in and custom) that are on, in one shape.
export function activeReminders(role, prefs, name = 'Your partner') {
  const list = [];
  for (const b of BUILT_INS[role] || []) {
    if (prefs.builtins[b.id]) list.push({ id: b.id, event: b.event, offset: b.offset, time: prefs.time, body: b.body(name) });
  }
  for (const c of prefs.custom) {
    list.push({ id: `c-${c.id}`, event: c.event, offset: c.offset, time: c.time || prefs.time, body: c.text });
  }
  return list;
}

// Reminders that should go out now. `now` is localNow() for the person's
// time zone. Each result has a `key` so it's only ever sent once.
export function dueReminders({ role, prefs, name }, events, now) {
  const out = [];
  if (!events) return out;
  const p = cleanPrefs(prefs, role);
  for (const r of activeReminders(role, p, name || 'Your partner')) {
    for (const d of eventDates(events, r.event, now.date, r.offset)) {
      const fire = addDays(d, r.offset);
      const late = diffDays(fire, now.date) * 1440 + now.minutes - toMin(r.time);
      const windowMin = r.event === 'daily' ? DAILY_WINDOW_MIN : SEND_WINDOW_MIN;
      if (late >= 0 && late < windowMin) out.push({ key: `${r.id}:${fire}`, body: r.body });
    }
  }
  return out;
}

// Plain-language description of a custom reminder, e.g. "2 days before period starts · 8:00 PM".
const ON_DAY = { period: 'The day the period starts', ovulation: 'On ovulation day', fertile: 'When the fertile window starts' };
export function describe(c, defaultTime) {
  let when;
  if (c.event === 'daily') when = 'Every day';
  else if (c.offset === 0) when = ON_DAY[c.event];
  else when = `${Math.abs(c.offset)} day${Math.abs(c.offset) === 1 ? '' : 's'} ${c.offset < 0 ? 'before' : 'after'} ${EVENTS[c.event]}`;
  return `${when} · ${fmtTime(c.time || defaultTime)}`;
}

export function fmtTime(t) {
  const [h, m] = t.split(':').map(Number);
  const ampm = h < 12 ? 'AM' : 'PM';
  const h12 = h % 12 || 12;
  return `${h12}:${String(m).padStart(2, '0')} ${ampm}`;
}
