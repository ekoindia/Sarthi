'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity, seedGoal } = require('../../../entities/jobs/__tests__/helpers');
const { diagnose, buildFacts, SCENARIOS, LOWERING } = require('../scenarios');
const { buildCspHistorySummary } = require('../analyzer');
const { evaluateProduct } = require('../llmClient');
const { parseProductEvaluation } = require('../recommend');

const zero = { e14: 0, p14: 0, e7: 0, prev7: 0, best_day: 0 };
// a CSP with nothing wrong: transacting, messages reaching it, its terminal active, a goal on track
const facts = (over = {}) => ({
  has_data: true, code: 'X1', as_of: '2026-10-25', data_days: 30, last_txn: '2026-10-25', quiet_working_days: 0, quiet_calendar_days: 0,
  txn_w1: 100, txn_w2: 100, txn_avg28: 14,
  schemes: { apy: { ...zero, e14: 2, p14: 2, e7: 1, prev7: 1, best_day: 1 }, pmjjby: { ...zero, e14: 2, p14: 2, e7: 1, prev7: 1, best_day: 1 }, pmsby: { ...zero, e14: 2, p14: 2, e7: 1, prev7: 1, best_day: 1 }, pmjdy: { ...zero } },
  peers: { n: 5, median: { apy: 2, pmjjby: 2, pmsby: 2, pmjdy: 0 } }, reach: { sent14: 10, failed14: 0, sent7: 4, wa: true, email: true, phone: true },
  terminal: 'Active', last_login: null, payment_issue: null, rm: { promised: 0, unreachable: 0, done: 0 }, campaign_focus: null, ...over,
});
const product = (over = {}) => ({ scheme: 'pmsby', name: 'PMSBY', pace_status: 'on_track', progress_pct: 50, target: 10, progress: 5, days_left: 12, period_days: 30, sent_total: 5, priority: null, ...over });
const withScheme = (f, k, v) => ({ ...f, schemes: { ...f.schemes, [k]: { ...f.schemes[k], ...v } } });

const CASES = [
  ['terminal_down', facts({ terminal: 'Inactive', txn_w1: 0, txn_w2: 0 }), product({ pace_status: 'at_risk' }), 'lower'],
  ['holiday_quiet', facts({ txn_w1: 0, quiet_working_days: 0, quiet_calendar_days: 2 }), product(), 'none'],
  ['quiet_not_working', facts({ txn_w1: 0, quiet_working_days: 6, last_txn: '2026-10-17' }), product({ pace_status: 'at_risk' }), 'raise'],
  ['unreachable_by_message', facts({ reach: { sent14: 2, failed14: 8, sent7: 1, wa: true, email: false, phone: true } }), product({ pace_status: 'at_risk' }), 'lower'],
  ['campaign_behind', facts({ campaign_focus: { product: 'pmsby', text: 'Campaign day 2 of 4: PMSBY is furthest short (4 still to do)' } }), product(), 'raise'],
  ['selling_stopped', withScheme(facts(), 'pmsby', { p14: 5, e14: 0 }), product({ pace_status: 'at_risk' }), 'raise'],
  ['payment_trouble', facts({ payment_issue: { issue: 'UNATTEMPTED', month: 'Sep-26' } }), product({ pace_status: 'on_track' }), 'none'],
  ['rm_unreachable', facts({ rm: { promised: 0, unreachable: 3, done: 0 } }), product(), 'none'],
  ['close_to_target', facts(), product({ pace_status: 'at_risk', target: 10, progress: 9, progress_pct: 90, days_left: 5 }), 'raise'],
  ['peer_gap', withScheme(facts({ peers: { n: 6, median: { apy: 2, pmjjby: 2, pmsby: 6, pmjdy: 0 } } }), 'pmsby', { e14: 1, p14: 2 }), product({ pace_status: 'at_risk' }), 'raise'],
  ['active_no_schemes', facts({ schemes: { apy: zero, pmjjby: zero, pmsby: zero, pmjdy: zero } }), product({ pace_status: 'at_risk' }), 'raise'],
  ['target_out_of_reach', withScheme(facts(), 'pmsby', { best_day: 1 }), product({ pace_status: 'at_risk', target: 50, progress: 2, progress_pct: 4, days_left: 5 }), 'lower'],
  ['message_fatigue', withScheme(withScheme(withScheme(facts({ reach: { sent14: 20, failed14: 0, sent7: 12, wa: true, email: true, phone: true } }), 'apy', { e7: 0, prev7: 1 }), 'pmjjby', { e7: 0, prev7: 1 }), 'pmsby', { e7: 0, prev7: 1 }), product({ pace_status: 'at_risk' }), 'lower'],
  ['rm_promised', facts({ rm: { promised: 1, unreachable: 0, done: 1 } }), product(), 'lower'],
  ['strong_ahead', facts(), product({ target: 20, progress: 12, progress_pct: 60, days_left: 24, period_days: 30 }), 'lower'],
  ['dip_recovering', facts({ txn_w1: 40, txn_avg28: 14 }), product(), 'none'],
  ['new_partner', facts({ data_days: 4 }), product(), 'none'],
  ['behind_pace', facts(), product({ pace_status: 'at_risk', progress_pct: 20, progress: 2 }), 'raise'],
  ['on_track', facts(), product(), 'none'],
];

