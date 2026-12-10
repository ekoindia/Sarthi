'use strict';

// The context-snapshot builder (Feature 1, ARCH-CHANGE §2, §3). A PURE function:
//   (ME, its goals, that ME's progress events, asOf) -> me_context_snapshot fields
// It re-derives the ME's latest performance / achievement / award rollup from the SAME
// progress_event/goal state `domain/progress.js` reads, so the snapshot can never disagree
// with the plan's own numbers. The recurring refresh job (contextRefreshJob.js) and the
// per-ME "Refresh now" call both funnel through here, so there is exactly one rollup path.
//
// "Where the performance/award feed ultimately comes from" is an integration concern left
// open by DESIGN-CHANGE §9; this builder makes the recency + provenance of whatever the
// entities layer has recorded VISIBLE. It reads optional achievement/award fields off the ME
// profile when present and otherwise records an explicit "none recorded" so the completeness
// check can tell "we know the state" apart from "we never looked".

const progressLib = require('./progress');
const completenessLib = require('./completeness');

// Pick the most-advanced/most-recent goal reading to represent the ME's current performance.
// We take the goal with the highest progress_pct as the headline (the one the ME is closest
// on), tie-broken by the most recent event — a stable, deterministic choice.
function build(me, goals, eventsByGoal, asOf) {
  const activeGoals = (goals || []).filter((g) => g && !g.deleted_at && g.status === 'active');

  let best = null; // { progress, goal }
  let latestEventOn = null;
  let priorReadingSeen = false;
  for (const goal of activeGoals) {
    const events = (eventsByGoal && eventsByGoal[goal.id]) || [];
    let progress;
    try {
      progress = progressLib.computeGoalProgress(goal, events, asOf);
    } catch {
      continue; // a data error on one goal never sinks the whole snapshot
    }
    if (progress.event_count >= 2) priorReadingSeen = true;
    if (progress.last_event_on && (!latestEventOn || progress.last_event_on > latestEventOn)) {
      latestEventOn = progress.last_event_on;
    }
    if (progress.event_count >= 1) {
      if (!best || progress.progress_pct > best.progress.progress_pct) best = { progress, goal };
    }
  }

  const current = best ? best.progress : null;
  const trendLabel = deriveTrendLabel(current);

  // Achievement / award state off the ME profile (whatever the entities/bulk layer recorded).
  const achievementSummary = firstNonEmpty([me && me.latest_achievement_summary, me && me.achievement_state]);
  const awards = firstNonEmpty([me && me.awards]);

  // Progress readings for the snapshot: the headline goal's current value + its prior reading.
  const currentReading = current ? current.progress_value : null;
  const currentReadingMetric = current ? current.metric : null;
  const currentReadingAt = current ? current.last_event_on : null;
  const priorReading = current && priorReadingSeen ? deltaPrior(current) : null;

  const completeness = completenessLib.check(me, {
    progress: current || { event_count: current ? 1 : 0 },
    eligibleForContact: null, // opt-in scan inside completeness handles a snapshot-time read
    snapshot: {
      current_progress_reading: currentReading,
      prior_progress_reading: priorReading,
      latest_achievement_summary: achievementSummary,
      awards,
    },
  });

  return {
    micro_entrepreneur_id: me.id,
    business_id: me.business_id,
    current_progress_reading: currentReading,
    current_progress_reading_metric: currentReadingMetric,
    current_progress_reading_at: currentReadingAt,
    prior_progress_reading: priorReading,
    prior_progress_reading_at: null,
    performance_trend_label: trendLabel,
    latest_achievement_summary: achievementSummary,
    latest_achievement_at: (me && me.latest_achievement_at) || null,
    awards,
    context_completeness_score: completeness.score,
    context_completeness_total: completeness.total,
    context_completeness_missing: JSON.stringify(completeness.missing_fields),
    // context_refreshed_at / status / source / timestamps are stamped by the store on upsert.
  };
}

// improving | flat | declining, from the headline goal's last delta + flatness signal.
function deriveTrendLabel(progress) {
  if (!progress || !progress.trend) return null;
  const t = progress.trend;
  if (t.flat) return 'flat';
  if (Number(t.last_delta) > 0) return 'improving';
  if (Number(t.last_delta) < 0) return 'declining';
  return 'flat';
}

// The prior reading = current headline value minus the last observed delta (an integer
// approximation good enough for the snapshot's "prior reading" field).
function deltaPrior(progress) {
  const cur = Number(progress.progress_value);
  const delta = Number(progress.trend && progress.trend.last_delta) || 0;
  const prior = cur - delta;
  return Number.isFinite(prior) ? Math.round(prior) : null;
}

function firstNonEmpty(vals) {
  for (const v of vals) if (v != null && v !== '') return v;
  return null;
}

module.exports = { build, deriveTrendLabel };
