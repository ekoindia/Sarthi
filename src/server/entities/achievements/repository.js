'use strict';

// Data access for the `progress_event` table (Achievements) — schema:
// migrations/0002_entities_goals.sql. Every function takes an open `db` (node:sqlite
// DatabaseSync) as its first argument so callers (controller/tests) control connection
// lifetime and can point at an isolated database in tests.
//
// This also reads (never writes, outside `rollup.recomputeGoalRollup`'s four derived
// columns) the shared `goal` table — Goal CRUD/lifecycle is owned by a different track,
// but every Achievement write is transactionally coupled to its owning Goal's rollup
// (api-contract §5, data-architecture §1.4.1), so this repository is the boundary where
// that coupling happens for this entity.

const crypto = require('node:crypto');
const rollup = require('./rollup');

function rowToAchievement(row) {
  if (!row) return null;
  return {
    id: row.id,
    business_id: row.business_id,
    external_ref: row.external_ref ?? null,
    goal_id: row.goal_id,
    goal_title: row.goal_title ?? null,
    product_name: row.product_name ?? null,
    micro_entrepreneur_id: row.micro_entrepreneur_id,
    micro_entrepreneur_name: row.me_full_name ?? null,
    occurred_on: row.occurred_on,
    recorded_at: new Date(row.recorded_at).toISOString(),
    value: row.value,
    value_kind: row.value_kind,
    unit: row.unit,
    period_key: row.period_key,
    source: row.source,
    note: row.note ?? null,
    superseded_at: row.superseded_at ? new Date(row.superseded_at).toISOString() : null,
    created_at: new Date(row.created_at).toISOString(),
    created_by: row.created_by,
    updated_at: new Date(row.updated_at).toISOString(),
    updated_by: row.updated_by,
  };
}

function findById(db, id) {
  return rowToAchievement(db.prepare('SELECT * FROM progress_event WHERE id = ?').get(id));
}

function findByExternalRef(db, businessId, externalRef) {
  return rowToAchievement(
    db
      .prepare('SELECT * FROM progress_event WHERE business_id = ? AND external_ref = ?')
      .get(businessId, externalRef)
  );
}

// Live (non-superseded) row for the (goal_id, occurred_on) natural key —
// ux_progress_event_natural_key.
function findLiveByNaturalKey(db, goalId, occurredOn) {
  return rowToAchievement(
    db
      .prepare(
        'SELECT * FROM progress_event WHERE goal_id = ? AND occurred_on = ? AND superseded_at IS NULL'
      )
      .get(goalId, occurredOn)
  );
}

// A later-dated live event on the same Goal with a lower value than `value` — used to
// surface the functional-spec §5.4 "progress went backward" warning on manual create too.
function findLaterLowerValue(db, goalId, occurredOn, value) {
  return db
    .prepare(
      `SELECT occurred_on, value FROM progress_event
       WHERE goal_id = ? AND occurred_on > ? AND superseded_at IS NULL AND value < ?
       ORDER BY occurred_on ASC LIMIT 1`
    )
    .get(goalId, occurredOn, value);
}

function findGoalById(db, id) {
  return db.prepare('SELECT * FROM goal WHERE id = ? AND deleted_at IS NULL').get(id);
}

