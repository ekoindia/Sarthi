'use strict';

// The Context Refresh Job's single orchestration entry point — docs/JOB-PIPELINE-
// CHANGE.md §1 (F1) + §2.1's "internal entry point" contract. This is the one code path a
// scheduled tick (./scheduler.js), a manual "Run now", and `POST /agent/context-refresh`
// (once wired by the router track) all converge on, so there is exactly one refresh
// behavior to reason about.
//
// This module owns no persistence and no HTTP — it depends only on an injected `store`
// port and an optional injected `engine`, so it is fully testable standalone and wireable
// without editing this file. The required shapes:
//
//   store.listActiveMicroEntrepreneurs({ businessId?, meId? }) -> MicroEntrepreneur[]
//     "active" = not deleted, status='active', with >=1 active goal — the same
//     population agent/engine.js's dailySweep re-plans, so the two never disagree about
//     who is "in play" (docs/product/changes/JOB-PIPELINE-CHANGE.md §1.3). Ordered stably by
//     (business_id, id) so a run's `failed_me_ids` are deterministic.
//   store.listActiveGoalsForMe(meId) -> Goal[]
//   store.listProgressEventsForGoal(goalId) -> ProgressEvent[]
//     (identical shape/name to agent/ports/dataStore.js's existing method)
//   store.getMeContextSnapshot(meId) -> me_context_snapshot row | null
//     JSON columns (`awards`, `context_completeness_missing`) already parsed to JS values.
//   store.upsertMeContextSnapshot(row) -> me_context_snapshot row
//   store.insertContextRefreshRun(row) -> context_refresh_run row (with `id`)
//   store.updateContextRefreshRun(id, fields) -> context_refresh_run row
//   store.getActiveContextRefreshRun({ scope, businessId?, meId? }) -> run row | null
//     (an unfinished run whose scope overlaps the requested one — docs/JOB-PIPELINE-
//     CHANGE.md §1.7 "overlap guard"; the store owns the overlap query)
//
//   engine (optional) — agent/engine.js's AgentEngine instance (or anything with the same
//   two methods):
//     engine.markDirty(goalId)
//     engine.drain(asOf) -> Promise<any[]>
//   When omitted, the refresh still runs and persists snapshots/run history — it just
//   does not trigger a re-plan (useful for snapshot-only ops/testing).

const dates = require('../../agent/domain/dates');
const contextSnapshot = require('./contextSnapshot');
const completeness = require('./completeness');
const { config: defaultConfig } = require('./config');

const SCOPES = new Set(['platform', 'business', 'micro_entrepreneur']);

class RefreshInProgressError extends Error {
  constructor(activeRun) {
    super(`context refresh already in progress (run ${activeRun && activeRun.id})`);
    this.code = 'refresh_in_progress';
    this.activeRun = activeRun;
  }
}

