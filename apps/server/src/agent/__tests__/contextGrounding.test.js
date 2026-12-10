'use strict';

// Tests mapped directly to the NUMBERED acceptance criteria in
// docs/product/changes/ACCEPTANCE-CHANGE.md for the three context-grounded-planning capabilities
// (Scheduled Context Refresh Job / Context-Grounded Rationale / Context Completeness Gate).
// Unit + integration only — no server, no browser (this worktree is isolated; e2e specs for
// the UI-only criteria are written separately under __tests__/e2e/ and are NOT run here).

const test = require('node:test');
const assert = require('node:assert/strict');
const { InMemoryDataStore } = require('../ports/dataStore');
const { AgentEngine } = require('../engine');
const { planGoal } = require('../planner');
const completenessLib = require('../domain/completeness');
const evidenceLib = require('../domain/evidence');
const { isDue, nextRunAt } = require('../contextRefreshJob');
const { business, me, product, monthlyGoal, oneTimeGoal, progressEvent, seededStore } = require('./fixtures');

// A store with two active MEs (M1, M2), each with one active monthly goal, used by the
// context-refresh-job tests below (Capability 1).
function twoMeStore() {
  const store = new InMemoryDataStore();
  store.putBusiness(business());
  store.putProduct(product());
  store.putMe(me({ id: 'M1' }));
  store.putMe(me({ id: 'M2', external_ref: 'ME-AEPS-20000', phone_e164: '+919000000002', email: 'anita@example.in' }));
  store.putGoal(monthlyGoal({ id: 'G1', micro_entrepreneur_id: 'M1' }));
  store.putGoal(monthlyGoal({ id: 'G2', micro_entrepreneur_id: 'M2', product_activity_id: 'P1' }));
  store.putProgressEvent(progressEvent({ id: 'E1', goal_id: 'G1', micro_entrepreneur_id: 'M1', value: 20000 }));
  store.putProgressEvent(progressEvent({ id: 'E2', goal_id: 'G2', micro_entrepreneur_id: 'M2', value: 25000 }));
  return store;
}

// =======================================================================================
// Capability 1 — Scheduled Context Refresh Job
// =======================================================================================

test('AC1.2: enabling a Daily cadence schedules a future run at the configured time-of-day', () => {
  const cfg = { cadence: 'daily', timeOfDay: '03:00' };
  const off = { cadence: 'off' };
  assert.equal(nextRunAt(off, null, Date.now()), null, 'cadence off never schedules a run');

  const from = Date.parse('2026-08-01T00:00:00');
  const next = nextRunAt(cfg, null, from);
  assert.ok(next > from, 'the next run is scheduled in the future');
  assert.equal(isDue(cfg, null, next - 1), false, 'not yet due one ms before the scheduled time');
  assert.equal(isDue(cfg, null, next), true, 'due at/after the scheduled time');

  // Once a run has happened at `next`, the following run is one day later (not the same slot).
  const after = nextRunAt(cfg, next, next);
  assert.ok(after > next, 'next run after a completed run advances forward');
  assert.equal(Math.round((after - next) / (24 * 60 * 60 * 1000)), 1, 'daily cadence advances by exactly one day');
});

test('AC1.3: a successful run updates freshness for every active partner', async () => {
  const store = twoMeStore();
  const eng = new AgentEngine({ store });

  assert.equal(store.getContextSnapshot('M1'), null, 'no snapshot before the job has ever run');
  const run = await eng.refreshContext('2026-08-14', { scope: 'platform' });

  assert.equal(run.status, 'succeeded');
  assert.equal(run.refreshed_count, 2, 'both active partners refreshed');
  for (const meId of ['M1', 'M2']) {
    const snap = store.getContextSnapshot(meId);
    assert.ok(snap, `${meId} has a snapshot after the run`);
    assert.ok(snap.context_refreshed_at, `${meId}'s freshness timestamp is set`);
    assert.equal(snap.current_progress_reading > 0, true);
  }
});

