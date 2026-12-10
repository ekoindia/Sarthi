'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { runContextRefresh, RefreshInProgressError } = require('../runContextRefresh');
const { config } = require('../config');
const { FakeStore, FakeEngine } = require('./fakeStore');

function seedMe(store, over = {}) {
  const me = {
    id: 'me-1',
    business_id: 'biz-1',
    status: 'active',
    deleted_at: null,
    whatsapp_opt_in: 1,
    geo_state: 'MH',
    tier: 'gold',
    tenure_start: '2025-01-01',
    preferred_channel: 'whatsapp',
    ...over,
  };
  store.putMe(me);
  return me;
}

function seedGoalWithEvent(store, meId, over = {}) {
  const goal = {
    id: over.id || 'g-1',
    micro_entrepreneur_id: meId,
    status: 'active',
    deleted_at: null,
    priority: 'normal',
    pace_status: 'on_track',
    metric: 'txn_value',
    direction: 'increase',
    progress_value: 1000,
    ...over,
  };
  store.putGoal(meId, goal);
  store.putEvent(goal.id, {
    id: `pe-${goal.id}`,
    goal_id: goal.id,
    occurred_on: '2026-08-10',
    recorded_at: 1,
    value: goal.progress_value,
    unit: 'inr',
    source: 'manual',
    deleted_at: null,
    superseded_at: null,
  });
  return goal;
}

test('platform refresh: one ME builds a snapshot, marks its goal dirty, and closes succeeded', async () => {
  const store = new FakeStore();
  const engine = new FakeEngine();
  const me = seedMe(store);
  const goal = seedGoalWithEvent(store, me.id);

  const run = await runContextRefresh({ store, engine, config, asOf: '2026-08-14', scope: 'platform', trigger: 'manual' });

  assert.equal(run.status, 'succeeded');
  assert.equal(run.refreshed_count, 1);
  assert.equal(run.unchanged_count, 0);
  assert.equal(run.failed_count, 0);
  assert.deepEqual(run.failed_me_ids, []);
  assert.ok(run.finished_at >= run.started_at);

  const snapshot = store.getMeContextSnapshot(me.id);
  assert.equal(snapshot.current_progress_reading, 1000);
  assert.equal(snapshot.context_refresh_status, 'ok');
  assert.ok(snapshot.context_refreshed_at);

  assert.equal(engine.drainCalls.length, 1);
  assert.deepEqual(engine.drainCalls[0].ids, [goal.id]);
});

test('a second identical run is idempotent: unchanged, no re-plan triggered', async () => {
  const store = new FakeStore();
  const engine = new FakeEngine();
  const me = seedMe(store);
  seedGoalWithEvent(store, me.id);

  await runContextRefresh({ store, engine, config, asOf: '2026-08-14', scope: 'platform', trigger: 'manual' });
  const run2 = await runContextRefresh({ store, engine, config, asOf: '2026-08-15', scope: 'platform', trigger: 'manual' });

  assert.equal(run2.refreshed_count, 0);
  assert.equal(run2.unchanged_count, 1);
  assert.equal(engine.drainCalls.length, 1); // only the first run drained anything
});

test('one ME failing does not abort the run — per-ME isolation', async () => {
  const store = new FakeStore();
  const engine = new FakeEngine();
  const good = seedMe(store, { id: 'me-good' });
  seedGoalWithEvent(store, good.id, { id: 'g-good' });

  const bad = seedMe(store, { id: 'me-bad' });
  // mixed value_kind in one window throws inside the pure builder's aggregation path is
  // out of this track's scope (that's progress.js) — simulate a build-time failure the
  // way this track's own contract can: a goal referencing itself with no events but a
  // store read that throws.
  store.putGoal(bad.id, { id: 'g-bad', micro_entrepreneur_id: bad.id, status: 'active', deleted_at: null, metric: 'txn_value', progress_value: 1 });
  const originalList = store.listProgressEventsForGoal.bind(store);
  store.listProgressEventsForGoal = (goalId) => {
    if (goalId === 'g-bad') throw new Error('boom');
    return originalList(goalId);
  };

  const run = await runContextRefresh({ store, engine, config, asOf: '2026-08-14', scope: 'platform', trigger: 'manual' });

  assert.equal(run.status, 'partial');
  assert.equal(run.refreshed_count, 1);
  assert.equal(run.failed_count, 1);
  assert.deepEqual(run.failed_me_ids, ['me-bad']);

  const badSnapshot = store.getMeContextSnapshot('me-bad');
  assert.equal(badSnapshot.context_refresh_status, 'failed');
  assert.match(badSnapshot.context_refresh_error, /boom/);
});

