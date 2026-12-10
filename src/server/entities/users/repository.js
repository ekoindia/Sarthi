'use strict';

// Data access for the `user` credential table (migrations/0006_users.sql). The only
// reads/writes of that table live here — no hand-written INSERTs elsewhere (the seed
// track calls create(), the login route calls findByEmail(), per
// docs/server-auth-design.md §4 and docs/first-run-seed.md §6 item 2).

// Audit-trail capture (docs/audit-trail-architecture.md §3/§4). The recorder is invoked
// INSIDE the same transaction as the mutation it records, so the audit row commits or rolls
// back atomically with it (AC11). Capture is opt-in: it fires only when the caller supplies
// an `actorRole` (the users-management controller does; the first-run seed, which has no
// human actor/role, does not — so seeding writes no audit rows).
const auditRecorder = require('../../users');

// findByEmail(db, email) -> { id, business_id, role, email, password_hash, status } | undefined.
// Case-insensitive to match the unique index on lower(email); callers may pass any case.
// `status` is returned (not filtered in SQL) so the login controller can still run its
// real password verify before rejecting a deactivated row — keeping the deactivated-user
// and wrong-password cases indistinguishable in timing (docs/data-model-users.md §1.4).
function findByEmail(db, email) {
  if (typeof email !== 'string' || email === '') return undefined;
  return db
    .prepare(
      `SELECT id, business_id, role, email, password_hash, status
         FROM user WHERE lower(email) = lower(?)`
    )
    .get(email);
}

// findRmByName(db, name) -> row | undefined. An RM may sign in with their name as the
// username (e.g. "Vandana"). Matches only role='rm', case-insensitively and ignoring
// surrounding spaces, and only when EXACTLY ONE active RM has that name — an ambiguous
// name never resolves to someone arbitrary.
function findRmByName(db, name) {
  if (typeof name !== 'string' || name.trim() === '') return undefined;
  const rows = db
    .prepare(
      `SELECT id, business_id, role, email, password_hash, status
         FROM user WHERE role = 'rm' AND status = 'active' AND lower(trim(rm_name)) = lower(trim(?))`
    )
    .all(name);
  return rows.length === 1 ? rows[0] : undefined;
}

// findById(db, id) -> row | undefined. Used by callers that already hold a userId.
function findById(db, id) {
  if (typeof id !== 'string' || id === '') return undefined;
  return db
    .prepare(
      `SELECT id, business_id, role, email, password_hash, status, rm_name, created_at, updated_at
         FROM user WHERE id = ?`
    )
    .get(id);
}

// create(db, { id, businessId, role, email, passwordHash, actorId }) -> the stored row.
// `passwordHash` must already be produced by password.hash — this function never sees or
// hashes a plaintext. `actorId` fills created_by/updated_by (the seed passes 'system:seed').
// `status` is never accepted here — every new row is 'active' via the column DEFAULT
// (migrations/0007_user_roles_status.sql), never client-settable (docs/data-model-users.md §5.5).
function create(db, { id, businessId = null, role, email, passwordHash, actorId, actorRole = null, rmName = null }) {
  if (!id || !role || !email || !passwordHash || !actorId) {
    throw new Error('user.create requires id, role, email, passwordHash, actorId');
  }
  if (role === 'rm' && !rmName) {
    throw new Error("user.create requires rmName when role is 'rm'");
  }
  const now = Date.now();
  const insert = () =>
    db
      .prepare(
        `INSERT INTO user (id, business_id, role, email, password_hash, rm_name,
           created_at, created_by, updated_at, updated_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, businessId, role, email, passwordHash, rmName, now, actorId, now, actorId);

  // With an actor role present this is an audited mutation (M1): the INSERT and its audit
  // row are committed as one transaction so neither can exist without the other (AC11).
  if (actorRole) {
    db.exec('BEGIN');
    try {
      insert();
      auditRecorder.recordCreate(db, { actorUserId: actorId, actorRole, businessId, userId: id, role });
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  } else {
    insert();
  }
  return findById(db, id);
}

// listByBusiness(db, businessId) -> row[], scoped, newest-first-by-creation is not required —
// ordered by created_at so a business's own first admin appears first. `password_hash` is
// NEVER in this SELECT list — not stripped after the fact, never fetched (docs/data-model-users.md §5.2).
function listByBusiness(db, businessId) {
  if (!businessId) throw new Error('listByBusiness requires a businessId');
  return db
    .prepare(
      `SELECT id, business_id, role, email, status, created_at, updated_at
         FROM user WHERE business_id = ? ORDER BY created_at ASC`
    )
    .all(businessId);
}

// countActiveAdmins(db, businessId) -> integer. Backs the last-admin guardrail
// (docs/api-authz-users.md §4), indexed by idx_user_business_id_role.
function countActiveAdmins(db, businessId) {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n FROM user
        WHERE business_id = ? AND role = 'business_admin' AND status = 'active'`
    )
    .get(businessId);
  return row.n;
}

