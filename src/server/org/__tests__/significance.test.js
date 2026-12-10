'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const sig = require('../significance');
const calendar = require('../../jobs/rmPlan/calendar');

const csps = (n, pre, post, jitter = 0) => Array.from({ length: n }, (_, i) => ({ tpre: pre + (i % 5) * 10, tpost: Math.round((pre + (i % 5) * 10) * post) + ((i % 3) - 1) * jitter }));

test('the same data always gives the same interval (a fixed seed), and a different seed only moves it slightly', () => {
  const cells = [{ with: csps(40, 200, 1.1, 5), without: csps(40, 200, 1.0, 5) }];
  const a = sig.bootstrapRmEffect(cells, { seed: 7 });
  const b = sig.bootstrapRmEffect(cells, { seed: 7 });
  assert.deepEqual(a, b);
  const c = sig.bootstrapRmEffect(cells, { seed: 8 });
  assert.ok(Math.abs(a.ci_low - c.ci_low) < 2);
});

test('a real 10 point gap is significant; no gap at all is not', () => {
  const real = sig.bootstrapRmEffect([{ with: csps(50, 200, 1.1, 8), without: csps(50, 200, 1.0, 8) }, { with: csps(50, 400, 1.1, 8), without: csps(50, 400, 1.0, 8) }], { seed: 1 });
  assert.equal(real.significant, true);
  assert.ok(real.ci_low > 5 && real.ci_high < 15, `${real.ci_low}..${real.ci_high}`);
  // the two sides are the same CSPs shuffled by size: any gap is noise
  const none = sig.bootstrapRmEffect([{ with: csps(50, 200, 1.0, 40), without: csps(50, 200, 1.0, 40) }], { seed: 1 });
  assert.equal(none.significant, false);
  assert.ok(none.ci_low < 0 && none.ci_high > 0);
  assert.ok(none.p > 0.05);
});

test('a small group with scattered CSPs gives a wide interval, so a modest gap is not called significant', () => {
  const few = Array.from({ length: 8 }, (_, i) => ({ tpre: 100, tpost: i % 2 ? 160 : 70 }));
  const few2 = Array.from({ length: 8 }, (_, i) => ({ tpre: 100, tpost: i % 2 ? 150 : 75 }));
  const r = sig.bootstrapRmEffect([{ with: few, without: few2 }], { seed: 3 });
  assert.equal(r.significant, false);
  assert.ok(r.ci_high - r.ci_low > 10);
});

test('before and since: a clear drop is significant, an ordinary wobble is not', () => {
  const before = Array.from({ length: 40 }, (_, i) => 10000 + (i % 7) * 200);
  const drop = Array.from({ length: 30 }, (_, i) => 8000 + (i % 7) * 200);
  const r = sig.bootstrapChange(before, drop, { seed: 1 });
  assert.equal(r.significant, true);
  assert.ok(r.ci_high < 0);
  const wobble = Array.from({ length: 30 }, (_, i) => 10000 + ((i * 5) % 7) * 200); // the same spread of days as before, in another order
  assert.equal(sig.bootstrapChange(before, wobble, { seed: 1 }).significant, false);
  assert.equal(sig.bootstrapChange([1], [2, 3]), null, 'too few days: no interval');
});

test('the swings the business makes on its own, fortnight to fortnight, and the biggest of them', () => {
  const rows = [];
  for (let i = 0; i < 56; i += 1) { const date = calendar.addDays('2026-07-27', i); rows.push({ date, t: i < 14 ? 100 : i < 28 ? 120 : i < 42 ? 90 : 95, working: calendar.dayOfWeek(date) !== 0 }); }
  const n = sig.naturalSwing(rows, { addDays: calendar.addDays });
  assert.equal(n.windows.length, 4);
  assert.deepEqual(n.changes.map((c) => c.pct), [20, -25, 5.6]);
  assert.equal(n.max_abs, 25);
  assert.equal(sig.naturalSwing([], { addDays: calendar.addDays }), null);
});

test('weeks that look like a festival slump are found against the typical week', () => {
  const weekly = [10, 11, 10, 12, 6, 11, 10, 7].map((v, i) => ({ week: `w${i}`, working_days: 6, per_working_day: v * 1000 }));
  const s = sig.slumpWeeks(weekly);
  assert.deepEqual(s.map((w) => w.week), ['w4', 'w7']);
  assert.equal(s[0].typical, 10000);
  assert.deepEqual(sig.slumpWeeks(weekly.slice(0, 3)), [], 'too few weeks to know what is typical');
});
