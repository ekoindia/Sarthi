'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity, seedGoal } = require('../../entities/jobs/__tests__/helpers');
const { orgMap } = require('../../sourceSync/orgMap');
const sbi = require('../sbi');
const { refreshContext } = require('../contextRefresh');
const { activeFor, heldReason } = require('../instructions');
const pa = require('../productAgents');
const { cspAgentView } = require('../cspAgent');
const { furthestBehindWeighted } = require('../../agent/focusPlanner');
const { agentContext, sbiPolicy } = require('../../jobs/opsWatchdog/checks');
const { route } = require('../index');

const NOW = Date.parse('2026-10-26T06:00:00Z'); // inside the nominee campaign (2 to 31 Oct)

// `activity` maps a CSP to the date of its last transaction in SBI's daily report; `through` is the latest day of that data (none: no daily data at all)
function world({ activity = {}, through = '2026-10-25' } = {}) {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const me = (ref, name, rm = 'Amuda') => {
    const id = seedMicroEntrepreneur(db, businessId, { external_ref: ref, full_name: name, phone_e164: `+91900000${ref.slice(-4).padStart(4, '0')}` });
    db.prepare('UPDATE micro_entrepreneur SET rm_name = ? WHERE id = ?').run(rm, id);
    db.prepare("INSERT INTO sheet_csp (business_id, code, circle, rbo, branch_code, branch_name, rm_name, synced_at) VALUES (?, ?, 'Chandigarh', '3', '9001', 'SHIMLA MAIN', ?, 1)").run(businessId, ref, rm);
    return id;
  };
  const ids = { T1: me('T1', 'Asha Devi'), T2: me('T2', 'Ravi Kumar') };
  const goals = {};
  const products = { pmjjby: seedProductActivity(db, businessId, { external_ref: 'pmjjby', name: 'PMJJBY', kind: 'product' }), pmsby: seedProductActivity(db, businessId, { external_ref: 'pmsby', name: 'PMSBY', kind: 'product' }) };
  for (const [ref, meId] of Object.entries(ids)) {
    goals[ref] = {};
    for (const slug of Object.keys(products)) goals[ref][slug] = seedGoal(db, businessId, meId, products[slug]);
    if (through) {
      const day = db.prepare('INSERT OR REPLACE INTO src_daily (business_id, code, date, txn_count) VALUES (?, ?, ?, ?)');
      day.run(businessId, ref, '2026-06-25', 0); // where SBI's daily data starts
      if (through !== '2026-06-25') day.run(businessId, ref, through, 0); // its latest day
      if (activity[ref]) day.run(businessId, ref, activity[ref], 1);
    }
  }
  orgMap(db, businessId, { nowMs: NOW });
  return { db, businessId, ids, goals };
}

const TOPICS = ['inactive', 'nominee', 'scorecard', 'scheme:pmjjby', 'scheme:pmsby', 'scheme:apy', 'scheme:pmjdy', 'visits', 'operations'];

test('the SBI directives are fed once at the top agent and passed down every agent below it, and feeding again changes nothing', () => {
  const { db, businessId } = world();
  assert.equal(sbi.rules(db, businessId, NOW).fed, false, 'nothing applies before the feed');
  const r = sbi.feed(db, businessId, { nowMs: NOW });
  assert.equal(r.items, TOPICS.length);
  const items = db.prepare("SELECT id, scope_node_id, csp_code, kind, source_agent, created_by, valid_until FROM context_item WHERE kind = 'sbi_directive'").all();
  assert.deepEqual(items.map((i) => i.id).sort(), TOPICS.map((t) => `sbi:${businessId}:${t}`).sort());
  const top = db.prepare("SELECT id FROM org_node WHERE business_id = ? AND level = 'co'").get(businessId).id;
  assert.ok(items.every((i) => i.scope_node_id === top && i.csp_code === null && i.source_agent === 'sbi' && i.created_by === 'sbi'), 'saved at the top agent, by SBI');
  const nominee = items.find((i) => i.id.endsWith(':nominee'));
  assert.equal(nominee.valid_until, Date.parse('2026-10-31T18:29:59.999Z'), 'the campaign ends at the end of 31 Oct, India time');
  // every agent in the hierarchy received each topic from the agent above it
  const nodes = db.prepare("SELECT COUNT(*) n FROM org_node WHERE business_id = ? AND status <> 'retired'").get(businessId).n;
  const inputs = db.prepare("SELECT COUNT(*) n FROM agent_input i JOIN context_item c ON c.id = i.context_item_id WHERE c.kind = 'sbi_directive'").get().n;
  assert.equal(inputs, nodes * TOPICS.length);
  // a second feed inside six hours is a no-op; a forced one replaces in place
  assert.equal(sbi.feed(db, businessId, { nowMs: NOW + 3600e3 }).skipped, 'fed recently');
  sbi.feed(db, businessId, { nowMs: NOW + 3600e3, force: true });
  assert.equal(db.prepare("SELECT COUNT(*) n FROM context_item WHERE kind = 'sbi_directive'").get().n, TOPICS.length);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM agent_input i JOIN context_item c ON c.id = i.context_item_id WHERE c.kind = 'sbi_directive'").get().n, inputs);
  assert.equal(sbi.rules(db, businessId, NOW).fed, true);
});

