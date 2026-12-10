'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { computeGoalProgress } = require('../domain/progress');
const { monthlyGoal, oneTimeGoal, progressEvent } = require('./fixtures');

test('monthly goal windows progress to the current period and derives pace', () => {
  const goal = monthlyGoal();
  const events = [
    progressEvent({ id: 'e1', occurred_on: '2026-07-30', value: 99999, period_key: '2026-07' }), // prior period, ignored
    progressEvent({ id: 'e2', occurred_on: '2026-08-11', value: 48000, period_key: '2026-08' }),
  ];
  const p = computeGoalProgress(goal, events, '2026-08-14');
  assert.equal(p.progress_value, 48000, 'only the current period event counts');
  assert.equal(p.progress_pct, 96);
  assert.equal(p.period_key, '2026-08');
  assert.equal(p.current_period_start, '2026-08-01');
  assert.equal(p.current_period_end, '2026-08-31');
  assert.equal(p.gap_to_target, 2000);
  assert.equal(p.event_count, 1);
});

test('delta events sum onto the baseline; absolute events take the latest reading', () => {
  const goal = monthlyGoal({ baseline_value: 1000 });
  const deltas = [
    progressEvent({ id: 'd1', occurred_on: '2026-08-05', value: 2000, value_kind: 'delta' }),
    progressEvent({ id: 'd2', occurred_on: '2026-08-09', value: 3000, value_kind: 'delta' }),
  ];
  const p = computeGoalProgress(goal, deltas, '2026-08-14');
  assert.equal(p.progress_value, 6000, 'baseline 1000 + 2000 + 3000');
});

test('mixed value_kind in one window is surfaced as an error, never silently guessed', () => {
  const goal = monthlyGoal();
  const events = [
    progressEvent({ id: 'm1', occurred_on: '2026-08-05', value: 2000, value_kind: 'delta' }),
    progressEvent({ id: 'm2', occurred_on: '2026-08-09', value: 3000, value_kind: 'absolute' }),
  ];
  assert.throws(() => computeGoalProgress(goal, events, '2026-08-14'), /mixed value_kind/);
});

test('at_risk when realized pace trails elapsed time beyond tolerance', () => {
  const goal = monthlyGoal();
  const events = [progressEvent({ value: 30000 })]; // 60% with ~87% of period elapsed
  const p = computeGoalProgress(goal, events, '2026-08-28');
  assert.equal(p.pace_status, 'at_risk');
});

test('achieved when target met, regardless of days remaining', () => {
  const goal = monthlyGoal();
  const events = [progressEvent({ value: 50000 })];
  const p = computeGoalProgress(goal, events, '2026-08-14');
  assert.equal(p.pace_status, 'achieved');
  assert.equal(p.achieved, true);
});

test('one-time goal is cumulative against the due date and frames days remaining', () => {
  const goal = oneTimeGoal();
  const events = [progressEvent({ goal_id: 'G-KYC-5', occurred_on: '2026-08-05', value: 1, period_key: 'lifetime' })];
  const p = computeGoalProgress(goal, events, '2026-08-14');
  assert.equal(p.progress_value, 1);
  assert.equal(p.progress_pct, 50);
  assert.equal(p.period_key, 'lifetime');
  assert.equal(p.days_remaining, 4);
  assert.equal(p.current_period_end, '2026-08-18');
});

test('flat trend after 3+ idle days is flagged for the "why"', () => {
  const goal = monthlyGoal();
  const p = computeGoalProgress(goal, [progressEvent({ occurred_on: '2026-08-11', value: 48000 })], '2026-08-16');
  assert.equal(p.trend.flat, true);
  assert.equal(p.trend.days_since_last_event, 5);
  assert.match(p.trend_delta, /flat for 5 day/);
});

test('no events yet → progress sits at the baseline and trend reads "no progress"', () => {
  const goal = monthlyGoal({ baseline_value: 4000 });
  const p = computeGoalProgress(goal, [], '2026-08-14');
  assert.equal(p.progress_value, 4000);
  assert.equal(p.trend.flat, true);
  assert.match(p.trend_delta, /no progress recorded/);
});
