'use strict';

// Progress / pace / gap / trend — the T1 "computed facts" of the planning bundle
// (agent-engine-architecture.md §2). These are DERIVED every cycle from ProgressEvents,
// never stored independently (data-model §2.2, planning-spec §2.1), so a correction to
// history is reflected on the very next cycle. The model never recomputes these — it only
// writes prose over them.

const dates = require('./dates');

// Resolve the window (period) a goal is measured over right now.
function resolveWindow(goal, asOf) {
  if (goal.goal_type === 'one_time') {
    return {
      periodKey: 'lifetime',
      start: goal.starts_on,
      end: goal.due_date,
      label: 'lifetime',
    };
  }
  const w = dates.monthlyPeriodWindow(asOf, goal.period_anchor_day || 1);
  return { periodKey: w.key, start: w.start, end: w.end, label: w.key };
}

// Aggregate a set of (non-superseded) events into the current progress value.
// delta   → baseline + Σ value ; absolute → latest reading by occurred_on.
function aggregate(goal, windowEvents) {
  const events = windowEvents
    .filter((e) => !e.superseded_at && !e.deleted_at)
    .slice()
    .sort((a, b) => dates.compare(a.occurred_on, b.occurred_on) || (a.recorded_at || 0) - (b.recorded_at || 0));

  if (events.length === 0) {
    return { value: Number(goal.baseline_value || 0), events, latest: null };
  }
  const kinds = new Set(events.map((e) => e.value_kind));
  if (kinds.size > 1) {
    // data-model §2.2: a goal uses one value_kind consistently; mixing is a validation
    // error. We surface it rather than silently guessing.
    throw new Error(
      `goal ${goal.external_ref || goal.id}: mixed value_kind in one window (${[...kinds].join(',')})`
    );
  }
  const kind = [...kinds][0];
  const latest = events[events.length - 1];
  if (kind === 'absolute') {
    return { value: Number(latest.value), events, latest };
  }
  const sum = events.reduce((acc, e) => acc + Number(e.value), 0);
  return { value: Number(goal.baseline_value || 0) + sum, events, latest };
}

// The real target to measure against right now — `goal.target_value` unless
// the agent has revised it (migrations/0040, planner.js#maybeReviseTarget)
// AND the goal's current period has actually reached the revision's
// effective period. Before that period arrives, the raw sheet-owned target
// still applies — a partner who just achieved their target keeps that
// achievement for the period they earned it in; the higher bar only ever
// applies going forward. `periodKey` is the CURRENT window's key ('YYYY-MM'
// or 'lifetime' for a one-time goal, which never has an override anyway).
function effectiveTarget(goal, periodKey) {
  if (goal.agent_target_value == null) return Number(goal.target_value);
  if (!periodKey || periodKey < goal.agent_target_effective_period) return Number(goal.target_value);
  return Number(goal.agent_target_value);
}

// Direction-aware percent-to-target and achieved test.
function computePct(goal, value, periodKey) {
  const target = effectiveTarget(goal, periodKey);
  if (goal.direction === 'decrease') {
    const base = Number(goal.baseline_value != null ? goal.baseline_value : target);
    const span = base - target;
    if (span <= 0) return value <= target ? 100 : 0;
    const pct = ((base - value) / span) * 100;
    return Math.max(0, Math.round(pct));
  }
  // increase / maintain
  if (target <= 0) return 100;
  return Math.max(0, Math.round((value / target) * 100));
}

function isAchieved(goal, value, periodKey) {
  const target = effectiveTarget(goal, periodKey);
  if (goal.direction === 'decrease') return value <= target;
  return value >= target;
}

// Elapsed fraction of the current window at asOf (0..1). One-time and monthly both use it.
function elapsedFraction(window, asOf) {
  const total = dates.daysBetween(window.start, window.end);
  if (total <= 0) return 1;
  const elapsed = dates.daysBetween(window.start, asOf);
  return Math.min(1, Math.max(0, elapsed / total));
}

// pace_status from progress vs. elapsed time (data-model §2.2 step 4).
// achieved > (window closed unmet → missed) > compare progress fraction to elapsed
// fraction with a tolerance band → on_track | at_risk.
function computePace(goal, value, window, asOf) {
  if (isAchieved(goal, value, window.periodKey)) return 'achieved';
  if (dates.isAfter(asOf, window.end)) return 'missed';

  const target = effectiveTarget(goal, window.periodKey);
  const progressFraction = target > 0 ? Math.min(1, value / target) : 1;
  const elapsed = elapsedFraction(window, asOf);
  // At-risk when realized pace trails expected pace by more than a 10% tolerance band.
  const TOLERANCE = 0.1;
  if (progressFraction + TOLERANCE < elapsed) return 'at_risk';
  return 'on_track';
}

