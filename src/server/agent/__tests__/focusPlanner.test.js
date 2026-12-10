'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { planMeFocus, applyInsightAdjustments, MAX_INSIGHT_ADJUSTMENTS } = require('../focusPlanner');
const { seededStore, product } = require('./fixtures');

// focusPlanner reads goal.progress_value/pace_status directly (planGoal has
// already refreshed them earlier in the same drain — see engine.js#drain's
// hook), so these fixtures set them directly rather than going through the
// full planGoal pipeline.
function dfsGoal(id, productExternalRef, over = {}) {
  return {
    id,
    external_ref: id,
    business_id: 'B1',
    micro_entrepreneur_id: 'M1',
    product_activity_id: `PA-${productExternalRef}`,
    title: `${productExternalRef} — Rekha Sharma`,
    goal_type: 'monthly_recurring',
    metric: 'txn_count',
    unit: 'count',
    direction: 'increase',
    status: 'active',
    priority: 'normal',
    starts_on: '2026-08-01',
    pace_status: 'at_risk',
    progress_value: 0,
    target_value: 10,
    ...over,
  };
}

function seedDfsProducts(store) {
  store.putProduct(product({ id: 'PA-pmjdy', external_ref: 'pmjdy', name: 'PMJDY' }));
  store.putProduct(product({ id: 'PA-apy', external_ref: 'apy', name: 'APY' }));
  store.putProduct(product({ id: 'PA-pmjjby', external_ref: 'pmjjby', name: 'PMJJBY' }));
  store.putProduct(product({ id: 'PA-pmsby', external_ref: 'pmsby', name: 'PMSBY' }));
}

function seedPlannedNudge(store, goalId, id) {
  store.insertNudge({
    id,
    business_id: 'B1',
    agent_plan_id: `plan-${id}`,
    goal_id: goalId,
    micro_entrepreneur_id: 'M1',
    channel: 'whatsapp',
    what: 'x',
    why: 'y',
    cta: 'z',
    scheduled_for: '2026-08-17',
    language: 'hi-IN',
    status: 'planned',
  });
}

test('a CSP with fewer than 2 active goals is skipped — nothing to focus between', async () => {
  const store = seededStore();
  seedDfsProducts(store);
  store.putGoal(dfsGoal('G1', 'pmjdy'));

  const r = await planMeFocus(store, 'M1', { asOf: '2026-08-17' });
  assert.equal(r.decision, 'skip');
  assert.equal(store.getCurrentCspFocusPlan('M1'), null);
});

test('picks the slab-unlock product when 3 of 4 DFS products are one product away from a shared tier', async () => {
  const store = seededStore();
  seedDfsProducts(store);
  // slab_1 thresholds: pmjdy 8, apy 3, pmjjby 12, pmsby 20.
  store.putGoal(dfsGoal('G-pmjdy', 'pmjdy', { progress_value: 9, target_value: 45 }));
  store.putGoal(dfsGoal('G-apy', 'apy', { progress_value: 3, target_value: 5 }));
  store.putGoal(dfsGoal('G-pmjjby', 'pmjjby', { progress_value: 13, target_value: 20 }));
  store.putGoal(dfsGoal('G-pmsby', 'pmsby', { progress_value: 17, target_value: 25 })); // 3 short of 20
  seedPlannedNudge(store, 'G-pmjdy', 'N1');
  seedPlannedNudge(store, 'G-apy', 'N2');
  seedPlannedNudge(store, 'G-pmjjby', 'N3');
  seedPlannedNudge(store, 'G-pmsby', 'N4');

  const r = await planMeFocus(store, 'M1', { asOf: '2026-08-17' });
  assert.equal(r.decision, 'proceed');
  assert.equal(r.focusPlan.focus_goal_id, 'G-pmsby');
  assert.equal(r.focusPlan.focus_reason, 'slab_unlock');
  assert.match(r.focusPlan.rationale, /Slab-1/);
  assert.match(r.focusPlan.rationale, /₹1200/);

  // The chosen goal's own nudge stays planned; every sibling gets withheld.
  assert.equal(store.getNudgesForPlan('plan-N4')[0].status, 'planned');
  assert.equal(store.getNudgesForPlan('plan-N1')[0].status, 'withheld');
  assert.equal(store.getNudgesForPlan('plan-N1')[0].withheld_reason, 'not_focus_this_period');
  assert.equal(store.getNudgesForPlan('plan-N2')[0].status, 'withheld');
  assert.equal(store.getNudgesForPlan('plan-N3')[0].status, 'withheld');
});

