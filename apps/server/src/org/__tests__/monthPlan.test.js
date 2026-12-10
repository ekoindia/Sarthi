'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur } = require('../../entities/jobs/__tests__/helpers');
const monthPlan = require('../monthPlan');
const planner = require('../../jobs/rmPlan/planner');
const calendar = require('../../jobs/rmPlan/calendar');

const BIZ_DATE = '2026-10-08'; // Thursday
const NOW = Date.parse('2026-10-08T06:15:00Z');
const GOAL = 1_00_00_000;

function score(db, businessId, { metric, month, ref, rm, revenue, comparator, baseline, status, provisional = 0 }) {
  db.prepare(
    `INSERT INTO growth_score (business_id, metric, month, level, node_key, node_name, parent_key, rm_name, revenue, baseline, comparator, growth_pct, delta, status,
       provisional, rank_in_parent, sibling_count, child_count, computed_at) VALUES (?, ?, ?, 'csp', ?, ?, 'd', ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 0, 1)`
  ).run(businessId, metric, month, ref, ref, rm, revenue, baseline, comparator, comparator > 0 ? ((revenue - comparator) / comparator) * 100 : null, revenue - comparator, status, provisional);
}

// A1 and C1 are Vandana's, B1 is Shiwani's. Usual earnings: A1 Rs 1,00,000 (baseline), B1 Rs 1,00,000, C1 Rs 80,000 (baseline). D1 has never earned.
function setup() {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  for (const [ref, name, rm] of [['A1', 'Asha Devi', 'Vandana'], ['B1', 'Bala Ram', 'Shiwani'], ['C1', 'Chand Kumar', 'Vandana'], ['D1', 'Dev New', 'Shiwani']]) {
    const id = seedMicroEntrepreneur(db, businessId, { external_ref: ref, full_name: name, phone_e164: `+91900000${ref.slice(-4).padStart(4, '0')}` });
    db.prepare('UPDATE micro_entrepreneur SET rm_name = ? WHERE id = ?').run(rm, id);
  }
  score(db, businessId, { metric: 'commission', month: 'Aug-26', ref: 'A1', rm: 'Vandana', revenue: 60000, baseline: 100000, comparator: 100000, status: 'degrow' });
  score(db, businessId, { metric: 'commission', month: 'Aug-26', ref: 'B1', rm: 'Shiwani', revenue: 100000, baseline: 100000, comparator: 100000, status: 'stable' });
  score(db, businessId, { metric: 'commission', month: 'Aug-26', ref: 'C1', rm: 'Vandana', revenue: 40000, baseline: 80000, comparator: 80000, status: 'degrow' });
  score(db, businessId, { metric: 'activity', month: 'Aug-26', ref: 'A1', rm: 'Vandana', revenue: 2000, baseline: 2000, comparator: 2000, status: 'stable' });
  score(db, businessId, { metric: 'activity', month: 'Aug-26', ref: 'B1', rm: 'Shiwani', revenue: 4000, baseline: 4000, comparator: 4000, status: 'stable' });
  score(db, businessId, { metric: 'activity', month: 'Aug-26', ref: 'C1', rm: 'Vandana', revenue: 1000, baseline: 1000, comparator: 1000, status: 'stable' });
  // October is the open month
  score(db, businessId, { metric: 'activity', month: 'Oct-26', ref: 'A1', rm: 'Vandana', revenue: 100, baseline: 2000, comparator: 600, status: 'degrow', provisional: 1 });
  score(db, businessId, { metric: 'activity', month: 'Oct-26', ref: 'B1', rm: 'Shiwani', revenue: 1000, baseline: 4000, comparator: 1000, status: 'stable', provisional: 1 });
  score(db, businessId, { metric: 'activity', month: 'Oct-26', ref: 'C1', rm: 'Vandana', revenue: 0, baseline: 1000, comparator: 300, status: 'degrow', provisional: 1 });
  return { db, businessId };
}
const row = (plan, ref) => plan.rows.find((r) => r.csp_code === ref);

test('the target is split in proportion to previous performance and the shares add up to exactly the target; a CSP that never earned is given nothing', () => {
  const { db, businessId } = setup();
  const p = monthPlan.compute(db, businessId, { nowMs: NOW });
  assert.equal(p.month, '2026-10');
  assert.equal(p.goal_inr, GOAL);
  assert.ok(Math.abs(p.rows.reduce((s, r) => s + r.share_inr, 0) - GOAL) < 1e-6, 'adds up to Rs 1 crore');
  // usual: A1 1,00,000, B1 1,00,000, C1 80,000 (the larger of baseline and latest posted month): 2,80,000 in all
  assert.ok(Math.abs(row(p, 'A1').share_inr - (GOAL * 100000) / 280000) < 1e-6);
  assert.ok(Math.abs(row(p, 'C1').share_inr - (GOAL * 80000) / 280000) < 1e-6);
  assert.equal(row(p, 'D1').share_inr, 0);
  assert.equal(row(p, 'D1').per_day_txns, 0);
  // transactions at each CSP's own commission per transaction: A1 earned Rs 60,000 on 2,000 transactions = Rs 30
  assert.equal(row(p, 'A1').rps, 30);
  assert.ok(Math.abs(row(p, 'A1').target_txns - row(p, 'A1').share_inr / 30) < 1e-6);
});

