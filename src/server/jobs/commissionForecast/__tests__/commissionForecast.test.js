'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { openDb } = require('../../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur } = require('../../../entities/jobs/__tests__/helpers');
const model = require('../model');
const { runCommissionForecast, overview } = require('../runner');
const { createScheduler } = require('../scheduler');

const NOW = Date.parse('2026-10-07T07:00:00Z'); // 12:30 IST on 7 Oct 2026

function days(ym, n) {
  return Array.from({ length: n }, (_, i) => `${ym}-${String(i + 1).padStart(2, '0')}`);
}

// A: Vandana, B: Shiwani. Posted Jul and Aug; daily transactions flat for every month.
function fakeSource({ octDaysA = 6, octPerDayA = 10, withSepActual = false } = {}) {
  const s = new DatabaseSync(':memory:');
  s.exec('CREATE TABLE csp_master (code TEXT, rm_name TEXT)');
  s.exec('CREATE TABLE bc_products (code TEXT, month TEXT, product TEXT, commission REAL, txns INT)');
  s.exec('CREATE TABLE daily_ftd (code TEXT, date TEXT, txn_count INT)');
  s.prepare('INSERT INTO csp_master VALUES (?, ?)').run('A', 'Vandana');
  s.prepare('INSERT INTO csp_master VALUES (?, ?)').run('B', 'Shiwani');
  const bc = (code, month, product, c) => s.prepare('INSERT INTO bc_products VALUES (?, ?, ?, ?, 0)').run(code, month, product, c);
  for (const m of ['Jul-26', 'Aug-26']) {
    bc('A', m, 'AVERAGE BALANCE MAINTENANCE', 1000);
    bc('A', m, 'AEPS ONUS WITHDRAWAL', 3000);
    bc('B', m, 'AEPS ONUS WITHDRAWAL', 2000);
  }
  if (withSepActual) {
    bc('A', 'Sep-26', 'AVERAGE BALANCE MAINTENANCE', 1000);
    bc('A', 'Sep-26', 'AEPS ONUS WITHDRAWAL', 2800);
    bc('B', 'Sep-26', 'AEPS ONUS WITHDRAWAL', 2000);
  }
  const tx = (code, date, n) => s.prepare('INSERT INTO daily_ftd VALUES (?, ?, ?)').run(code, date, n);
  for (const [ym, n] of [['2026-07', 31], ['2026-08', 31], ['2026-09', 30]]) {
    for (const d of days(ym, n)) {
      tx('A', d, 10);
      tx('B', d, 5);
    }
  }
  for (const d of days('2026-10', octDaysA)) {
    tx('A', d, octPerDayA);
    tx('B', d, 5);
  }
  // a junk date the real table contains must be ignored
  tx('A', '1899-12-30', 999);
  return { sourceDb: s, sourceMeta: { mtimeMs: 1 } };
}

// these tests are about the pace maths, so every day counts the same; the holiday-aware factors are tested in org/__tests__/calendarContext.test.js
const run = (db, businessId, opts, nowMs = NOW) => runCommissionForecast(db, { businessId, nowMs, source: () => fakeSource(opts), dayFactor: () => 1 });

test('split: balance-maintenance, rural and DFS are stable; everything else follows activity', () => {
  const m = model.splitCommission([
    { code: 'A', product: 'AVERAGE BALANCE MAINTENANCE', commission: 100 },
    { code: 'A', product: 'RURAL COMMISSION', commission: 50 },
    { code: 'A', product: 'AEPS ONUS WITHDRAWAL', commission: 30 },
    { code: 'A', product: 'ADDITIONAL INCENTIVE ON AEPS CASH TRANSACTIONS', commission: 20 },
  ]);
  assert.deepEqual(m.get('A'), { stable: 150, variable: 50 });
});

test('weekday weights show a quiet Sunday and a mean of about one', () => {
  const biz = new Map();
  for (const d of days('2026-08', 31)) biz.set(d, new Date(`${d}T00:00:00Z`).getUTCDay() === 0 ? 100 : 1000);
  const w = model.weekdayWeights(biz, '2026-08');
  assert.ok(w[0] < 0.2, 'Sunday is far quieter');
  assert.ok(w[1] > 1);
});

