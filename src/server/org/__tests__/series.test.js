'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../entities/jobs/db');
const { seedBusiness } = require('../../entities/jobs/__tests__/helpers');
const series = require('../series');

test('one row per day with transactions, every scheme and the CSPs that transacted, oldest first, only for this business', () => {
  const db = openDb(':memory:');
  const biz = seedBusiness(db);
  const other = seedBusiness(db, { name: 'Other' });
  const ins = db.prepare('INSERT INTO src_daily (business_id, code, date, pmjjby, pmsby, pmjdy, apy, passbook, txn_count, txn_gtv, matm) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 0)');
  ins.run(biz, 'A', '2026-10-01', 1, 2, 3, 4, 10, 1000);
  ins.run(biz, 'B', '2026-10-01', 0, 0, 0, 0, 0, 0);
  ins.run(biz, 'A', '2026-10-02', 0, 0, 1, 0, 5, 500);
  ins.run(other, 'Z', '2026-10-02', 9, 9, 9, 9, 99, 9900);
  const r = series.daily(db, biz, { nowMs: Date.parse('2026-10-03T06:00:00Z') });
  assert.equal(r.available, true);
  assert.equal(r.as_of, '2026-10-02');
  assert.deepEqual(r.days.map((d) => d.date), ['2026-10-01', '2026-10-02']);
  assert.deepEqual([r.days[0].txns, r.days[0].pmjdy, r.days[0].pmjjby, r.days[0].pmsby, r.days[0].apy, r.days[0].active_csps], [10, 3, 1, 2, 4, 1], 'a CSP with no transactions is not active');
  assert.equal(r.days[1].txns, 5, 'another business is not counted');
});

test('with no daily numbers it says so', () => {
  const db = openDb(':memory:');
  assert.equal(series.daily(db, seedBusiness(db)).available, false);
});
