'use strict';

// Data access for `sheet_sync` / `sheet_sync_run` / `sheet_sync_run_detail`
// (schema: db/migrations/0016). Same `db`-first-argument convention as every
// other entity module.

const crypto = require('node:crypto');

function rowToSync(row) {
  if (!row) return null;
  return {
    id: row.id,
    business_id: row.business_id,
    name: row.name,
    enabled: Boolean(row.enabled),
    data_source: JSON.parse(row.data_source),
    conditions: row.conditions ? JSON.parse(row.conditions) : null,
    identity_field: row.identity_field,
    full_name_field: row.full_name_field ?? null,
    phone_field: row.phone_field ?? null,
    email_field: row.email_field ?? null,
    tier_field: row.tier_field ?? null,
    geo_state_field: row.geo_state_field ?? null,
    rm_name_field: row.rm_name_field ?? null,
    dc_name_field: row.dc_name_field ?? null,
    product_external_ref: row.product_external_ref,
    product_name: row.product_name,
    product_kind: row.product_kind,
    metric: row.metric,
    unit: row.unit,
    goal_type: row.goal_type,
    period: row.period ?? null,
    target_value: row.target_value ?? null,
    target_field: row.target_field ?? null,
    value_field: row.value_field,
    cadence: row.cadence,
    time_of_day: row.time_of_day ?? null,
    last_run_started_at: row.last_run_started_at ?? null,
    created_at: new Date(row.created_at).toISOString(),
    created_by: row.created_by,
    updated_at: new Date(row.updated_at).toISOString(),
    updated_by: row.updated_by,
  };
}

function findById(db, id) {
  return rowToSync(db.prepare('SELECT * FROM sheet_sync WHERE id = ? AND deleted_at IS NULL').get(id));
}

function list(db, { businessIds } = {}) {
  const clauses = ['deleted_at IS NULL'];
  const params = [];
  if (Array.isArray(businessIds) && businessIds.length) {
    clauses.push(`business_id IN (${businessIds.map(() => '?').join(',')})`);
    params.push(...businessIds);
  }
  return db
    .prepare(`SELECT * FROM sheet_sync WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC`)
    .all(...params)
    .map(rowToSync);
}

function listSchedulable(db) {
  return db
    .prepare(
      `SELECT * FROM sheet_sync
       WHERE deleted_at IS NULL AND enabled = 1 AND cadence != 'manual'
         AND id NOT IN (SELECT sheet_sync_id FROM sheet_sync_run WHERE status = 'running')`
    )
    .all()
    .map(rowToSync);
}

// A `running` sheet_sync_run whose process died (crash, redeploy) without ever
// calling finishRun stays 'running' forever, which permanently excludes that
// sync from listSchedulable — real incident 2026-09-29, see config.js's header.
// Called by the scheduler on every tick, before listSchedulable, so a dead run
// self-heals on its own within one tick interval instead of needing a manual
// DB fix. Returns the reaped run ids (empty array when nothing was stale).
function reapStaleRuns(db, { now, staleAfterMs }) {
  const cutoff = now - staleAfterMs;
  const stale = db.prepare(`SELECT id FROM sheet_sync_run WHERE status = 'running' AND started_at < ?`).all(cutoff);
  if (stale.length === 0) return [];
  const reap = db.prepare(
    `UPDATE sheet_sync_run SET status = 'failed', error = ?, finished_at = ? WHERE id = ?`
  );
  const ids = stale.map((r) => r.id);
  for (const id of ids) {
    reap.run('reaped: run exceeded staleness timeout without finishing (process likely died mid-run)', now, id);
  }
  return ids;
}

const COLUMNS = [
  'name',
  'enabled',
  'data_source',
  'conditions',
  'identity_field',
  'full_name_field',
  'phone_field',
  'email_field',
  'tier_field',
  'geo_state_field',
  'rm_name_field',
  'dc_name_field',
  'product_external_ref',
  'product_name',
  'product_kind',
  'metric',
  'unit',
  'goal_type',
  'period',
  'target_value',
  'target_field',
  'value_field',
  'cadence',
  'time_of_day',
];
const JSON_COLUMNS = new Set(['data_source', 'conditions']);

