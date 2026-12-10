'use strict';

// Data access for `job` / `job_run` / `job_run_alert` (schema: db/migrations/0011_jobs.sql).
// Every function takes an open `db` (node:sqlite DatabaseSync) as its first argument,
// same convention as entities/goals/repository.js.

const crypto = require('node:crypto');

function rowToJob(row) {
  if (!row) return null;
  return {
    id: row.id,
    business_id: row.business_id,
    name: row.name,
    enabled: Boolean(row.enabled),
    data_source: JSON.parse(row.data_source),
    conditions: JSON.parse(row.conditions),
    recipients: JSON.parse(row.recipients),
    cadence: row.cadence,
    time_of_day: row.time_of_day ?? null,
    guardrails: row.guardrails ? JSON.parse(row.guardrails) : null,
    last_run_started_at: row.last_run_started_at ?? null,
    created_at: new Date(row.created_at).toISOString(),
    created_by: row.created_by,
    updated_at: new Date(row.updated_at).toISOString(),
    updated_by: row.updated_by,
  };
}

function findById(db, id) {
  const row = db.prepare('SELECT * FROM job WHERE id = ? AND deleted_at IS NULL').get(id);
  return rowToJob(row);
}

function list(db, { businessIds } = {}) {
  const clauses = ['deleted_at IS NULL'];
  const params = [];
  if (Array.isArray(businessIds) && businessIds.length) {
    clauses.push(`business_id IN (${businessIds.map(() => '?').join(',')})`);
    params.push(...businessIds);
  }
  const rows = db
    .prepare(`SELECT * FROM job WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC`)
    .all(...params);
  return rows.map(rowToJob);
}

// Jobs due to run right now: enabled, not deleted, cadence != 'manual', and no
// job_run currently 'running' for them. Cadence due-ness itself is decided by the
// caller (jobs/playbooks/isDue.js) — this just returns every enabled scheduled job
// so the scheduler can check each one's isDue().
function listSchedulable(db) {
  const rows = db
    .prepare(
      `SELECT * FROM job
       WHERE deleted_at IS NULL AND enabled = 1 AND cadence != 'manual'
         AND id NOT IN (SELECT job_id FROM job_run WHERE status = 'running')`
    )
    .all();
  return rows.map(rowToJob);
}

function create(db, value, businessId, actorId) {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO job (
      id, business_id, name, enabled, data_source, conditions, recipients,
      cadence, time_of_day, guardrails, last_run_started_at, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    businessId,
    value.name,
    value.enabled ? 1 : 0,
    JSON.stringify(value.data_source),
    JSON.stringify(value.conditions),
    JSON.stringify(value.recipients),
    value.cadence,
    value.time_of_day,
    value.guardrails ? JSON.stringify(value.guardrails) : null,
    null,
    now,
    actorId,
    now,
    actorId
  );
  return findById(db, id);
}

const PATCHABLE_COLUMNS = ['name', 'enabled', 'data_source', 'conditions', 'recipients', 'cadence', 'time_of_day', 'guardrails'];

function update(db, id, patch, actorId) {
  const sets = [];
  const params = [];
  for (const col of PATCHABLE_COLUMNS) {
    if (!(col in patch)) continue;
    sets.push(`${col} = ?`);
    if (col === 'enabled') params.push(patch[col] ? 1 : 0);
    else if (col === 'data_source' || col === 'conditions' || col === 'recipients') {
      params.push(JSON.stringify(patch[col]));
    } else if (col === 'guardrails') {
      params.push(patch[col] ? JSON.stringify(patch[col]) : null);
    } else params.push(patch[col]);
  }
  if (sets.length === 0) return findById(db, id);

  sets.push('updated_at = ?', 'updated_by = ?');
  params.push(Date.now(), actorId, id);

  db.prepare(`UPDATE job SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  return findById(db, id);
}

function remove(db, id, actorId) {
  const now = Date.now();
  db.prepare('UPDATE job SET deleted_at = ?, updated_at = ?, updated_by = ? WHERE id = ?').run(now, now, actorId, id);
  return findById(db, id);
}

function setLastRunStartedAt(db, jobId, startedAt) {
  db.prepare('UPDATE job SET last_run_started_at = ? WHERE id = ?').run(startedAt, jobId);
}

// ---- job_run / job_run_alert ------------------------------------------------

function rowToRun(row) {
  if (!row) return null;
  return {
    id: row.id,
    job_id: row.job_id,
    business_id: row.business_id,
    trigger: row.trigger,
    started_at: new Date(row.started_at).toISOString(),
    finished_at: row.finished_at ? new Date(row.finished_at).toISOString() : null,
    status: row.status,
    matched_count: row.matched_count ?? null,
    error: row.error ?? null,
  };
}

function createRun(db, { jobId, businessId, trigger, startedAt }) {
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO job_run (id, job_id, business_id, trigger, started_at, finished_at, status, matched_count, error)
     VALUES (?, ?, ?, ?, ?, NULL, 'running', NULL, NULL)`
  ).run(id, jobId, businessId, trigger, startedAt);
  return id;
}

