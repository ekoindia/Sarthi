'use strict';

// Data access for the `business` table (schema: db/migrations/0002_entities_goals.sql).
// Every function takes an open `db` (node:sqlite DatabaseSync) as its first argument
// so callers (controller/tests) control connection lifetime and can point at an
// isolated database in tests.

const crypto = require('node:crypto');

function rowToBusiness(row) {
  if (!row) return null;
  return {
    id: row.id,
    external_ref: row.external_ref,
    name: row.name,
    status: row.status,
    default_currency: row.default_currency,
    default_timezone: row.default_timezone,
    default_locale: row.default_locale,
    contact_email: row.contact_email ?? null,
    notes: row.notes ?? null,
    nudge_frequency_cap: row.nudge_frequency_cap ?? null,
    default_channels_allowed: JSON.parse(row.default_channels_allowed),
    created_at: new Date(row.created_at).toISOString(),
    created_by: row.created_by,
    updated_at: new Date(row.updated_at).toISOString(),
    updated_by: row.updated_by,
  };
}

function findById(db, id) {
  const row = db.prepare('SELECT * FROM business WHERE id = ?').get(id);
  return rowToBusiness(row);
}

function findByExternalRef(db, externalRef) {
  const row = db.prepare('SELECT * FROM business WHERE external_ref = ?').get(externalRef);
  return rowToBusiness(row);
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

// filters: { status, q, businessId } — businessId scopes the list to exactly one row
// (used for admin:own, whose list is always 0-or-1 items, api-contract §1).
function list(db, { status, q, businessId, limit = 50, cursor } = {}) {
  const clauses = [];
  const params = [];

  if (businessId) {
    clauses.push('id = ?');
    params.push(businessId);
  }
  if (status) {
    clauses.push('status = ?');
    params.push(status);
  }
  if (q) {
    clauses.push('(name LIKE ? OR external_ref LIKE ?)');
    params.push(`%${q}%`, `%${q}%`);
  }

  const decoded = cursor ? decodeCursor(cursor) : null;
  if (decoded) {
    clauses.push('(created_at > ? OR (created_at = ? AND id > ?))');
    params.push(decoded.created_at, decoded.created_at, decoded.id);
  }

  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';

  const countRow = db
    .prepare(`SELECT COUNT(*) AS n FROM business ${where}`)
    .get(...params);

  const pageParams = [...params, limit + 1];
  const rows = db
    .prepare(`SELECT * FROM business ${where} ORDER BY created_at ASC, id ASC LIMIT ?`)
    .all(...pageParams);

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const nextCursor = hasMore ? encodeCursor(page[page.length - 1]) : null;

  return {
    data: page.map(rowToBusiness),
    totalCount: countRow.n,
    nextCursor,
  };
}

function create(db, value, actorId) {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO business (
      id, external_ref, name, status, default_currency, default_timezone, default_locale,
      contact_email, notes, nudge_frequency_cap, default_channels_allowed,
      created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    value.external_ref,
    value.name,
    value.status,
    value.default_currency,
    value.default_timezone,
    value.default_locale,
    value.contact_email,
    value.notes,
    value.nudge_frequency_cap,
    JSON.stringify(value.default_channels_allowed),
    now,
    actorId,
    now,
    actorId
  );
  return findById(db, id);
}

const PATCHABLE_COLUMNS = [
  'external_ref',
  'name',
  'status',
  'default_currency',
  'default_timezone',
  'default_locale',
  'contact_email',
  'notes',
  'nudge_frequency_cap',
  'default_channels_allowed',
];

function update(db, id, patch, actorId) {
  const sets = [];
  const params = [];
  for (const col of PATCHABLE_COLUMNS) {
    if (!(col in patch)) continue;
    sets.push(`${col} = ?`);
    params.push(col === 'default_channels_allowed' ? JSON.stringify(patch[col]) : patch[col]);
  }
  if (sets.length === 0) return findById(db, id);

  sets.push('updated_at = ?', 'updated_by = ?');
  params.push(Date.now(), actorId, id);

  db.prepare(`UPDATE business SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  return findById(db, id);
}

function archive(db, id, actorId) {
  db.prepare('UPDATE business SET status = ?, updated_at = ?, updated_by = ? WHERE id = ?').run(
    'archived',
    Date.now(),
    actorId,
    id
  );
  return findById(db, id);
}

// Dependent counts surfaced by the archive-confirmation flow (functional-spec §1.5's
// "This will stop nudge planning for N active goals across M partners").
function countDependents(db, id) {
  const partners = db
    .prepare(
      "SELECT COUNT(*) AS n FROM micro_entrepreneur WHERE business_id = ? AND status = 'active' AND deleted_at IS NULL"
    )
    .get(id).n;
  const goals = db
    .prepare(
      "SELECT COUNT(*) AS n FROM goal WHERE business_id = ? AND status = 'active' AND deleted_at IS NULL"
    )
    .get(id).n;
  return { micro_entrepreneurs: partners, goals };
}

module.exports = {
  rowToBusiness,
  findById,
  findByExternalRef,
  list,
  create,
  update,
  archive,
  countDependents,
};
