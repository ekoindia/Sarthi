'use strict';

// Is a difference bigger than chance? Four small, deterministic tools for the Impact page. No library and no AI: resampling and arithmetic, with a fixed seed so the same
// data always gives the same answer (a number that changes on reload cannot be trusted).
//
//   bootstrapRmEffect   the gap between CSPs with an RM call and matched CSPs with only TARA, re-worked 1,000 times on CSPs drawn again at random (with repeats) inside each
//                       size and trend group. The middle 95% of those 1,000 answers is the interval; if it does not include 0, the gap is more than chance.
//   bootstrapChange     the same idea for a before-and-after: the working days before and since are drawn again at random, 1,000 times.
//   naturalSwing        how much the business moved from one fortnight to the next BEFORE TARA began. A change the size of those swings is ordinary.
//   slumpWeeks          weeks that look like a festival or holiday slump (per-working-day transactions below 80% of the typical week), and the change with them left out.
//
// What a significant result means: the difference is unlikely to be luck within this data. It does not prove WHY: a before-and-after can still be the season.

const ITERS = 1000;
const LEVEL = 95;

/** a small seeded random generator (mulberry32): the same seed gives the same sequence */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pctChange = (post, pre) => (pre > 0 ? ((post - pre) / pre) * 100 : null);
const round1 = (v) => Math.round(v * 10) / 10;
const percentile = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(q * sorted.length)))];

function summarize(draws) {
  if (draws.length < 50) return null;
  const sorted = [...draws].sort((x, y) => x - y);
  const low = percentile(sorted, (100 - LEVEL) / 200);
  const high = percentile(sorted, 1 - (100 - LEVEL) / 200);
  const le0 = draws.filter((d) => d <= 0).length / draws.length;
  const ge0 = draws.filter((d) => d >= 0).length / draws.length;
  return { iterations: draws.length, level: LEVEL, ci_low: round1(low), ci_high: round1(high), p: Math.min(1, Math.round(2 * Math.min(le0, ge0) * 1000) / 1000), significant: low > 0 || high < 0 };
}

/**
 * cells: [{ with: [{ tpre, tpost }], without: [{ tpre, tpost }] }], one per size and trend group that qualified.
 * Each draw resamples the CSPs of both sides of every group, works out the gap in each group and averages them weighted by the earlier transactions of the RM side.
 */
function bootstrapRmEffect(cells, { iters = ITERS, seed = 1 } = {}) {
  if (!cells || cells.length < 1) return null;
  const rand = rng(seed);
  const draw = (arr) => { let pre = 0; let post = 0; for (let i = 0; i < arr.length; i += 1) { const r = arr[Math.floor(rand() * arr.length)]; pre += r.tpre; post += r.tpost; } return { pre, post }; };
  const draws = [];
  for (let k = 0; k < iters; k += 1) {
    let num = 0; let den = 0;
    for (const c of cells) {
      const a = draw(c.with); const b = draw(c.without);
      const pa = pctChange(a.post, a.pre); const pb = pctChange(b.post, b.pre);
      if (pa === null || pb === null) continue;
      num += (pa - pb) * a.pre; den += a.pre;
    }
    if (den > 0) draws.push(num / den);
  }
  return summarize(draws);
}

/** before, since: arrays of the transactions of each working day. Returns the interval of the change in the average working day, in percent. */
function bootstrapChange(before, since, { iters = ITERS, seed = 1 } = {}) {
  if (!before || !since || before.length < 2 || since.length < 2) return null;
  const rand = rng(seed);
  const mean = (arr) => { let s = 0; for (let i = 0; i < arr.length; i += 1) s += arr[Math.floor(rand() * arr.length)]; return s / arr.length; };
  const draws = [];
  for (let k = 0; k < iters; k += 1) { const b = mean(before); if (b > 0) draws.push(((mean(since) - b) / b) * 100); }
  return summarize(draws);
}

/**
 * rows: [{ date, t, working }] for the days BEFORE TARA began, oldest first. Splits them into back-to-back windows of `days` calendar days and returns the average
 * working day of each and the change from one window to the next. `max_abs` is the biggest swing the business made on its own.
 */
function naturalSwing(rows, { days = 14, addDays }) {
  if (!rows || rows.length < 2 * days / 2) return null;
  const windows = [];
  let from = rows[0].date;
  const last = rows[rows.length - 1].date;
  while (from <= last) {
    const to = addDays(from, days - 1);
    const inWin = rows.filter((r) => r.date >= from && r.date <= to && r.working);
    if (inWin.length >= 5) windows.push({ from, to, per_day: Math.round(inWin.reduce((a, r) => a + r.t, 0) / inWin.length) });
    from = addDays(from, days);
  }
  const changes = [];
  for (let i = 1; i < windows.length; i += 1) { const c = pctChange(windows[i].per_day, windows[i - 1].per_day); if (c !== null) changes.push({ from: windows[i - 1].from, to: windows[i].to, pct: round1(c) }); }
  if (!changes.length) return null;
  return { windows, changes, max_abs: Math.max(...changes.map((c) => Math.abs(c.pct))) };
}

/** weekly: [{ week, working_days, per_working_day }]. A slump week has at least 3 working days and fewer than 80% of the typical (median) week's transactions per working day. */
function slumpWeeks(weekly) {
  const usable = weekly.filter((w) => w.working_days >= 3 && w.per_working_day !== null);
  if (usable.length < 5) return [];
  const sorted = usable.map((w) => w.per_working_day).sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  return usable.filter((w) => w.per_working_day < median * 0.8).map((w) => ({ week: w.week, per_working_day: w.per_working_day, typical: median }));
}

module.exports = { bootstrapRmEffect, bootstrapChange, naturalSwing, slumpWeeks, rng, ITERS, LEVEL };
