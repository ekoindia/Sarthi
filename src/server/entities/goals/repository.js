'use strict';

// Data access for the `goal` table (schema: migrations/0002_entities_goals.sql).
// Every function takes an open `db` (node:sqlite DatabaseSync) as its first argument
// so callers (controller/tests) control connection lifetime and can point at an
// isolated database in tests.

const crypto = require('node:crypto');

function rowToGoal(row) {
  if (!row) return null;
  return {
    id: row.id,
    business_id: row.business_id,
    external_ref: row.external_ref,
    micro_entrepreneur_id: row.micro_entrepreneur_id,
    product_activity_id: row.product_activity_id,
    title: row.title,
    goal_type: row.goal_type,
    metric: row.metric,
    target_value: row.target_value,
    unit: row.unit,
    baseline_value: row.baseline_value ?? null,
    baseline_as_of: row.baseline_as_of ?? null,
    direction: row.direction,
    period: row.period ?? null,
    period_anchor_day: row.period_anchor_day ?? null,
    recurs_until: row.recurs_until ?? null,
    due_date: row.due_date ?? null,
    starts_on: row.starts_on,
    status: row.status,
    priority: row.priority ?? null,
    current_period_start: row.current_period_start ?? null,
    current_period_end: row.current_period_end ?? null,
    progress_value: row.progress_value,
    progress_pct: row.progress_pct,
    pace_status: row.pace_status,
    progress_updated_at: row.progress_updated_at ? new Date(row.progress_updated_at).toISOString() : null,
    // Real agent-set override (migrations/0040) — null unless
    // planner.js#maybeReviseTarget has actually revised this Goal's target.
    // Never confuse with `target_value` above: that stays exactly what
    // Sheet Sync last wrote; domain/progress.js#effectiveTarget is what
    // decides which one is actually in effect for a given period.
    agent_target_value: row.agent_target_value ?? null,
    agent_target_effective_period: row.agent_target_effective_period ?? null,
    created_at: new Date(row.created_at).toISOString(),
    created_by: row.created_by,
    updated_at: new Date(row.updated_at).toISOString(),
    updated_by: row.updated_by,
  };
}

function findById(db, id) {
  const row = db.prepare('SELECT * FROM goal WHERE id = ? AND deleted_at IS NULL').get(id);
  return rowToGoal(row);
}

function findByExternalRef(db, businessId, externalRef) {
  const row = db
    .prepare('SELECT * FROM goal WHERE business_id = ? AND external_ref = ? AND deleted_at IS NULL')
    .get(businessId, externalRef);
  return rowToGoal(row);
}

// The active-triple duplicate guard (api-contract §4 / functional-spec §4.7 AC4):
// at most one *active* Goal per (micro_entrepreneur_id, product_activity_id, metric).
function findActiveTriple(db, { microEntrepreneurId, productActivityId, metric }, excludeId) {
  const row = db
    .prepare(
      `SELECT * FROM goal
       WHERE micro_entrepreneur_id = ? AND product_activity_id = ? AND metric = ?
         AND status = 'active' AND deleted_at IS NULL
         AND id != COALESCE(?, '')`
    )
    .get(microEntrepreneurId, productActivityId, metric, excludeId || null);
  return rowToGoal(row);
}

function encodeCursor(row) {
  return Buffer.from(JSON.stringify({ created_at: row.created_at, id: row.id }), 'utf8').toString(
    'base64url'
  );
}

function decodeCursor(cursor) {
  try {
    const decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (typeof decoded.created_at !== 'number' || typeof decoded.id !== 'string') return null;
    return decoded;
  } catch {
    return null;
  }
}

