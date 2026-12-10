'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { AgentEngine } = require('../engine');
const { seededStore, monthlyGoal, oneTimeGoal, progressEvent } = require('./fixtures');

test('dailySweep plans every active goal ahead of the cutoff', async () => {
  const store = seededStore();
  store.putGoal(monthlyGoal());
  store.putGoal(oneTimeGoal());
  store.putProgressEvent(progressEvent({ value: 30000 }));
  store.putProgressEvent(progressEvent({ id: 'k1', goal_id: 'G-KYC-5', occurred_on: '2026-08-05', value: 1, period_key: 'lifetime' }));

  const eng = new AgentEngine({ store });
  const results = await eng.dailySweep('2026-08-14');
  assert.equal(results.length, 2);
  assert.ok(store.getCurrentPlan('G-AEPS-88'));
  assert.ok(store.getCurrentPlan('G-KYC-5'));
});

test('recordProgressEvent marks exactly one goal dirty; drain plans it (and dateOrdinal sort survives >1 goal)', async () => {
  const store = seededStore();
  store.putGoal(monthlyGoal());
  store.putGoal(oneTimeGoal());
  const eng = new AgentEngine({ store });
  eng.recordProgressEvent(progressEvent({ value: 30000 }));
  eng.recordProgressEvent(progressEvent({ id: 'k1', goal_id: 'G-KYC-5', occurred_on: '2026-08-05', value: 1, period_key: 'lifetime' }));
  const results = await eng.drain('2026-08-14'); // exercises _planningRank on two goals
  assert.equal(results.length, 2);
});

test('per-ME fatigue cap: the higher-priority goal wins the last slot, the other parks', async () => {
  const store = seededStore({ business: { nudge_frequency_cap: 1 } });
  store.putGoal(monthlyGoal({ priority: 'high' }));            // planned first (higher priority)
  store.putGoal(oneTimeGoal({ id: 'G-BAL', external_ref: 'G-BAL', priority: 'normal', metric: 'balance_amount', unit: 'inr', target_value: 10000, due_date: '2026-09-01' }));
  store.putProgressEvent(progressEvent({ value: 30000 }));
  store.putProgressEvent(progressEvent({ id: 'b1', goal_id: 'G-BAL', occurred_on: '2026-08-05', value: 4000, period_key: 'lifetime' }));

  const eng = new AgentEngine({ store });
  await eng.dailySweep('2026-08-28');
  const monthly = store.getCurrentPlan('G-AEPS-88');
  const balance = store.getCurrentPlan('G-BAL');
  assert.equal(monthly.status, 'running', 'high-priority sales goal keeps the slot');
  assert.equal(balance.status, 'parked');
  assert.equal(balance.withheld_reason, 'fatigue_cap');
});

test('submitFeedback regenerates affected plans and links the applied feedback', async () => {
  const store = seededStore();
  store.putGoal(monthlyGoal());
  store.putProgressEvent(progressEvent({ value: 30000 }));
  const eng = new AgentEngine({ store });
  await eng.dailySweep('2026-08-28');

  const out = await eng.submitFeedback({
    business_id: 'B1', scope: 'goal', goal_id: 'G-AEPS-88', directive_type: 'channel_restriction',
    instruction: 'No whatsapp', effective_from: '2026-08-28',
  }, '2026-08-28');

  assert.equal(out.no_applicable_plans, false);
  assert.equal(out.regenerated_plans.length, 1);
  assert.notEqual(out.regenerated_plans[0].recommended_channel, 'whatsapp');
  assert.ok(store.appliedPlanIdsForFeedback(out.feedback.id).length >= 1);
});

test('submitFeedback surfaces "no applicable plans" as a first-class outcome', async () => {
  const store = seededStore();
  store.putGoal(monthlyGoal());
  const eng = new AgentEngine({ store });
  const out = await eng.submitFeedback({
    business_id: 'B1', scope: 'segment', segment_key: 'tier:platinum', // no ME carries this tier
    directive_type: 'tone', instruction: 'warmer', effective_from: '2026-08-28',
  }, '2026-08-28');
  assert.equal(out.no_applicable_plans, true);
  assert.equal(out.affected_goal_count, 0);
});

test('an expired directive reverts cleanly: the daily sweep re-plans without it', async () => {
  const store = seededStore();
  store.putGoal(monthlyGoal());
  store.putProgressEvent(progressEvent({ value: 30000 }));
  const eng = new AgentEngine({ store });

  await eng.submitFeedback({
    business_id: 'B1', scope: 'goal', goal_id: 'G-AEPS-88', directive_type: 'channel_restriction',
    instruction: 'No whatsapp', effective_from: '2026-08-20', effective_until: '2026-08-25',
  }, '2026-08-24');
  const during = store.getCurrentPlan('G-AEPS-88');
  assert.notEqual(during.recommended_channel, 'whatsapp');

  // sweep after the directive's window → it auto-expires and the goal re-plans without it
  await eng.dailySweep('2026-08-28');
  const after = store.getCurrentPlan('G-AEPS-88');
  assert.equal(after.recommended_channel, 'whatsapp', 'restriction lifted → whatsapp back in play');
  const fbNow = store.listActiveFeedback();
  assert.equal(fbNow.length, 0, 'directive is no longer active');
});

test('acknowledgePlan flips the plan to verified and clears the changed flag', async () => {
  const store = seededStore();
  store.putGoal(monthlyGoal());
  store.putProgressEvent(progressEvent({ value: 30000 }));
  const eng = new AgentEngine({ store });
  const [r] = await eng.dailySweep('2026-08-28');
  const acked = eng.acknowledgePlan(r.plan.id, 'operator-7');
  assert.equal(acked.status, 'verified');
  assert.equal(acked.is_new_since_review, 0);
  assert.equal(acked.acknowledged_by, 'operator-7');
});
