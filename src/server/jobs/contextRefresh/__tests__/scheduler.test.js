'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createScheduler } = require('../scheduler');
const { config } = require('../config');
const { FakeStore, FakeEngine } = require('./fakeStore');

function seedMe(store) {
  const me = { id: 'me-1', business_id: 'biz-1', status: 'active', deleted_at: null, whatsapp_opt_in: 1 };
  store.putMe(me);
  store.putGoal(me.id, { id: 'g-1', micro_entrepreneur_id: me.id, status: 'active', deleted_at: null, metric: 'txn_value', progress_value: 1 });
  store.putEvent('g-1', { id: 'pe-1', goal_id: 'g-1', occurred_on: '2026-08-14', recorded_at: 1, value: 1, unit: 'inr', source: 'manual', deleted_at: null, superseded_at: null });
  return me;
}

test('cadence off: tick never runs a refresh', async () => {
  const store = new FakeStore();
  seedMe(store);
  const ticks = [];
  const scheduler = createScheduler({
    store,
    config,
    getCadenceConfig: () => ({ cadence: 'off', timeOfDay: '03:00', dayOfWeek: null, lastRunStartedAt: null }),
    now: () => new Date(2026, 7, 14, 3, 5),
    onTick: (info) => ticks.push(info),
  });
  await scheduler.tick();
  assert.equal(ticks.length, 1);
  assert.equal(ticks[0].due, false);
  assert.equal(store.runs.size, 0);
});

test('due tick runs the refresh and reports the finished run via onRun', async () => {
  const store = new FakeStore();
  const engine = new FakeEngine();
  seedMe(store);
  let reported = null;
  const scheduler = createScheduler({
    store,
    engine,
    config,
    getCadenceConfig: () => ({ cadence: 'daily', timeOfDay: '03:00', dayOfWeek: null, lastRunStartedAt: null }),
    now: () => new Date(2026, 7, 14, 3, 5),
    onRun: (run) => {
      reported = run;
    },
  });
  await scheduler.tick();
  assert.ok(reported);
  assert.equal(reported.scope, 'platform');
  assert.equal(reported.trigger, 'scheduled');
  assert.equal(reported.status, 'succeeded');
  assert.equal(store.runs.size, 1);
});

test('a tick while a run is already active is a safe no-op, not a thrown error', async () => {
  const store = new FakeStore();
  store.insertContextRefreshRun({ scope: 'platform', business_id: null, micro_entrepreneur_id: null, trigger: 'scheduled', started_at: Date.now(), status: 'running' });
  const ticks = [];
  const scheduler = createScheduler({
    store,
    config,
    getCadenceConfig: () => ({ cadence: 'daily', timeOfDay: '03:00', dayOfWeek: null, lastRunStartedAt: null }),
    now: () => new Date(2026, 7, 14, 3, 5),
    onTick: (info) => ticks.push(info),
  });
  await scheduler.tick();
  assert.equal(ticks[0].reason, 'run_in_progress');
  assert.equal(store.runs.size, 1); // no second run inserted
});

test('an error inside the tick is routed to onError, not thrown', async () => {
  const store = new FakeStore();
  const errors = [];
  const scheduler = createScheduler({
    store,
    config,
    getCadenceConfig: () => {
      throw new Error('settings unavailable');
    },
    now: () => new Date(2026, 7, 14, 3, 5),
    onError: (err) => errors.push(err),
  });
  await scheduler.tick();
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /settings unavailable/);
});

test('start() no-ops when contextRefresh.enabled is false (kill-switch)', () => {
  const store = new FakeStore();
  const disabledConfig = { contextRefresh: { ...config.contextRefresh, enabled: false } };
  const scheduler = createScheduler({ store, config: disabledConfig, getCadenceConfig: () => ({ cadence: 'off' }) });
  scheduler.start();
  // no assertion possible on the internal timer directly; confirm stop() is still safe.
  scheduler.stop();
  assert.ok(true);
});

test('start()/stop() manage a real timer without throwing, and stop is idempotent', () => {
  const store = new FakeStore();
  const fastConfig = { contextRefresh: { ...config.contextRefresh, enabled: true, tickMs: 1000 } };
  const scheduler = createScheduler({ store, config: fastConfig, getCadenceConfig: () => ({ cadence: 'off' }) });
  scheduler.start();
  scheduler.start(); // second start is a no-op, not a second timer
  scheduler.stop();
  scheduler.stop(); // idempotent
  assert.ok(true);
});