// filters: { businessIds, microEntrepreneurId, productActivityId, goalType, status,
//            paceStatus, metric, priority, dueBefore, dueAfter, q, limit, cursor }
function list(db, filters = {}) {
  const {
    businessIds,
    microEntrepreneurId,
    productActivityId,
    goalType,
    status,
    paceStatus,
    metric,
    priority,
    dueBefore,
    dueAfter,
    q,
    limit = 50,
    cursor,
  } = filters;

  const clauses = ['deleted_at IS NULL'];
  const params = [];

  if (Array.isArray(businessIds) && businessIds.length) {
    clauses.push(`business_id IN (${businessIds.map(() => '?').join(',')})`);
    params.push(...businessIds);
  }
  if (microEntrepreneurId) {
    clauses.push('micro_entrepreneur_id = ?');
    params.push(microEntrepreneurId);
  }
  if (productActivityId) {
    clauses.push('product_activity_id = ?');
    params.push(productActivityId);
  }
  if (goalType) {
    clauses.push('goal_type = ?');
    params.push(goalType);
  }
  if (status) {
    clauses.push('status = ?');
    params.push(status);
  }
  if (paceStatus) {
    clauses.push('pace_status = ?');
    params.push(paceStatus);
  }
  if (metric) {
    clauses.push('metric = ?');
    params.push(metric);
  }
  if (priority) {
    clauses.push('priority = ?');
    params.push(priority);
  }
  if (dueBefore) {
    clauses.push('due_date IS NOT NULL AND due_date < ?');
    params.push(dueBefore);
  }
  if (dueAfter) {
    clauses.push('due_date IS NOT NULL AND due_date > ?');
    params.push(dueAfter);
  }
  if (q) {
    clauses.push('(title LIKE ? OR external_ref LIKE ?)');
    params.push(`%${q}%`, `%${q}%`);
  }

  const decoded = cursor ? decodeCursor(cursor) : null;
  if (decoded) {
    clauses.push('(created_at > ? OR (created_at = ? AND id > ?))');
    params.push(decoded.created_at, decoded.created_at, decoded.id);
  }

  const where = `WHERE ${clauses.join(' AND ')}`;

  const countRow = db.prepare(`SELECT COUNT(*) AS n FROM goal ${where}`).get(...params);

  const pageParams = [...params, limit + 1];
  const rows = db
    .prepare(`SELECT * FROM goal ${where} ORDER BY created_at ASC, id ASC LIMIT ?`)
    .all(...pageParams);

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const nextCursor = hasMore ? encodeCursor(page[page.length - 1]) : null;

  return {
    data: page.map(rowToGoal),
    totalCount: countRow.n,
    nextCursor,
  };
}

// The CSP-level focus layer (agent/focusPlanner.js) picks one Goal per
// Micro-entrepreneur to actually nudge about and withholds every sibling's
// Nudge — a decision that's otherwise invisible on this list. Keyed by
// micro_entrepreneur_id so the caller can attach `is_focus_goal` per row
// without an N+1 query per Goal.
function focusMapForMes(db, meIds) {
  const ids = Array.from(new Set(meIds)).filter(Boolean);
  const map = new Map();
  if (!ids.length) return map;
  const rows = db
    .prepare(
      `SELECT micro_entrepreneur_id, focus_goal_id, focus_reason FROM csp_focus_plan
       WHERE micro_entrepreneur_id IN (${ids.map(() => '?').join(',')}) AND superseded_by IS NULL`
    )
    .all(...ids);
  for (const row of rows) {
    map.set(row.micro_entrepreneur_id, { focusGoalId: row.focus_goal_id, focusReason: row.focus_reason });
  }
  return map;
}

