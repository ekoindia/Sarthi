'use strict';

// Capture wiring for the user/role/permission audit trail
// (docs/architecture/audit-trail-architecture.md §3/§4). This module owns the DOMAIN shape of a
// user-change audit record — which fields go in `changes`, how an action name is derived,
// and where the actor comes from — while delegating the actual append-only write to the
// already-built, single-choke-point writer at `apps/server/src/audit` (`audit.append`), which
// owns the storage/redaction/immutability guarantees.
//
// Callers (the two DML sites in `entities/users/repository.js`: `create` for M1, and
// `changeStatus` for M2/M3) are expected to invoke these functions with the SAME `db` handle
// they are already inside a transaction on, so the audit row commits/rolls back atomically
// with the mutation it records (AC11) — these functions never open or close a transaction
// themselves, they just issue one more statement (`audit.append`'s INSERT) against the
// caller's connection.
//
// Fail-closed by construction: `audit.append` throws on any missing/invalid field (businessId,
// actorUserId, actorRole, entityId, a changes key outside the {role,status} allowlist, …) —
// this module adds no fallback/defaulting on top of that, so a caller that omits the actor
// context gets a hard failure (and, inside a transaction, a rollback) rather than a silently
// incomplete or missing audit row.

const audit = require('../audit');

// recordCreate(db, ctx) — M1: a user row was just INSERTed (role assigned, status defaults
// to 'active'). `ctx`: { actorUserId, actorRole, businessId, userId, role }. Old value is
// always `null` (the row did not exist before this transaction) — never the password/hash,
// which this function never receives.
function recordCreate(db, { actorUserId, actorRole, businessId, userId, role } = {}) {
  return audit.append(db, {
    businessId,
    actorUserId,
    actorRole,
    action: 'create',
    entityType: 'user',
    entityId: userId,
    changes: {
      role: { old: null, new: role },
      status: { old: null, new: 'active' },
    },
  });
}

// recordStatusChange(db, ctx) — M2 (deactivate) / M3 (reactivate): a user row's `status`
// column was just UPDATEd. `ctx`: { actorUserId, actorRole, businessId, userId, from, to }.
// The action name is derived from `to` so the caller never has to know the audit vocabulary
// (`deactivate`/`reactivate`) — it just states the same before/after status it already holds
// from its own read-then-write (no extra lookup, per docs/architecture/audit-trail-architecture.md §3.3).
function recordStatusChange(db, { actorUserId, actorRole, businessId, userId, from, to } = {}) {
  const action = to === 'deactivated' ? 'deactivate' : 'reactivate';
  return audit.append(db, {
    businessId,
    actorUserId,
    actorRole,
    action,
    entityType: 'user',
    entityId: userId,
    changes: {
      status: { old: from, new: to },
    },
  });
}

module.exports = { recordCreate, recordStatusChange };
