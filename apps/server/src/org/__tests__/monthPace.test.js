'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../entities/jobs/db');
const { seedBusiness } = require('../../entities/jobs/__tests__/helpers');
const monthPace = require('../monthPace');

const NOW = Date.parse('2026-10-08T06:15:00Z'); // data has reached 8 Oct

function setup(rowsFor) {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const ins = db.prepare('INSERT INTO src_daily (business_id, code, date, pmjjby, pmsby, pmjdy, apy, passbook, txn_count, txn_gtv, matm) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)');
  for (const code of ['A1', 'B1']) {
    for (let d = 1; d <= 8; d++) for (const ym of ['2026-09', '2026-10']) {
      const date = `${ym}-0${d}`;
      const r = rowsFor(code, ym, d);
      ins.run(businessId, code, date, r.jjby, r.sby, r.jdy, r.apy, r.pb, r.txns, r.txns * 100);
    }
  }
  db.prepare("INSERT INTO src_csp (business_id, code, name, circle, rm_name, synced_at) VALUES (?, 'A1', 'Asha', 'Patna', 'Vandana', 1), (?, 'B1', 'Bala', 'Delhi', 'Shiwani', 1)").run(businessId, businessId);
  return { db, businessId };
}

test('transactions and the security schemes both lower than the same days last month: the verdict is down, with the product reasons', () => {
  const { db, businessId } = setup((code, ym) => (ym === '2026-09' ? { jjby: 10, sby: 10, jdy: 10, apy: 5, pb: 10, txns: 100 } : { jjby: 8, sby: 6, jdy: 4, apy: 3, pb: 10, txns: 95 }));
  const r = monthPace.compute(db, businessId, { nowMs: NOW });
  assert.equal(r.available, true);
  assert.equal(r.verdict, 'down');
  assert.equal(r.days, 8);
  assert.equal(r.txns.change_pct, -5);
  assert.equal(r.security.change_pct, -32);
  const down = r.reasons.find((x) => x.key === 'products_down');
  assert.ok(down, 'the products that fell are listed');
  assert.match(down.detail, /Account opening \(PMJDY\)/);
  assert.match(down.detail, /APY/);
  assert.ok(r.reasons.find((x) => x.key === 'calendar'));
  assert.ok(r.reasons.find((x) => x.key === 'where'));
});

test('transactions flat but the security schemes falling still counts as down', () => {
  const { db, businessId } = setup((code, ym) => (ym === '2026-09' ? { jjby: 10, sby: 10, jdy: 10, apy: 10, pb: 10, txns: 100 } : { jjby: 5, sby: 5, jdy: 10, apy: 5, pb: 10, txns: 100 }));
  const r = monthPace.compute(db, businessId, { nowMs: NOW });
  assert.equal(r.txns.change_pct, 0);
  assert.equal(r.verdict, 'down');
});

test('both up is up; a day when no enrolment is reported by anyone is listed as a dip with its date', () => {
  const { db, businessId } = setup((code, ym, d) => (ym === '2026-10' && d === 6 ? { jjby: 0, sby: 0, jdy: 0, apy: 0, pb: 0, txns: 100 } : { jjby: 10, sby: 10, jdy: 10, apy: 10, pb: 10, txns: ym === '2026-10' ? 120 : 100 }));
  const r = monthPace.compute(db, businessId, { nowMs: NOW });
  const dip = r.reasons.find((x) => x.key === 'dip_days_now');
  assert.ok(dip, 'the empty reporting day is found');
  assert.match(dip.detail, /2026-10-06/);
  assert.match(dip.detail, /not the cause|the day, not the cause/);
});

test('no daily numbers for the month yet: says so instead of guessing', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  assert.equal(monthPace.compute(db, businessId, { nowMs: NOW }).available, false);
});

test('the reasons go beyond products and days: the weekly rhythm, value per transaction, selling breadth and CSPs gone quiet are all there', () => {
  const { db, businessId } = setup((code, ym) => (ym === '2026-09' ? { jjby: 10, sby: 10, jdy: 10, apy: 5, pb: 10, txns: 100 } : { jjby: 8, sby: 6, jdy: 4, apy: 3, pb: 10, txns: 95 }));
  const r = monthPace.compute(db, businessId, { nowMs: NOW });
  const keys = r.reasons.map((x) => x.key);
  for (const k of ['calendar', 'products_down', 'rhythm', 'ticket', 'breadth', 'dormant', 'partners']) assert.ok(keys.includes(k), `${k} is listed`);
  assert.match(r.reasons.find((x) => x.key === 'rhythm').detail, /days 1-7: transactions -5%, enrolments/);
  assert.match(r.reasons.find((x) => x.key === 'ticket').detail, /fewer transactions|smaller/);
  assert.match(r.reasons.find((x) => x.key === 'breadth').detail, /Account opening \(PMJDY\): 2 CSPs sold it against 2/);
});