test('falls back to furthest-behind-pace when no DFS slab is one product away', async () => {
  const store = seededStore();
  seedDfsProducts(store);
  store.putGoal(dfsGoal('G-pmjdy', 'pmjdy', { progress_value: 0, target_value: 45, pace_status: 'missed' }));
  store.putGoal(dfsGoal('G-apy', 'apy', { progress_value: 4, target_value: 5, pace_status: 'on_track' }));
  seedPlannedNudge(store, 'G-pmjdy', 'N1');
  seedPlannedNudge(store, 'G-apy', 'N2');

  const r = await planMeFocus(store, 'M1', { asOf: '2026-08-17' });
  assert.equal(r.decision, 'proceed');
  assert.equal(r.focusPlan.focus_reason, 'furthest_behind');
  assert.equal(r.focusPlan.focus_goal_id, 'G-pmjdy'); // 'missed' outranks 'on_track'
  assert.equal(store.getNudgesForPlan('plan-N2')[0].status, 'withheld');
});

test('re-running with the same underlying data is an idempotent no-write, not a fresh version', async () => {
  const store = seededStore();
  seedDfsProducts(store);
  store.putGoal(dfsGoal('G-pmjdy', 'pmjdy', { progress_value: 0, pace_status: 'missed' }));
  store.putGoal(dfsGoal('G-apy', 'apy', { progress_value: 4, pace_status: 'on_track' }));

  const first = await planMeFocus(store, 'M1', { asOf: '2026-08-17' });
  const second = await planMeFocus(store, 'M1', { asOf: '2026-08-18' });

  assert.equal(first.decision, 'proceed');
  // Same focus Goal, same reason — nothing to actually redo. Re-persisting an
  // identical decision every re-check (the Supervisor now does this every
  // 90s) would just be churn: this is what stopped 15k+ duplicate versions
  // from piling up in hours with nothing behind them having changed.
  assert.equal(second.decision, 'unchanged');
  assert.equal(second.focusPlan.id, first.focusPlan.id);
  const current = store.getCurrentCspFocusPlan('M1');
  assert.equal(current.id, first.focusPlan.id);
});

test('re-running DOES supersede and bump the version once the underlying decision actually changes', async () => {
  const store = seededStore();
  seedDfsProducts(store);
  store.putGoal(dfsGoal('G-pmjdy', 'pmjdy', { progress_value: 0, pace_status: 'missed' }));
  store.putGoal(dfsGoal('G-apy', 'apy', { progress_value: 4, pace_status: 'on_track' }));

  const first = await planMeFocus(store, 'M1', { asOf: '2026-08-17' });
  assert.equal(first.focusPlan.focus_goal_id, 'G-pmjdy'); // furthest behind (missed)

  // Now APY becomes the one furthest behind instead — a real change.
  store.putGoal(dfsGoal('G-pmjdy', 'pmjdy', { progress_value: 5, target_value: 5, pace_status: 'achieved' }));
  store.putGoal(dfsGoal('G-apy', 'apy', { progress_value: 0, pace_status: 'missed' }));

  const second = await planMeFocus(store, 'M1', { asOf: '2026-08-18' });

  assert.equal(second.decision, 'proceed');
  assert.equal(second.focusPlan.focus_goal_id, 'G-apy');
  assert.equal(second.focusPlan.version, first.focusPlan.version + 1);
  const current = store.getCurrentCspFocusPlan('M1');
  assert.equal(current.id, second.focusPlan.id);
});

test('a non-DFS product Goal can still be picked via furthest-behind, and is recorded in `considered`', async () => {
  const store = seededStore();
  seedDfsProducts(store);
  store.putProduct(product({ id: 'PA-matm', external_ref: 'matm-transactions', name: 'mATM Transactions' }));
  store.putGoal(dfsGoal('G-pmjdy', 'pmjdy', { progress_value: 8, target_value: 45, pace_status: 'on_track' }));
  store.putGoal(dfsGoal('G-matm', 'matm-transactions', { product_activity_id: 'PA-matm', progress_value: 0, target_value: 20, pace_status: 'missed' }));

  const r = await planMeFocus(store, 'M1', { asOf: '2026-08-17' });
  assert.equal(r.focusPlan.focus_goal_id, 'G-matm');
  assert.equal(r.focusPlan.considered.length, 2);
  assert.ok(r.focusPlan.considered.some((c) => c.product === 'matm-transactions'));
});