for (const [key, f, p, effect] of CASES) {
  test(`scenario ${key}: found from its own facts, with evidence, and asks for ${effect === 'none' ? 'nothing to be sent' : effect === 'raise' ? 'a push' : 'stepping back'}`, () => {
    const d = diagnose(f, p);
    assert.equal(d.scenario, key, `expected ${key}, got ${d.scenario} (${d.assessment})`);
    assert.ok(d.assessment.length > 10 && d.assessment.length <= 240, 'assessment fits the planner\'s limit');
    assert.ok(d.evidence.length >= 1, 'it says what it was judged on');
    if (effect === 'none') assert.ok(!d.recommendation || d.recommendation.scenario !== key, 'a situation for a person asks for no message of its own');
    else {
      assert.ok(d.recommendation, 'asks for a change');
      assert.equal(d.recommendation.scenario, key);
      // the planner reads the direction from the words in the whole instruction it stores
      const stored = `${d.recommendation.instruction} (insights agent, ${p.name}: ${d.recommendation.rationale})`;
      assert.equal(LOWERING.test(stored), effect === 'lower', `"${stored}" must read as ${effect}`);
      assert.ok(d.recommendation.instruction.length <= 240 && d.recommendation.rationale.length <= 240);
    }
    // whatever it says survives the same validation every evaluation goes through
    const parsed = parseProductEvaluation(JSON.stringify({ assessment: d.assessment, severity: d.severity, recommendation: d.recommendation && { directive_type: d.recommendation.directive_type, instruction: d.recommendation.instruction, rationale: d.recommendation.rationale }, scenario: d.scenario, evidence: d.evidence, also: d.also }));
    assert.ok(parsed, 'valid');
    assert.equal(parsed.scenario, key);
  });
}

test('every scenario is exercised above, so a new one cannot be added without a case', () => {
  assert.deepEqual([...new Set(CASES.map((c) => c[0]))].sort(), SCENARIOS.map((s) => s.key).sort());
});

test('a situation that needs a person does not hide a push that can be made, and one that makes another meaningless removes it', () => {
  // payment trouble is the most urgent thing said, and the push for a goal behind pace still goes out
  const d = diagnose(facts({ payment_issue: { issue: 'UNATTEMPTED', month: 'Sep-26' } }), product({ pace_status: 'at_risk', progress_pct: 20 }));
  assert.equal(d.scenario, 'payment_trouble');
  assert.equal(d.recommendation.scenario, 'behind_pace');
  // a dead terminal means the CSP is not "quiet" and not "behind its branch": only the terminal is named
  const t = diagnose(facts({ terminal: 'Inactive', txn_w1: 0, txn_w2: 0, quiet_working_days: 9 }), product({ pace_status: 'at_risk' }));
  assert.equal(t.scenario, 'terminal_down');
  assert.ok(!t.also.includes('quiet_not_working'));
});

test('an operator\'s own priority instruction stands; the review\'s own earlier one does not block today\'s', async () => {
  const input = (existing) => ({ product: product({ pace_status: 'at_risk', progress_pct: 20 }), facts: facts(), existingFeedback: existing, knowledgeHistory: [] });
  const mine = JSON.parse((await evaluateProduct(input([{ directive_type: 'priority_change', created_by: 'system:insights-agent' }]))).text);
  assert.equal(mine.recommendation.directive_type, 'priority_change', 'its own yesterday does not count');
  const theirs = JSON.parse((await evaluateProduct(input([{ directive_type: 'priority_change', created_by: 'user_1' }]))).text);
  assert.equal(theirs.recommendation, null, 'an operator\'s instruction stands');
  assert.equal(theirs.scenario, 'behind_pace', 'the diagnosis is still recorded');
});

test('without the facts for a CSP the product is judged the plain way, as before', async () => {
  const out = JSON.parse((await evaluateProduct({ product: { pace_status: 'at_risk', progress_pct: 10, sent_total: 4, sent_by_channel: { whatsapp: 4 }, priority: null }, existingFeedback: [] })).text);
  assert.match(out.assessment, /At risk at 10% of target after 4 nudge/);
  assert.equal(out.scenario, undefined);
});

