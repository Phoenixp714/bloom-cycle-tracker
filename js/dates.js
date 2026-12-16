// Date helpers. All dates in the app are local calendar dates stored as
// 'YYYY-MM-DD' strings. Arithmetic is done in UTC so daylight-saving
// changes can never shift a day.

const DAY_MS = 86400000;

export function toISO(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function todayISO(now = new Date()) {
  return toISO(now);
}

export function isValidISO(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function toUTCms(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

function fromUTCms(ms) {
  const dt = new Date(ms);
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDays(iso, n) {
  return fromUTCms(toUTCms(iso) + n * DAY_MS);
}

// Whole days from a to b (b - a).
export function diffDays(a, b) {
  return Math.round((toUTCms(b) - toUTCms(a)) / DAY_MS);
}

export function compareISO(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function parts(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return { y, m, d };
}

// Day of week, 0 = Sunday.
export function weekday(iso) {
  return new Date(toUTCms(iso)).getUTCDay();
}

export function daysInMonth(y, m) {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function monthStart(y, m) {
  return `${y}-${String(m).padStart(2, '0')}-01`;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
  'August', 'September', 'October', 'November', 'December'];
const MONTHS_SHORT = MONTHS.map((m) => m.slice(0, 3));
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function monthName(m) {
  return MONTHS[m - 1];
}

// "Jan 5"
export function fmtShort(iso) {
  const { m, d } = parts(iso);
  return `${MONTHS_SHORT[m - 1]} ${d}`;
}

// "Jan 5, 2027"
export function fmtMedium(iso) {
  const { y, m, d } = parts(iso);
  return `${MONTHS_SHORT[m - 1]} ${d}, ${y}`;
}

// "Monday, January 5"
export function fmtLong(iso) {
  const { m, d } = parts(iso);
  return `${WEEKDAYS[weekday(iso)]}, ${MONTHS[m - 1]} ${d}`;
}

// "Jan 5" or "Jan 5 – 9" or "Jan 30 – Feb 3"
export function fmtRange(a, b) {
  if (a === b) return fmtShort(a);
  const pa = parts(a);
  const pb = parts(b);
  if (pa.m === pb.m && pa.y === pb.y) return `${MONTHS_SHORT[pa.m - 1]} ${pa.d} – ${pb.d}`;
  return `${fmtShort(a)} – ${fmtShort(b)}`;
}

// "today", "tomorrow", "in 5 days", "yesterday", "3 days ago"
export function relDays(n) {
  if (n === 0) return 'today';
  if (n === 1) return 'tomorrow';
  if (n === -1) return 'yesterday';
  if (n > 1) return `in ${n} days`;
  return `${-n} days ago`;
}