test('a failed ME preserves its last-known field values, never a blank', async () => {
  const store = new FakeStore();
  const me = seedMe(store);
  seedGoalWithEvent(store, me.id);
  await runContextRefresh({ store, config, asOf: '2026-08-14', scope: 'platform', trigger: 'manual' });
  const before = store.getMeContextSnapshot(me.id);
  assert.equal(before.current_progress_reading, 1000);

  store.listProgressEventsForGoal = () => {
    throw new Error('upstream unavailable');
  };
  const run = await runContextRefresh({ store, config, asOf: '2026-08-15', scope: 'platform', trigger: 'manual' });
  assert.equal(run.failed_count, 1);

  const after = store.getMeContextSnapshot(me.id);
  assert.equal(after.current_progress_reading, 1000); // preserved, not wiped
  assert.equal(after.context_refresh_status, 'failed');
});

test('an overlapping in-progress run rejects with RefreshInProgressError', async () => {
  const store = new FakeStore();
  store.insertContextRefreshRun({ scope: 'platform', business_id: null, micro_entrepreneur_id: null, trigger: 'scheduled', started_at: Date.now(), status: 'running' });

  await assert.rejects(
    () => runContextRefresh({ store, config, asOf: '2026-08-14', scope: 'platform', trigger: 'manual' }),
    (err) => {
      assert.ok(err instanceof RefreshInProgressError);
      assert.equal(err.code, 'refresh_in_progress');
      return true;
    }
  );
});

test('business scope only enumerates that business\'s MEs', async () => {
  const store = new FakeStore();
  const a = seedMe(store, { id: 'me-a', business_id: 'biz-a' });
  seedGoalWithEvent(store, a.id, { id: 'g-a' });
  const b = seedMe(store, { id: 'me-b', business_id: 'biz-b' });
  seedGoalWithEvent(store, b.id, { id: 'g-b' });

  const run = await runContextRefresh({ store, config, asOf: '2026-08-14', scope: 'business', businessId: 'biz-a', trigger: 'manual' });
  assert.equal(run.refreshed_count, 1);
  assert.equal(store.getMeContextSnapshot('me-b'), null);
});

test('rejects a scope without its required id', async () => {
  const store = new FakeStore();
  await assert.rejects(() => runContextRefresh({ store, config, asOf: '2026-08-14', scope: 'business' }));
  await assert.rejects(() => runContextRefresh({ store, config, asOf: '2026-08-14', scope: 'micro_entrepreneur', businessId: 'biz-1' }));
});

test('runs without an engine still persist snapshots (snapshot-only mode)', async () => {
  const store = new FakeStore();
  const me = seedMe(store);
  seedGoalWithEvent(store, me.id);
  const run = await runContextRefresh({ store, config, asOf: '2026-08-14', scope: 'platform', trigger: 'manual' });
  assert.equal(run.status, 'succeeded');
  assert.ok(store.getMeContextSnapshot(me.id));
});

test('micro_entrepreneur scope refreshes only that partner, not others in the same business (AC1.7)', async () => {
  const store = new FakeStore();
  const a = seedMe(store, { id: 'me-a', business_id: 'biz-1' });
  seedGoalWithEvent(store, a.id, { id: 'g-a' });
  const b = seedMe(store, { id: 'me-b', business_id: 'biz-1' });
  seedGoalWithEvent(store, b.id, { id: 'g-b' });

  const run = await runContextRefresh({
    store,
    config,
    asOf: '2026-08-14',
    scope: 'micro_entrepreneur',
    businessId: 'biz-1',
    meId: 'me-a',
    trigger: 'manual',
  });

  assert.equal(run.refreshed_count, 1);
  assert.ok(store.getMeContextSnapshot('me-a'));
  assert.equal(store.getMeContextSnapshot('me-b'), null);
});