// changeStatus(db, { id, businessId, actorId, targetStatus, requiredCurrent }) ->
// { outcome: 'ok'|'not_found'|'last_admin', row }.
//
// The scoped read-then-write runs inside one transaction (docs/data-model-users.md §2 /
// api-authz-users.md §4): a foreign-business id, or an id already in the target state,
// never matches -> 'not_found' (existence never confirmed cross-tenant). Deactivating the
// sole remaining active business_admin is refused ('last_admin') without writing. The
// final UPDATE still carries `WHERE id = ? AND business_id = ? AND status = ?` in the same
// statement, so even a bug upstream that let a foreign id through would affect zero rows.
function changeStatus(db, { id, businessId, actorId, actorRole = null, targetStatus, requiredCurrent }) {
  if (!id || !businessId || !actorId) {
    throw new Error('changeStatus requires id, businessId, actorId');
  }
  const now = Date.now();
  db.exec('BEGIN');
  try {
    const target = db
      .prepare(`SELECT id, business_id, role, status FROM user WHERE id = ? AND business_id = ?`)
      .get(id, businessId);

    if (!target || target.status !== requiredCurrent) {
      db.exec('COMMIT');
      return { outcome: 'not_found', row: null };
    }

    if (targetStatus === 'deactivated' && target.role === 'business_admin') {
      const countRow = db
        .prepare(
          `SELECT COUNT(*) AS n FROM user
            WHERE business_id = ? AND role = 'business_admin' AND status = 'active'`
        )
        .get(businessId);
      if (countRow.n <= 1) {
        db.exec('COMMIT');
        return { outcome: 'last_admin', row: null };
      }
    }

    db.prepare(
      `UPDATE user SET status = ?, updated_at = ?, updated_by = ?
        WHERE id = ? AND business_id = ? AND status = ?`
    ).run(targetStatus, now, actorId, id, businessId, requiredCurrent);
    // Audited mutation (M2 deactivate / M3 reactivate): the audit row is written inside this
    // same open transaction, so it commits atomically with the status change (AC11). Opt-in
    // on actorRole, exactly like create().
    if (actorRole) {
      auditRecorder.recordStatusChange(db, {
        actorUserId: actorId,
        actorRole,
        businessId,
        userId: id,
        from: requiredCurrent,
        to: targetStatus,
      });
    }
    db.exec('COMMIT');
    return { outcome: 'ok', row: findById(db, id) };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

// listRmNamesByBusiness(db, businessId) -> Set<string> of every rm_name that already
// has an active 'rm' user row for this business — the provisioning endpoint uses this
// to skip RM names that were already given an account, rather than creating duplicates.
function listRmNamesByBusiness(db, businessId) {
  if (!businessId) throw new Error('listRmNamesByBusiness requires a businessId');
  const rows = db
    .prepare(`SELECT rm_name FROM user WHERE business_id = ? AND role = 'rm' AND rm_name IS NOT NULL`)
    .all(businessId);
  return new Set(rows.map((r) => r.rm_name));
}

module.exports = {
  findRmByName,
  findByEmail,
  findById,
  create,
  listByBusiness,
  listRmNamesByBusiness,
  countActiveAdmins,
  changeStatus,
};
