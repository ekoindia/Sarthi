'use strict';

// Unit/integration tests for the user-change recorder (apps/server/src/users/recorder.js) against
// a real in-memory SQLite db with the actual numbered migrations applied (0001-0008), so
// `user`, `business`, and `user_audit_log` are the real schema, not a hand-rolled stand-in.
//
// Scope: this module only (`recordCreate`/`recordStatusChange`) plus the atomicity contract
// it promises callers — that it is safe to call inside an ALREADY-OPEN transaction alongside
// the `user`-table mutation it accompanies. The actual call sites in
// `entities/users/repository.js` are outside this track's file scope (see index.js header) —
// these tests exercise the recorder standalone and, for the atomicity claim, by manually
// replicating the exact transaction shape the assembly step will wire it into (BEGIN / user
// mutation / recorder call / COMMIT-or-ROLLBACK), using the real, unmodified
// `entities/users/repository.js` and `password.js` to perform that mutation.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const { openDb } = require('../../db');
const recorder = require('../recorder');
const auditRepo = require('../../audit/repository');
const usersRepo = require('../../entities/users/repository');
const password = require('../../entities/users/password');

function seedBusiness(db, id) {
  const now = Date.now();
  db.prepare(
    `INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, ?, ?, 'system:test', ?, 'system:test')`
  ).run(id, `EXT-${id}`, `Business ${id}`, now, now);
}

function freshDb() {
  const db = openDb(':memory:');
  seedBusiness(db, 'biz-A');
  return db;
}

function auditRowsFor(db, entityId) {
  return auditRepo.list(db, { entityId }).data;
}

// --- recordCreate: shape ------------------------------------------------------------

test('recordCreate writes one row with action=create and role/status changes, old=null', () => {
  const db = freshDb();
  recorder.recordCreate(db, {
    actorUserId: 'admin-1',
    actorRole: 'business_admin',
    businessId: 'biz-A',
    userId: 'user-1',
    role: 'standard_user',
  });

  const rows = auditRowsFor(db, 'user-1');
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.equal(row.action, 'create');
  assert.equal(row.entity_type, 'user');
  assert.equal(row.entity_id, 'user-1');
  assert.equal(row.actor_user_id, 'admin-1');
  assert.equal(row.actor_role, 'business_admin');
  assert.equal(row.business_id, 'biz-A');
  assert.deepEqual(row.changes, {
    role: { old: null, new: 'standard_user' },
    status: { old: null, new: 'active' },
  });
});

// --- recordStatusChange: shape, both directions ------------------------------------

test('recordStatusChange(active -> deactivated) writes action=deactivate with old/new status', () => {
  const db = freshDb();
  recorder.recordStatusChange(db, {
    actorUserId: 'admin-1',
    actorRole: 'business_admin',
    businessId: 'biz-A',
    userId: 'user-1',
    from: 'active',
    to: 'deactivated',
  });

  const [row] = auditRowsFor(db, 'user-1');
  assert.equal(row.action, 'deactivate');
  assert.deepEqual(row.changes, { status: { old: 'active', new: 'deactivated' } });
});

test('recordStatusChange(deactivated -> active) writes action=reactivate with old/new status', () => {
  const db = freshDb();
  recorder.recordStatusChange(db, {
    actorUserId: 'admin-1',
    actorRole: 'business_admin',
    businessId: 'biz-A',
    userId: 'user-1',
    from: 'deactivated',
    to: 'active',
  });

  const [row] = auditRowsFor(db, 'user-1');
  assert.equal(row.action, 'reactivate');
  assert.deepEqual(row.changes, { status: { old: 'deactivated', new: 'active' } });
});

// --- No credential leakage (FR4/AC5): the recorder never touches password material --

test('recordCreate never includes a password/hash field even if the caller tries to pass one', () => {
  const db = freshDb();
  recorder.recordCreate(db, {
    actorUserId: 'admin-1',
    actorRole: 'business_admin',
    businessId: 'biz-A',
    userId: 'user-1',
    role: 'standard_user',
    password: 'ignored-not-a-real-field',
    passwordHash: 'also-ignored',
  });
  const [row] = auditRowsFor(db, 'user-1');
  assert.deepEqual(Object.keys(row.changes).sort(), ['role', 'status']);
});