test('September (over, commission not posted) gets a day-by-day estimate that ends exactly on its projection', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const res = run(db, businessId);
  assert.equal(res.status, 'completed');
  assert.equal(res.latest_posted, 'Aug-26');

  const o = overview(db, { businessId, nowMs: NOW });
  const sep = o.months.find((m) => m.month === 'Sep-26');
  assert.equal(sep.status, 'awaiting_actual');
  // A: 1000 + 3000 * 300/310 ; B: 2000 * 150/155
  const expected = 1000 + 3000 * (300 / 310) + 2000 * (150 / 155);
  assert.ok(Math.abs(sep.projected_inr - expected) < 1, `${sep.projected_inr} vs ${expected}`);
  assert.equal(sep.series.length, 30);
  assert.ok(Math.abs(sep.accrued_inr - sep.projected_inr) < 1, 'a finished month accrues to exactly its estimate');
  const cumulative = sep.series.map((d) => d.accrued_inr);
  assert.deepEqual(cumulative, [...cumulative].sort((a, b) => a - b), 'counted day by day, never going down');
  assert.ok(Math.abs(sep.series.reduce((a, d) => a + d.day_inr, 0) - sep.accrued_inr) <= 30, 'daily additions add up to the total');
  assert.ok(sep.frozen_estimate_inr > 0, 'the finished month estimate is frozen');
  assert.ok(sep.low_inr <= sep.projected_inr && sep.projected_inr <= sep.high_inr && sep.low_inr < sep.high_inr, 'the headline sits inside the range of readings');
  assert.ok(sep.drivers && sep.drivers.parts.length === 3, 'the parts behind the number are listed');
  assert.ok(Math.abs(sep.drivers.parts.reduce((a, p) => a + p.inr, 0) - sep.projected_inr) < 3, 'the parts add up to the number');
  assert.ok(sep.scenarios.some((x) => x.name === 'TARA estimate') && sep.scenarios.some((x) => x.name === 'Daily-dashboard run rate'));
  assert.equal(sep.rms.length, 2);
});

test('October is counted day by day and projected to month-end from the CSP own pace', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  run(db, businessId);
  const oct = overview(db, { businessId, nowMs: NOW }).months.find((m) => m.month === 'Oct-26');
  assert.equal(oct.status, 'running');
  assert.equal(oct.days_elapsed, 6);
  assert.equal(oct.days_in_month, 31);
  // same pace as before -> a normal month: A 1000+3000, B 2000
  assert.ok(Math.abs(oct.projected_inr - 6000) < 1, `${oct.projected_inr}`);
  assert.ok(oct.accrued_inr < oct.projected_inr / 2, 'only 6 of 31 days are counted so far');
  assert.equal(oct.series[5].cum_txns, 90); // 6 days x (10 + 5)
  assert.equal(oct.series.length, 6);
});

test('a slower October pulls the projection down', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  run(db, businessId, { octPerDayA: 5 });
  const oct = overview(db, { businessId, nowMs: NOW }).months.find((m) => m.month === 'Oct-26');
  assert.ok(oct.projected_inr < 5500, `slower pace -> lower than 6000, got ${oct.projected_inr}`);
  assert.ok(oct.projected_inr > 3000);
});

test('when the real September commission arrives it replaces the estimate and the miss is recorded', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  run(db, businessId);
  let o = overview(db, { businessId, nowMs: NOW });
  assert.equal(o.accuracy.length, 0);
  const frozen = o.months.find((m) => m.month === 'Sep-26').frozen_estimate_inr;

  const res = run(db, businessId, { withSepActual: true }, NOW + 3_600_000);
  assert.equal(res.latest_posted, 'Sep-26');
  o = overview(db, { businessId, nowMs: NOW + 3_600_000 });
  assert.equal(o.accuracy.length, 1);
  const acc = o.accuracy[0];
  assert.equal(acc.month, 'Sep-26');
  assert.equal(acc.actual_inr, 5800); // 1000 + 2800 + 2000
  assert.equal(acc.estimate_inr, frozen, 'the estimate that was frozen is the one judged');
  assert.ok(Math.abs(acc.error_pct - ((frozen - 5800) / 5800) * 100) < 0.05);
  assert.equal(o.months.find((m) => m.month === 'Sep-26').status, 'posted');
  assert.equal(o.latest_posted_month, 'Sep-26');
});