// Trend since the last check: numeric last delta, days since last event, recent-flatness
// signal — the raw material of a Nudge's "why" (planning-spec §1.3 step 3).
function computeTrend(goal, agg, asOf) {
  const events = agg.events;
  if (events.length === 0) {
    return {
      last_event_on: null,
      days_since_last_event: null,
      last_delta: 0,
      flat: true,
      summary: 'no progress recorded yet this period',
    };
  }
  const latest = agg.latest;
  const prior = events.length >= 2 ? events[events.length - 2] : null;
  const daysSince = dates.daysBetween(latest.occurred_on, asOf);
  let lastDelta;
  if (latest.value_kind === 'absolute') {
    lastDelta = prior ? Number(latest.value) - Number(prior.value) : Number(latest.value);
  } else {
    lastDelta = Number(latest.value);
  }
  const flat = daysSince >= 3 || lastDelta === 0;
  let summary;
  if (flat && daysSince >= 3) {
    summary = `flat for ${daysSince} day(s) since last progress on ${latest.occurred_on}`;
  } else if (lastDelta > 0) {
    summary = `+${lastDelta} on ${latest.occurred_on} (${daysSince} day(s) ago)`;
  } else {
    summary = `last progress ${latest.occurred_on} (${daysSince} day(s) ago)`;
  }
  return {
    last_event_on: latest.occurred_on,
    last_event_id: latest.id,
    days_since_last_event: daysSince,
    last_delta: lastDelta,
    flat,
    summary,
  };
}

// The full T1 fact block for one (ME × Goal) at asOf.
// events: ALL progress events for this goal (any period); we window them here.
function computeGoalProgress(goal, allEvents, asOf) {
  dates.assertIsoDate(asOf, 'asOf');
  const window = resolveWindow(goal, asOf);
  const windowEvents = allEvents.filter((e) => {
    if (e.goal_id !== goal.id) return false;
    if (goal.goal_type === 'one_time') return true;
    // monthly: match on period_key, falling back to occurred_on within the window.
    if (e.period_key) return e.period_key === window.periodKey;
    return dates.isOnOrAfter(e.occurred_on, window.start) && dates.isOnOrBefore(e.occurred_on, window.end);
  });

  const agg = aggregate(goal, windowEvents);
  const value = agg.value;
  const target = effectiveTarget(goal, window.periodKey);
  const pct = computePct(goal, value, window.periodKey);
  const pace = computePace(goal, value, window, asOf);
  const trend = computeTrend(goal, agg, asOf);

  const gap = goal.direction === 'decrease' ? value - target : target - value;
  const daysRemaining = Math.max(0, dates.daysBetween(asOf, window.end));

  return {
    metric: goal.metric,
    unit: goal.unit,
    goal_type: goal.goal_type,
    period: window.label,
    period_key: window.periodKey,
    current_period_start: window.start,
    current_period_end: window.end,
    progress_value: value,
    target_value: target,
    progress_pct: pct,
    pace_status: pace,
    gap_to_target: gap,
    // What the goal's own (sheet-owned) target says, for the words a person reads. Pacing and planning keep using the agent's target above;
    // a message that told a CSP "8 short of 25" when SBI's target is 20 (done 17) was this difference reaching the CSP.
    real_target_value: Number(goal.target_value),
    real_gap_to_target: goal.direction === 'decrease' ? value - Number(goal.target_value) : Number(goal.target_value) - value,
    real_progress_pct: computePct({ ...goal, agent_target_value: null }, value, window.periodKey),
    real_achieved: isAchieved({ ...goal, agent_target_value: null }, value, window.periodKey),
    days_remaining: daysRemaining,
    trend_delta: trend.summary,
    trend,
    last_event_on: trend.last_event_on,
    achieved: isAchieved(goal, value, window.periodKey),
    event_count: windowEvents.length,
  };
}

module.exports = {
  computeGoalProgress,
  resolveWindow,
  computePace,
  computePct,
  isAchieved,
  effectiveTarget,
  elapsedFraction,
};