test('it is the same arithmetic the RM plan uses: per CSP per day and per RM, so the two can never disagree', () => {
  const { db, businessId } = setup();
  const p = monthPlan.compute(db, businessId, { nowMs: NOW });
  const built = planner.buildRmPlans(db, { businessId, planDate: BIZ_DATE, nowMs: NOW, productLedger: () => [] });
  for (const plan of built.plans) assert.equal(row(p, plan.externalRef).per_day_txns, plan.dailyTxns, `${plan.externalRef} per day`);
  for (const t of built.targets) {
    const mine = p.rows.filter((r) => r.rm_name === t.rm);
    assert.ok(Math.abs(mine.reduce((s, r) => s + r.share_inr, 0) - t.monthlyInr) < 1e-6, `${t.rm} share`);
    assert.ok(Math.abs(mine.reduce((s, r) => s + r.target_txns, 0) - t.monthlyTxns) < 1e-6, `${t.rm} transactions`);
    assert.equal(t.left, p.days_left);
  }
});

test('what a CSP has done so far comes from the dashboard database when it has a row there, and from the growth scores only when it has not', () => {
  const { db, businessId } = setup();
  const before = monthPlan.compute(db, businessId, { nowMs: NOW });
  assert.equal(row(before, 'A1').mtd_source, 'growth_score');
  assert.equal(row(before, 'A1').mtd_txns, 100);
  db.prepare('INSERT INTO src_month_actual (business_id, code, month, txn_count) VALUES (?, ?, ?, ?)').run(businessId, 'A1', 'Oct-26', 500);
  const after = monthPlan.compute(db, businessId, { nowMs: NOW });
  assert.equal(row(after, 'A1').mtd_source, 'dashboard');
  assert.equal(row(after, 'A1').mtd_txns, 500);
  assert.ok(row(after, 'A1').per_day_txns < row(before, 'A1').per_day_txns, 'more done, less to do a day');
  assert.equal(row(after, 'B1').mtd_source, 'growth_score', 'a CSP the report does not have yet');
  assert.equal(row(after, 'B1').mtd_txns, row(before, 'B1').mtd_txns);
});

test('day one: the plan exists on the first working day of a new month from the previous months and the calendar alone, and last month\'s transactions are not taken off it', () => {
  const { db, businessId } = setup();
  const day1 = Date.parse('2026-11-02T04:00:00Z'); // 1 Nov 2026 is a Sunday; Monday 2 Nov is the first working day. The open row in the growth scores is still October's.
  const p = monthPlan.compute(db, businessId, { nowMs: day1 });
  assert.equal(p.month, '2026-11');
  assert.equal(p.days_left, 25, 'working days from 2 Nov: 29 days less the Sundays on the 8th, 15th, 22nd and 29th');
  assert.ok(p.rows.every((r) => r.mtd_txns === 0 && r.mtd_source === 'none'));
  assert.equal(row(p, 'A1').per_day_txns, Math.ceil(row(p, 'A1').target_txns * calendar.dayShare("2026-11-02", new Map())));
  // the RM plan is held to the same rule: its target on that day is not reduced by October's transactions either
  const built = planner.buildRmPlans(db, { businessId, planDate: '2026-11-02', nowMs: day1, productLedger: () => [] });
  for (const plan of built.plans) assert.equal(row(p, plan.externalRef).per_day_txns, plan.dailyTxns, plan.externalRef);
  const rest = built.targets.find((t) => t.rm === 'Vandana');
  assert.equal(rest.mtdTxns, 0);
});