test('the method is backtested on the latest posted month and the result sets the band', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const res = run(db, businessId);
  assert.equal(res.backtest.month, 'Aug-26');
  assert.equal(res.backtest.from, 'Jul-26');
  assert.ok(Math.abs(res.backtest.error_pct) < 1, 'flat months -> near-perfect');
  assert.ok(res.band_pct >= 4 && res.band_pct <= 10);
});

test('an unreadable source is a recorded failure, not a crash', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const res = runCommissionForecast(db, { businessId, nowMs: NOW, source: () => ({ sourceDb: null, sourceMeta: { error: 'not mounted' } }) });
  assert.equal(res.status, 'failed');
  assert.match(res.error, /not mounted/);
});

test('scheduler runs once after its time and retries a failure only after a gap', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const sheetSyncsRepo = require('../../../entities/sheetSyncs/repository');
  sheetSyncsRepo.create(db, {
    name: 's', enabled: true, data_source: { type: 'google_sheet', spreadsheetId: 's', range: 'A2:FI', secretKey: 'k' }, conditions: null, identity_field: 'c',
    product_external_ref: 'p', product_name: 'p', metric: 'm', unit: 'count', goal_type: 'monthly_recurring', period: 'monthly', target_value: 1, value_field: 'v', cadence: 'daily', time_of_day: '05:30',
  }, businessId, 'a');
  let calls = 0;
  let nowMs = Date.parse('2026-10-08T06:10:00Z');
  const sched = createScheduler({
    db,
    now: () => new Date(nowMs),
    runFn: (d, a) => {
      calls += 1;
      d.prepare("INSERT INTO forecast_run (id, business_id, trigger, started_at, status) VALUES (?, ?, 's', ?, 'failed')").run(`f${calls}`, a.businessId, nowMs);
    },
  });
  sched.tick();
  assert.equal(calls, 0, 'before 06:20 UTC');
  nowMs = Date.parse('2026-10-08T06:25:00Z');
  sched.tick();
  assert.equal(calls, 1);
  nowMs += 60_000;
  sched.tick();
  assert.equal(calls, 1, 'a failure is not retried every minute');
  nowMs += 31 * 60_000;
  sched.tick();
  assert.equal(calls, 2);
});

test('a closed month comes with its post-mortem: what moved against the month before, who moved it, and how thin the tail is', () => {
  const { postMortem } = require('../postmortem');
  const { DatabaseSync } = require('node:sqlite');
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const me = (ref, name) => seedMicroEntrepreneur(db, businessId, { external_ref: ref, full_name: name });
  me('A', 'Asha'); me('B', 'Bala'); me('C', 'Chand');
  const s = new DatabaseSync(':memory:');
  s.exec('CREATE TABLE bc_products (code TEXT, month TEXT, product TEXT, commission REAL, txns INT)');
  const add = (code, month, product, c) => s.prepare('INSERT INTO bc_products VALUES (?, ?, ?, ?, 1)').run(code, month, product, c);
  // Aug: A 60,000 (AEPS 40,000 + balance 20,000), B 30,000, C 1,000.  Sep: A 30,000, B 36,000, C 500
  add('A', 'Aug-26', 'AEPS ONUS WITHDRAWAL', 40000); add('A', 'Aug-26', 'AVERAGE BALANCE MAINTENANCE', 20000);
  add('B', 'Aug-26', 'AEPS ONUS WITHDRAWAL', 30000); add('C', 'Aug-26', 'MONEY TRANSFER', 1000);
  add('A', 'Sep-26', 'AEPS ONUS WITHDRAWAL', 10000); add('A', 'Sep-26', 'AVERAGE BALANCE MAINTENANCE', 20000);
  add('B', 'Sep-26', 'AEPS ONUS WITHDRAWAL', 30000); add('B', 'Sep-26', 'AVERAGE BALANCE MAINTENANCE', 6000); add('C', 'Sep-26', 'MONEY TRANSFER', 500);
  const pm = postMortem(s, db, { businessId, month: 'Sep-26', targetInr: 100000, minMoverInr: 1000 });
  assert.deepEqual([pm.actual_inr, pm.prev_inr, pm.change_inr, pm.gap_inr, pm.pct_of_target], [66500, 91000, -24500, 33500, 66.5]);
  assert.equal(pm.prev_month, 'Aug-26');
  assert.deepEqual(pm.down.map((m) => [m.label, m.change_inr]), [['AEPS cash withdrawals (SBI customers)', -30000]]);
  assert.deepEqual(pm.up.map((m) => [m.label, m.change_inr]), [['Average balance commission', 6000]]);
  assert.deepEqual([pm.csps.total, pm.csps.fell, pm.csps.rose, pm.csps.falls_inr, pm.csps.gains_inr, pm.csps.under_2k], [3, 2, 1, 30500, 6000, 1]);
  assert.deepEqual(pm.worst.map((w) => [w.name, w.drop_inr]), [['Asha', 30000], ['Chand', 500]]);
  assert.equal(postMortem(s, db, { businessId, month: 'Dec-26', targetInr: 1 }), null, 'a month with nothing posted has no post-mortem');
});

