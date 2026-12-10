'use strict';

// Data access for the two rows of `job_schedule_state` (db/migrations/0023,
// widened by 0025) that back a real control surface — Agent Sweep and
// Insights, the two schedulers that actually produce/adjust Agent Plans.
// Every other job_schedule_state consumer (there are none today) would slot
// in here the same way: add its name to JOB_INFO.

// Per explicit user request 2026-08-27 ("fold everything in agent sweep
// only, just add logics"): E.Y.E.S, Eric, and SARA are no longer separate
// rows here — they're real logic that runs INSIDE Agent Sweep's own daily
// pass (jobs/agentSweep/runner.js calls E.Y.E.S directly; Eric/SARA's
// content is embedded in agent/planner.js + nudgeSender, both triggered by
// this same sweep). Agent Sweep's description below says so. Each still
// keeps its own real audit trail and dashboard — csp_inactivity_action /
// csp_inactivity_escalation, csp_rural_commission_action,
// csp_focus_digest_action + the /sara-digest page — only the schedule
// entry was removed, not the record-keeping.
const JOB_INFO = {
  agentSweep: {
    label: 'Daily Partner Check',
    description:
      'Runs once a day for every partner: decides the next message to send, follows up with anyone who has gone quiet, and tracks commission and scheme progress.',
  },
  insights: {
    label: 'Performance Review',
    description: "Looks at how each partner's products are doing and may reorder what to focus on next.",
  },
};

function rowToApiShape(row) {
  if (!row) return null;
  const info = JOB_INFO[row.job_name] || { label: row.job_name, description: '' };
  return {
    job_name: row.job_name,
    label: info.label,
    description: info.description,
    enabled: Boolean(row.enabled),
    cadence: row.cadence,
    time_of_day: row.time_of_day ?? null,
    last_run_started_at: row.last_run_started_at > 0 ? new Date(row.last_run_started_at).toISOString() : null,
    last_run_ok: row.last_run_ok == null ? null : Boolean(row.last_run_ok),
    last_run_error: row.last_run_error ?? null,
    last_run_finished_at: row.last_run_finished_at ? new Date(row.last_run_finished_at).toISOString() : null,
    updated_at: row.updated_at ? new Date(row.updated_at).toISOString() : null,
    updated_by: row.updated_by ?? null,
  };
}

function list(db) {
  return Object.keys(JOB_INFO)
    .map((name) => findByName(db, name))
    .filter(Boolean);
}

function findByName(db, jobName) {
  const row = db.prepare('SELECT * FROM job_schedule_state WHERE job_name = ?').get(jobName);
  return rowToApiShape(row);
}

const PATCHABLE_COLUMNS = ['enabled', 'cadence', 'time_of_day'];

function update(db, jobName, patch, actorId, now = Date.now()) {
  const sets = [];
  const params = [];
  for (const col of PATCHABLE_COLUMNS) {
    if (!(col in patch)) continue;
    sets.push(`${col} = ?`);
    params.push(col === 'enabled' ? (patch[col] ? 1 : 0) : patch[col]);
  }
  if (sets.length) {
    sets.push('updated_at = ?', 'updated_by = ?');
    params.push(now, actorId, jobName);
    db.prepare(`UPDATE job_schedule_state SET ${sets.join(', ')} WHERE job_name = ?`).run(...params);
  }
  return findByName(db, jobName);
}

// The single write path for "this job just ran" — both the scheduler's own
// tick() and a manual /run call go through here, so last_run_started_at
// always reflects the true most-recent attempt regardless of trigger.
function setLastRunStartedAt(db, jobName, ts) {
  db.prepare(
    `INSERT INTO job_schedule_state (job_name, last_run_started_at, enabled, cadence, time_of_day)
     VALUES (?, ?, 1, 'daily', NULL)
     ON CONFLICT(job_name) DO UPDATE SET last_run_started_at = excluded.last_run_started_at`
  ).run(jobName, ts);
}

// Real, persisted outcome of the most recent run attempt — what a
// scheduler's tick() calls once its runner call has actually resolved (or
// thrown), so a silent failure has a real, queryable trace even after the
// process/container that hit it is long gone. `error` should be the real
// error message (or a concrete anomaly description like "0 CSPs processed
// despite N real eligible ones"), never a generic "something went wrong".
function recordRunOutcome(db, jobName, { ok, error = null, ts = Date.now() }) {
  db.prepare(
    `UPDATE job_schedule_state SET last_run_ok = ?, last_run_error = ?, last_run_finished_at = ? WHERE job_name = ?`
  ).run(ok ? 1 : 0, ok ? null : error, ts, jobName);
}

// Raw row (enabled/cadence/time_of_day/last_run_started_at as stored, not
// API-shaped) — what the scheduler tick actually needs to decide whether to
// fire, as opposed to the outward-facing rowToApiShape() list()/findByName()
// return.
function readSchedulerState(db, jobName) {
  const row = db
    .prepare('SELECT enabled, cadence, time_of_day, last_run_started_at, last_run_ok, last_run_finished_at FROM job_schedule_state WHERE job_name = ?')
    .get(jobName);
  if (!row) return { enabled: true, cadence: 'manual', timeOfDay: null, lastRunStartedAt: null, lastRunOk: null, lastRunFinishedAt: null };
  return {
    enabled: Boolean(row.enabled),
    cadence: row.cadence,
    timeOfDay: row.time_of_day,
    lastRunStartedAt: row.last_run_started_at || null,
    lastRunOk: row.last_run_ok == null ? null : Boolean(row.last_run_ok),
    lastRunFinishedAt: row.last_run_finished_at || null,
  };
}

module.exports = {
  JOB_INFO,
  rowToApiShape,
  list,
  findByName,
  update,
  setLastRunStartedAt,
  recordRunOutcome,
  readSchedulerState,
};