function chunk(arr, size) {
  if (!size || size <= 0) return [arr];
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

function emptySnapshotDefaults(me) {
  return {
    micro_entrepreneur_id: me.id,
    business_id: me.business_id,
    current_progress_reading: null,
    current_progress_reading_metric: null,
    current_progress_reading_at: null,
    prior_progress_reading: null,
    prior_progress_reading_at: null,
    performance_trend_label: null,
    latest_achievement_summary: null,
    latest_achievement_at: null,
    awards: null,
    context_completeness_score: 0,
    context_completeness_total: 0,
    context_completeness_missing: null,
  };
}

/**
 * runContextRefresh(opts) -> Promise<context_refresh_run row>
 *
 * opts:
 *   store, engine       — see module header
 *   asOf                 'YYYY-MM-DD' (Business-local "today")
 *   scope                'platform' | 'business' | 'micro_entrepreneur'
 *   businessId, meId      required per scope, per docs/product/changes/API-CONTRACT-CHANGE.md §2.2
 *   trigger              'scheduled' | 'manual' (default 'manual')
 *   triggeredBy           actor id, or null for the scheduler
 *   config                defaults to ./config.js's config
 *
 * Throws RefreshInProgressError (code 'refresh_in_progress') if an overlapping run is
 * already active — never starts two runs for the same/overlapping scope concurrently.
 */
async function runContextRefresh(opts = {}) {
  const {
    store,
    engine = null,
    asOf,
    scope,
    businessId = null,
    meId = null,
    trigger = 'manual',
    triggeredBy = null,
    config = defaultConfig,
  } = opts;

  if (!store) throw new Error('runContextRefresh requires a store');
  if (!SCOPES.has(scope)) throw new Error(`runContextRefresh: invalid scope ${JSON.stringify(scope)}`);
  dates.assertIsoDate(asOf, 'asOf');
  if (scope === 'business' && !businessId) throw new Error('scope "business" requires businessId');
  if (scope === 'micro_entrepreneur' && (!businessId || !meId)) {
    throw new Error('scope "micro_entrepreneur" requires businessId and meId');
  }

  const activeRun = store.getActiveContextRefreshRun({ scope, businessId, meId });
  if (activeRun) throw new RefreshInProgressError(activeRun);

  const startedAt = Date.now();
  let run = store.insertContextRefreshRun({
    scope,
    business_id: scope === 'platform' ? null : businessId,
    micro_entrepreneur_id: scope === 'micro_entrepreneur' ? meId : null,
    trigger,
    triggered_by: triggeredBy,
    started_at: startedAt,
    status: 'running',
    refreshed_count: 0,
    unchanged_count: 0,
    failed_count: 0,
    failed_me_ids: [],
  });

  const mes = store.listActiveMicroEntrepreneurs({ businessId, meId });

  let refreshed = 0;
  let unchanged = 0;
  let failed = 0;
  const failedMeIds = [];
  const dirtyGoalIds = new Set();
  const cfg = config.contextRefresh;

  for (const batch of chunk(mes, cfg.batchSize)) {
    for (const me of batch) {
      let existingSnapshot = null;
      try {
        existingSnapshot = store.getMeContextSnapshot(me.id);
        const goals = store.listActiveGoalsForMe(me.id) || [];
        const events = goals.flatMap((g) => store.listProgressEventsForGoal(g.id) || []);
        const built = contextSnapshot.build({
          me,
          goals,
          progressEvents: events,
          existingSnapshot,
          asOf,
          source: cfg.source,
        });
        const comp = completeness.check(built, me, {
          requiredFields: cfg.requiredFields,
          hardRequiredFields: cfg.hardRequiredFields,
          threshold: cfg.completenessThreshold,
        });

        const nowTs = Date.now();
        const row = {
          ...built,
          context_completeness_score: comp.score,
          context_completeness_total: comp.total,
          context_completeness_missing: comp.missing,
          context_refreshed_at: nowTs,
          context_refresh_status: 'ok',
          context_refresh_error: null,
        };

        const isChanged = contextSnapshot.snapshotChanged(existingSnapshot, row);
        store.upsertMeContextSnapshot(row);

        if (isChanged) {
          refreshed += 1;
          for (const g of goals) {
            if (!g.deleted_at && g.status === 'active') dirtyGoalIds.add(g.id);
          }
        } else {
          unchanged += 1;
        }
      } catch (err) {
        failed += 1;
        failedMeIds.push(me.id);
        // Preserve last-known field values — never a blank masquerading as fresh
        // (docs/product/changes/JOB-PIPELINE-CHANGE.md §1.7). Merge over whatever we had, if anything.
        store.upsertMeContextSnapshot({
          ...(existingSnapshot || emptySnapshotDefaults(me)),
          micro_entrepreneur_id: me.id,
          business_id: me.business_id,
          context_refresh_status: 'failed',
          context_refresh_error: String((err && err.message) || err),
        });
      }
    }
    run = store.updateContextRefreshRun(run.id, {
      refreshed_count: refreshed,
      unchanged_count: unchanged,
      failed_count: failed,
      failed_me_ids: failedMeIds,
    });
  }

  const status = failed === 0 ? 'succeeded' : refreshed + unchanged > 0 ? 'partial' : 'failed';
  run = store.updateContextRefreshRun(run.id, {
    status,
    finished_at: Date.now(),
    refreshed_count: refreshed,
    unchanged_count: unchanged,
    failed_count: failed,
    failed_me_ids: failedMeIds,
  });

  if (engine && dirtyGoalIds.size > 0) {
    for (const goalId of dirtyGoalIds) engine.markDirty(goalId);
    await engine.drain(asOf);
  }

  return run;
}

module.exports = { runContextRefresh, RefreshInProgressError };
