'use strict';

// Assembly wiring for the Scheduled Context Refresh Job (apps/server/src/jobs/contextRefresh).
// This is the bootstrap-layer seam the job's own module headers point at ("the in-process
// scheduler — wired in apps/server/src/index.js — outside this track"): it supplies the two
// dependencies the job is written to be injected with, backed by the app's single
// node:sqlite connection —
//
//   • a PLATFORM-WIDE `store` port implementing exactly the shape documented at the top of
//     jobs/contextRefresh/runContextRefresh.js (cross-business, unlike the per-Business
//     agent/ports/sqliteDataStore which the manual /agent/context-refresh route uses); and
//   • `getCadenceConfig()`, read from the operator-set app_setting keys (falling back to
//     'off', so the timer is inert until an operator configures a cadence).
//
// It reimplements NONE of the job's logic — it only translates the running app's db +
// settings into the shapes jobs/contextRefresh already expects, then constructs the
// scheduler through the track's public surface (so every module in that track, incl.
// freshness.js, becomes reachable from the app entry). Per the job's design the scheduled
// platform run is snapshot-only (no engine injected): the manual, per-Business refresh
// (agent/router.js POST /agent/context-refresh) is the path that also re-plans.

const crypto = require('node:crypto');
const contextRefresh = require('./jobs/contextRefresh');
const settings = require('./settings');

function parseJson(v) {
  if (v == null) return null;
  try {
    return JSON.parse(v);
  } catch {
    return null;
  }
}