test('AC1.4: run history retains only the last 5 runs, each with counts', async () => {
  const store = twoMeStore();
  const eng = new AgentEngine({ store });
  for (let i = 0; i < 6; i += 1) {
    await eng.refreshContext('2026-08-14', { scope: 'platform' });
  }
  const history = store.listContextRefreshRuns({ limit: 5 });
  assert.equal(history.length, 5, 'exactly 5 most recent runs are kept in the read surface');
  for (const r of history) {
    assert.equal(r.status, 'succeeded');
    assert.equal(r.refreshed_count + r.unchanged_count, 2, 'each run row carries its refreshed/unchanged counts');
  }
});

test('AC1.5/AC1.6: "Run now" runs immediately; a second run while one is in progress is rejected, never concurrent', async () => {
  const store = twoMeStore();
  const eng = new AgentEngine({ store });

  const run = await eng.refreshContext('2026-08-14', { scope: 'platform', trigger: 'manual' });
  assert.equal(run.status, 'succeeded', 'Run now executes out-of-band and completes');

  // Simulate a run already in progress (the overlap guard the engine consults).
  store.insertContextRefreshRun({ scope: 'platform', trigger: 'scheduled', status: 'running' });
  await assert.rejects(
    () => eng.refreshContext('2026-08-14', { scope: 'platform', trigger: 'manual' }),
    (err) => err.code === 'refresh_in_progress',
    'a second trigger while one is running is rejected with a clear status, not run concurrently'
  );
});

test('AC1.7: per-partner "Refresh now" updates only that partner', async () => {
  const store = twoMeStore();
  const eng = new AgentEngine({ store });

  const run = await eng.refreshContext('2026-08-14', { meId: 'M1', scope: 'micro_entrepreneur' });
  assert.equal(run.scope, 'micro_entrepreneur');
  assert.ok(store.getContextSnapshot('M1'), 'the targeted partner is refreshed');
  assert.equal(store.getContextSnapshot('M2'), null, 'the other partner is untouched');
  assert.equal(store.listContextRefreshRuns().length, 1, 'only the per-partner run is recorded');
});

test('AC1.8: total upstream failure records the run as Failed and preserves prior freshness data', async () => {
  const store = twoMeStore();
  const eng = new AgentEngine({ store });
  await eng.refreshContext('2026-08-14', { scope: 'platform' });
  const before = store.getContextSnapshot('M1');

  const original = store.listAllGoals.bind(store);
  store.listAllGoals = () => {
    throw new Error('upstream source unavailable');
  };
  const run = await eng.refreshContext('2026-08-15', { scope: 'platform' });
  store.listAllGoals = original;

  assert.equal(run.status, 'failed', 'a run that fails for every partner is Failed, not Partial');
  assert.equal(run.refreshed_count, 0);
  assert.equal(run.failed_count, 2);
  const after = store.getContextSnapshot('M1');
  assert.equal(after.current_progress_reading, before.current_progress_reading, 'prior freshness data preserved unchanged');
  assert.equal(after.context_refresh_status, 'failed', 'the badge reads stale/failed, never a false fresh');
});

test('AC1.9: a partial failure (some partners error) is distinguished from a total failure', async () => {
  const store = twoMeStore();
  const eng = new AgentEngine({ store });

  const original = store.listProgressEventsForGoal.bind(store);
  store.listProgressEventsForGoal = (goalId) => {
    if (goalId === 'G2') throw new Error('upstream error for this partner only');
    return original(goalId);
  };
  const run = await eng.refreshContext('2026-08-14', { scope: 'platform' });
  store.listProgressEventsForGoal = original;

  assert.equal(run.status, 'partial', 'recorded as Partial, not Failed');
  assert.equal(run.refreshed_count, 1);
  assert.equal(run.failed_count, 1);
  assert.deepEqual(run.failed_me_ids, ['M2']);
  assert.ok(store.getContextSnapshot('M1'), 'the successful partner shows fresh');
});

test('AC1.10: unchanged upstream data still advances "last checked", counted as unchanged not failed', async () => {
  const store = twoMeStore();
  const eng = new AgentEngine({ store });
  const run1 = await eng.refreshContext('2026-08-14', { scope: 'platform' });
  const firstTs = store.getContextSnapshot('M1').context_refreshed_at;

  const run2 = await eng.refreshContext('2026-08-14', { scope: 'platform' }); // same data, no new events
  const secondTs = store.getContextSnapshot('M1').context_refreshed_at;

  assert.equal(run1.refreshed_count, 2);
  assert.equal(run2.unchanged_count, 2, 'no data changed, so both partners are unchanged, not failed');
  assert.equal(run2.failed_count, 0);
  assert.ok(secondTs > firstTs, 'refreshed_at still advances on an unchanged read');
});

