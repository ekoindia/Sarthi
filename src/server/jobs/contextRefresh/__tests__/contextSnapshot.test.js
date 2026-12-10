'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const contextSnapshot = require('../contextSnapshot');

const ME = { id: 'me-1', business_id: 'biz-1' };

function goal(over = {}) {
  return {
    id: 'g-1',
    micro_entrepreneur_id: 'me-1',
    metric: 'txn_value',
    priority: 'normal',
    pace_status: 'on_track',
    status: 'active',
    deleted_at: null,
    direction: 'increase',
    progress_value: 1000,
    ...over,
  };
}

function event(over = {}) {
  return {
    id: 'pe-1',
    goal_id: 'g-1',
    occurred_on: '2026-08-10',
    recorded_at: 1,
    value: 1000,
    unit: 'inr',
    source: 'manual',
    deleted_at: null,
    superseded_at: null,
    ...over,
  };
}

test('no goals -> every reading field is null, awards is []', () => {
  const r = contextSnapshot.build({ me: ME, goals: [], progressEvents: [], asOf: '2026-08-14' });
  assert.equal(r.current_progress_reading, null);
  assert.equal(r.current_progress_reading_metric, null);
  assert.equal(r.prior_progress_reading, null);
  assert.equal(r.performance_trend_label, null);
  assert.equal(r.latest_achievement_summary, null);
  assert.deepEqual(r.awards, []);
  assert.equal(r.micro_entrepreneur_id, 'me-1');
  assert.equal(r.business_id, 'biz-1');
});

test('first refresh: current reading populated from the primary goal, no prior yet', () => {
  const g = goal();
  const e = event();
  const r = contextSnapshot.build({ me: ME, goals: [g], progressEvents: [e], asOf: '2026-08-14' });
  assert.equal(r.current_progress_reading, 1000);
  assert.equal(r.current_progress_reading_metric, 'txn_value');
  assert.equal(r.current_progress_reading_at, '2026-08-10');
  assert.equal(r.prior_progress_reading, null);
  assert.equal(r.performance_trend_label, null); // no prior yet -> no trend
});

test('rerun with no new event: prior is left exactly as it was (idempotent)', () => {
  const existing = {
    current_progress_reading: 1000,
    current_progress_reading_metric: 'txn_value',
    current_progress_reading_at: '2026-08-10',
    prior_progress_reading: 700,
    prior_progress_reading_at: '2026-07-10',
  };
  const g = goal();
  const e = event(); // same occurred_on as existing.current_progress_reading_at
  const r = contextSnapshot.build({ me: ME, goals: [g], progressEvents: [e], existingSnapshot: existing, asOf: '2026-08-14' });
  assert.equal(r.current_progress_reading, 1000);
  assert.equal(r.prior_progress_reading, 700);
  assert.equal(r.prior_progress_reading_at, '2026-07-10');
});

test('a genuinely new reading rolls the old current into prior', () => {
  const existing = {
    current_progress_reading: 1000,
    current_progress_reading_metric: 'txn_value',
    current_progress_reading_at: '2026-08-01',
    prior_progress_reading: 700,
    prior_progress_reading_at: '2026-07-01',
  };
  const g = goal({ progress_value: 1500 });
  const e = event({ occurred_on: '2026-08-10', value: 1500 });
  const r = contextSnapshot.build({ me: ME, goals: [g], progressEvents: [e], existingSnapshot: existing, asOf: '2026-08-14' });
  assert.equal(r.current_progress_reading, 1500);
  assert.equal(r.current_progress_reading_at, '2026-08-10');
  assert.equal(r.prior_progress_reading, 1000);
  assert.equal(r.prior_progress_reading_at, '2026-08-01');
});

test('performance_trend_label: increasing metric that rose -> improving', () => {
  const existing = { current_progress_reading: 1000, current_progress_reading_metric: 'txn_value', current_progress_reading_at: '2026-08-01', prior_progress_reading: null, prior_progress_reading_at: null };
  const g = goal({ progress_value: 1500, direction: 'increase' });
  const e = event({ occurred_on: '2026-08-10', value: 1500 });
  const r = contextSnapshot.build({ me: ME, goals: [g], progressEvents: [e], existingSnapshot: existing, asOf: '2026-08-14' });
  assert.equal(r.performance_trend_label, 'improving');
});

test('performance_trend_label: a "decrease" goal falling reads improving', () => {
  const existing = { current_progress_reading: 1000, current_progress_reading_metric: 'arrears', current_progress_reading_at: '2026-08-01', prior_progress_reading: null, prior_progress_reading_at: null };
  const g = goal({ metric: 'arrears', progress_value: 400, direction: 'decrease' });
  const e = event({ occurred_on: '2026-08-10', value: 400 });
  const r = contextSnapshot.build({ me: ME, goals: [g], progressEvents: [e], existingSnapshot: existing, asOf: '2026-08-14' });
  assert.equal(r.performance_trend_label, 'improving');
});

test('performance_trend_label: unchanged value -> flat', () => {
  const existing = { current_progress_reading: 1000, current_progress_reading_metric: 'txn_value', current_progress_reading_at: '2026-08-01', prior_progress_reading: null, prior_progress_reading_at: null };
  const g = goal({ progress_value: 1000 });
  const e = event({ occurred_on: '2026-08-10', value: 1000 });
  const r = contextSnapshot.build({ me: ME, goals: [g], progressEvents: [e], existingSnapshot: existing, asOf: '2026-08-14' });
  assert.equal(r.prior_progress_reading, 1000);
  assert.equal(r.performance_trend_label, 'flat');
});

