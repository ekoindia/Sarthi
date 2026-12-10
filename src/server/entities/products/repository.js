'use strict';

// SQL access layer for `product_activity` (migrations/0002_entities_goals.sql). This is
// the ONE place allowed to write that table (data-architecture.md §4 — "one upsert
// function per entity"); manual CRUD and bulk-commit both route through here.

const crypto = require('node:crypto');

function toApiShape(row) {
  if (!row) return null;
  return {
    id: row.id,
    business_id: row.business_id,
    external_ref: row.external_ref,
    name: row.name,
    kind: row.kind,
    default_metric: row.default_metric,
    default_unit: row.default_unit,
    description: row.description ?? null,
    is_active: !!row.is_active,
    created_at: new Date(row.created_at).toISOString(),
    created_by: row.created_by,
    updated_at: new Date(row.updated_at).toISOString(),
    updated_by: row.updated_by,
  };
}

function encodeCursor(row) {
  return Buffer.from(JSON.stringify({ created_at: row.created_at, id: row.id }), 'utf8').toString('base64url');
}

function decodeCursor(cursor) {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (typeof parsed.created_at !== 'number' || typeof parsed.id !== 'string') return null;
    return parsed;
  } catch {
    return null;
  }
}

function findById(db, id) {
  const row = db.prepare('SELECT * FROM product_activity WHERE id = ? AND deleted_at IS NULL').get(id);
  return row || null;
}

// Scoped lookup used for tenant-hiding 404s (api-contract §0.2 — an Admin naming
// another Business's id must get 404, not a 403 that would confirm existence).
function findByIdInBusiness(db, businessId, id) {
  const row = db
    .prepare('SELECT * FROM product_activity WHERE id = ? AND business_id = ? AND deleted_at IS NULL')
    .get(id, businessId);
  return row || null;
}

function findByExternalRef(db, businessId, externalRef) {
  const row = db
    .prepare('SELECT * FROM product_activity WHERE business_id = ? AND external_ref = ? AND deleted_at IS NULL')
    .get(businessId, externalRef);
  return row || null;
}

function getBusinessExternalRef(db, businessId) {
  const row = db.prepare('SELECT external_ref FROM business WHERE id = ?').get(businessId);
  return row ? row.external_ref : null;
}

function businessExists(db, businessId) {
  return !!db.prepare('SELECT 1 FROM business WHERE id = ? AND deleted_at IS NULL').get(businessId);
}

function activeGoalCountFor(db, productActivityId) {
  const row = db
    .prepare("SELECT COUNT(*) AS n FROM goal WHERE product_activity_id = ? AND status = 'active' AND deleted_at IS NULL")
    .get(productActivityId);
  return row ? row.n : 0;
}

// filter: { businessIds: string[]|null (null = no restriction, operator "all"), kind,
//   isActive, defaultMetric, q, cursor, limit }
function list(db, filter) {
  const where = ['deleted_at IS NULL'];
  const params = [];

  if (filter.businessIds && filter.businessIds.length) {
    where.push(`business_id IN (${filter.businessIds.map(() => '?').join(',')})`);
    params.push(...filter.businessIds);
  }
  if (filter.kind) {
    where.push('kind = ?');
    params.push(filter.kind);
  }
  if (filter.isActive !== undefined && filter.isActive !== null) {
    where.push('is_active = ?');
    params.push(filter.isActive ? 1 : 0);
  }
  if (filter.defaultMetric) {
    where.push('default_metric = ?');
    params.push(filter.defaultMetric);
  }
  if (filter.q) {
    where.push('(name LIKE ? OR external_ref LIKE ?)');
    const like = `%${filter.q}%`;
    params.push(like, like);
  }

  const countRow = db
    .prepare(`SELECT COUNT(*) AS n FROM product_activity WHERE ${where.join(' AND ')}`)
    .get(...params);

  const cursorClauseParams = [...params];
  let cursorClause = '';
  if (filter.cursor) {
    const decoded = decodeCursor(filter.cursor);
    if (decoded) {
      cursorClause = ' AND (created_at > ? OR (created_at = ? AND id > ?))';
      cursorClauseParams.push(decoded.created_at, decoded.created_at, decoded.id);
    }
  }

  const limit = filter.limit || 50;
  const rows = db
    .prepare(
      `SELECT * FROM product_activity WHERE ${where.join(' AND ')}${cursorClause}
       ORDER BY created_at ASC, id ASC LIMIT ?`
    )
    .all(...cursorClauseParams, limit + 1);

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;

  return {
    data: page.map(toApiShape),
    nextCursor: hasMore ? encodeCursor(page[page.length - 1]) : null,
    totalCount: countRow.n,
  };
}