function findGoalByExternalRef(db, businessId, externalRef) {
  return db
    .prepare('SELECT * FROM goal WHERE business_id = ? AND external_ref = ? AND deleted_at IS NULL')
    .get(businessId, externalRef);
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

// filters: { businessId, businessIds, goalId, microEntrepreneurId, occurredOnFrom,
// occurredOnTo, source, includeSuperseded }
function list(
  db,
  {
    businessId,
    businessIds,
    goalId,
    microEntrepreneurId,
    occurredOnFrom,
    occurredOnTo,
    source,
    includeSuperseded = false,
    limit = 50,
    cursor,
  } = {}
) {
  const clauses = [];
  const params = [];

  if (!includeSuperseded) {
    clauses.push('pe.superseded_at IS NULL');
  }
  if (businessId) {
    clauses.push('pe.business_id = ?');
    params.push(businessId);
  } else if (Array.isArray(businessIds) && businessIds.length) {
    clauses.push(`pe.business_id IN (${businessIds.map(() => '?').join(',')})`);
    params.push(...businessIds);
  }
  if (goalId) {
    clauses.push('pe.goal_id = ?');
    params.push(goalId);
  }
  if (microEntrepreneurId) {
    clauses.push('pe.micro_entrepreneur_id = ?');
    params.push(microEntrepreneurId);
  }
  if (occurredOnFrom) {
    clauses.push('pe.occurred_on >= ?');
    params.push(occurredOnFrom);
  }
  if (occurredOnTo) {
    clauses.push('pe.occurred_on <= ?');
    params.push(occurredOnTo);
  }
  if (source) {
    clauses.push('pe.source = ?');
    params.push(source);
  }

  // Newest-first (unlike most entity lists, which are oldest-first by
  // creation order): this is a chronological activity ledger, not a static
  // entity list, so "what happened most recently" is the natural read order
  // — and it keeps old data (seed-era test rows, stale corrections) from
  // permanently occupying page one ahead of everything real and current.
  const decoded = cursor ? decodeCursor(cursor) : null;
  if (decoded) {
    clauses.push('(pe.created_at < ? OR (pe.created_at = ? AND pe.id < ?))');
    params.push(decoded.created_at, decoded.created_at, decoded.id);
  }

  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const joined = `progress_event pe
     LEFT JOIN goal g ON g.id = pe.goal_id
     LEFT JOIN micro_entrepreneur me ON me.id = pe.micro_entrepreneur_id
     LEFT JOIN product_activity pa ON pa.id = g.product_activity_id`;

  const countRow = db.prepare(`SELECT COUNT(*) AS n FROM ${joined} ${where}`).get(...params);

  const pageParams = [...params, limit + 1];
  const rows = db
    .prepare(
      `SELECT pe.*, g.title AS goal_title, me.full_name AS me_full_name, pa.name AS product_name FROM ${joined} ${where}
       ORDER BY pe.created_at DESC, pe.id DESC LIMIT ?`
    )
    .all(...pageParams);

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const nextCursor = hasMore ? encodeCursor(page[page.length - 1]) : null;

  return {
    data: page.map(rowToAchievement),
    totalCount: countRow.n,
    nextCursor,
  };
}

// Real product-wise and CSP-wise achievement rollups — "what are we doing,
// how much have we achieved" — for GET /achievements/summary. Reads straight
// off the real `goal` table's own current target_value/progress_value (the
// same numbers every other real progress surface in this app already
// trusts, kept current by Sheet Sync/the planner — not a separate,
// potentially-stale copy), scoped to this Business's real ACTIVE goals only
// (a cancelled/paused Goal isn't real ongoing work to report on).
function summary(db, { businessId, businessIds } = {}) {
  const clauses = ["g.status = 'active'", 'g.deleted_at IS NULL'];
  const params = [];
  if (businessId) {
    clauses.push('g.business_id = ?');
    params.push(businessId);
  } else if (Array.isArray(businessIds) && businessIds.length) {
    clauses.push(`g.business_id IN (${businessIds.map(() => '?').join(',')})`);
    params.push(...businessIds);
  }
  const where = `WHERE ${clauses.join(' AND ')}`;

  // 'total-transactions' is Eric's internal commission-eligibility activity
  // (every real CSP has one, doubling as their sole Goal in many cases) —
  // not a scheme/product a CSP is actually working toward, so it's excluded
  // from this card grid per explicit user request. Still counted in totals/
  // by_csp above/below (those read the real Goal roster as a whole).
  const byProduct = db
    .prepare(
      `SELECT pa.id AS product_activity_id, pa.name AS product_name, pa.external_ref AS product_ref, pa.kind,
              COUNT(DISTINCT g.micro_entrepreneur_id) AS csp_count,
              COUNT(g.id) AS goal_count,
              SUM(CASE WHEN g.progress_value >= g.target_value THEN 1 ELSE 0 END) AS achieved_count,
              SUM(g.progress_value) AS total_progress,
              SUM(g.target_value) AS total_target
       FROM goal g
       JOIN product_activity pa ON pa.id = g.product_activity_id
       ${where} AND pa.external_ref != 'total-transactions'
       GROUP BY pa.id
       ORDER BY total_target DESC`
    )
    .all(...params);

  const byCsp = db
    .prepare(
      `SELECT me.id AS micro_entrepreneur_id, me.full_name, me.external_ref AS csp_code, me.tier,
              COUNT(g.id) AS goal_count,
              SUM(CASE WHEN g.progress_value >= g.target_value THEN 1 ELSE 0 END) AS achieved_count,
              AVG(g.progress_pct) AS avg_progress_pct
       FROM goal g
       JOIN micro_entrepreneur me ON me.id = g.micro_entrepreneur_id
       ${where}
       GROUP BY me.id
       ORDER BY avg_progress_pct DESC`
    )
    .all(...params);

  const totalsRow = db
    .prepare(
      `SELECT COUNT(DISTINCT g.micro_entrepreneur_id) AS csp_count, COUNT(g.id) AS goal_count,
              SUM(CASE WHEN g.progress_value >= g.target_value THEN 1 ELSE 0 END) AS achieved_count
       FROM goal g
       ${where}`
    )
    .get(...params);

  return {
    totals: {
      csp_count: totalsRow.csp_count,
      goal_count: totalsRow.goal_count,
      achieved_count: totalsRow.achieved_count,
    },
    by_product: byProduct.map((r) => ({
      product_activity_id: r.product_activity_id,
      product_name: r.product_name,
      product_ref: r.product_ref,
      kind: r.kind,
      csp_count: r.csp_count,
      goal_count: r.goal_count,
      achieved_count: r.achieved_count,
      total_progress: r.total_progress,
      total_target: r.total_target,
      pct: r.total_target > 0 ? Math.round((r.total_progress / r.total_target) * 1000) / 10 : 0,
    })),
    by_csp: byCsp.map((r) => ({
      micro_entrepreneur_id: r.micro_entrepreneur_id,
      full_name: r.full_name,
      csp_code: r.csp_code,
      tier: r.tier,
      goal_count: r.goal_count,
      achieved_count: r.achieved_count,
      avg_progress_pct: r.avg_progress_pct == null ? 0 : Math.round(r.avg_progress_pct * 10) / 10,
    })),
  };
}

// Which CSPs did a given product, and how much — the drill-down behind
// clicking one "By product" card in the summary UI. Same real active-Goal
// scope as `summary`, narrowed to one product_activity_id, grouped by CSP.
function productCsps(db, { businessId, businessIds, productActivityId }) {
  const clauses = ["g.status = 'active'", 'g.deleted_at IS NULL', 'g.product_activity_id = ?'];
  const params = [productActivityId];
  if (businessId) {
    clauses.push('g.business_id = ?');
    params.push(businessId);
  } else if (Array.isArray(businessIds) && businessIds.length) {
    clauses.push(`g.business_id IN (${businessIds.map(() => '?').join(',')})`);
    params.push(...businessIds);
  }
  const where = `WHERE ${clauses.join(' AND ')}`;

  const rows = db
    .prepare(
      `SELECT me.id AS micro_entrepreneur_id, me.full_name, me.external_ref AS csp_code, me.tier,
              COUNT(g.id) AS goal_count,
              SUM(CASE WHEN g.progress_value >= g.target_value THEN 1 ELSE 0 END) AS achieved_count,
              SUM(g.progress_value) AS progress_value,
              SUM(g.target_value) AS target_value
       FROM goal g
       JOIN micro_entrepreneur me ON me.id = g.micro_entrepreneur_id
       ${where}
       GROUP BY me.id
       ORDER BY (SUM(g.progress_value) * 1.0 / NULLIF(SUM(g.target_value), 0)) DESC`
    )
    .all(...params);

  return rows.map((r) => ({
    micro_entrepreneur_id: r.micro_entrepreneur_id,
    full_name: r.full_name,
    csp_code: r.csp_code,
    tier: r.tier,
    goal_count: r.goal_count,
    achieved_count: r.achieved_count,
    progress_value: r.progress_value,
    target_value: r.target_value,
    pct: r.target_value > 0 ? Math.round((r.progress_value / r.target_value) * 1000) / 10 : 0,
  }));
}

// Creates a new Achievement, OR upserts (updates in place) the live row already
// occupying the (goal_id, occurred_on) natural key — api-contract §5's
// "Create (upserts on (goal_id, occurred_on))", implementing data-architecture
// §1.5.1's "normal path". Always recomputes the owning Goal's rollup in the same
// transaction (data-architecture §1.4.1). `now` is injectable for deterministic tests.
function upsert(db, goal, value, actorId, now = Date.now()) {
  const existing = findLiveByNaturalKey(db, goal.id, value.occurred_on);

  let id;
  db.exec('BEGIN IMMEDIATE');
  try {
    if (existing) {
      id = existing.id;
      db.prepare(
        `UPDATE progress_event
         SET value = ?, value_kind = ?, unit = ?, note = ?, external_ref = COALESCE(?, external_ref),
             updated_at = ?, updated_by = ?
         WHERE id = ?`
      ).run(value.value, value.value_kind, value.unit, value.note ?? null, value.external_ref ?? null, now, actorId, id);
    } else {
      id = crypto.randomUUID();
      db.prepare(
        `INSERT INTO progress_event (
          id, business_id, external_ref, goal_id, micro_entrepreneur_id, occurred_on,
          recorded_at, value, value_kind, unit, period_key, source, note, superseded_at,
          created_at, created_by, updated_at, updated_by, deleted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, NULL)`
      ).run(
        id,
        goal.business_id,
        value.external_ref ?? null,
        goal.id,
        goal.micro_entrepreneur_id,
        value.occurred_on,
        now,
        value.value,
        value.value_kind,
        value.unit,
        value.period_key,
        value.source,
        value.note ?? null,
        now,
        actorId,
        now,
        actorId
      );
    }

    rollup.recomputeGoalRollup(db, goal.id, actorId, now);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return { achievement: findById(db, id), wasUpdate: !!existing };
}

const PATCHABLE_COLUMNS = ['value', 'value_kind', 'unit', 'note', 'external_ref'];

// In-place edit of an existing Achievement (only while its Goal's current period is
// open — enforced by the controller/auth layer before calling this). Recomputes the
// owning Goal's rollup in the same transaction.
function patch(db, existing, patchValue, actorId, now = Date.now()) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const sets = [];
    const params = [];
    for (const col of PATCHABLE_COLUMNS) {
      if (!(col in patchValue)) continue;
      sets.push(`${col} = ?`);
      params.push(patchValue[col]);
    }
    if (sets.length) {
      sets.push('updated_at = ?', 'updated_by = ?');
      params.push(now, actorId, existing.id);
      db.prepare(`UPDATE progress_event SET ${sets.join(', ')} WHERE id = ?`).run(...params);
    }
    rollup.recomputeGoalRollup(db, existing.goal_id, actorId, now);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return findById(db, existing.id);
}

// Historical Correction (data-architecture §1.5.1 / functional-spec §5.6): supersedes
// the existing row (never overwrites), inserts a new corrected row, and writes an
// audit-log entry. Deliberately does NOT recompute the Goal's rollup — the period/Goal
// is closed, so this only changes historical reporting, never live progress
// (data-architecture §1.5.1's closing note).
function correct(db, existing, correctedValue, reason, actorId, now = Date.now()) {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('UPDATE progress_event SET superseded_at = ?, updated_at = ?, updated_by = ? WHERE id = ?').run(
      now,
      now,
      actorId,
      existing.id
    );

    const newId = crypto.randomUUID();
    const notePrefix = `[correction:${actorId}] ${reason}`;
    db.prepare(
      `INSERT INTO progress_event (
        id, business_id, external_ref, goal_id, micro_entrepreneur_id, occurred_on,
        recorded_at, value, value_kind, unit, period_key, source, note, superseded_at,
        created_at, created_by, updated_at, updated_by, deleted_at
      ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, NULL)`
    ).run(
      newId,
      existing.business_id,
      existing.goal_id,
      existing.micro_entrepreneur_id,
      existing.occurred_on,
      now,
      correctedValue,
      existing.value_kind,
      existing.unit,
      existing.period_key,
      existing.source,
      notePrefix,
      now,
      actorId,
      now,
      actorId
    );

    const logId = crypto.randomUUID();
    db.prepare(
      `INSERT INTO progress_event_correction_log (
        id, business_id, goal_id, superseded_event_id, new_event_id, reason, corrected_by, corrected_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(logId, existing.business_id, existing.goal_id, existing.id, newId, reason, actorId, now);

    db.exec('COMMIT');
    return {
      supersededEvent: findById(db, existing.id),
      newEvent: findById(db, newId),
      correctionLogId: logId,
    };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

module.exports = {
  rowToAchievement,
  findById,
  findByExternalRef,
  findLiveByNaturalKey,
  findLaterLowerValue,
  findGoalById,
  findGoalByExternalRef,
  list,
  summary,
  productCsps,
  upsert,
  patch,
  correct,
};