test('it is saved for every other agent, replaced rather than piled up, and explained in plain words with the real numbers', () => {
  const { db, businessId } = setup();
  db.prepare('INSERT INTO src_month_actual (business_id, code, month, txn_count) VALUES (?, ?, ?, ?)').run(businessId, 'A1', 'Oct-26', 500);
  const r1 = monthPlan.refresh(db, businessId, { nowMs: NOW });
  assert.deepEqual([r1.saved, r1.month, r1.goal_inr], [4, '2026-10', GOAL]);
  monthPlan.refresh(db, businessId, { nowMs: NOW + 3600e3 });
  assert.equal(db.prepare('SELECT COUNT(*) n FROM csp_month_plan').get().n, 4, 'rewritten, not added to');
  const a = monthPlan.forCsp(db, businessId, 'A1');
  assert.equal(a.mtd_source, 'dashboard');
  assert.equal(a.mtd_txns, 500);
  assert.match(a.words, /Its share of this month's ₹1,00,00,000 target is ₹35,71,429/);
  assert.match(a.words, /The dashboard database shows 500 done so far this month/);
  assert.match(a.words, /working days left/);
  assert.equal(monthPlan.forCsp(db, businessId, 'NOPE'), null);

  db.prepare("INSERT INTO forecast_daily (business_id, month, as_of, level, node_key, cum_txns, accrued_inr, projected_txns, projected_inr, computed_at) VALUES (?, 'Oct-26', '2026-10-08', 'business', 'business', 1000, 2500000, 3000, ?, 1)").run(businessId, 8109000);
  db.prepare("INSERT INTO forecast_month (business_id, month, level, node_key, estimate_inr, estimated_at, actual_inr, actual_at) VALUES (?, 'Sep-26', 'business', 'business', ?, 1, ?, 2)").run(businessId, 8270460, 8331188);
  const s = monthPlan.summary(db, businessId);
  assert.equal(s.goal_inr, GOAL);
  assert.equal(s.share_inr, GOAL);
  assert.equal(s.csps, 4);
  assert.deepEqual(s.forecast, { projected_inr: 8109000, accrued_inr: 2500000, as_of: '2026-10-08', gap_inr: 1891000, last_actual: { month: 'Sep-26', actual_inr: 8331188, estimate_inr: 8270460, to_target_pct: 20 } });
  assert.deepEqual(s.by_rm.map((r) => r.rm).sort(), ['Shiwani', 'Vandana']);
});

test('without growth scores there is nothing to split yet, and it says so instead of saving zeros', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  assert.deepEqual(monthPlan.refresh(db, businessId, { nowMs: NOW }), { saved: 0, skipped: 'growth scores not available yet' });
  assert.equal(db.prepare('SELECT COUNT(*) n FROM csp_month_plan').get().n, 0);
});

test("the CSP's own agent card shows its month plan once it is saved, and nothing before", () => {
  const { cspAgentView } = require('../cspAgent');
  const { db, businessId } = setup();
  const view = () => cspAgentView(db, { businessId, cspCode: 'A1', nowMs: NOW });
  assert.equal(view().month_plan, null);
  monthPlan.refresh(db, businessId, { nowMs: NOW });
  const mp = view().month_plan;
  assert.equal(mp.month, '2026-10');
  assert.ok(mp.target_txns > 0 && mp.share_inr > 0);
  assert.match(mp.words, /Its share of this month's/);
});

test('the line a CSP is told in the daily scheme message: its target, what it has done (the dashboard database\'s count) and what it needs a day; the done variant; off, no plan, no share', () => {
  const businessSettings = require('../../businessSettings/store');
  const { db, businessId } = setup();
  const meId = (ref) => db.prepare('SELECT id FROM micro_entrepreneur WHERE business_id = ? AND external_ref = ?').get(businessId, ref).id;
  db.prepare('INSERT INTO src_month_actual (business_id, code, month, txn_count) VALUES (?, ?, ?, ?)').run(businessId, 'A1', 'Oct-26', 500);
  monthPlan.refresh(db, businessId, { nowMs: NOW });
  const r = db.prepare("SELECT target_txns, per_day_txns FROM csp_month_plan WHERE csp_code = 'A1'").get();
  const line = monthPlan.lineFor(db, meId('A1'), { nowMs: NOW });
  assert.equal(line, `Is mahine ka aapka transaction target ${Math.round(r.target_txns)} hai, ab tak 500 hue. Roz lagbhag ${r.per_day_txns} transaction karein.`);
  assert.match(line, monthPlan.LINE_OPEN);
  // met: thanked, not asked for more
  db.prepare("UPDATE src_month_actual SET txn_count = 200000 WHERE code = 'A1'").run();
  monthPlan.refresh(db, businessId, { nowMs: NOW });
  const met = monthPlan.lineFor(db, meId('A1'), { nowMs: NOW });
  assert.equal(met, `Is mahine ka aapka transaction target ${Math.round(r.target_txns)} tha, aapne 200000 kar liye hain. Shukriya!`);
  assert.match(met, monthPlan.LINE_DONE);
  // a CSP with no share to carry gets no line; neither does a month with no plan; the operator can switch it off
  assert.equal(monthPlan.lineFor(db, meId('D1'), { nowMs: NOW }), null);
  assert.equal(monthPlan.lineFor(db, meId('A1'), { nowMs: Date.parse('2026-11-10T06:00:00Z') }), null);
  businessSettings.set(db, businessId, { month_plan_in_digest: false }, 'op');
  assert.equal(monthPlan.lineFor(db, meId('A1'), { nowMs: NOW }), null);
  businessSettings.set(db, businessId, { month_plan_in_digest: true }, 'op');
  assert.ok(monthPlan.lineFor(db, meId('A1'), { nowMs: NOW }));
});
