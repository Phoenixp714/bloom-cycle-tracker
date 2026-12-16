// Personal pattern detection: which moods and symptoms she tends to log
// before or during her period, and how her cycles are trending.

import { addDays, diffDays } from './dates.js';

const PRE_WINDOW = 5; // days before a period counted as "before your period"
const MIN_CYCLES = 2;

function median(nums) {
  const s = [...nums].sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// Completed cycles: from one period start to the day before the next.
function completedCycles(a) {
  const out = [];
  for (let i = 0; i < a.periods.length - 1; i++) {
    const start = a.periods[i].start;
    const next = a.periods[i + 1].start;
    const length = diffDays(start, next);
    if (length < 15 || length > 90) continue; // likely a missed log
    out.push({ start, next, length, periodLength: a.periods[i].length });
  }
  return out;
}

// Returns { items, needMore, preTags } where items are display-ready patterns.
export function findPatterns(a, days) {
  const cycles = completedCycles(a).slice(-6);
  const result = { items: [], needMore: cycles.length < MIN_CYCLES, preTags: [], periodTags: [] };
  if (result.needMore) return result;

  const tags = new Map();
  const rec = (tag) => {
    if (!tags.has(tag)) tags.set(tag, { any: new Set(), pre: new Set(), period: new Set(), preStart: [] });
    return tags.get(tag);
  };
  cycles.forEach((c, idx) => {
    const firstPre = {};
    for (let i = 0; i < c.length; i++) {
      const date = addDays(c.start, i);
      const e = days[date];
      if (!e) continue;
      const before = diffDays(date, c.next); // 1 = the day before the next period
      for (const tag of [...(e.symptoms || []), ...(e.moods || [])]) {
        const r = rec(tag);
        r.any.add(idx);
        if (i < c.periodLength) r.period.add(idx);
        else if (before <= PRE_WINDOW) {
          r.pre.add(idx);
          firstPre[tag] = Math.max(firstPre[tag] || 0, before);
        }
      }
    }
    for (const [tag, d] of Object.entries(firstPre)) rec(tag).preStart.push(d);
  });

  const n = cycles.length;
  const tagItems = [];
  for (const [tag, r] of tags) {
    if (r.any.size < MIN_CYCLES) continue;
    if (r.pre.size >= MIN_CYCLES && r.pre.size / r.any.size >= 0.6 && r.pre.size >= r.period.size) {
      const lead = Math.max(1, Math.round(median(r.preStart)));
      tagItems.push({
        kind: 'pre', tag, count: r.pre.size, total: n, lead,
        text: lead === 1 ? 'the day before your period' : `the ${lead} days before your period`,
      });
    } else if (r.period.size >= MIN_CYCLES && r.period.size / r.any.size >= 0.6) {
      tagItems.push({ kind: 'period', tag, count: r.period.size, total: n, text: 'during your period' });
    }
  }
  tagItems.sort((x, y) => y.count - x.count || (x.kind === 'pre' ? -1 : 1));
  result.preTags = tagItems.filter((t) => t.kind === 'pre').map((t) => t.tag);
  result.periodTags = tagItems.filter((t) => t.kind === 'period').map((t) => t.tag);
  result.items.push(...tagItems.slice(0, 8));

  // Cycle trends.
  const lengths = cycles.map((c) => c.length);
  if (lengths.length >= 4) {
    const recent = lengths.slice(-3);
    const older = lengths.slice(0, -3);
    const rr = Math.max(...recent) - Math.min(...recent);
    const allRange = Math.max(...lengths) - Math.min(...lengths);
    if (older.length && allRange - rr >= 4) {
      result.items.unshift({ kind: 'trend', regular: true, recentRange: rr, allRange });
    }
  }
  if (lengths.length >= 3) {
    const last = lengths[lengths.length - 1];
    const prevAvg = lengths.slice(0, -1).reduce((x, y) => x + y, 0) / (lengths.length - 1);
    const diff = Math.round(last - prevAvg);
    if (Math.abs(diff) >= 5) result.items.unshift({ kind: 'last', diff, last });
  }
  return result;
}