// A platform-scoped adapter over the raw db handle satisfying the runContextRefresh store
// port. Every method mirrors the SQL the per-Business store (agent/ports/sqliteDataStore)
// already uses, minus the single-Business WHERE clause so the scheduler can sweep the whole
// platform, and with the array<->TEXT (de)serialization the pure snapshot module leaves to
// its persistence adapter.
function createPlatformContextStore(db) {
  const now = () => Date.now();

  function getMeContextSnapshot(meId) {
    const row = db
      .prepare('SELECT * FROM me_context_snapshot WHERE micro_entrepreneur_id = ?')
      .get(meId);
    if (!row) return null;
    row.awards = parseJson(row.awards);
    row.context_completeness_missing = parseJson(row.context_completeness_missing);
    return row;
  }

  function getContextRefreshRun(id) {
    const row = db.prepare('SELECT * FROM context_refresh_run WHERE id = ?').get(id);
    if (row && row.failed_me_ids) row.failed_me_ids = parseJson(row.failed_me_ids);
    return row || null;
  }

  return {
    // active ME (status='active', not deleted) with >=1 active goal — the same population
    // the daily sweep re-plans — ordered by (business_id, id) for deterministic failed_me_ids.
    listActiveMicroEntrepreneurs({ businessId = null, meId = null } = {}) {
      return db
        .prepare(
          `SELECT m.* FROM micro_entrepreneur m
             WHERE m.status = 'active' AND m.deleted_at IS NULL
               AND (? IS NULL OR m.business_id = ?)
               AND (? IS NULL OR m.id = ?)
               AND EXISTS (
                 SELECT 1 FROM goal g
                  WHERE g.micro_entrepreneur_id = m.id
                    AND g.status = 'active' AND g.deleted_at IS NULL
               )
             ORDER BY m.business_id, m.id`
        )
        .all(businessId, businessId, meId, meId);
    },

    listActiveGoalsForMe(meId) {
      return db
        .prepare(
          "SELECT * FROM goal WHERE micro_entrepreneur_id = ? AND status = 'active' AND deleted_at IS NULL"
        )
        .all(meId);
    },

    listProgressEventsForGoal(goalId) {
      return db.prepare('SELECT * FROM progress_event WHERE goal_id = ?').all(goalId);
    },

    getMeContextSnapshot,

    // Idempotent 1:1 upsert. The row is the pure snapshot module's output (JS-native arrays
    // for awards / missing), so serialize those to TEXT here; created_at is preserved across
    // updates by simply not overwriting it.
    upsertMeContextSnapshot(row) {
      const ts = now();
      db.prepare(
        `INSERT INTO me_context_snapshot (
           micro_entrepreneur_id, business_id, current_progress_reading, current_progress_reading_metric,
           current_progress_reading_at, prior_progress_reading, prior_progress_reading_at,
           performance_trend_label, latest_achievement_summary, latest_achievement_at, awards,
           context_completeness_score, context_completeness_total, context_completeness_missing,
           context_refreshed_at, context_refresh_status, context_refresh_source, context_refresh_error,
           created_at, updated_at
         ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(micro_entrepreneur_id) DO UPDATE SET
           current_progress_reading = excluded.current_progress_reading,
           current_progress_reading_metric = excluded.current_progress_reading_metric,
           current_progress_reading_at = excluded.current_progress_reading_at,
           prior_progress_reading = excluded.prior_progress_reading,
           prior_progress_reading_at = excluded.prior_progress_reading_at,
           performance_trend_label = excluded.performance_trend_label,
           latest_achievement_summary = excluded.latest_achievement_summary,
           latest_achievement_at = excluded.latest_achievement_at,
           awards = excluded.awards,
           context_completeness_score = excluded.context_completeness_score,
           context_completeness_total = excluded.context_completeness_total,
           context_completeness_missing = excluded.context_completeness_missing,
           context_refreshed_at = excluded.context_refreshed_at,
           context_refresh_status = excluded.context_refresh_status,
           context_refresh_source = excluded.context_refresh_source,
           context_refresh_error = excluded.context_refresh_error,
           updated_at = excluded.updated_at`
      ).run(
        row.micro_entrepreneur_id,
        row.business_id,
        row.current_progress_reading ?? null,
        row.current_progress_reading_metric ?? null,
        row.current_progress_reading_at ?? null,
        row.prior_progress_reading ?? null,
        row.prior_progress_reading_at ?? null,
        row.performance_trend_label ?? null,
        row.latest_achievement_summary ?? null,
        row.latest_achievement_at ?? null,
        row.awards == null ? null : JSON.stringify(row.awards),
        row.context_completeness_score || 0,
        row.context_completeness_total || 0,
        row.context_completeness_missing == null ? null : JSON.stringify(row.context_completeness_missing),
        row.context_refreshed_at ?? null,
        row.context_refresh_status || 'ok',
        row.context_refresh_source || 'in_app',
        row.context_refresh_error ?? null,
        ts,
        ts
      );
      return getMeContextSnapshot(row.micro_entrepreneur_id);
    },

    insertContextRefreshRun(row) {
      const ts = now();
      const id = row.id || crypto.randomUUID();
      db.prepare(
        `INSERT INTO context_refresh_run (
           id, scope, business_id, micro_entrepreneur_id, trigger, started_at, finished_at, status,
           refreshed_count, unchanged_count, failed_count, failed_me_ids, triggered_by, created_at
         ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      ).run(
        id,
        row.scope,
        row.scope === 'platform' ? null : row.business_id ?? null,
        row.scope === 'micro_entrepreneur' ? row.micro_entrepreneur_id ?? null : null,
        row.trigger || 'scheduled',
        row.started_at ?? ts,
        row.finished_at ?? null,
        row.status || 'running',
        row.refreshed_count || 0,
        row.unchanged_count || 0,
        row.failed_count || 0,
        row.failed_me_ids ? JSON.stringify(row.failed_me_ids) : null,
        row.triggered_by ?? null,
        ts
      );
      return getContextRefreshRun(id);
    },

    // Partial update of a live run row — runContextRefresh calls this both mid-sweep (counts
    // only) and at the end (status + finished_at + counts); set only the provided columns.
    updateContextRefreshRun(id, fields) {
      const cols = [];
      const vals = [];
      const put = (col, val) => {
        cols.push(`${col} = ?`);
        vals.push(val);
      };
      if ('status' in fields) put('status', fields.status);
      if ('finished_at' in fields) put('finished_at', fields.finished_at);
      if ('refreshed_count' in fields) put('refreshed_count', fields.refreshed_count || 0);
      if ('unchanged_count' in fields) put('unchanged_count', fields.unchanged_count || 0);
      if ('failed_count' in fields) put('failed_count', fields.failed_count || 0);
      if ('failed_me_ids' in fields) {
        put('failed_me_ids', fields.failed_me_ids ? JSON.stringify(fields.failed_me_ids) : null);
      }
      if (cols.length > 0) {
        vals.push(id);
        db.prepare(`UPDATE context_refresh_run SET ${cols.join(', ')} WHERE id = ?`).run(...vals);
      }
      return getContextRefreshRun(id);
    },

    // The overlap guard (docs/product/changes/JOB-PIPELINE-CHANGE.md §1.7): any running run whose scope
    // overlaps the requested one. A platform run overlaps everything, and every running run
    // overlaps a platform request — so a scheduled platform tick never double-starts.
    getActiveContextRefreshRun({ scope, businessId = null, meId = null } = {}) {
      const runs = db
        .prepare("SELECT * FROM context_refresh_run WHERE status = 'running'")
        .all();
      for (const run of runs) {
        const overlaps =
          run.scope === 'platform' ||
          scope === 'platform' ||
          (run.scope === 'business' &&
            (scope === 'business' || scope === 'micro_entrepreneur') &&
            run.business_id === businessId) ||
          (run.scope === 'micro_entrepreneur' &&
            scope === 'business' &&
            run.business_id === businessId) ||
          (run.scope === 'micro_entrepreneur' &&
            scope === 'micro_entrepreneur' &&
            run.micro_entrepreneur_id === meId);
        if (overlaps) {
          if (run.failed_me_ids) run.failed_me_ids = parseJson(run.failed_me_ids);
          return run;
        }
      }
      return null;
    },
  };
}

// Operator-set cadence lives in app_setting (owned by the settings track). Read it through
// the same accessor app.js hands the settings/agent routers, mapped to the field shape the
// pure isDue check expects; lastRunStartedAt is the last platform run's started_at so a
// restart correctly resumes (or skips) the current window.
function makeGetCadenceConfig(db) {
  const get = (key) => settings.appSettings.get(db, key);
  return function getCadenceConfig() {
    const last = db
      .prepare("SELECT started_at FROM context_refresh_run WHERE scope = 'platform' ORDER BY started_at DESC LIMIT 1")
      .get();
    return {
      cadence: get('context_refresh.cadence') || 'off',
      timeOfDay: get('context_refresh.time_of_day') || '03:00',
      dayOfWeek: get('context_refresh.day_of_week') || null,
      lastRunStartedAt: last ? last.started_at : null,
    };
  };
}

// Build (but do not start) the in-process context-refresh scheduler for the whole platform.
// The caller (apps/server/src/index.js) starts it after the server is listening; the timer
// unref()s itself, so it never keeps the process alive on its own.
function createContextRefreshScheduler(db) {
  return contextRefresh.createScheduler({
    store: createPlatformContextStore(db),
    // Snapshot-only platform run (see file header). No engine → no cross-business re-plan.
    engine: null,
    getCadenceConfig: makeGetCadenceConfig(db),
    onRun: (run) => {
      // eslint-disable-next-line no-console
      console.log(
        `context_refresh: platform run ${run.id} ${run.status} ` +
          `(refreshed ${run.refreshed_count}, unchanged ${run.unchanged_count}, failed ${run.failed_count})`
      );
    },
    onError: (err) => {
      // eslint-disable-next-line no-console
      console.error('context_refresh: scheduler error', err);
    },
  });
}

module.exports = { createContextRefreshScheduler, createPlatformContextStore };