test('AC1.11: a partner with no refresh history reads as unknown (null), never a fabricated fresh/stale', () => {
  const store = twoMeStore();
  assert.equal(store.getContextSnapshot('M1'), null, 'pre-rollout / never-run renders as an explicit unknown, not a badge value');
});

test('AC1.12: a deactivated partner is excluded entirely from a scheduled run', async () => {
  const store = twoMeStore();
  store.getMe('M2').status = 'inactive';
  const eng = new AgentEngine({ store });
  const run = await eng.refreshContext('2026-08-14', { scope: 'platform' });

  assert.equal(run.refreshed_count, 1, 'only the active partner is refreshed');
  assert.ok(store.getContextSnapshot('M1'));
  assert.equal(store.getContextSnapshot('M2'), null, 'no refresh attempt, no snapshot for the deactivated partner');
});

test('AC1.13: a context refresh alone does not retroactively alter an already-generated plan', async () => {
  const store = twoMeStore();
  const eng = new AgentEngine({ store });

  eng.markDirty('G1');
  const [first] = await eng.drain('2026-08-14');
  assert.equal(first.decision, 'proceed');
  const versionAfterPlan = store.getCurrentPlan('G1').version;
  const rationaleAfterPlan = store.getCurrentPlan('G1').rationale;

  // New progress recorded, then a context refresh runs — but nobody drained the dirty queue.
  store.putProgressEvent(progressEvent({ id: 'E1b', goal_id: 'G1', micro_entrepreneur_id: 'M1', value: 48000, occurred_on: '2026-08-13' }));
  await eng.refreshContext('2026-08-14', { scope: 'platform' });

  const plan = store.getCurrentPlan('G1');
  assert.equal(plan.version, versionAfterPlan, 'the existing plan version is unchanged by the refresh itself');
  assert.equal(plan.rationale, rationaleAfterPlan, 'plan content is untouched until the next planning cycle drains it');
});

// =======================================================================================
// Capability 2 — Context-Grounded Plan Generation with Rationale
// =======================================================================================

function groundableMe(over = {}) {
  return me({
    tier: 'gold',
    geo_state: 'Bihar',
    geo_city: 'Patna',
    tenure_start: '2025-01-01',
    latest_achievement_summary: 'Top performer, July 2026',
    ...over,
  });
}

test('AC2.1: a grounded plan cites at least one real evidence field', async () => {
  const store = seededStore({ me: groundableMe() });
  store.putGoal(monthlyGoal());
  store.putProgressEvent(progressEvent({ value: 30000 }));
  const r = await planGoal(store, 'G-AEPS-88', { asOf: '2026-08-14' });

  assert.equal(r.decision, 'proceed');
  assert.ok(r.grounded_in.length >= 1, 'at least one typed EvidenceChip citation');
  assert.ok(r.grounded_in.every((c) => typeof c.signal === 'string' && c.signal.length > 0), 'chips are typed, not free text');
  assert.ok(r.cited_signal, 'the nudge carries a single dominant driving chip');
});

test('AC2.3: "grounded (n)" reflects distinct plan-level citations only — a nudge-level citation of an already-counted signal does not inflate it', async () => {
  const store = seededStore({ me: groundableMe() });
  store.putGoal(monthlyGoal());
  store.putProgressEvent(progressEvent({ id: 'e1', value: 20000, occurred_on: '2026-08-05' }));
  store.putProgressEvent(progressEvent({ id: 'e2', value: 30000, occurred_on: '2026-08-11' }));
  const r = await planGoal(store, 'G-AEPS-88', { asOf: '2026-08-14' });

  assert.equal(r.decision, 'proceed');
  const distinctSignals = new Set(r.grounded_in.map((c) => c.signal));
  assert.equal(r.grounded_count, distinctSignals.size, 'grounded_count is exactly the distinct plan-level citation count');
  assert.ok(distinctSignals.has(r.cited_signal.signal), 'the nudge cites one of those same signals, not a new one');
});

