'use strict';

// How SBI's directives (org/sbi.js) change the RM's daily plan: the 7-day inactivity rule, the nominee campaign and the scorecard weight of each scheme.
// Without the feed none of it applies.

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity, seedGoal } = require('../../../entities/jobs/__tests__/helpers');
const { orgMap } = require('../../../sourceSync/orgMap');
const sbi = require('../../../org/sbi');
const planner = require('../planner');

const BIZ_DATE = '2026-10-08'; // Thursday, inside the nominee campaign
const NOW = Date.parse('2026-10-08T06:15:00Z');

function score(db, businessId, { metric, month, ref, rm, revenue, comparator, baseline, status, provisional = 0 }) {
  db.prepare(
    `INSERT INTO growth_score (business_id, metric, month, level, node_key, node_name, parent_key, rm_name, revenue, baseline, comparator, growth_pct, delta, status,
       provisional, rank_in_parent, sibling_count, child_count, computed_at) VALUES (?, ?, ?, 'csp', ?, ?, 'd', ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 0, 1)`
  ).run(businessId, metric, month, ref, ref, rm, revenue, baseline, comparator, comparator > 0 ? ((revenue - comparator) / comparator) * 100 : null, revenue - comparator, status, provisional);
}

// A1 (Vandana) is behind and is called anyway; B1 (Shiwani) is on pace but has not been active for 10 days; C1 (Vandana) is dormant this month.
// `activity` maps a CSP to the date of its last transaction in SBI's daily report; `through` is the latest day of that data (none: no daily data at all)
function setup({ activity = { A1: '2026-10-07', B1: '2026-09-28' }, through = '2026-10-07', extraInactive = 0 } = {}) {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const products = { pmjjby: seedProductActivity(db, businessId, { external_ref: 'pmjjby', name: 'PMJJBY', kind: 'product' }), apy: seedProductActivity(db, businessId, { external_ref: 'apy', name: 'APY', kind: 'product' }) };
  const goalsOf = {};
  for (const [ref, name, rm] of [['A1', 'Asha Devi', 'Vandana'], ['B1', 'Bala Ram', 'Shiwani'], ['C1', 'Chand Kumar', 'Vandana']]) {
    const id = seedMicroEntrepreneur(db, businessId, { external_ref: ref, full_name: name, phone_e164: `+91900000${ref.slice(-4).padStart(4, '0')}` });
    db.prepare('UPDATE micro_entrepreneur SET rm_name = ? WHERE id = ?').run(rm, id);
    db.prepare("INSERT INTO sheet_csp (business_id, code, circle, rbo, branch_code, branch_name, rm_name, synced_at) VALUES (?, ?, 'Chandigarh', '3', '9001', 'SHIMLA MAIN', ?, 1)").run(businessId, ref, rm);
    goalsOf[ref] = {};
    for (const slug of Object.keys(products)) goalsOf[ref][slug] = seedGoal(db, businessId, id, products[slug]);
    if (through) {
      const day = db.prepare('INSERT OR REPLACE INTO src_daily (business_id, code, date, txn_count) VALUES (?, ?, ?, ?)');
      day.run(businessId, ref, '2026-06-25', 0); // where SBI's daily data starts
      day.run(businessId, ref, through, 0); // its latest day
      if (activity[ref]) day.run(businessId, ref, activity[ref], 1);
    }
  }
  // A1: APY 1 of 5 (4 left), PMJJBY 1 of 10 (9 left)
  db.prepare('UPDATE goal SET target_value = 5, progress_value = 1 WHERE id = ?').run(goalsOf.A1.apy);
  db.prepare('UPDATE goal SET target_value = 10, progress_value = 1 WHERE id = ?').run(goalsOf.A1.pmjjby);
  score(db, businessId, { metric: 'commission', month: 'Aug-26', ref: 'A1', rm: 'Vandana', revenue: 60000, baseline: 100000, comparator: 100000, status: 'degrow' });
  score(db, businessId, { metric: 'commission', month: 'Aug-26', ref: 'B1', rm: 'Shiwani', revenue: 100000, baseline: 100000, comparator: 100000, status: 'stable' });
  score(db, businessId, { metric: 'commission', month: 'Aug-26', ref: 'C1', rm: 'Vandana', revenue: 40000, baseline: 80000, comparator: 80000, status: 'degrow' });
  score(db, businessId, { metric: 'activity', month: 'Aug-26', ref: 'A1', rm: 'Vandana', revenue: 2000, baseline: 2000, comparator: 2000, status: 'stable' });
  score(db, businessId, { metric: 'activity', month: 'Aug-26', ref: 'B1', rm: 'Shiwani', revenue: 4000, baseline: 4000, comparator: 4000, status: 'stable' });
  score(db, businessId, { metric: 'activity', month: 'Aug-26', ref: 'C1', rm: 'Vandana', revenue: 1000, baseline: 1000, comparator: 1000, status: 'stable' });
  score(db, businessId, { metric: 'activity', month: 'Oct-26', ref: 'A1', rm: 'Vandana', revenue: 100, baseline: 2000, comparator: 600, status: 'degrow', provisional: 1 });
  score(db, businessId, { metric: 'activity', month: 'Oct-26', ref: 'B1', rm: 'Shiwani', revenue: 1000, baseline: 4000, comparator: 1000, status: 'stable', provisional: 1 });
  score(db, businessId, { metric: 'activity', month: 'Oct-26', ref: 'C1', rm: 'Vandana', revenue: 0, baseline: 1000, comparator: 300, status: 'degrow', provisional: 1 });
  // more CSPs of Shiwani that are on pace but have not transacted for a while (X1: 21 days, X2: 22 days ...)
  for (let i = 1; i <= extraInactive; i += 1) {
    const ref = `X${i}`;
    const id = seedMicroEntrepreneur(db, businessId, { external_ref: ref, full_name: `Extra ${i}`, phone_e164: `+9190000${String(i).padStart(5, '0')}` });
    db.prepare("UPDATE micro_entrepreneur SET rm_name = 'Shiwani' WHERE id = ?").run(id);
    db.prepare("INSERT INTO sheet_csp (business_id, code, circle, rbo, branch_code, branch_name, rm_name, synced_at) VALUES (?, ?, 'Chandigarh', '3', '9001', 'SHIMLA MAIN', 'Shiwani', 1)").run(businessId, ref);
    const day = db.prepare('INSERT OR REPLACE INTO src_daily (business_id, code, date, txn_count) VALUES (?, ?, ?, ?)');
    day.run(businessId, ref, '2026-06-25', 0);
    day.run(businessId, ref, through, 0);
    day.run(businessId, ref, `2026-09-${String(17 - i).padStart(2, '0')}`, 1); // X1 on 16 Sep (22 days before 8 Oct), X2 on 15 Sep (23 days) ...
  }
  orgMap(db, businessId, { nowMs: NOW });
  return { db, businessId };
}