test('the run also records how much of the commission does not depend on activity, and how heavy each coming month is on the calendar, so a month with no data yet can be estimated', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  run(db, businessId);
  const detail = JSON.parse(db.prepare("SELECT detail FROM forecast_run WHERE status = 'completed' ORDER BY started_at DESC LIMIT 1").get().detail);
  assert.ok(detail.stable_inr > 0 && detail.variable_inr > 0, 'both parts are recorded');
  assert.ok(detail.month_weights['Oct-26'] > 0 && detail.month_weights['Nov-26'] > 0, 'the current and the next month have a calendar weight');
  assert.deepEqual(Object.keys(detail.month_weights), ['Sep-26', 'Oct-26', 'Nov-26', 'Dec-26', 'Jan-27']);
});

test('data that arrives after the day\'s forecast (a later sync) runs the forecast again the same day, once per sync', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  require('../../../entities/sheetSyncs/repository').create(db, {
    name: 's', enabled: true, data_source: { type: 'google_sheet', spreadsheetId: 's', range: 'A2:FI', secretKey: 'k' }, conditions: null, identity_field: 'c',
    product_external_ref: 'p', product_name: 'p', metric: 'm', unit: 'count', goal_type: 'monthly_recurring', period: 'monthly', target_value: 1, value_field: 'v', cadence: 'daily', time_of_day: '05:30',
  }, businessId, 'a');
  const triggers = [];
  let nowMs = Date.parse('2026-12-07T06:25:00Z');
  const sched = createScheduler({ db, now: () => new Date(nowMs), overlayFn: async () => null, runnerFor: () => null,
    runFn: (d, a) => { triggers.push(a.trigger); d.prepare("INSERT INTO forecast_run (id, business_id, trigger, started_at, finished_at, status) VALUES (?, ?, ?, ?, ?, 'completed')").run(`f${triggers.length}`, a.businessId, a.trigger, nowMs, nowMs); } });
  sched.tick();
  assert.deepEqual(triggers, ['scheduled']);
  nowMs += 30 * 60_000; sched.tick();
  assert.deepEqual(triggers, ['scheduled'], 'no new data: no re-run');
  db.prepare("INSERT INTO source_sync_run (id, business_id, trigger, status, started_at, finished_at) VALUES ('s1', ?, 'manual', 'completed', ?, ?)").run(businessId, nowMs, nowMs + 1000);
  nowMs += 60 * 60_000; sched.tick();
  assert.deepEqual(triggers, ['scheduled', 'after_sync'], 'a sync after the forecast runs it again');
  nowMs += 60 * 60_000; sched.tick();
  assert.deepEqual(triggers, ['scheduled', 'after_sync'], 'and only once for that sync');
});
