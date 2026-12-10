'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../entities/jobs/db');
const { seedBusiness } = require('../../entities/jobs/__tests__/helpers');
const report = require('../dailyLeaderReport');
const http = require('../http');

// 3 Dec 2026, 06:00 UTC = 11:30 IST. The plan for December is the real one shipped in plans/2026-12.json.
const NOW = Date.parse('2026-12-03T06:00:00Z');

function src(db, businessId, date, perCsp, n = 10) {
  for (let i = 0; i < n; i += 1) {
    db.prepare('INSERT INTO src_daily (business_id, code, date, pmjjby, pmsby, pmjdy, apy, txn_count, txn_gtv) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)').run(businessId, `C${i}`, date, perCsp.pmjjby, perCsp.pmsby, perCsp.pmjdy, perCsp.apy, perCsp.txns);
  }
}
function forecast(db, businessId, asOf, accrued, projected) {
  db.prepare("INSERT INTO forecast_daily (business_id, month, as_of, level, node_key, cum_txns, accrued_inr, projected_txns, projected_inr, computed_at) VALUES (?, 'Dec 2026', ?, 'business', 'all', 0, ?, 0, ?, 1)").run(businessId, asOf, accrued, projected);
}

test('the report sets yesterday\'s actuals against the plan for that same day, and says how far off it was', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  src(db, businessId, '2026-12-02', { pmjjby: 14, pmsby: 22, pmjdy: 12, apy: 5, txns: 1300 }); // 10 CSPs: 13,000 txns against a plan of 14,197
  forecast(db, businessId, '2026-12-01', 350000, 9_000_000);
  forecast(db, businessId, '2026-12-02', 700000, 9_000_000);
  const r = report.build(db, businessId, NOW);
  assert.equal(r.report_day, '2026-12-02');
  assert.match(r.html, /Wednesday 2 Dec: what we planned, and what happened/);
  assert.match(r.html, /14,197/, 'the plan for 2 Dec');
  assert.match(r.html, /13,000/, 'the actual');
  assert.match(r.subject, /92% of plan on transactions/);
  assert.match(r.html, /Commission added that day/);
  assert.match(r.html, /₹3\.5 L/, 'actual commission added that day');
});

test('when the bank\'s figures for yesterday have not arrived, it says so and reports the latest day it has', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  src(db, businessId, '2026-12-01', { pmjjby: 14, pmsby: 22, pmjdy: 12, apy: 5, txns: 1400 });
  const r = report.build(db, businessId, NOW);
  assert.equal(r.report_day, '2026-12-01');
  assert.match(r.html, /have not reached us yet, so this report is about Tuesday 1 Dec/);
});

test('with no figures at all it never shows zeros as results', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const r = report.build(db, businessId, NOW);
  assert.match(r.html, /have not arrived yet, so there is nothing to compare/);
  assert.match(r.subject, /not in yet/);
});

test('today\'s section gives the plan\'s targets and the split of the 150 RM calls, and a non-working day says no calls', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const r = report.build(db, businessId, NOW);
  assert.match(r.html, /Today, Thursday 3 Dec: what the plan asks/);
  assert.match(r.html, /RM calls \(150\)/);
  const sunday = report.build(db, businessId, Date.parse('2026-12-06T06:00:00Z'));
  assert.match(sunday.html, /Non-working day/);
});

test('only an operator can fetch the report, and it needs a business', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  assert.equal(http.route({ db, actor: null, now: NOW }, { businessId }).status, 401);
  assert.equal(http.route({ db, actor: { userId: 'u', role: 'business_admin' }, now: NOW }, { businessId }).status, 403);
  assert.equal(http.route({ db, actor: { userId: 'u', role: 'operator' }, now: NOW }, {}).status, 400);
  assert.equal(http.route({ db, actor: { userId: 'u', role: 'operator' }, now: NOW }, { businessId }).status, 200);
});

test('the report agent leads with the biggest gap and the best improvement against the day before, and shows why', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  // 1 Dec: weak insurance. 2 Dec: insurance recovers, transactions slip. Plan: 14,197 / 123 / 47 / 142 / 221 each day.
  src(db, businessId, '2026-12-01', { pmjjby: 8, pmsby: 10, pmjdy: 12, apy: 5, txns: 1400 });
  src(db, businessId, '2026-12-02', { pmjjby: 14, pmsby: 22, pmjdy: 12, apy: 5, txns: 1000 });
  const r = report.build(db, businessId, NOW);
  assert.match(r.html, /What stands out today/);
  assert.match(r.html, /The biggest gap on Wednesday 2 Dec was <b>Transactions at 70% of plan/);
  assert.match(r.html, /Best improvement on the day before: <b>PMSBY/);
  assert.match(r.html, /Slipped most on the day before: <b>Transactions/);
  assert.match(r.html, /Why TARA chose this/);
});

test('the report agent changes its angle with the day: checkpoint on the 14th, a look back on a Monday', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  src(db, businessId, '2026-12-11', { pmjjby: 14, pmsby: 22, pmjdy: 12, apy: 5, txns: 1500 });
  src(db, businessId, '2026-12-12', { pmjjby: 14, pmsby: 22, pmjdy: 12, apy: 5, txns: 1100 });
  src(db, businessId, '2026-12-13', { pmjjby: 1, pmsby: 1, pmjdy: 1, apy: 1, txns: 500 });
  forecast(db, businessId, '2026-12-14', 4_500_000, 9_000_000);
  const cp = report.build(db, businessId, Date.parse('2026-12-14T06:00:00Z')); // the 14th is a Monday: the checkpoint wins over the weekly look back
  assert.match(cp.html, /Checkpoint:/);
  src(db, businessId, '2026-12-03', { pmjjby: 14, pmsby: 22, pmjdy: 12, apy: 5, txns: 1300 });
  src(db, businessId, '2026-12-04', { pmjjby: 14, pmsby: 22, pmjdy: 12, apy: 5, txns: 1350 });
  const mon = report.build(db, businessId, Date.parse('2026-12-07T06:00:00Z'));
  assert.match(mon.html, /Last week:/);
  const fri = report.build(db, businessId, Date.parse('2026-12-04T06:00:00Z'));
  assert.ok(!/Checkpoint:/.test(fri.html));
});

test('with no plan or no history the agent says nothing rather than inventing a story', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const r = report.build(db, businessId, Date.parse('2027-03-03T06:00:00Z')); // no plan file for 2027-03
  assert.ok(!/What stands out today/.test(r.html));
});
