'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../entities/jobs/db');
const { seedBusiness } = require('../../entities/jobs/__tests__/helpers');
const cal = require('../calendarContext');
const model = require('../../jobs/commissionForecast/model');

// September 2026: the 1st is a Tuesday. 12 Sep is the 2nd Saturday, 26 Sep the 4th.
function setup(perDay) {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const ins = db.prepare('INSERT INTO src_daily (business_id, code, date, pmjjby, pmsby, pmjdy, apy, passbook, txn_count, txn_gtv, matm) VALUES (?, ?, ?, 0, 0, 0, 0, 0, ?, 0, 0)');
  for (let d = 1; d <= 30; d++) { const date = `2026-09-${String(d).padStart(2, '0')}`; ins.run(businessId, 'A1', date, perDay(date)); }
  return { db, businessId };
}
const dow = (d) => new Date(`${d}T00:00:00Z`).getUTCDay();

test('the 2nd and 4th Saturday are found by date, and nothing else is', () => {
  assert.equal(cal.bankSaturday('2026-09-12'), 2);
  assert.equal(cal.bankSaturday('2026-09-26'), 4);
  assert.equal(cal.bankSaturday('2026-09-05'), 0);
  assert.equal(cal.bankSaturday('2026-09-19'), 0);
  assert.equal(cal.bankSaturday('2026-09-14'), 0, 'a Monday is not a bank Saturday');
});

test('what a 4th Saturday does is measured from the daily numbers, not assumed', () => {
  const { db, businessId } = setup((date) => (dow(date) === 0 ? 30 : dow(date) === 6 ? (cal.bankSaturday(date) === 4 ? 60 : 100) : 100));
  const m = cal.measure(db, businessId);
  assert.ok(m.sat_4th.n >= 1);
  assert.equal(Math.round(m.sat_4th.ratio * 100), 60);
  assert.equal(Math.round(m.sunday.ratio * 100), 30);
});

test('a measured effect needs at least two past days; with fewer the stated default is used and the day factor stays inside 0.2 to 1', () => {
  const { db, businessId } = setup((date) => 100);
  const f = cal.dayFactor(db, businessId);
  assert.equal(f('2026-10-24'), 0.8, 'one-off 4th Saturday measure is not enough: default');
  assert.equal(f('2026-10-20'), 0.5, 'a listed festival with nothing to measure uses the default');
  assert.equal(f('2026-10-21'), 1, 'an ordinary day is 1');
  assert.equal(f('2026-11-08'), 1, 'a holiday that falls on a Sunday adds nothing');
});

test('the projection counts a quiet day as quiet: the same month projects lower with the factor than without', () => {
  const dates = model.datesOf('2026-10');
  const base = new Map([['A1', { stable: 0, variable: 1000, refTxns: 1000, profileTxns: 1000, rm: 'R' }]]);
  const txns = new Map([['A1', new Map(dates.filter((d) => d <= '2026-10-12').map((d) => [d, 30]))]]);
  const weights = Array(7).fill(1);
  const run = (dayFactor) => model.estimateMonth({ ym: '2026-10', lastDate: '2026-10-12', cspBase: base, txns, weights, profileDays: 30, dayFactor })
    .filter((r) => r.level === 'business' && r.date === '2026-10-12')[0].projected_inr;
  const plain = run(() => 1);
  const halved = run((d) => (d > '2026-10-12' ? 0.5 : 1));
  assert.ok(halved < plain, `${halved} < ${plain}`);
});

test('the feed saves the calendar once at the top agent and refreshes it in place', () => {
  const { db, businessId } = setup(() => 100);
  const t = Date.now();
  db.prepare("INSERT INTO org_node (id, business_id, level, key, name, status, synced_at) VALUES ('top', ?, 'co', 'SBI', 'SBI CO', 'active', ?)").run(businessId, t);
  assert.equal(cal.feed(db, businessId, { nowMs: t }).items, 2);
  assert.equal(cal.feed(db, businessId, { nowMs: t + 1000 }).skipped, 'fed recently');
  cal.feed(db, businessId, { nowMs: t + 1000, force: true });
  assert.equal(db.prepare("SELECT COUNT(*) n FROM context_item WHERE kind = 'calendar' AND business_id = ?").get(businessId).n, 2);
  const o = cal.overview(db, businessId, t);
  assert.equal(o.fed, true);
  assert.ok(o.not_listed.length >= 3);
  assert.ok(o.holidays.find((h) => h.name.startsWith('Dussehra') && h.certain === false), 'a date the sources disagree on is marked to confirm');
});

test('a holiday the business entered itself is as quiet as a festival has been, but never changes a Sunday', () => {
  const { db, businessId } = setup(() => 100);
  const before = cal.dayFactor(db, businessId);
  assert.equal(before('2026-09-14'), 1, 'an ordinary Monday');
  db.prepare("INSERT INTO working_holiday (business_id, date, name, created_at, created_by) VALUES (?, '2026-09-14', 'Ganesh Chaturthi', 1, 'x')").run(businessId);
  db.prepare("INSERT INTO working_holiday (business_id, date, name, created_at, created_by) VALUES (?, '2026-09-13', 'A Sunday', 1, 'x')").run(businessId);
  const after = cal.dayFactor(db, businessId);
  assert.ok(after('2026-09-14') < 1, 'the entered holiday counts as a quiet day');
  assert.equal(after('2026-09-13'), 1, 'a Sunday is already quiet and is not counted twice');
});