// ---- the facts, from the daily numbers -------------------------------------------------------------------------------------------------------------------------
test('the facts: working days of quiet leave out Sundays, holidays and festivals; peers are the branch; reach counts what failed', () => {
  const db = openDb(':memory:');
  const biz = seedBusiness(db);
  const ids = {};
  for (const c of ['C1', 'C2', 'C3', 'C4']) ids[c] = seedMicroEntrepreneur(db, biz, { external_ref: c, full_name: c, phone_e164: '+919800000001' });
  const branch = db.prepare("INSERT INTO csp_branch (external_ref, csp_name, branch_code, branch_name, district, state, rbo, lho, lho_source) VALUES (?, 'n', 'BR1', 'B', 'D', 'S', 'R', 'Delhi', 't')");
  for (const c of Object.keys(ids)) branch.run(c);
  const daily = db.prepare('INSERT INTO src_daily (business_id, code, date, pmjjby, pmsby, pmjdy, apy, passbook, txn_count, txn_gtv, matm) VALUES (?, ?, ?, 0, ?, 0, 0, 0, ?, 0, 0)');
  // C1 last transacted on Wed 14 Oct; the data runs to Sun 25 Oct. 18 and 25 are Sundays, 20 Oct is Dussehra (a listed festival).
  daily.run(biz, 'C1', '2026-10-14', 1, 5);
  for (const c of ['C2', 'C3', 'C4']) for (let d = 12; d <= 25; d++) daily.run(biz, c, `2026-10-${d}`, 2, 10); // peers each sold 2 PMSBY a day for 14 days
  const nud = db.prepare(`INSERT INTO nudge (id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta, scheduled_for, priority, language, status, created_at, created_by, updated_at, updated_by)
                          VALUES (?, ?, 'p', 'g', ?, 'whatsapp', 'w', 'y', 'c', ?, 'normal', 'hi', ?, 1, 'x', 1, 'x')`);
  db.exec('PRAGMA foreign_keys = OFF');
  nud.run('n1', biz, ids.C1, '2026-10-22', 'send_failed'); nud.run('n2', biz, ids.C1, '2026-10-23', 'send_failed'); nud.run('n3', biz, ids.C1, '2026-10-24', 'included_in_export');
  const f = buildFacts(db, biz, ids.C1, { nowMs: Date.parse('2026-10-26T06:00:00Z') });
  assert.equal(f.has_data, true);
  assert.equal(f.last_txn, '2026-10-14');
  assert.equal(f.quiet_working_days, 8, '15-17, 19, 21-24 are ordinary working days');
  assert.equal(f.quiet_calendar_days, 3, 'Sundays 18 and 25, and the festival on the 20th');
  assert.equal(f.peers.n, 3);
  assert.equal(f.peers.median.pmsby, 28, 'the branch sold 2 a day for 14 days');
  assert.deepEqual([f.reach.sent14, f.reach.failed14], [1, 2]);
  assert.equal(f.reach.phone, true);
  const peer = buildFacts(db, biz, ids.C2, { nowMs: Date.parse('2026-10-26T06:00:00Z') });
  assert.equal(peer.quiet_working_days, 0);
});

test('the review reads each goal\'s target, progress and days left, and the CSP\'s facts, into the summary', () => {
  const db = openDb(':memory:');
  const biz = seedBusiness(db);
  const me = seedMicroEntrepreneur(db, biz, { external_ref: 'C1', full_name: 'C1' });
  const pa = seedProductActivity(db, biz, { name: 'PMSBY', external_ref: 'pmsby' });
  const g = seedGoal(db, biz, me, pa);
  db.prepare("UPDATE goal SET target_value = 20, progress_value = 8, current_period_start = '2026-10-01', current_period_end = '2026-10-31' WHERE id = ?").run(g);
  db.prepare("INSERT INTO src_daily (business_id, code, date, pmjjby, pmsby, pmjdy, apy, passbook, txn_count, txn_gtv, matm) VALUES (?, 'C1', '2026-10-24', 0, 1, 0, 0, 0, 5, 0, 0)").run(biz);
  const s = buildCspHistorySummary(db, biz, me, { nowMs: Date.parse('2026-10-25T06:00:00Z') });
  assert.ok(s.facts && s.facts.has_data);
  const p = s.products[0];
  assert.deepEqual([p.scheme, p.target, p.progress, p.days_left, p.period_days], ['pmsby', 20, 8, 7, 31]);
});

test('a situation about the CSP as a whole is said once, on its anchor product, not again for every goal it has', () => {
  const f = facts({ terminal: 'Inactive', anchor_goal_id: 'g-apy' });
  const apy = diagnose(f, product({ goal_id: 'g-apy', scheme: 'apy', name: 'APY', pace_status: 'at_risk', progress_pct: 20 }));
  const sby = diagnose(f, product({ goal_id: 'g-sby', pace_status: 'at_risk', progress_pct: 20 }));
  assert.equal(apy.scenario, 'terminal_down');
  assert.notEqual(sby.scenario, 'terminal_down', 'the second goal does not repeat it');
  assert.equal(sby.scenario, 'behind_pace', 'it gets what is about that goal alone');
});

test('an achieved goal is not told to step back: the planner already leaves it alone', () => {
  const d = diagnose(facts(), product({ pace_status: 'achieved', progress: 10, progress_pct: 100 }));
  assert.equal(d.scenario, 'on_track');
  assert.equal(d.recommendation, null);
});