// Derives the initial current_period_start/end at creation time (data-model §2.2's
// "period window"). Monthly: calendar-month window containing `starts_on` (UTC
// calendar, since Business timezone resolution belongs to a different track's data).
// One-time: starts_on -> due_date.
function initialPeriodWindow(goalType, startsOn, dueDate) {
  if (goalType === 'one_time') {
    return { current_period_start: startsOn, current_period_end: dueDate };
  }
  const [y, m] = startsOn.split('-').map(Number);
  const start = `${y}-${String(m).padStart(2, '0')}-01`;
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const end = `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  return { current_period_start: start, current_period_end: end };
}

function create(db, value, businessId, actorId) {
  const id = crypto.randomUUID();
  const now = Date.now();
  const { current_period_start, current_period_end } = initialPeriodWindow(
    value.goal_type,
    value.starts_on,
    value.due_date
  );

  db.prepare(
    `INSERT INTO goal (
      id, business_id, external_ref, micro_entrepreneur_id, product_activity_id, title,
      goal_type, metric, target_value, unit, baseline_value, baseline_as_of, direction,
      period, period_anchor_day, recurs_until, due_date, starts_on, status, priority,
      current_period_start, current_period_end, progress_value, progress_pct, pace_status,
      progress_updated_at, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    businessId,
    value.external_ref,
    value.micro_entrepreneur_id,
    value.product_activity_id,
    value.title,
    value.goal_type,
    value.metric,
    value.target_value,
    value.unit,
    value.baseline_value,
    value.baseline_as_of,
    value.direction,
    value.period,
    value.period_anchor_day,
    value.recurs_until,
    value.due_date,
    value.starts_on,
    value.status,
    value.priority,
    current_period_start,
    current_period_end,
    0,
    0,
    'on_track',
    null,
    now,
    actorId,
    now,
    actorId
  );
  return findById(db, id);
}

const PATCHABLE_COLUMNS = [
  'external_ref',
  'title',
  'metric',
  'target_value',
  'unit',
  'direction',
  'baseline_value',
  'baseline_as_of',
  'period',
  'period_anchor_day',
  'recurs_until',
  'due_date',
  'priority',
  'status',
  // agent_target_value/agent_target_effective_period (migrations/0040) are
  // an internal, agent-only override — not part of entities/goals/
  // validation.js's own PATCH schema, so the operator-facing HTTP endpoint
  // (controller.js) can never set these regardless of this list; they're
  // here only so Sheet Sync's own real-diff branch
  // (jobs/sheetSync/runner.js) can clear them through this same generic
  // update() rather than a second write path.
  'agent_target_value',
  'agent_target_effective_period',
];

function update(db, id, patch, actorId) {
  const sets = [];
  const params = [];
  for (const col of PATCHABLE_COLUMNS) {
    if (!(col in patch)) continue;
    sets.push(`${col} = ?`);
    params.push(patch[col]);
  }
  if (sets.length === 0) return findById(db, id);

  sets.push('updated_at = ?', 'updated_by = ?');
  params.push(Date.now(), actorId, id);

  db.prepare(`UPDATE goal SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  return findById(db, id);
}

// DELETE = soft-delete: status -> cancelled, deleted_at set (api-contract §4). The
// returned row deliberately bypasses findById's `deleted_at IS NULL` filter so the
// caller can still see the just-archived record in the response body.
function cancel(db, id, actorId) {
  const now = Date.now();
  db.prepare(
    "UPDATE goal SET status = 'cancelled', deleted_at = ?, updated_at = ?, updated_by = ? WHERE id = ?"
  ).run(now, now, actorId, id);
  const row = db.prepare('SELECT * FROM goal WHERE id = ?').get(id);
  return rowToGoal(row);
}

function findMicroEntrepreneur(db, businessId, id) {
  return db
    .prepare('SELECT * FROM micro_entrepreneur WHERE id = ? AND business_id = ? AND deleted_at IS NULL')
    .get(id, businessId);
}

function findProductActivity(db, businessId, id) {
  return db
    .prepare('SELECT * FROM product_activity WHERE id = ? AND business_id = ? AND deleted_at IS NULL')
    .get(id, businessId);
}

module.exports = {
  rowToGoal,
  findById,
  findByExternalRef,
  findActiveTriple,
  list,
  focusMapForMes,
  create,
  update,
  cancel,
  findMicroEntrepreneur,
  findProductActivity,
  initialPeriodWindow,
};