test('SBI topics are information for the agents: they cannot hold, redirect or focus a message', () => {
  const { db, businessId } = world();
  sbi.feed(db, businessId, { nowMs: NOW });
  assert.deepEqual(activeFor(db, businessId, 'T1', NOW), []);
  assert.equal(heldReason(db, businessId, 'T1', NOW), null);
});

test('the CSP\'s agent shows each SBI topic once, with the path it travelled down, and its context holds them', () => {
  const { db, businessId } = world();
  refreshContext(db, businessId, { nowMs: NOW });
  const v = cspAgentView(db, { businessId, cspCode: 'T1', nowMs: NOW });
  const sbiRows = v.chain.filter((c) => c.level === 'sbi');
  assert.equal(sbiRows.length, TOPICS.length, 'one line per topic, not one per agent');
  const inactive = sbiRows.find((c) => /SBI \(inactive\)/.test(c.agent));
  assert.match(inactive.agent, /SBI CO > LHO: .+ > RBO: .+ > Branch: /);
  assert.match(inactive.agent, /; and SBI CO > RM: Amuda$/, 'the RM chain is a second path, straight from the top');
  assert.match(inactive.text, /inactive for more than 7 days is followed up first/);
  assert.ok(v.context.filter((c) => c.source === 'sbi').length >= TOPICS.length);
});

test('a scheme topic reaches the product agent of that scheme only', () => {
  const { db, businessId, ids, goals } = world();
  pa.refresh(db, {
    businessId, cspCode: 'T1', focusGoalId: goals.T1.pmjjby, now: NOW,
    considered: [
      { goal_id: goals.T1.pmjjby, product_name: 'PMJJBY', pace_status: 'behind', progress_value: 1, target_value: 8, gap: 7 },
      { goal_id: goals.T1.pmsby, product_name: 'PMSBY', pace_status: 'behind', progress_value: 1, target_value: 8, gap: 7 },
    ],
  });
  assert.ok(ids.T1);
  refreshContext(db, businessId, { nowMs: NOW });
  const list = pa.listFor(db, businessId, 'T1', NOW);
  const topicOf = (p) => p.received.filter((r) => r.kind === 'sbi').map((r) => r.text);
  assert.equal(topicOf(list.find((p) => p.product === 'PMJJBY')).length, 1);
  assert.match(topicOf(list.find((p) => p.product === 'PMJJBY'))[0], /^PMJJBY is worth 9 marks/);
  assert.equal(topicOf(list.find((p) => p.product === 'PMSBY')).length, 1);
  assert.match(topicOf(list.find((p) => p.product === 'PMSBY'))[0], /^PMSBY is worth 9 marks/);
});

test('the rules the plan reads: the nominee campaign is live inside its dates only, and the marks and weights are the scorecard\'s', () => {
  const { db, businessId } = world();
  sbi.feed(db, businessId, { nowMs: NOW });
  const r = sbi.rules(db, businessId, NOW);
  assert.deepEqual(r.marks, { pmjjby: 9, pmsby: 9, apy: 11, pmjdy: 5 });
  assert.equal(r.nominee.active, true);
  assert.equal(r.nominee.days_left, 5);
  assert.equal(r.nominee.incentive_inr, 20);
  assert.equal(sbi.rules(db, businessId, Date.parse('2026-11-02T06:00:00Z')).nominee.active, false, 'over after 31 Oct');
  assert.equal(sbi.rules(db, businessId, Date.parse('2026-10-01T06:00:00Z')).nominee.active, false, 'not started before 2 Oct');
  // the scheme with the most marks left to win counts in full; the one already green for the BC counts for half
  assert.equal(r.weights.apy, 1);
  assert.equal(r.weights.pmjdy, 0.5);
  assert.ok(r.weights.pmjjby < 1 && r.weights.pmjjby > r.weights.pmsby);
});

