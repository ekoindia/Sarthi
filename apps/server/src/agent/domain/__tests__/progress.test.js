'use strict';

// effectiveTarget (db/migrations/0040, planner.js#maybeReviseTarget) — the
// real gap this closes: previously ONLY goal.target_value existed, so an
// agent-revised target had no real column to read from and no defined
// behavior. These prove the resolution rule directly: the raw sheet-owned
// target applies until the Goal's period actually reaches the override's
// effective period, and a null override is a complete no-op (regression
// safety for every other progress.js test, which never sets it).

const test = require('node:test');
const assert = require('node:assert/strict');
const { effectiveTarget, computePct, isAchieved, computeGoalProgress } = require('../progress');

function baseGoal(overrides = {}) {
  return {
    id: 'G1',
    goal_type: 'monthly_recurring',
    metric: 'txn_value',
    unit: 'inr',
    direction: 'increase',
    target_value: 100,
    baseline_value: 0,
    period_anchor_day: 1,
    ...overrides,
  };
}

test('effectiveTarget returns the raw target_value when there is no override', () => {
  const goal = baseGoal();
  assert.equal(effectiveTarget(goal, '2026-08'), 100);
  assert.equal(effectiveTarget(goal, null), 100);
});

test('effectiveTarget ignores the override while still in a period BEFORE its effective period', () => {
  const goal = baseGoal({ agent_target_value: 125, agent_target_effective_period: '2026-09' });
  assert.equal(effectiveTarget(goal, '2026-08'), 100, 'the period they earned it in must not be retroactively raised');
});

test('effectiveTarget applies the override once the period reaches the effective period', () => {
  const goal = baseGoal({ agent_target_value: 125, agent_target_effective_period: '2026-09' });
  assert.equal(effectiveTarget(goal, '2026-09'), 125);
  assert.equal(effectiveTarget(goal, '2026-10'), 125, 'stays applied in later periods too, not just the exact match');
});

test('computePct and isAchieved both resolve through the same effective target', () => {
  const goal = baseGoal({ agent_target_value: 125, agent_target_effective_period: '2026-09' });
  // Before the effective period: 100 progress against the RAW target (100) → achieved.
  assert.equal(isAchieved(goal, 100, '2026-08'), true);
  assert.equal(computePct(goal, 100, '2026-08'), 100);
  // Once the override applies: the SAME 100 progress is now short of 125.
  assert.equal(isAchieved(goal, 100, '2026-09'), false);
  assert.equal(computePct(goal, 100, '2026-09'), 80);
});

test('computeGoalProgress with no override behaves exactly as before (regression safety)', () => {
  const goal = baseGoal({ current_period_end: '2026-08-31' });
  const events = [
    { goal_id: 'G1', occurred_on: '2026-08-05', value: 60, value_kind: 'delta', period_key: '2026-08' },
  ];
  const progress = computeGoalProgress(goal, events, '2026-08-14');
  assert.equal(progress.target_value, 100);
  assert.equal(progress.progress_pct, 60);
  assert.equal(progress.achieved, false);
});

test('computeGoalProgress applies a real override once the current period reaches it', () => {
  const goal = baseGoal({ agent_target_value: 125, agent_target_effective_period: '2026-09', current_period_end: '2026-09-30' });
  const events = [
    { goal_id: 'G1', occurred_on: '2026-09-05', value: 100, value_kind: 'delta', period_key: '2026-09' },
  ];
  const progress = computeGoalProgress(goal, events, '2026-09-14');
  assert.equal(progress.target_value, 125);
  assert.equal(progress.achieved, false); // 100 < the revised 125
});
