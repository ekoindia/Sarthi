'use strict';

// domain/contextSnapshot.js — docs/product/changes/JOB-PIPELINE-CHANGE.md §1.4. A PURE function of
// already-persisted rows: (me, goals, progressEvents, existingSnapshot, asOf) -> snapshot
// fields. No I/O — this is what makes the refresh idempotent (§1.6) and lets it run
// entirely inside the caller's single writer. Column names match
// db/migrations/0009_context_refresh.sql (`me_context_snapshot`) exactly; JSON-shaped fields
// (`awards`) are JS-native arrays here — (de)serialization is the persistence adapter's
// job, not this pure module's.
//
// Sources, per docs/product/changes/JOB-PIPELINE-CHANGE.md §1.4:
//   performance_trend_* / current+prior reading  -> goal rollups + progress_event history
//   latest_achievement_*                         -> the most recent progress_event
//   awards                                       -> progress_event rows sourced from the
//                                                    (deferred, unbuilt) system_feed
//                                                    upstream; always `[]`, never left
//                                                    undetermined, once a refresh has run.

const dates = require('../../agent/domain/dates');

function liveEvents(events) {
  return (events || []).filter((e) => !e.deleted_at && !e.superseded_at);
}

function sortByOccurredThenRecorded(events) {
  return events
    .slice()
    .sort((a, b) => dates.compare(a.occurred_on, b.occurred_on) || (a.recorded_at || 0) - (b.recorded_at || 0));
}

// Mirrors agent/engine.js's `_planningRank` priority/pace ordering (priority, then pace) —
// the goal most in need of attention is the one whose reading represents the ME's context.
function goalAttentionRank(g) {
  const priorityRank = { urgent: 0, high: 1, normal: 2, low: 3 }[g.priority || 'normal'];
  const paceRank = { missed: 0, at_risk: 1, on_track: 2, achieved: 3 }[g.pace_status || 'on_track'];
  return priorityRank * 10 + paceRank;
}

function pickPrimaryGoal(goals) {
  const active = (goals || []).filter((g) => !g.deleted_at && g.status === 'active');
  if (active.length === 0) return null;
  return active.reduce((a, b) => (goalAttentionRank(b) < goalAttentionRank(a) ? b : a));
}

function latestEventForGoal(events, goalId) {
  const sorted = sortByOccurredThenRecorded(liveEvents(events).filter((e) => e.goal_id === goalId));
  return sorted.length ? sorted[sorted.length - 1] : null;
}

function latestEventOverall(events) {
  const sorted = sortByOccurredThenRecorded(liveEvents(events));
  return sorted.length ? sorted[sorted.length - 1] : null;
}

/**
 * build({ me, goals, progressEvents, existingSnapshot, asOf, source }) -> snapshot fields
 *
 * - me:               micro_entrepreneur row
 * - goals:             this ME's goal rows (any status; only active ones are considered
 *                       for the "current reading")
 * - progressEvents:    every progress_event row for this ME's goals (any goal)
 * - existingSnapshot:  the ME's current me_context_snapshot row, or null
 * - asOf:              'YYYY-MM-DD'
 * - source:            'in_app' | 'system_feed' (config.contextRefresh.source)
 */
