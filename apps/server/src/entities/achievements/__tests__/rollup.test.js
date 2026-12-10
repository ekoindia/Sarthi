'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const rollup = require('../rollup');
const { freshDb, seedGoalStack, insertProgressEvent } = require('./testFixtures');

test('periodKeyFor: monthly uses calendar month of occurred_on; one_time is lifetime', () => {
  const monthlyGoal = { goal_type: 'monthly_recurring' };
  const oneTimeGoal = { goal_type: 'one_time' };
  assert.equal(rollup.periodKeyFor(monthlyGoal, '2026-08-14'), '2026-08');
  assert.equal(rollup.periodKeyFor(oneTimeGoal, '2026-08-14'), 'lifetime');
});

test('isPeriodClosed: monthly goal — prior calendar month is closed, current month is open', () => {
  const goal = { goal_type: 'monthly_recurring', status: 'active' };
  assert.equal(rollup.isPeriodClosed(goal, '2026-07-15', '2026-08-14'), true);
  assert.equal(rollup.isPeriodClosed(goal, '2026-08-01', '2026-08-14'), false);
});

test('isPeriodClosed: one_time goal is closed only once terminal', () => {
  assert.equal(rollup.isPeriodClosed({ goal_type: 'one_time', status: 'active' }, '2026-01-01', '2026-08-14'), false);
  assert.equal(rollup.isPeriodClosed({ goal_type: 'one_time', status: 'achieved' }, '2026-01-01', '2026-08-14'), true);
  assert.equal(rollup.isPeriodClosed({ goal_type: 'one_time', status: 'missed' }, '2026-01-01', '2026-08-14'), true);
  assert.equal(rollup.isPeriodClosed({ goal_type: 'one_time', status: 'cancelled' }, '2026-01-01', '2026-08-14'), true);
});

test('aggregate: delta events sum against baseline', () => {
  const goal = { goal_type: 'monthly_recurring', target_value: 1000, direction: 'increase', baseline_value: null };
  const events = [
    { value: 300, value_kind: 'delta', occurred_on: '2026-08-01' },
    { value: 200, value_kind: 'delta', occurred_on: '2026-08-05' },
  ];
  const result = rollup.aggregate(goal, events, '2026-08-14');
  assert.equal(result.progressValue, 500);
  assert.equal(result.progressPct, 50);
});

test('aggregate: absolute events use the latest occurred_on reading, not a sum', () => {
  const goal = { goal_type: 'monthly_recurring', target_value: 1000, direction: 'increase', baseline_value: null };
  const events = [
    { value: 300, value_kind: 'absolute', occurred_on: '2026-08-01' },
    { value: 700, value_kind: 'absolute', occurred_on: '2026-08-05' },
  ];
  const result = rollup.aggregate(goal, events, '2026-08-14');
  assert.equal(result.progressValue, 700);
  assert.equal(result.progressPct, 70);
});

test('aggregate: pace_status is achieved once target is met', () => {
  const goal = { goal_type: 'monthly_recurring', target_value: 1000, direction: 'increase', baseline_value: null };
  const events = [{ value: 1200, value_kind: 'delta', occurred_on: '2026-08-01' }];
  const result = rollup.aggregate(goal, events, '2026-08-14');
  assert.equal(result.paceStatus, 'achieved');
});

test('aggregate: one_time pace_status is missed once the due_date window has closed unmet', () => {
  const goal = {
    goal_type: 'one_time',
    target_value: 1000,
    direction: 'increase',
    baseline_value: null,
    starts_on: '2026-01-01',
    due_date: '2026-07-31',
  };
  const events = [{ value: 200, value_kind: 'delta', occurred_on: '2026-07-20' }];
  const result = rollup.aggregate(goal, events, '2026-08-14');
  assert.equal(result.paceStatus, 'missed');
});

test('aggregate: at_risk when progress trails the time-adjusted pace', () => {
  const goal = {
    goal_type: 'monthly_recurring',
    target_value: 1000,
    direction: 'increase',
    baseline_value: null,
  };
  // Aug 14 of a 31-day month is ~42% elapsed; 100/1000 = 10% progress is well behind pace.
  const events = [{ value: 100, value_kind: 'delta', occurred_on: '2026-08-01' }];
  const result = rollup.aggregate(goal, events, '2026-08-14');
  assert.equal(result.paceStatus, 'at_risk');
});

test('recomputeGoalRollup: end-to-end against a real goal row, monthly delta', () => {
  const db = freshDb();
  const now = Date.parse('2026-08-14T00:00:00Z');
  const { goalId, businessId, microEntrepreneurId } = seedGoalStack(db, {
    goal: { target_value: 1000, now },
  });
  insertProgressEvent(db, {
    business_id: businessId,
    goal_id: goalId,
    micro_entrepreneur_id: microEntrepreneurId,
    occurred_on: '2026-08-10',
    value: 250,
    period_key: '2026-08',
    now,
  });

  const result = rollup.recomputeGoalRollup(db, goalId, 'tester', now);
  assert.equal(result.progressValue, 250);
  assert.equal(result.progressPct, 25);

  const goalRow = db.prepare('SELECT progress_value, progress_pct, pace_status, current_period_start, current_period_end FROM goal WHERE id = ?').get(goalId);
  assert.equal(goalRow.progress_value, 250);
  assert.equal(goalRow.progress_pct, 25);
  assert.equal(goalRow.current_period_start, '2026-08-01');
  assert.equal(goalRow.current_period_end, '2026-08-31');
});

test('recomputeGoalRollup: only aggregates live (non-superseded) events in the current period', () => {
  const db = freshDb();
  const now = Date.parse('2026-08-14T00:00:00Z');
  const { goalId, businessId, microEntrepreneurId } = seedGoalStack(db, { goal: { target_value: 1000, now } });
  insertProgressEvent(db, {
    business_id: businessId,
    goal_id: goalId,
    micro_entrepreneur_id: microEntrepreneurId,
    occurred_on: '2026-08-01',
    value: 999,
    period_key: '2026-08',
    superseded_at: now,
    now,
  });
  insertProgressEvent(db, {
    business_id: businessId,
    goal_id: goalId,
    micro_entrepreneur_id: microEntrepreneurId,
    occurred_on: '2026-08-02',
    value: 100,
    period_key: '2026-08',
    now,
  });

  const result = rollup.recomputeGoalRollup(db, goalId, 'tester', now);
  assert.equal(result.progressValue, 100);
});