function insert(db, data, actor, now) {
  const id = data.id || crypto.randomUUID();
  const ts = now ?? Date.now();
  db.prepare(
    `INSERT INTO product_activity
       (id, business_id, external_ref, name, kind, default_metric, default_unit,
        description, is_active, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    data.business_id,
    data.external_ref,
    data.name,
    data.kind,
    data.default_metric,
    data.default_unit,
    data.description ?? null,
    data.is_active === false ? 0 : 1,
    ts,
    actor,
    ts,
    actor
  );
  return findById(db, id);
}

// JSON-Merge-Patch style update: only keys present in `patch` are set.
function updateById(db, id, patch, actor, now) {
  const columns = [];
  const params = [];
  for (const [key, value] of Object.entries(patch)) {
    columns.push(`${key} = ?`);
    params.push(key === 'is_active' ? (value ? 1 : 0) : value);
  }
  if (!columns.length) return findById(db, id);
  const ts = now ?? Date.now();
  columns.push('updated_at = ?', 'updated_by = ?');
  params.push(ts, actor, id);
  db.prepare(`UPDATE product_activity SET ${columns.join(', ')} WHERE id = ?`).run(...params);
  return findById(db, id);
}

function softDeleteById(db, id, actor, now) {
  const ts = now ?? Date.now();
  db.prepare(
    `UPDATE product_activity SET is_active = 0, deleted_at = ?, updated_at = ?, updated_by = ? WHERE id = ?`
  ).run(ts, ts, actor, id);
  // findById filters deleted_at IS NULL, which would now exclude the row just archived —
  // fetch it directly so the caller gets back the post-delete state to confirm with.
  return db.prepare('SELECT * FROM product_activity WHERE id = ?').get(id) || null;
}

// Single upsert function both manual PATCH-driven updates and bulk-upload commits
// route through for the actual write (data-architecture §4 invariant): select by
// (business_id, external_ref) among live rows, update if found, else insert.
function upsert(db, businessId, normalized, actor, now) {
  const existing = findByExternalRef(db, businessId, normalized.external_ref);
  if (existing) {
    const patch = {};
    for (const key of ['name', 'kind', 'default_metric', 'default_unit', 'description', 'is_active']) {
      if (Object.prototype.hasOwnProperty.call(normalized, key) && normalized[key] !== undefined) {
        patch[key] = normalized[key];
      }
    }
    const updated = updateById(db, existing.id, patch, actor, now);
    return { row: updated, wasInsert: false };
  }
  const inserted = insert(
    db,
    {
      business_id: businessId,
      external_ref: normalized.external_ref,
      name: normalized.name,
      kind: normalized.kind,
      default_metric: normalized.default_metric,
      default_unit: normalized.default_unit,
      description: normalized.description,
      is_active: normalized.is_active !== false,
    },
    actor,
    now
  );
  return { row: inserted, wasInsert: true };
}

module.exports = {
  toApiShape,
  findById,
  findByIdInBusiness,
  findByExternalRef,
  getBusinessExternalRef,
  businessExists,
  activeGoalCountFor,
  list,
  insert,
  updateById,
  softDeleteById,
  upsert,
  encodeCursor,
  decodeCursor,
};
