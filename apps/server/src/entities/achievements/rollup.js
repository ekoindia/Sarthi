'use strict';

// Achievement -> Goal progress roll-up (docs/architecture/data-model.md §2.2, docs/architecture/data-architecture.md
// §1.4.1). Achievements ("progress_event" rows) are the source of truth; a Goal's
// `progress_value` / `progress_pct` / `pace_status` are *derived* from them and
// denormalized onto `goal` for cheap dashboard scans (§1.4.1). This module is the one
// place that is allowed to write those four `goal` columns (per §1.4.1's "only exposed
// through the one rollup service function, not by SQL" rule) — every write path in
// repository.js that touches `progress_event` calls into here, inside the same
// transaction, and nowhere else in this module writes `goal.progress_*` directly.
//
// Goal CRUD/lifecycle itself is owned by a different track (`entities/goals`); this
// module only *reads* the `goal` row and updates its four derived columns, exactly as
// data-architecture §1.4.1 describes for any writer of a `progress_event`.

const { PaceStatus } = require('./enums');

function monthKey(isoDate) {
  return isoDate.slice(0, 7); // 'YYYY-MM'
}

function lastDayOfMonth(monthKeyStr) {
  const [y, m] = monthKeyStr.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)); // day 0 of next month = last day of this month
  return last.toISOString().slice(0, 10);
}

// Functional-spec §5.4: "Achievements for Monthly goals are always interpreted as
// belonging to the calendar month containing as_of_date" — the period key/window is a
// plain calendar month, not shifted by `period_anchor_day` (that column exists on
// `goal` for a future richer period model but is not exercised by this rule).
function periodKeyFor(goal, occurredOn) {
  if (goal.goal_type === 'one_time') return 'lifetime';
  return monthKey(occurredOn);
}

function currentPeriodKey(goal, todayIso) {
  if (goal.goal_type === 'one_time') return 'lifetime';
  return monthKey(todayIso);
}

// A progress_event's own period has "closed" once it belongs to an earlier calendar
// month than the current one (monthly goals), or once the Goal itself is terminal
// (one-time goals: achieved/missed/cancelled) — api-contract §5 / functional-spec §5.6.
function isPeriodClosed(goal, occurredOn, todayIso) {
  if (goal.goal_type === 'one_time') {
    return goal.status === 'achieved' || goal.status === 'missed' || goal.status === 'cancelled';
  }
  return periodKeyFor(goal, occurredOn) < currentPeriodKey(goal, todayIso);
}

function periodWindow(goal, todayIso) {
  if (goal.goal_type === 'one_time') {
    return { periodKey: 'lifetime', start: goal.starts_on, end: goal.due_date };
  }
  const key = currentPeriodKey(goal, todayIso);
  return { periodKey: key, start: `${key}-01`, end: lastDayOfMonth(key) };
}

function elapsedFraction(start, end, todayIso) {
  const s = Date.parse(`${start}T00:00:00Z`);
  const e = Date.parse(`${end}T00:00:00Z`);
  const t = Date.parse(`${todayIso}T00:00:00Z`);
  if (!(e > s)) return 1;
  return Math.min(1, Math.max(0, (t - s) / (e - s)));
}

// Aggregates a Goal's live (non-superseded) events in its current window into
// { progressValue, progressPct, paceStatus }, per data-model §2.2 steps 2-4.
function aggregate(goal, events, todayIso) {
  const window = periodWindow(goal, todayIso);

  let progressValue;
  if (events.length === 0) {
    progressValue = goal.baseline_value ?? 0;
  } else if (events[0].value_kind === 'absolute') {
    const latest = events.reduce((a, b) => (b.occurred_on >= a.occurred_on ? b : a));
    progressValue = latest.value;
  } else {
    const sum = events.reduce((acc, e) => acc + e.value, 0);
    progressValue = (goal.baseline_value ?? 0) + sum;
  }

  const target = goal.target_value;
  let progressPct;
  if (goal.direction === 'decrease') {
    const baseline = goal.baseline_value ?? target;
    const span = baseline - target;
    progressPct = span > 0 ? ((baseline - progressValue) / span) * 100 : (progressValue <= target ? 100 : 0);
  } else if (goal.direction === 'maintain') {
    progressPct = target > 0 ? Math.max(0, 100 - (Math.abs(progressValue - target) / target) * 100) : 100;
  } else {
    progressPct = target > 0 ? (progressValue / target) * 100 : 0;
  }
  progressPct = Math.round(progressPct * 100) / 100;

  const windowClosed = todayIso > window.end;
  let paceStatus;
  if (progressPct >= 100) {
    paceStatus = 'achieved';
  } else if (windowClosed) {
    paceStatus = 'missed';
  } else {
    const expectedPct = elapsedFraction(window.start, window.end, todayIso) * 100;
    paceStatus = progressPct >= expectedPct * 0.7 ? 'on_track' : 'at_risk';
  }
  if (!PaceStatus.includes(paceStatus)) paceStatus = 'on_track';

  return {
    progressValue,
    progressPct,
    paceStatus,
    periodKey: window.periodKey,
    periodStart: window.start,
    periodEnd: window.end,
  };
}

// Recomputes and persists the rollup for one Goal, inside the caller's transaction.
// `now` is injectable for deterministic tests; defaults to the real clock.
function recomputeGoalRollup(db, goalId, actorId, now = Date.now()) {
  const goal = db.prepare('SELECT * FROM goal WHERE id = ?').get(goalId);
  if (!goal) return null;

  const todayIso = new Date(now).toISOString().slice(0, 10);
  const window = periodWindow(goal, todayIso);

  const events = db
    .prepare(
      `SELECT * FROM progress_event
       WHERE goal_id = ? AND superseded_at IS NULL AND period_key = ?
       ORDER BY occurred_on ASC, recorded_at ASC`
    )
    .all(goalId, window.periodKey);

  const result = aggregate(goal, events, todayIso);

  db.prepare(
    `UPDATE goal
     SET progress_value = ?, progress_pct = ?, pace_status = ?,
         current_period_start = ?, current_period_end = ?,
         progress_updated_at = ?, updated_at = ?, updated_by = ?
     WHERE id = ?`
  ).run(
    result.progressValue,
    result.progressPct,
    result.paceStatus,
    goal.goal_type === 'monthly_recurring' ? window.start : goal.current_period_start,
    goal.goal_type === 'monthly_recurring' ? window.end : goal.current_period_end,
    now,
    now,
    actorId,
    goalId
  );

  return { ...result };
}

module.exports = {
  periodKeyFor,
  currentPeriodKey,
  isPeriodClosed,
  periodWindow,
  aggregate,
  recomputeGoalRollup,
};
