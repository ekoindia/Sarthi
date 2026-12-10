'use strict';

// Data access for the append-only `user_audit_log` table
// (db/migrations/0008_user_audit_log.sql). Two responsibilities only, per
// docs/architecture/audit-trail-architecture.md §2:
//
//   (a) append(db, record) — the SINGLE choke point for every audit write. One
//       parameterised INSERT, callable INSIDE a caller's already-open transaction, so the
//       audit row commits or rolls back atomically with the mutation it records
//       (docs/product/audit-trail-prd.md AC11). It is the ONLY statement in this module — and in
//       the app — that writes this table; there is deliberately no update/delete function
//       anywhere, and the migration's triggers reject UPDATE/DELETE at the engine layer too.
//
//   (b) list(db, filters) — the read query behind GET /api/v1/audit-log. Cursor-paginated,
//       most-recent-first, AND-combined filters (docs/specs/audit-api-contract.md §3/§4).
//
// Every function takes an open `db` (node:sqlite DatabaseSync) as its first argument so the
// caller controls connection + transaction lifetime.

const crypto = require('node:crypto');
const { AUDIT_ACTIONS, AUDIT_ENTITY_TYPES, ACTOR_ROLES } = require('./enums');

// P0-1 (docs/architecture/audit-trail-security-review.md): redaction must be structural, not a convention
// observed by append()'s callers. `changes` may only carry these field names today (the two
// fields M1-M3 actually mutate) — anything else, including a future column added to `user`,
// is rejected loudly rather than silently serialised into the audit trail.
const CHANGES_FIELD_ALLOWLIST = ['role', 'status'];

// Belt-and-suspenders: even if a field name were ever added to the allowlist by mistake,
// reject anything credential-shaped outright (docs/architecture/audit-trail-security-review.md P0-1 step 2).
const CREDENTIAL_KEY_PATTERN = /password|hash|secret|token|otp|credential/i;

// Maps a stored row (DB column names) to the wire shape defined in
// docs/specs/audit-api-contract.md §4.2. Note the deliberate rename: the table stores
// target_entity_type/target_entity_id, the API exposes entity_type/entity_id. `changes` is
// stored as JSON text and parsed back to an object here. No credential material is ever on
// this table, so there is nothing to strip (docs/product/audit-trail-prd.md FR4/AC5).
function rowToRecord(row) {
  if (!row) return null;
  return {
    id: row.id,
    business_id: row.business_id,
    actor_user_id: row.actor_user_id,
    actor_role: row.actor_role,
    entity_type: row.target_entity_type,
    entity_id: row.target_entity_id,
    action: row.action,
    changes: JSON.parse(row.changes),
    created_at: row.created_at,
  };
}