const build = (db, businessId, opts = {}) => planner.buildRmPlans(db, { businessId, planDate: BIZ_DATE, nowMs: NOW, productLedger: () => [], ...opts });
const planOf = (built, ref) => built.plans.find((p) => p.externalRef === ref);
const decisionOf = (built, ref) => built.decisions.find((d) => d.externalRef === ref);

test('without the SBI feed the plan is what it was: an on-pace CSP is left alone however long it has been inactive, and gaps keep their plain order', () => {
  const { db, businessId } = setup();
  const built = build(db, businessId);
  assert.equal(planOf(built, 'B1'), undefined);
  assert.equal(decisionOf(built, 'B1').kind, 'on_pace');
  const a = planOf(built, 'A1');
  assert.match(a.talkPoints.join(' | '), /Still to do this month: PMJJBY 9, APY 4/);
  assert.ok(!a.talkPoints.join(' ').includes('SBI'));
  assert.ok(!a.reasons.join(' ').includes('SBI'));
});

test('with the feed, a CSP inactive for more than 7 days is called first and urgent, even when it is on pace, and the reason says why', () => {
  const { db, businessId } = setup();
  sbi.feed(db, businessId, { nowMs: NOW });
  const built = build(db, businessId);
  const b = planOf(built, 'B1');
  assert.ok(b, 'called although its earnings are on pace');
  assert.equal(b.priority, 'urgent');
  assert.match(b.reasons[0], /^SBI rule: no transaction for 10 days \(over 7 days is followed up first; SBI wants inactive CSPs under 5%\)/);
  assert.match(b.talkPoints.join(' | '), /No transaction for 10 days\. SBI's rule: a CSP inactive for more than 7 days is followed up first/);
  assert.equal(decisionOf(built, 'B1').decision, 'called');
  assert.match(decisionOf(built, 'B1').reason, /Rank 1, urgent: SBI rule/);
  // A1 was active yesterday: no SBI inactivity line
  assert.ok(!planOf(built, 'A1').reasons.join(' ').includes('SBI rule'));
});

test('an inactive CSP the RM has just spoken to is still left alone: SBI\'s rule does not override what the RM recorded', () => {
  const { db, businessId } = setup();
  sbi.feed(db, businessId, { nowMs: NOW });
  db.prepare(
    `INSERT INTO rm_daily_plan (id, business_id, plan_date, rm_name, external_ref, csp_name, rank, priority, daily_target_txns, daily_target_inr, recoverable_inr, reasons, talk_points, opening_line, status, note, outcome_at, generated_at)
     VALUES ('h1', ?, '2026-10-07', 'Shiwani', 'B1', 'x', 1, 'normal', 0, 0, 0, '[]', '[]', '', 'done', 'spoke', 1, 1)`
  ).run(businessId);
  const built = build(db, businessId);
  assert.equal(planOf(built, 'B1'), undefined);
  assert.equal(decisionOf(built, 'B1').kind, 'recent_done');
});

test('the nominee campaign is in every talking list while it runs, with the days left, and is gone after 31 Oct', () => {
  const { db, businessId } = setup();
  sbi.feed(db, businessId, { nowMs: NOW });
  const during = planOf(build(db, businessId), 'A1').talkPoints.join(' | ');
  assert.match(during, /SBI campaign until 31 Oct 2026: ₹20 for every nominee updated in a BSBD account \(23 days left\)/);
  const later = planner.buildRmPlans(db, { businessId, planDate: '2026-11-03', nowMs: Date.parse('2026-11-03T06:15:00Z'), productLedger: () => [] });
  const after = planOf(later, 'A1');
  assert.ok(after, 'still planned in November');
  assert.ok(!after.talkPoints.join(' ').includes('nominee'), 'the campaign is over');
});

test('with the feed, the scheme that carries the most scorecard marks comes first in the gaps, with its marks', () => {
  const { db, businessId } = setup();
  sbi.feed(db, businessId, { nowMs: NOW });
  const line = planOf(build(db, businessId), 'A1').talkPoints.find((p) => p.startsWith('Still to do this month'));
  assert.equal(line, 'Still to do this month: APY 4 (11 SBI scorecard marks), PMJJBY 9 (9 SBI scorecard marks).');
});

test('a CSP with no transaction in SBI\'s data at all counts from where that data starts, and is called as over 90 days inactive', () => {
  const { db, businessId } = setup({ activity: { A1: '2026-10-07' } }); // B1 never transacted in the data
  sbi.feed(db, businessId, { nowMs: NOW });
  const b = planOf(build(db, businessId), 'B1');
  assert.ok(b);
  assert.equal(b.priority, 'urgent');
  assert.match(b.reasons[0], /^SBI rule: no transaction since 2026-06-25, where SBI's daily data starts \(105\+ days\)/);
  assert.match(b.talkPoints.join(' | '), /No transaction since 2026-06-25, where SBI's daily data starts \(105\+ days\)\./);
});

test('without SBI\'s daily data, or when it is stale, the rule judges nobody: a late sync cannot send every CSP to the top of the list', () => {
  for (const through of [null, '2026-09-20']) {
    const { db, businessId } = setup({ through, activity: {} });
    sbi.feed(db, businessId, { nowMs: NOW });
    const built = build(db, businessId);
    assert.equal(planOf(built, 'B1'), undefined, `through=${through}`);
    assert.equal(decisionOf(built, 'B1').kind, 'on_pace');
  }
});

test("SBI's rule takes at most 40% of an RM's day: the CSPs inactive the shortest time are called, the rest are told where they stand", () => {
  const { db, businessId } = setup({ extraInactive: 4 }); // B1 (10 days) and X1..X4 (22 to 25 days) are all Shiwani's
  sbi.feed(db, businessId, { nowMs: NOW });
  const built = build(db, businessId, { callsPerRm: 5 }); // 40% of 5 is 2 SBI follow-ups
  const called = built.plans.filter((p) => p.rm === 'Shiwani' && p.reasons[0].startsWith('SBI rule')).map((p) => p.externalRef);
  assert.deepEqual(called.sort(), ['B1', 'X1']);
  for (const ref of ['X2', 'X3', 'X4']) {
    assert.equal(planOf(built, ref), undefined);
    assert.equal(decisionOf(built, ref).kind, 'over_capacity');
    assert.match(decisionOf(built, ref).reason, /outside today's 2 SBI follow-ups for Shiwani: first in line when capacity frees up/);
  }
  // with room for them all, every one is called
  const roomy = build(db, businessId, { callsPerRm: 50 });
  assert.equal(roomy.plans.filter((p) => p.rm === 'Shiwani' && p.reasons[0].startsWith('SBI rule')).length, 5);
});
