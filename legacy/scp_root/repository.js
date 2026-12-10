'use strict';

// Data access for the two rows of `job_schedule_state` (db/migrations/0023,
// widened by 0025) that back a real control surface — Agent Sweep and
// Insights, the two schedulers that actually produce/adjust Agent Plans.
// Every other job_schedule_state consumer (there are none today) would slot
// in here the same way: add its name to JOB_INFO.

const JOB_INFO = {
  agentSweep: {
    label: 'Agent Sweep',
    description: "Generates and updates every partner's Agent Plans.",
  },
  insights: {
    label: 'Insights Review',
    description: "Reviews each partner's product performance and may adjust plan priority.",
  },
  inactivityControl: {
    label: 'Inactivity Control (E.Y.E.S)',
    description: 'Checkpoints CSP inactivity at 3/7/15/30/60/90 days, messages the CSP, and flags 30+ day cases for escalation.',
  },
  ruralCommissionAssurance: {
    label: 'Rural Commission Assurance (Eric)',
    description: 'Tracks each CSP’s ₹2,000 rural commission gap against real login-day and transaction targets, and messages them at month-start and month-end.',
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

// Raw row (enabled/cadence/time_of_day/last_run_started_at as stored, not
// API-shaped) — what the scheduler tick actually needs to decide whether to
// fire, as opposed to the outward-facing rowToApiShape() list()/findByName()
// return.
function readSchedulerState(db, jobName) {
  const row = db.prepare('SELECT enabled, cadence, time_of_day, last_run_started_at FROM job_schedule_state WHERE job_name = ?').get(jobName);
  if (!row) return { enabled: true, cadence: 'manual', timeOfDay: null, lastRunStartedAt: null };
  return {
    enabled: Boolean(row.enabled),
    cadence: row.cadence,
    timeOfDay: row.time_of_day,
    lastRunStartedAt: row.last_run_started_at || null,
  };
}

module.exports = {
  JOB_INFO,
  rowToApiShape,
  list,
  findByName,
  update,
  setLastRunStartedAt,
  readSchedulerState,
};