// --- Fail-closed: missing/invalid actor context throws, nothing is written ---------

test('recordCreate throws when actorRole is missing (fail-closed, not silently skipped)', () => {
  const db = freshDb();
  assert.throws(() => {
    recorder.recordCreate(db, {
      actorUserId: 'admin-1',
      businessId: 'biz-A',
      userId: 'user-1',
      role: 'standard_user',
    });
  });
  assert.equal(auditRowsFor(db, 'user-1').length, 0);
});

test('recordStatusChange throws when businessId is missing', () => {
  const db = freshDb();
  assert.throws(() => {
    recorder.recordStatusChange(db, {
      actorUserId: 'admin-1',
      actorRole: 'business_admin',
      userId: 'user-1',
      from: 'active',
      to: 'deactivated',
    });
  });
  assert.equal(auditRowsFor(db, 'user-1').length, 0);
});

// --- Atomicity (AC11): safe to call inside a caller's already-open transaction -----
//
// Replicates the exact shape the assembly step will wire into
// entities/users/repository.js: BEGIN, the real user-table mutation (via the actual,
// unmodified repository/password modules), the recorder call, then COMMIT or ROLLBACK.

test('atomicity: commit path — user row and audit row both land together', () => {
  const db = freshDb();
  const userId = crypto.randomUUID();

  db.exec('BEGIN');
  usersRepo.create(db, {
    id: userId,
    businessId: 'biz-A',
    role: 'standard_user',
    email: 'atomic-commit@a.test',
    passwordHash: password.hash('irrelevant-pass-1'),
    actorId: 'admin-1',
  });
  recorder.recordCreate(db, {
    actorUserId: 'admin-1',
    actorRole: 'business_admin',
    businessId: 'biz-A',
    userId,
    role: 'standard_user',
  });
  db.exec('COMMIT');

  assert.ok(usersRepo.findById(db, userId), 'user row committed');
  assert.equal(auditRowsFor(db, userId).length, 1, 'audit row committed alongside it');
});

test('atomicity: rollback path — a later failure in the same transaction drops BOTH the user row and the audit row', () => {
  const db = freshDb();
  const userId = crypto.randomUUID();

  db.exec('BEGIN');
  try {
    usersRepo.create(db, {
      id: userId,
      businessId: 'biz-A',
      role: 'standard_user',
      email: 'atomic-rollback@a.test',
      passwordHash: password.hash('irrelevant-pass-2'),
      actorId: 'admin-1',
    });
    recorder.recordCreate(db, {
      actorUserId: 'admin-1',
      actorRole: 'business_admin',
      businessId: 'biz-A',
      userId,
      role: 'standard_user',
    });
    throw new Error('simulated failure later in the same unit of work');
  } catch {
    db.exec('ROLLBACK');
  }

  assert.equal(usersRepo.findById(db, userId), undefined, 'user row rolled back');
  assert.equal(auditRowsFor(db, userId).length, 0, 'audit row rolled back too');
});

test('atomicity: the recorder throwing (bad actor context) rolls back the user mutation that already ran in the same transaction', () => {
  const db = freshDb();
  const userId = crypto.randomUUID();

  db.exec('BEGIN');
  let threw = false;
  try {
    usersRepo.create(db, {
      id: userId,
      businessId: 'biz-A',
      role: 'standard_user',
      email: 'recorder-throws@a.test',
      passwordHash: password.hash('irrelevant-pass-3'),
      actorId: 'admin-1',
    });
    // Missing actorRole -> audit.append throws -> caller must roll back.
    recorder.recordCreate(db, {
      actorUserId: 'admin-1',
      businessId: 'biz-A',
      userId,
      role: 'standard_user',
    });
  } catch {
    threw = true;
    db.exec('ROLLBACK');
  }

  assert.equal(threw, true);
  assert.equal(usersRepo.findById(db, userId), undefined, 'user row never persisted');
});
