'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../entities/jobs/db');
const { seedBusiness } = require('../../entities/jobs/__tests__/helpers');
const series = require('../series');
const monthPace = require('../monthPace');

function setup() {
  const db = openDb(':memory:');
  const biz = seedBusiness(db);
  const branch = db.prepare("INSERT INTO csp_branch (external_ref, csp_name, branch_code, branch_name, district, state, rbo, lho, lho_source) VALUES (?, 'n', '1', 'B', 'D', 'S', 'R', ?, 't')");
  branch.run('DEL1', 'Delhi'); branch.run('PAT9', 'Patna');
  return { db, biz };
}

test('one circle: the daily figures and the RM calls are only for that circle\'s CSPs, and an unknown circle is refused', () => {
  const { db, biz } = setup();
  const ins = db.prepare('INSERT INTO src_daily (business_id, code, date, pmjjby, pmsby, pmjdy, apy, passbook, txn_count, txn_gtv, matm) VALUES (?, ?, ?, 1, 0, 0, 0, 0, ?, 0, 0)');
  ins.run(biz, 'DEL1', '2026-10-26', 10); ins.run(biz, 'PAT9', '2026-10-26', 90);
  const rm = db.prepare(`INSERT INTO rm_daily_plan (id, business_id, plan_date, rm_name, external_ref, csp_name, rank, priority, daily_target_txns, daily_target_inr, recoverable_inr, reasons, talk_points, opening_line, status, generated_at)
                         VALUES (?, ?, '2026-10-26', 'R', ?, 'n', 1, 'normal', 0, 0, 0, '[]', '[]', 'hi', ?, 1)`);
  rm.run('r1', biz, 'DEL1', 'done'); rm.run('r2', biz, 'PAT9', 'open');
  const nowMs = Date.parse('2026-10-27T06:00:00Z');
  const all = series.daily(db, biz, { nowMs });
  const del = series.daily(db, biz, { nowMs, circle: 'Delhi' });
  assert.equal(all.days[0].txns, 100);
  assert.equal(del.days[0].txns, 10, 'only the Delhi CSP');
  assert.equal(del.circle, 'Delhi');
  const d = (r) => r.rm.find((x) => x.date === '2026-10-26');
  assert.deepEqual([d(all).planned, d(all).worked], [2, 1]);
  assert.deepEqual([d(del).planned, d(del).worked], [1, 1], 'only the RM calls to Delhi CSPs');
  assert.equal(del.sends.length, 14);
  assert.equal(series.daily(db, biz, { nowMs, circle: 'Atlantis' }).available, false);
});

test('the pace against last month can be read for one circle, and leaves out what exists only for the whole business', () => {
  const { db, biz } = setup();
  const ins = db.prepare('INSERT INTO src_daily (business_id, code, date, pmjjby, pmsby, pmjdy, apy, passbook, txn_count, txn_gtv, matm) VALUES (?, ?, ?, 0, 0, 0, 0, 0, ?, 0, 0)');
  // Delhi did 200 in the first 5 days of September and 100 in the first 5 days of October; Patna did the opposite
  for (let d = 1; d <= 5; d++) {
    ins.run(biz, 'DEL1', `2026-09-0${d}`, 40); ins.run(biz, 'DEL1', `2026-10-0${d}`, 20);
    ins.run(biz, 'PAT9', `2026-09-0${d}`, 20); ins.run(biz, 'PAT9', `2026-10-0${d}`, 40);
  }
  const nowMs = Date.parse('2026-10-06T06:00:00Z');
  const whole = monthPace.compute(db, biz, { nowMs });
  const delhi = monthPace.compute(db, biz, { nowMs, circle: 'Delhi' });
  const patna = monthPace.compute(db, biz, { nowMs, circle: 'Patna' });
  assert.equal(whole.txns.change_pct, 0, 'the whole business is level');
  assert.equal(delhi.txns.change_pct, -50);
  assert.equal(patna.txns.change_pct, 100);
  assert.equal(delhi.circle, 'Delhi');
  assert.equal(delhi.verdict, 'down');
  assert.ok(!delhi.reasons.some((r) => r.key === 'payments' || r.key === 'commission_products'), 'business-wide figures are not shown for a circle');
  assert.equal(monthPace.compute(db, biz, { nowMs, circle: 'Atlantis' }).available, false);
});