// --- applyInsightAdjustments: the same CSP agent, entered from its other door ---

function evaluation(goalId, over = {}) {
  return {
    goal_id: goalId,
    product_activity_id: `PA-${goalId}`,
    product_name: goalId,
    pace_status: 'at_risk',
    severity: 'medium',
    recommendation: { directive_type: 'tone', instruction: 'be warmer', rationale: 'x' },
    ...over,
  };
}

test('applyInsightAdjustments writes a Goal-scoped AgentFeedback row for an accepted recommendation', () => {
  const store = seededStore();
  seedDfsProducts(store);
  store.putGoal(dfsGoal('G1', 'pmjdy'));

  const { applied } = applyInsightAdjustments(store, 'M1', [evaluation('G1')], { asOf: '2026-08-19' });

  assert.equal(applied.length, 1);
  assert.equal(applied[0].goal_id, 'G1');
  const fb = store.getFeedback(applied[0].feedback_id);
  assert.equal(fb.scope, 'goal');
  assert.equal(fb.goal_id, 'G1');
  assert.equal(fb.created_by, 'system:insights-agent');
  assert.equal(fb.effective_from, '2026-08-19');
  assert.equal(fb.effective_until, '2026-08-22'); // +3 days: next daily review + 2d buffer
});

test('applyInsightAdjustments drops products with no recommendation', () => {
  const store = seededStore();
  seedDfsProducts(store);
  store.putGoal(dfsGoal('G1', 'pmjdy'));

  const { applied } = applyInsightAdjustments(store, 'M1', [evaluation('G1', { recommendation: null })], { asOf: '2026-08-19' });

  assert.equal(applied.length, 0);
});

test('applyInsightAdjustments caps at MAX_INSIGHT_ADJUSTMENTS, ranked by severity', () => {
  const store = seededStore();
  seedDfsProducts(store);
  const evals = [];
  for (let i = 0; i < MAX_INSIGHT_ADJUSTMENTS + 2; i += 1) {
    const goalId = `G${i}`;
    store.putGoal(dfsGoal(goalId, 'pmjdy', { id: goalId }));
    evals.push(evaluation(goalId, { severity: i < 2 ? 'high' : 'low' }));
  }

  const { applied } = applyInsightAdjustments(store, 'M1', evals, { asOf: '2026-08-19' });

  assert.equal(applied.length, MAX_INSIGHT_ADJUSTMENTS);
  assert.ok(applied.some((a) => a.goal_id === 'G0'));
  assert.ok(applied.some((a) => a.goal_id === 'G1'));
});

test('applyInsightAdjustments revokes this Goal\'s own prior insights feedback before applying a new one', () => {
  const store = seededStore();
  seedDfsProducts(store);
  store.putGoal(dfsGoal('G1', 'pmjdy'));

  const first = applyInsightAdjustments(store, 'M1', [evaluation('G1', { recommendation: { directive_type: 'tone', instruction: 'v1', rationale: 'x' } })], { asOf: '2026-08-19' });
  const firstFeedbackId = first.applied[0].feedback_id;

  const second = applyInsightAdjustments(store, 'M1', [evaluation('G1', { recommendation: null })], { asOf: '2026-08-26' });

  assert.equal(second.applied.length, 0);
  assert.equal(store.getFeedback(firstFeedbackId).status, 'revoked');
});

test('applyInsightAdjustments never touches a human-authored feedback row for the same Goal', () => {
  const store = seededStore();
  seedDfsProducts(store);
  store.putGoal(dfsGoal('G1', 'pmjdy'));
  const human = store.insertFeedback({
    business_id: 'B1',
    scope: 'goal',
    goal_id: 'G1',
    instruction: 'operator directive',
    directive_type: 'tone',
    effective_from: '2026-08-01',
    created_by: 'operator-1',
  });

  applyInsightAdjustments(store, 'M1', [evaluation('G1', { recommendation: null })], { asOf: '2026-08-19' });

  assert.equal(store.getFeedback(human.id).status, 'active');
});