function build({ me, goals = [], progressEvents = [], existingSnapshot = null, asOf, source = 'in_app' }) {
  if (!me || !me.id) throw new Error('contextSnapshot.build requires `me`');
  dates.assertIsoDate(asOf, 'asOf');

  const primaryGoal = pickPrimaryGoal(goals);
  const latestForPrimary = primaryGoal ? latestEventForGoal(progressEvents, primaryGoal.id) : null;

  let current_progress_reading = null;
  let current_progress_reading_metric = null;
  let current_progress_reading_at = null;
  if (primaryGoal) {
    current_progress_reading_metric = primaryGoal.metric;
    if (latestForPrimary) {
      current_progress_reading = Number.isFinite(primaryGoal.progress_value)
        ? primaryGoal.progress_value
        : Number(latestForPrimary.value);
      current_progress_reading_at = latestForPrimary.occurred_on;
    }
  }

  // Roll the previous refresh's current reading into `prior`, but only when this refresh
  // found a genuinely new one (a different occurred_on, same metric) — otherwise an
  // unchanged rerun must leave `prior` exactly as it was (idempotent, §1.6).
  let prior_progress_reading = existingSnapshot ? existingSnapshot.prior_progress_reading ?? null : null;
  let prior_progress_reading_at = existingSnapshot ? existingSnapshot.prior_progress_reading_at ?? null : null;
  if (
    existingSnapshot &&
    existingSnapshot.current_progress_reading != null &&
    existingSnapshot.current_progress_reading_metric === current_progress_reading_metric &&
    current_progress_reading_at != null &&
    existingSnapshot.current_progress_reading_at !== current_progress_reading_at
  ) {
    prior_progress_reading = existingSnapshot.current_progress_reading;
    prior_progress_reading_at = existingSnapshot.current_progress_reading_at;
  }

  // Presentation-only trend label (docs/product/changes/DATA-MODEL-CHANGE.md §1) — direction-aware so a
  // "decrease" goal (e.g. arrears) reads "improving" when the reading falls.
  let performance_trend_label = null;
  if (current_progress_reading != null && prior_progress_reading != null) {
    const delta = current_progress_reading - prior_progress_reading;
    const decreasing = primaryGoal && primaryGoal.direction === 'decrease';
    if (delta === 0) performance_trend_label = 'flat';
    else if (decreasing) performance_trend_label = delta < 0 ? 'improving' : 'declining';
    else performance_trend_label = delta > 0 ? 'improving' : 'declining';
  }

  const latestOverall = latestEventOverall(progressEvents);
  let latest_achievement_summary = null;
  let latest_achievement_at = null;
  if (latestOverall) {
    const g = (goals || []).find((x) => x.id === latestOverall.goal_id);
    const metricLabel = g ? g.metric : 'progress';
    latest_achievement_summary = `${latestOverall.value} ${latestOverall.unit} (${metricLabel}) on ${latestOverall.occurred_on}`;
    latest_achievement_at = latestOverall.occurred_on;
  }

  // Only the (deferred) system_feed upstream produces awards today (§1.4) — an explicit
  // `[]` means "checked, none found", never a silent NULL once a refresh has run.
  const awards = liveEvents(progressEvents)
    .filter((e) => e.source === 'system_feed')
    .map((e) => ({ label: e.note || `${e.value} ${e.unit}`, awarded_on: e.occurred_on, source: 'system_feed' }));

  return {
    micro_entrepreneur_id: me.id,
    business_id: me.business_id,
    current_progress_reading,
    current_progress_reading_metric,
    current_progress_reading_at,
    prior_progress_reading,
    prior_progress_reading_at,
    performance_trend_label,
    latest_achievement_summary,
    latest_achievement_at,
    awards,
    context_refresh_source: source,
  };
}

const COMPARABLE_SCALAR_FIELDS = [
  'current_progress_reading',
  'current_progress_reading_metric',
  'current_progress_reading_at',
  'prior_progress_reading',
  'prior_progress_reading_at',
  'performance_trend_label',
  'latest_achievement_summary',
  'latest_achievement_at',
  'context_completeness_score',
  'context_completeness_total',
];

// True if the persisted, comparable fields of two (merged, post-completeness) snapshot
// rows differ — backs the refresh/unchanged tally and the "skip re-plan when nothing
// actually changed" optimization (§1.6).
function snapshotChanged(oldRow, newRow) {
  if (!oldRow) return true;
  for (const f of COMPARABLE_SCALAR_FIELDS) {
    if ((oldRow[f] ?? null) !== (newRow[f] ?? null)) return true;
  }
  if (JSON.stringify(oldRow.awards || null) !== JSON.stringify(newRow.awards || null)) return true;
  if (JSON.stringify(oldRow.context_completeness_missing || null) !== JSON.stringify(newRow.context_completeness_missing || null)) {
    return true;
  }
  return false;
}

module.exports = { build, snapshotChanged, pickPrimaryGoal, goalAttentionRank };