function create(db, value, businessId, actorId) {
  const id = crypto.randomUUID();
  const now = Date.now();
  const columns = ['id', 'business_id', ...COLUMNS, 'last_run_started_at', 'created_at', 'created_by', 'updated_at', 'updated_by'];
  const params = [
    id,
    businessId,
    ...COLUMNS.map((c) => {
      if (c === 'enabled') return value[c] ? 1 : 0;
      if (c === 'product_kind') return value[c] ?? 'activity';
      if (JSON_COLUMNS.has(c)) return JSON.stringify(value[c] ?? null);
      return value[c] ?? null;
    }),
    null,
    now,
    actorId,
    now,
    actorId,
  ];
  db.prepare(`INSERT INTO sheet_sync (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).run(...params);
  return findById(db, id);
}

function update(db, id, patch, actorId) {
  const sets = [];
  const params = [];
  for (const col of COLUMNS) {
    if (!(col in patch)) continue;
    sets.push(`${col} = ?`);
    if (col === 'enabled') params.push(patch[col] ? 1 : 0);
    else if (JSON_COLUMNS.has(col)) params.push(JSON.stringify(patch[col] ?? null));
    else params.push(patch[col]);
  }
  if (sets.length === 0) return findById(db, id);
  sets.push('updated_at = ?', 'updated_by = ?');
  params.push(Date.now(), actorId, id);
  db.prepare(`UPDATE sheet_sync SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  return findById(db, id);
}

function remove(db, id, actorId) {
  const now = Date.now();
  db.prepare('UPDATE sheet_sync SET deleted_at = ?, updated_at = ?, updated_by = ? WHERE id = ?').run(now, now, actorId, id);
  return rowToSync(db.prepare('SELECT * FROM sheet_sync WHERE id = ?').get(id));
}

function setLastRunStartedAt(db, id, startedAt) {
  db.prepare('UPDATE sheet_sync SET last_run_started_at = ? WHERE id = ?').run(startedAt, id);
}

// ---- sheet_sync_run / sheet_sync_run_detail --------------------------------

function rowToRun(row) {
  if (!row) return null;
  return {
    id: row.id,
    sheet_sync_id: row.sheet_sync_id,
    business_id: row.business_id,
    trigger: row.trigger,
    started_at: new Date(row.started_at).toISOString(),
    finished_at: row.finished_at ? new Date(row.finished_at).toISOString() : null,
    status: row.status,
    matched_count: row.matched_count ?? null,
    created_me_count: row.created_me_count ?? null,
    updated_me_count: row.updated_me_count ?? null,
    created_goal_count: row.created_goal_count ?? null,
    recorded_count: row.recorded_count ?? null,
    error: row.error ?? null,
  };
}

function createRun(db, { syncId, businessId, trigger, startedAt }) {
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO sheet_sync_run (id, sheet_sync_id, business_id, trigger, started_at, finished_at, status, matched_count, created_me_count, updated_me_count, created_goal_count, recorded_count, error)
     VALUES (?, ?, ?, ?, ?, NULL, 'running', NULL, NULL, NULL, NULL, NULL, NULL)`
  ).run(id, syncId, businessId, trigger, startedAt);
  return id;
}

function finishRun(db, runId, counts) {
  db.prepare(
    `UPDATE sheet_sync_run SET status = ?, matched_count = ?, created_me_count = ?, updated_me_count = ?, created_goal_count = ?, recorded_count = ?, error = ?, finished_at = ? WHERE id = ?`
  ).run(
    counts.status,
    counts.matchedCount ?? null,
    counts.createdMeCount ?? null,
    counts.updatedMeCount ?? null,
    counts.createdGoalCount ?? null,
    counts.recordedCount ?? null,
    counts.error ?? null,
    counts.finishedAt,
    runId
  );
}

function findRunById(db, id) {
  return rowToRun(db.prepare('SELECT * FROM sheet_sync_run WHERE id = ?').get(id));
}

function listRuns(db, syncId, limit = 50) {
  return db
    .prepare('SELECT * FROM sheet_sync_run WHERE sheet_sync_id = ? ORDER BY started_at DESC LIMIT ?')
    .all(syncId, limit)
    .map(rowToRun);
}

function rowToDetail(row) {
  if (!row) return null;
  return {
    id: row.id,
    sheet_sync_run_id: row.sheet_sync_run_id,
    recipient_label: row.recipient_label,
    status: row.status,
    error: row.error,
    created_at: new Date(row.created_at).toISOString(),
  };
}

function addDetail(db, { runId, recipientLabel, status, error }) {
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO sheet_sync_run_detail (id, sheet_sync_run_id, recipient_label, status, error, created_at) VALUES (?, ?, ?, ?, ?, ?)`
  ).run(id, runId, recipientLabel ?? null, status, error ?? null, Date.now());
  return id;
}

function listDetails(db, runId) {
  return db
    .prepare('SELECT * FROM sheet_sync_run_detail WHERE sheet_sync_run_id = ? ORDER BY created_at ASC')
    .all(runId)
    .map(rowToDetail);
}

module.exports = {
  rowToSync,
  findById,
  list,
  listSchedulable,
  reapStaleRuns,
  create,
  update,
  remove,
  setLastRunStartedAt,
  createRun,
  finishRun,
  findRunById,
  listRuns,
  addDetail,
  listDetails,
};