test('the primary goal is chosen by attention rank (priority, then pace) among active goals', () => {
  const urgent = goal({ id: 'g-urgent', priority: 'urgent', pace_status: 'on_track', metric: 'txn_count', progress_value: 5 });
  const lowPriorityAtRisk = goal({ id: 'g-low', priority: 'low', pace_status: 'at_risk', metric: 'earnings', progress_value: 99 });
  const events = [
    event({ id: 'pe-u', goal_id: 'g-urgent', occurred_on: '2026-08-10', value: 5 }),
    event({ id: 'pe-l', goal_id: 'g-low', occurred_on: '2026-08-11', value: 99 }),
  ];
  const r = contextSnapshot.build({ me: ME, goals: [lowPriorityAtRisk, urgent], progressEvents: events, asOf: '2026-08-14' });
  assert.equal(r.current_progress_reading_metric, 'txn_count');
  assert.equal(r.current_progress_reading, 5);
});

test('a paused/deleted goal is never chosen as primary', () => {
  const paused = goal({ id: 'g-paused', status: 'paused', priority: 'urgent', metric: 'txn_count', progress_value: 999 });
  const active = goal({ id: 'g-active', status: 'active', priority: 'low', metric: 'earnings', progress_value: 42 });
  const events = [
    event({ id: 'pe-p', goal_id: 'g-paused', occurred_on: '2026-08-10', value: 999 }),
    event({ id: 'pe-a', goal_id: 'g-active', occurred_on: '2026-08-11', value: 42 }),
  ];
  const r = contextSnapshot.build({ me: ME, goals: [paused, active], progressEvents: events, asOf: '2026-08-14' });
  assert.equal(r.current_progress_reading_metric, 'earnings');
});

test('latest_achievement_summary/at reflects the most recent event across all goals', () => {
  const g1 = goal({ id: 'g-1', metric: 'txn_value' });
  const g2 = goal({ id: 'g-2', metric: 'txn_count' });
  const events = [
    event({ id: 'pe-1', goal_id: 'g-1', occurred_on: '2026-08-01', value: 10 }),
    event({ id: 'pe-2', goal_id: 'g-2', occurred_on: '2026-08-12', value: 3, unit: 'count' }),
  ];
  const r = contextSnapshot.build({ me: ME, goals: [g1, g2], progressEvents: events, asOf: '2026-08-14' });
  assert.equal(r.latest_achievement_at, '2026-08-12');
  assert.match(r.latest_achievement_summary, /txn_count/);
});

test('deleted/superseded events are ignored', () => {
  const g = goal();
  const events = [
    event({ occurred_on: '2026-08-12', value: 2, deleted_at: 999 }),
    event({ occurred_on: '2026-08-01', value: 1 }),
  ];
  const r = contextSnapshot.build({ me: ME, goals: [g], progressEvents: events, asOf: '2026-08-14' });
  assert.equal(r.current_progress_reading_at, '2026-08-01');
});

test('awards: only system_feed-sourced events populate it; in-app-only data is an explicit []', () => {
  const g = goal();
  const inAppOnly = [event({ occurred_on: '2026-08-01', source: 'manual' })];
  const r1 = contextSnapshot.build({ me: ME, goals: [g], progressEvents: inAppOnly, asOf: '2026-08-14' });
  assert.deepEqual(r1.awards, []);

  const withFeed = [
    event({ occurred_on: '2026-08-01', source: 'manual' }),
    event({ id: 'pe-award', occurred_on: '2026-08-05', source: 'system_feed', value: 1, note: 'Gold-tier award' }),
  ];
  const r2 = contextSnapshot.build({ me: ME, goals: [g], progressEvents: withFeed, asOf: '2026-08-14' });
  assert.equal(r2.awards.length, 1);
  assert.equal(r2.awards[0].label, 'Gold-tier award');
  assert.equal(r2.awards[0].source, 'system_feed');
});

test('rejects a non-ISO asOf', () => {
  assert.throws(() => contextSnapshot.build({ me: ME, goals: [], progressEvents: [], asOf: '08/14/2026' }));
});

test('requires `me`', () => {
  assert.throws(() => contextSnapshot.build({ goals: [], progressEvents: [], asOf: '2026-08-14' }));
});

test('snapshotChanged: no existing row -> always changed', () => {
  assert.equal(contextSnapshot.snapshotChanged(null, { current_progress_reading: 1 }), true);
});

test('snapshotChanged: identical comparable fields -> unchanged', () => {
  const row = {
    current_progress_reading: 1000,
    current_progress_reading_metric: 'txn_value',
    current_progress_reading_at: '2026-08-10',
    prior_progress_reading: null,
    prior_progress_reading_at: null,
    performance_trend_label: null,
    latest_achievement_summary: 'x',
    latest_achievement_at: '2026-08-10',
    context_completeness_score: 5,
    context_completeness_total: 8,
    awards: [],
    context_completeness_missing: ['tier'],
  };
  assert.equal(contextSnapshot.snapshotChanged(row, { ...row }), false);
});

test('snapshotChanged: a differing awards array counts as changed', () => {
  const oldRow = { current_progress_reading: 1, awards: [] };
  const newRow = { current_progress_reading: 1, awards: [{ label: 'x', awarded_on: '2026-08-01', source: 'system_feed' }] };
  assert.equal(contextSnapshot.snapshotChanged(oldRow, newRow), true);
});