test('the scorecard adds up to 100 marks, and says plainly what TARA can and cannot measure', () => {
  const { db, businessId } = world();
  const card = sbi.scorecard(db, businessId, NOW);
  assert.equal(card.params.filter((p) => p.group === 'business').reduce((s, p) => s + p.marks, 0), 50);
  assert.equal(card.params.filter((p) => p.group === 'operational').reduce((s, p) => s + p.marks, 0), 50);
  assert.equal(card.marks_tara_can_measure + card.marks_tara_cannot_measure, 100);
  assert.equal(card.negative.reduce((s, n) => s + n.max, 0), -5);
  assert.equal(card.annexure_pending, true);
  assert.ok(card.params.find((p) => p.key === 'visits').tara === 'no');
  assert.ok(card.params.find((p) => p.key === 'activation').tara === 'yes');
  const ctx = { db, actor: { userId: 'u', role: 'business_admin', businessId } };
  const res = route(ctx, 'GET', '/sbi', {});
  assert.equal(res.status, 200);
  assert.equal(res.body.total, 100);
});

test('focus weighting: pace still comes first; among schemes at the same pace the scorecard weight counts; other goals compare by their plain gap', () => {
  const w = sbi.weightFactors();
  const goal = (id, pace, progress, target = 10) => ({ id, pace_status: pace, target_value: target, progress_value: progress, current_period_start: '2026-10-01' });
  const wp = (g, slug) => ({ goal: g, product: slug ? { external_ref: slug } : null });
  // PMJDY is 60% short, PMJJBY 40% short: the plain pick is PMJDY, the weighted pick PMJJBY (0.6 x 0.5 < 0.4 x 0.954)
  const jdy = wp(goal('jdy', 'at_risk', 4), 'pmjdy');
  const jjby = wp(goal('jjby', 'at_risk', 6), 'pmjjby');
  assert.equal(furthestBehindWeighted([jdy, jjby], w).id, 'jjby');
  // far enough behind, PMJDY still wins
  assert.equal(furthestBehindWeighted([wp(goal('jdy', 'at_risk', 1), 'pmjdy'), jjby], w).id, 'jdy');
  // equal gaps: APY, the scheme with the most marks left to win
  assert.equal(furthestBehindWeighted([wp(goal('p', 'at_risk', 5), 'pmsby'), wp(goal('a', 'at_risk', 5), 'apy'), wp(goal('j', 'at_risk', 5), 'pmjjby')], w).id, 'a');
  // a worse pace beats any weight
  assert.equal(furthestBehindWeighted([wp(goal('a', 'at_risk', 0), 'apy'), wp(goal('s', 'missed', 9), 'pmsby')], w).id, 's');
  // a goal that is not one of the four schemes is compared by its plain gap
  assert.equal(furthestBehindWeighted([wp(goal('login', 'at_risk', 4, 21), null), wp(goal('a', 'at_risk', 6), 'apy')], w).id, 'login');
  assert.equal(furthestBehindWeighted([wp(goal('login', 'at_risk', 17, 21), null), wp(goal('a', 'at_risk', 6), 'apy')], w).id, 'a');
});

test('the watchdog warns when more than 5% of CSPs have had no transaction for over 30 days, and when the feed has stopped', () => {
  const { db, businessId } = world({ activity: { T1: '2026-10-25', T2: '2026-08-30' } }); // T2 last transacted 57 days ago
  sbi.feed(db, businessId, { nowMs: NOW });
  const found = sbiPolicy({ db, nowMs: NOW });
  const over = found.find((f) => f.key === `sbi_inactive_over:${businessId}`);
  assert.ok(over, 'one of two CSPs is 57 days inactive');
  assert.match(over.title, /50% of CSPs have had no transaction for over 30 days/);
  assert.equal(found.some((f) => f.key.startsWith('sbi_feed_stale')), false);
  assert.ok(sbiPolicy({ db, nowMs: NOW + 30 * 3600e3 }).some((f) => f.key === `sbi_feed_stale:${businessId}`));
  // everyone active: quiet
  const ok = world({ activity: { T1: '2026-10-25', T2: '2026-10-24' } });
  sbi.feed(ok.db, ok.businessId, { nowMs: NOW });
  assert.deepEqual(sbiPolicy({ db: ok.db, nowMs: NOW }), []);
  assert.ok(typeof agentContext === 'function');
});