test('AC2.4: no fabricated citations — a field empty at generation time never earns a chip', async () => {
  const sparse = me({ tier: null, geo_state: null, geo_city: null, tenure_start: null, latest_achievement_summary: null, awards: null });
  const store = seededStore({ me: sparse });
  store.putGoal(monthlyGoal());
  store.putProgressEvent(progressEvent({ value: 30000 }));
  const r = await planGoal(store, 'G-AEPS-88', { asOf: '2026-08-14' });

  assert.equal(r.decision, 'proceed');
  const signals = r.grounded_in.map((c) => c.signal);
  assert.ok(!signals.includes('location'), 'no location field populated → no location chip');
  assert.ok(!signals.includes('tier'), 'no tier populated → no tier chip');
  assert.ok(!signals.includes('tenure'), 'no tenure_start populated → no tenure chip');
  assert.ok(!signals.includes('award'), 'no achievement/award populated → no award chip');
});

test('AC2.5: a trend citation with no prior reading renders point-in-time, never a fabricated delta', () => {
  const progress = {
    trend: { last_delta: 5000, flat: false, days_since_last_event: 1, last_event_id: 'e1' },
    event_count: 1, // exactly one reading — nothing to diff against
    unit: 'inr',
    progress_pct: 40,
    pace_status: 'on_track',
    last_event_on: '2026-08-13',
  };
  const context = evidenceLib.buildContextTier(me(), progress, null);
  const chips = evidenceLib.buildEvidenceChips(context, progress);
  const trendChip = chips.find((c) => c.signal === 'performance_trend');

  assert.ok(trendChip, 'the single reading still earns a point-in-time trend chip');
  assert.equal(trendChip.delta, null, 'no delta is fabricated without a prior reading to diff against');
  assert.ok(!/[+-]/.test(trendChip.label), 'label carries no movement figure');
});

test('AC2.6: a generic-fallback plan carries zero per-partner citations, even with a populated profile', async () => {
  const richMe = groundableMe();
  const store = seededStore({
    business: { context_completeness_policy: 'generic' },
    // Sparse on purpose despite tier/location/tenure being set: no contactable channel and no
    // achievement/channel-pref fields, so the 6-of-8 threshold still fails and the gate falls
    // back to generic — proving the zero-citation rule holds even though SOME fields ARE set.
    me: { ...richMe, sms_opt_in: false, whatsapp_opt_in: false, email_opt_in: false, call_opt_in: false },
  });
  store.putGoal(monthlyGoal());
  store.putProgressEvent(progressEvent({ value: 30000 }));
  const r = await planGoal(store, 'G-AEPS-88', { asOf: '2026-08-14' });

  assert.equal(r.decision, 'proceed');
  assert.equal(r.is_generic_fallback, true);
  assert.equal(r.grounded_in.length, 0, 'no EvidenceChip citations on a generic-fallback plan');
  assert.equal(r.cited_signal, null);
  assert.match(r.plan.rationale, /Generic plan/, 'the plan is honestly labelled generic');
});

test('AC2.7: a pre-change plan (no citation data) stores/renders with safe, non-fabricated defaults', () => {
  const store = seededStore();
  store.putGoal(monthlyGoal());
  // Simulate a legacy row written before this feature shipped — no grounded_in/is_generic_fallback supplied.
  const legacyPlan = store.insertPlan({
    business_id: 'B1',
    goal_id: 'G-AEPS-88',
    micro_entrepreneur_id: 'M1',
    version: 1,
    status: 'running',
    planned_for: '2026-07-01',
    rationale: 'Pre-change plain-prose rationale.',
    recommended_channel: 'sms',
  });

  assert.deepEqual(legacyPlan.grounded_in, [], 'no fabricated citations appear for a pre-change plan');
  assert.equal(legacyPlan.is_generic_fallback, false, 'not mistaken for a generic-fallback plan either');
  assert.equal(legacyPlan.rationale, 'Pre-change plain-prose rationale.', 'original rationale renders unchanged');
});