function finishRun(db, runId, { status, matchedCount, error, finishedAt }) {
  db.prepare(
    'UPDATE job_run SET status = ?, matched_count = ?, error = ?, finished_at = ? WHERE id = ?'
  ).run(status, matchedCount ?? null, error ?? null, finishedAt, runId);
}

function findRunById(db, id) {
  return rowToRun(db.prepare('SELECT * FROM job_run WHERE id = ?').get(id));
}

function listRuns(db, jobId, limit = 50) {
  return db
    .prepare('SELECT * FROM job_run WHERE job_id = ? ORDER BY started_at DESC LIMIT ?')
    .all(jobId, limit)
    .map(rowToRun);
}

function rowToAlert(row) {
  if (!row) return null;
  return {
    id: row.id,
    job_run_id: row.job_run_id,
    recipient_label: row.recipient_label,
    channel: row.channel,
    recipient: row.recipient,
    status: row.status,
    outbox_id: row.outbox_id,
    error: row.error,
    skip_reason: row.skip_reason ?? null,
    created_at: new Date(row.created_at).toISOString(),
  };
}

function addAlert(db, { jobRunId, recipientLabel, channel, recipient, status, outboxId, error, skipReason }) {
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO job_run_alert (id, job_run_id, recipient_label, channel, recipient, status, outbox_id, error, skip_reason, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, jobRunId, recipientLabel, channel, recipient, status, outboxId ?? null, error ?? null, skipReason ?? null, Date.now());
  return id;
}

function listAlerts(db, jobRunId) {
  return db
    .prepare('SELECT * FROM job_run_alert WHERE job_run_id = ? ORDER BY created_at ASC')
    .all(jobRunId)
    .map(rowToAlert);
}

// ---- job_recipient_state (guardrails: cooldown / nudge cap / suppression) --
// db/migrations/0013_job_recipient_state.sql. `recipientKey` is the value of the
// Job's own `guardrails.identityField` for a given row — stable across runs.

function getRecipientState(db, jobId, recipientKey, channel) {
  const row = db
    .prepare('SELECT * FROM job_recipient_state WHERE job_id = ? AND recipient_key = ? AND channel = ?')
    .get(jobId, recipientKey, channel);
  if (!row) return null;
  return {
    jobId: row.job_id,
    recipientKey: row.recipient_key,
    channel: row.channel,
    nudgeCount: row.nudge_count,
    lastNotifiedAt: row.last_notified_at ?? null,
    suppressedReason: row.suppressed_reason ?? null,
  };
}

// Called once a message has actually been sent — bumps nudge_count and
// last_notified_at so the next run's cooldown/cap check sees it.
function recordSend(db, jobId, recipientKey, channel, sentAt) {
  db.prepare(
    `INSERT INTO job_recipient_state (job_id, recipient_key, channel, nudge_count, last_notified_at, updated_at)
     VALUES (?, ?, ?, 1, ?, ?)
     ON CONFLICT(job_id, recipient_key, channel) DO UPDATE SET
       nudge_count = nudge_count + 1,
       last_notified_at = excluded.last_notified_at,
       updated_at = excluded.updated_at`
  ).run(jobId, recipientKey, channel, sentAt, Date.now());
}

// Manually flips suppression on/off for one (job, recipient, channel) — e.g.
// wiring this to an inbound-reply webhook is the documented follow-up
// (db/migrations/0013_job_recipient_state.sql's header comment); this is the
// storage-side primitive that follow-up would call.
function setSuppressed(db, jobId, recipientKey, channel, reason) {
  const now = Date.now();
  db.prepare(
    `INSERT INTO job_recipient_state (job_id, recipient_key, channel, nudge_count, suppressed_reason, updated_at)
     VALUES (?, ?, ?, 0, ?, ?)
     ON CONFLICT(job_id, recipient_key, channel) DO UPDATE SET
       suppressed_reason = excluded.suppressed_reason,
       updated_at = excluded.updated_at`
  ).run(jobId, recipientKey, channel, reason ?? null, now);
}

module.exports = {
  rowToJob,
  findById,
  list,
  listSchedulable,
  create,
  update,
  remove,
  setLastRunStartedAt,
  createRun,
  finishRun,
  findRunById,
  listRuns,
  addAlert,
  listAlerts,
  getRecipientState,
  recordSend,
  setSuppressed,
};