test('the focus planner is wired to it: with the feed a CSP\'s pick between equally paced schemes follows the scorecard weight, without it the pick is the plain gap', async () => {
  const { planMeFocus } = require('../../agent/focusPlanner');
  const { SqliteAgentDataStore } = require('../../agent');
  const pick = async (fed) => {
    const w = world();
    const jdy = seedProductActivity(w.db, w.businessId, { external_ref: 'pmjdy', name: 'PMJDY', kind: 'product' });
    const jdyGoal = seedGoal(w.db, w.businessId, w.ids.T1, jdy);
    const set = (id, progress) => w.db.prepare("UPDATE goal SET target_value = 10, progress_value = ?, pace_status = 'at_risk', current_period_start = '2026-10-01', current_period_end = '2026-10-31', status = 'active' WHERE id = ?").run(progress, id);
    set(jdyGoal, 1);          // PMJDY 90% short
    set(w.goals.T1.pmjjby, 4); // PMJJBY 60% short
    set(w.goals.T1.pmsby, 9);  // PMSBY 10% short
    if (fed) sbi.feed(w.db, w.businessId, { nowMs: NOW });
    const store = new SqliteAgentDataStore(w.db, w.businessId, 'test');
    const r = await planMeFocus(store, w.ids.T1, { asOf: '2026-10-26', now: NOW });
    const plan = w.db.prepare('SELECT focus_goal_id, focus_reason, rationale FROM csp_focus_plan WHERE micro_entrepreneur_id = ? AND superseded_by IS NULL').get(w.ids.T1);
    return { r, plan, jdyGoal, jjby: w.goals.T1.pmjjby };
  };
  const plain = await pick(false);
  assert.equal(plain.plan.focus_goal_id, plain.jdyGoal, 'plain gap: PMJDY is furthest behind');
  assert.ok(!plain.plan.rationale.includes('SBI'));
  const weighted = await pick(true);
  assert.equal(weighted.plan.focus_goal_id, weighted.jjby, 'weighted: PMJDY is already green for the BC, so PMJJBY wins');
  assert.equal(weighted.plan.focus_reason, 'furthest_behind');
  assert.match(weighted.plan.rationale, /weighed by what each is worth on SBI's BC scorecard/);
});

test('SBI\'s definition of inactive is days since the last transaction in its daily report: a CSP with none at all counts as over 90 days, and stale data judges nobody', () => {
  const w = world({ activity: { T1: '2026-10-25' } }); // T2 has no transaction in the whole data
  const live = sbi.liveInactivity(w.db, w.businessId, NOW);
  assert.equal(live.total, 2);
  assert.equal(live.over30, 1);
  assert.equal(live.over90, 1);
  assert.equal(live.never, 1);
  assert.equal(live.pct30, 50);
  assert.equal(live.lastBy.get('T1'), '2026-10-25');
  assert.equal(live.lastBy.get('T2'), null);
  assert.equal(live.window_start, '2026-06-25');
  // no daily data at all (not synced yet): nothing is judged
  const none = world({ through: null });
  assert.deepEqual([sbi.liveInactivity(none.db, none.businessId, NOW).total, sbi.liveInactivity(none.db, none.businessId, NOW).over30], [0, 0]);
  // data three or more days old: a late sync must not make every CSP look inactive
  const late = world({ through: '2026-10-20' });
  const l = sbi.liveInactivity(late.db, late.businessId, NOW);
  assert.equal(l.stale, true);
  assert.equal(l.over30, 0);
  assert.deepEqual(sbiPolicy({ db: (sbi.feed(late.db, late.businessId, { nowMs: NOW }), late.db), nowMs: NOW }), []);
});

test('the harness lists each SBI document fed in, what it says, when it was fed, and what it changes in a plan, read live', () => {
  const harness = require('../harness');
  const { db, businessId } = world({ activity: { T1: '2026-10-25', T2: '2026-08-30' } });
  const none = harness.describeKnowledge(db, businessId, NOW);
  assert.equal(none.length, 2, 'both documents are listed even before the feed');
  assert.equal(none[0].fed.fed, false);

  sbi.feed(db, businessId, { nowMs: NOW });
  const k = harness.describeKnowledge(db, businessId, NOW);
  const review = k.find((d) => d.id === 'review-2026-09-29');
  const ease = k.find((d) => d.id === 'ease9-2026-10-15');
  assert.equal(review.fed.topics, 4, 'inactive, nominee, visits, operations');
  assert.equal(ease.fed.topics, 5, 'scorecard and the four schemes');
  assert.equal(review.fed.last_fed_at, NOW);
  assert.match(review.from, /forwarded by Abhishek Sinha on 9 Oct 2026/);
  assert.match(ease.from, /Share this mail with the Corporate Agent/);
  assert.ok(review.says.length >= 3 && ease.says.some((s) => /Annexure I/.test(s)));
  assert.ok(review.topics.every((t) => t.because));

  const eff = (doc, key) => doc.effects.find((e) => e.key === key);
  assert.deepEqual(review.effects.map((e) => e.key).sort(), ['context', 'rm_inactive', 'rm_nominee', 'watchdog', 'focus'].sort());
  assert.deepEqual(ease.effects.map((e) => e.key).sort(), ['context', 'focus', 'rm_marks'].sort());
  assert.match(eff(review, 'context').live.text, /hand-downs to agents/);
  assert.match(eff(review, 'watchdog').live.text, /1 of 2 CSPs \(50%\) have had no transaction for over 30 days against SBI's limit of 5%: over the limit/);
  assert.equal(eff(review, 'rm_inactive').live.text, 'No RM plan yet.');

  // an RM plan built before the feed does not carry it, and the page says so; one built after does
  const ins = db.prepare(`INSERT INTO rm_daily_plan (id, business_id, plan_date, rm_name, external_ref, csp_name, rank, priority, daily_target_txns, daily_target_inr, recoverable_inr, reasons, talk_points, opening_line, generated_at)
                          VALUES (?, ?, ?, 'Amuda', ?, 'x', 1, 'urgent', 0, 0, 0, ?, ?, '', ?)`);
  ins.run('p1', businessId, '2026-10-26', 'T1', '["Earnings fell"]', '[]', NOW - 3600e3);
  let again = harness.describeKnowledge(db, businessId, NOW).find((d) => d.id === 'review-2026-09-29');
  assert.equal(eff(again, 'rm_inactive').live.count, 0);
  assert.match(eff(again, 'rm_inactive').live.text, /0 of 1 calls on the 2026-10-26 plan carry the SBI inactivity reason\. That plan was built before the feed, so this starts with the next plan/);
  db.prepare('DELETE FROM rm_daily_plan').run();
  ins.run('p2', businessId, '2026-10-27', 'T2', '["SBI rule: no transaction for 6 days"]', '["SBI campaign until 31 Oct 2026: nominee"]', NOW + 3600e3);
  again = harness.describeKnowledge(db, businessId, NOW).find((d) => d.id === 'review-2026-09-29');
  assert.equal(eff(again, 'rm_inactive').live.count, 1);
  assert.equal(eff(again, 'rm_inactive').live.text, '1 of 1 calls on the 2026-10-27 plan carry the SBI inactivity reason');
  assert.equal(eff(again, 'rm_nominee').live.count, 1);
  // and the whole page carries it
  assert.equal(harness.describe(db, businessId, NOW).knowledge.length, 2);
});

test('a CSP that joined less than 30 days ago is new, not inactive: it is left out of the inactive share and out of the RM plan\'s SBI follow-ups', () => {
  const w = world({ activity: { T1: '2026-10-25' } });
  // T2 first appears in SBI's daily report 11 days before NOW's data end, with no transaction yet
  w.db.prepare('DELETE FROM src_daily WHERE business_id = ? AND code = ? AND date = ?').run(w.businessId, 'T2', '2026-06-25');
  w.db.prepare('INSERT OR REPLACE INTO src_daily (business_id, code, date, txn_count) VALUES (?, ?, ?, 0)').run(w.businessId, 'T2', '2026-10-15');
  const live = sbi.liveInactivity(w.db, w.businessId, NOW);
  assert.equal(live.new_csps, 1);
  assert.equal(live.total, 1, 'only T1 is judged');
  assert.equal(live.over30, 0);
  assert.equal(live.pct30, 0);
  assert.equal(live.lastBy.has('T2'), false);
});