// append(db, record) -> the composed record ({ id, created_at, ... } in wire shape).
//
// `record` is the audit context the mutation site assembles (docs/architecture/audit-trail-architecture.md
// §4): actor fields resolved from req.auth, target fields + changes from the mutation's own
// before/after state. Canonical camelCase keys, with target* aliases accepted so a caller
// can pass either `entityId` or `targetEntityId`:
//
//   { businessId, actorUserId, actorRole, action, entityId|targetEntityId,
//     entityType|targetEntityType = 'user', changes: { field: { old, new } }, createdAt? }
//
// The id (crypto.randomUUID, matching this repo's id convention) and created_at (Date.now()
// at write time — the same clock every other audited column uses) are generated here unless
// createdAt is explicitly supplied. Invalid input THROWS rather than writing a malformed
// row: because append runs inside the caller's transaction, a throw rolls the whole mutation
// back — the intended fail-closed guarantee (docs/architecture/audit-trail-security-review.md P0-2/P1-3).
function append(db, record = {}) {
  const businessId = record.businessId;
  const actorUserId = record.actorUserId;
  const actorRole = record.actorRole;
  const action = record.action;
  const entityId = record.entityId ?? record.targetEntityId;
  const entityType = record.entityType ?? record.targetEntityType ?? 'user';
  const changes = record.changes;

  if (!businessId || typeof businessId !== 'string') {
    throw new Error('audit.append requires a string businessId');
  }
  if (!actorUserId || typeof actorUserId !== 'string') {
    throw new Error('audit.append requires a string actorUserId');
  }
  if (!ACTOR_ROLES.includes(actorRole)) {
    throw new Error(`audit.append actorRole must be one of ${ACTOR_ROLES.join('/')}`);
  }
  if (!entityId || typeof entityId !== 'string') {
    throw new Error('audit.append requires a string entityId');
  }
  if (!AUDIT_ENTITY_TYPES.includes(entityType)) {
    throw new Error(`audit.append entityType must be one of ${AUDIT_ENTITY_TYPES.join('/')}`);
  }
  if (!AUDIT_ACTIONS.includes(action)) {
    throw new Error(`audit.append action must be one of ${AUDIT_ACTIONS.join('/')}`);
  }
  if (!changes || typeof changes !== 'object' || Array.isArray(changes)) {
    throw new Error('audit.append requires a changes object { field: { old, new } }');
  }
  for (const key of Object.keys(changes)) {
    if (CREDENTIAL_KEY_PATTERN.test(key)) {
      throw new Error(`audit.append refuses a credential-shaped changes key: ${key}`);
    }
    if (!CHANGES_FIELD_ALLOWLIST.includes(key)) {
      throw new Error(
        `audit.append changes key "${key}" is not allowed — only ${CHANGES_FIELD_ALLOWLIST.join('/')}`
      );
    }
  }

  const id = crypto.randomUUID();
  const createdAt = Number.isInteger(record.createdAt) ? record.createdAt : Date.now();

  db.prepare(
    `INSERT INTO user_audit_log
       (id, business_id, actor_user_id, actor_role, target_entity_type, target_entity_id,
        action, changes, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    businessId,
    actorUserId,
    actorRole,
    entityType,
    entityId,
    action,
    JSON.stringify(changes),
    createdAt
  );

  return rowToRecord({
    id,
    business_id: businessId,
    actor_user_id: actorUserId,
    actor_role: actorRole,
    target_entity_type: entityType,
    target_entity_id: entityId,
    action,
    changes: JSON.stringify(changes),
    created_at: createdAt,
  });
}

// Opaque cursor over the fixed (created_at DESC, id DESC) ordering. Same base64url-JSON
// mechanism as entities/businesses/repository.js; opaque to the client, only round-tripped
// from a prior page.next_cursor.
function encodeCursor(row) {
  return Buffer.from(JSON.stringify({ created_at: row.created_at, id: row.id }), 'utf8').toString(
    'base64url'
  );
}

// Returns the decoded { created_at, id } or null if the cursor is malformed/tampered. The
// controller turns a null here into a 422 (docs/specs/audit-api-contract.md §5).
function decodeCursor(cursor) {
  try {
    const decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (typeof decoded.created_at !== 'number' || typeof decoded.id !== 'string') return null;
    return decoded;
  } catch {
    return null;
  }
}

// list(db, filters) -> { data, totalCount, nextCursor }.
//
// filters (all optional; the controller has already validated + resolved tenancy):
//   businessId   — force a single-business scope (a business_admin is always pinned here).
//   businessIds  — array; scope to several businesses (operator's explicit multi view).
//   actorUserId, entityId, entityType, action — exact-match column filters, AND-combined.
//   from, to     — inclusive created_at range (epoch-ms integers).
//   limit (default 50), cursor (opaque, from decodeCursor).
//
// Ordering is fixed most-recent-first (created_at DESC, id DESC as a stable tiebreaker) —
// not client-configurable (docs/specs/audit-api-contract.md §3, FR10).
function list(db, filters = {}) {
  const {
    businessId,
    businessIds,
    actorUserId,
    entityId,
    entityType,
    action,
    from,
    to,
    limit = 50,
    cursor,
  } = filters;

  const clauses = [];
  const params = [];

  if (businessId) {
    clauses.push('business_id = ?');
    params.push(businessId);
  }
  if (Array.isArray(businessIds) && businessIds.length) {
    clauses.push(`business_id IN (${businessIds.map(() => '?').join(', ')})`);
    params.push(...businessIds);
  }
  if (actorUserId) {
    clauses.push('actor_user_id = ?');
    params.push(actorUserId);
  }
  if (entityId) {
    clauses.push('target_entity_id = ?');
    params.push(entityId);
  }
  if (entityType) {
    clauses.push('target_entity_type = ?');
    params.push(entityType);
  }
  if (action) {
    clauses.push('action = ?');
    params.push(action);
  }
  if (from !== undefined && from !== null) {
    clauses.push('created_at >= ?');
    params.push(from);
  }
  if (to !== undefined && to !== null) {
    clauses.push('created_at <= ?');
    params.push(to);
  }

  // Keyset pagination over DESC order: the next page is everything strictly "older" than
  // the cursor row in (created_at, id) lexicographic-descending terms.
  const decoded = cursor ? decodeCursor(cursor) : null;
  if (decoded) {
    clauses.push('(created_at < ? OR (created_at = ? AND id < ?))');
    params.push(decoded.created_at, decoded.created_at, decoded.id);
  }

  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';

  const countRow = db
    .prepare(`SELECT COUNT(*) AS n FROM user_audit_log ${where}`)
    .get(...params);

  const pageParams = [...params, limit + 1];
  const rows = db
    .prepare(
      `SELECT * FROM user_audit_log ${where} ORDER BY created_at DESC, id DESC LIMIT ?`
    )
    .all(...pageParams);

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const nextCursor = hasMore ? encodeCursor(page[page.length - 1]) : null;

  return {
    data: page.map(rowToRecord),
    totalCount: countRow.n,
    nextCursor,
  };
}

module.exports = { append, list, rowToRecord, encodeCursor, decodeCursor };