test('AC2.8: citations are additive — the existing Nudge.why real-data citation rule still holds', async () => {
  const store = seededStore({ me: groundableMe() });
  store.putGoal(monthlyGoal());
  store.putProgressEvent(progressEvent({ value: 30000 }));
  const r = await planGoal(store, 'G-AEPS-88', { asOf: '2026-08-14' });

  assert.equal(r.decision, 'proceed');
  assert.match(r.nudge.why, /30,000/, 'why still cites the real progress figure');
  assert.ok(r.grounded_in.length >= 1, 'citations are additive on top of, not a substitute for, why');
});

// =======================================================================================
// Capability 3 — Context Completeness Gate
// =======================================================================================

function completeMe(over = {}) {
  return me({
    tier: 'gold',
    geo_state: 'Bihar',
    tenure_start: '2025-01-01',
    achievement_state: 'none yet',
    preferred_channel: 'sms',
    ...over,
  });
}

test('AC3.1: a complete-context partner is unaffected — the existing park/proceed gate governs exactly as before', async () => {
  const store = seededStore({
    business: { context_completeness_policy: 'block' },
    me: completeMe(),
  });
  store.putGoal(monthlyGoal());
  store.putProgressEvent(progressEvent({ id: 'e1', value: 20000, occurred_on: '2026-08-05' }));
  store.putProgressEvent(progressEvent({ id: 'e2', value: 30000, occurred_on: '2026-08-11' }));
  const r = await planGoal(store, 'G-AEPS-88', { asOf: '2026-08-14' });

  assert.equal(r.context_completeness.complete, true, '6-of-8 with both hard fields present passes silently');
  assert.equal(r.decision, 'proceed', 'the five-rule park/proceed gate governs the outcome exactly as before');
});

test('AC3.2: a below-threshold partner under Block policy is blocked — no Nudge, plan marked blocked/failed', async () => {
  const store = seededStore({
    business: { context_completeness_policy: 'block' },
    me: me({ tier: null, geo_state: null, tenure_start: null, achievement_state: null, preferred_channel: null }),
  });
  store.putGoal(monthlyGoal());
  // No progress events at all → hard-required current_progress_reading is also missing.
  const r = await planGoal(store, 'G-AEPS-88', { asOf: '2026-08-14' });

  assert.equal(r.decision, 'failed');
  assert.equal(r.plan.status, 'failed');
  assert.equal(r.withheldReason, 'context_incomplete');
  assert.equal(r.nudge, null, 'no partial or fake plan body is generated');
  assert.ok(r.context_incomplete);
});

test('AC3.3: a below-threshold partner under Generic-fallback policy gets a labelled generic plan, no citations', async () => {
  const store = seededStore({
    business: { context_completeness_policy: 'generic' },
    me: me({ tier: null, geo_state: null, tenure_start: null, achievement_state: null, preferred_channel: null }),
  });
  store.putGoal(monthlyGoal());
  store.putProgressEvent(progressEvent({ value: 30000 }));
  const r = await planGoal(store, 'G-AEPS-88', { asOf: '2026-08-14' });

  assert.equal(r.decision, 'proceed');
  assert.equal(r.is_generic_fallback, true);
  assert.equal(r.grounded_in.length, 0);
  assert.match(r.plan.rationale, /Generic plan/);
});

test('AC3.4: hard-required fields block regardless of an otherwise-passing 6/8 count', async () => {
  // 7 of 8 soft/optional fields present, but the hard-required contactable channel is missing.
  const store = seededStore({
    business: { context_completeness_policy: 'block' },
    me: completeMe({ sms_opt_in: false, whatsapp_opt_in: false, email_opt_in: false, call_opt_in: false }),
  });
  store.putGoal(monthlyGoal());
  store.putProgressEvent(progressEvent({ id: 'e1', value: 20000, occurred_on: '2026-08-05' }));
  store.putProgressEvent(progressEvent({ id: 'e2', value: 30000, occurred_on: '2026-08-11' }));
  const r = await planGoal(store, 'G-AEPS-88', { asOf: '2026-08-14' });

  assert.equal(r.context_completeness.hard_missing.includes('contactable_channel'), true);
  assert.equal(r.decision, 'failed', 'blocked despite a high field count, because a hard-required field is missing');
});