test('an entirely failing run is recorded as failed, not partial, and prior freshness is preserved (AC1.8)', async () => {
  const store = new FakeStore();
  const me = seedMe(store);
  seedGoalWithEvent(store, me.id);
  await runContextRefresh({ store, config, asOf: '2026-08-14', scope: 'platform', trigger: 'manual' });
  const before = store.getMeContextSnapshot(me.id);

  store.listProgressEventsForGoal = () => {
    throw new Error('upstream unavailable');
  };
  const run = await runContextRefresh({ store, config, asOf: '2026-08-15', scope: 'platform', trigger: 'manual' });

  assert.equal(run.status, 'failed');
  assert.equal(run.refreshed_count, 0);
  assert.equal(run.unchanged_count, 0);
  assert.equal(run.failed_count, 1);

  const after = store.getMeContextSnapshot(me.id);
  assert.equal(after.current_progress_reading, before.current_progress_reading);
  assert.equal(after.performance_trend_label, before.performance_trend_label);
  assert.equal(after.context_refresh_status, 'failed');
});

test('an unchanged refresh still advances context_refreshed_at (last-checked) even though content is identical (AC1.10)', async () => {
  const store = new FakeStore();
  const me = seedMe(store);
  seedGoalWithEvent(store, me.id);

  await runContextRefresh({ store, config, asOf: '2026-08-14', scope: 'platform', trigger: 'manual' });
  const first = store.getMeContextSnapshot(me.id);

  await new Promise((resolve) => setTimeout(resolve, 2));
  const run2 = await runContextRefresh({ store, config, asOf: '2026-08-15', scope: 'platform', trigger: 'manual' });
  const second = store.getMeContextSnapshot(me.id);

  assert.equal(run2.unchanged_count, 1);
  assert.equal(run2.refreshed_count, 0);
  assert.ok(second.context_refreshed_at > first.context_refreshed_at);
  assert.equal(second.context_refresh_status, 'ok');
});

test('a partner deactivated before a run is excluded entirely — no attempt, no change to their snapshot (AC1.12)', async () => {
  const store = new FakeStore();
  const engine = new FakeEngine();
  const active = seedMe(store, { id: 'me-active' });
  seedGoalWithEvent(store, active.id, { id: 'g-active' });
  const toDeactivate = seedMe(store, { id: 'me-deactivate' });
  seedGoalWithEvent(store, toDeactivate.id, { id: 'g-deactivate' });

  await runContextRefresh({ store, engine, config, asOf: '2026-08-14', scope: 'platform', trigger: 'manual' });
  const priorSnapshot = store.getMeContextSnapshot('me-deactivate');
  assert.ok(priorSnapshot);

  store.mes.get('me-deactivate').status = 'inactive';

  const run = await runContextRefresh({ store, engine, config, asOf: '2026-08-15', scope: 'platform', trigger: 'manual' });

  assert.equal(run.refreshed_count, 0); // only the already-unchanged active ME is enumerated
  assert.equal(run.unchanged_count, 1);
  assert.equal(run.failed_count, 0);
  assert.deepEqual(run.failed_me_ids, []);
  assert.deepEqual(store.getMeContextSnapshot('me-deactivate'), priorSnapshot); // untouched
});

test('a paused goal is not marked dirty even if it happens to change', async () => {
  const store = new FakeStore();
  const engine = new FakeEngine();
  const me = seedMe(store);
  seedGoalWithEvent(store, me.id, { id: 'g-paused', status: 'paused' });
  // paused goals are excluded from listActiveGoalsForMe, so this ME has no active goals
  // and is therefore not even enumerated — confirms the population matches dailySweep's.
  const run = await runContextRefresh({ store, engine, config, asOf: '2026-08-14', scope: 'platform', trigger: 'manual' });
  assert.equal(run.refreshed_count, 0);
  assert.equal(store.getMeContextSnapshot(me.id), null);
});