test('AC3.8: fixing the missing context re-plans normally next cycle, with no manual unblock step', async () => {
  const store = seededStore({
    business: { context_completeness_policy: 'block' },
    me: me({ tier: null, geo_state: null, tenure_start: null, achievement_state: null, preferred_channel: null }),
  });
  store.putGoal(monthlyGoal());
  const blocked = await planGoal(store, 'G-AEPS-88', { asOf: '2026-08-14' });
  assert.equal(blocked.decision, 'failed');

  // Operator/refresh fixes the profile + adds a progress reading — no separate "unblock" call.
  Object.assign(store.getMe('M1'), completeMe());
  store.putProgressEvent(progressEvent({ value: 30000 }));
  const fixed = await planGoal(store, 'G-AEPS-88', { asOf: '2026-08-15' });

  assert.equal(fixed.decision, 'proceed', 'regenerated normally once context is complete');
  assert.ok(fixed.grounded_in.length >= 1, 'grounded per capability 2, not still blocked');
});

test('AC3.10: per-Goal evaluation for a multi-Goal partner — one sufficient, one insufficient, no cross-contamination', async () => {
  const store = seededStore({
    business: { context_completeness_policy: 'block' },
    // 4 shared ME-level fields present (contactable, location, tier, tenure); achievement_state
    // and channel-preference are deliberately absent — completeness for each Goal then hinges
    // on that Goal's OWN progress-reading count (fields 5/6), not on anything shared.
    me: me({ geo_state: 'Bihar', tier: 'gold', tenure_start: '2025-01-01', achievement_state: null, preferred_channel: null }),
  });
  store.putGoal(monthlyGoal({ id: 'G-SUFFICIENT' }));
  store.putGoal(oneTimeGoal({ id: 'G-INSUFFICIENT', due_date: '2026-08-30' }));
  store.putProgressEvent(progressEvent({ id: 'e1', goal_id: 'G-SUFFICIENT', value: 20000, occurred_on: '2026-08-05' }));
  store.putProgressEvent(progressEvent({ id: 'e2', goal_id: 'G-SUFFICIENT', value: 30000, occurred_on: '2026-08-11' }));
  // G-INSUFFICIENT has zero progress events.

  const sufficient = await planGoal(store, 'G-SUFFICIENT', { asOf: '2026-08-14' });
  const insufficient = await planGoal(store, 'G-INSUFFICIENT', { asOf: '2026-08-14' });

  assert.equal(sufficient.decision, 'proceed', 'the Goal with its own progress readings passes the gate');
  assert.equal(insufficient.decision, 'failed', 'the Goal missing its own current-period reading is blocked');
  assert.equal(insufficient.withheldReason, 'context_incomplete');
});

test('AC3.11: completeness is presence-based, independent of freshness', () => {
  const complete = completeMe();
  const presence = completenessLib.derivePresence(complete, {
    progress: { event_count: 2 },
    eligibleForContact: ['sms'],
  });
  const evalNow = completenessLib.evaluate(presence);
  // Freshness (context_refreshed_at vs. cadence) is not an input to derivePresence/evaluate at
  // all — an arbitrarily stale/absent snapshot timestamp cannot change the completeness reading.
  assert.equal(evalNow.complete, true, 'all required fields present → complete regardless of any freshness signal');
});

test('AC3.12: an explicit "no awards yet" satisfies the achievement field; a never-evaluated field does not', () => {
  const withExplicitNone = me({ achievement_state: 'none yet' });
  const neverChecked = me({ achievement_state: undefined, latest_achievement_summary: undefined, awards: undefined });

  const presentWithNone = completenessLib.derivePresence(withExplicitNone, { progress: { event_count: 1 } });
  const presentNeverChecked = completenessLib.derivePresence(neverChecked, { progress: { event_count: 1 } });

  assert.ok(presentWithNone.has('achievement_state'), '"no awards yet" counts as populated/satisfied');
  assert.ok(!presentNeverChecked.has('achievement_state'), 'never having evaluated the field leaves it missing, distinctly');
});
