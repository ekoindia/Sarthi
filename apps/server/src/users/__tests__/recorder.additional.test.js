'use strict';

// Independent tester verification of apps/server/src/users/ (recorder.js/index.js) against
// docs/product/audit-trail-prd.md AC1/AC2/AC10/AC13, on top of the implementer's own
// recorder.test.js. Scope stays inside this module only — the actual repository/app.js
// wiring and the read-API's AC4/AC6-AC9/AC12 are out of this track's file scope (see
// index.js header) and are not re-tested here.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { openDb } = require('../../db');
const recorder = require('../recorder');
const usersIndex = require('../index');
const auditRepo = require('../../audit/repository');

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

// --- Module surface: index.js re-exports exactly recordCreate/recordStatusChange ---

test('users/index re-exports recordCreate and recordStatusChange, and only those', () => {
  assert.equal(typeof usersIndex.recordCreate, 'function');
  assert.equal(typeof usersIndex.recordStatusChange, 'function');
  assert.deepEqual(Object.keys(usersIndex).sort(), ['recordCreate', 'recordStatusChange']);
});

// --- AC1/AC2: timestamp is set by the writer at call time, not caller-suppliable ---

test('recordCreate: created_at is a real epoch-ms timestamp close to call time (AC1)', () => {
  const db = freshDb();
  const before = Date.now();
  recorder.recordCreate(db, {
    actorUserId: 'admin-1',
    actorRole: 'business_admin',
    businessId: 'biz-A',
    userId: 'user-ts',
    role: 'standard_user',
  });
  const after = Date.now();

  const [row] = auditRepo.list(db, { entityId: 'user-ts' }).data;
  assert.ok(Number.isInteger(row.created_at));
  assert.ok(row.created_at >= before && row.created_at <= after, 'created_at falls within the call window');
});

test('recordStatusChange: created_at reflects call time, not a caller-suppliable value (AC2)', () => {
  const db = freshDb();
  const before = Date.now();
  recorder.recordStatusChange(db, {
    actorUserId: 'admin-1',
    actorRole: 'business_admin',
    businessId: 'biz-A',
    userId: 'user-ts-2',
    from: 'active',
    to: 'deactivated',
    createdAt: 1, // caller-supplied junk must not leak through untouched fields the recorder itself sets
  });
  const after = Date.now();

  const [row] = auditRepo.list(db, { entityId: 'user-ts-2' }).data;
  // recorder.js never forwards a createdAt override to audit.append, so the timestamp is
  // still the real call-time clock, not the caller's junk value of 1.
  assert.ok(row.created_at >= before && row.created_at <= after);
});

// --- AC10: immutability by construction — no UPDATE/DELETE anywhere in this module ---

test('AC10: neither recorder.js nor index.js contains an UPDATE or DELETE statement', () => {
  const dir = path.join(__dirname, '..');
  for (const file of ['recorder.js', 'index.js']) {
    const src = fs.readFileSync(path.join(dir, file), 'utf8');
    assert.doesNotMatch(src, /\bUPDATE\b/i, `${file} must not contain an UPDATE statement`);
    assert.doesNotMatch(src, /\bDELETE\s+FROM\b/i, `${file} must not contain a DELETE statement`);
  }
});

// --- Multiple calls append, never overwrite (immutability from the caller's perspective) --

test('two recordStatusChange calls for the same user produce two rows, not one overwritten row', () => {
  const db = freshDb();
  recorder.recordStatusChange(db, {
    actorUserId: 'admin-1',
    actorRole: 'business_admin',
    businessId: 'biz-A',
    userId: 'user-multi',
    from: 'active',
    to: 'deactivated',
  });
  recorder.recordStatusChange(db, {
    actorUserId: 'admin-1',
    actorRole: 'business_admin',
    businessId: 'biz-A',
    userId: 'user-multi',
    from: 'deactivated',
    to: 'active',
  });

  const rows = auditRepo.list(db, { entityId: 'user-multi' }).data;
  assert.equal(rows.length, 2);
  const actions = rows.map((r) => r.action).sort();
  assert.deepEqual(actions, ['deactivate', 'reactivate']);
});

// --- AC5 (extra angle): a role value that happens to look credential-shaped is still stored,
// but the field name allowlist (role/status only) is what's actually load-bearing; confirm
// recordCreate cannot be made to write under any key outside {role, status}.

test('recordCreate always writes exactly the {role, status} keys, regardless of extra caller fields', () => {
  const db = freshDb();
  recorder.recordCreate(db, {
    actorUserId: 'admin-1',
    actorRole: 'business_admin',
    businessId: 'biz-A',
    userId: 'user-extra',
    role: 'standard_user',
    email: 'should-be-ignored@a.test',
    apiToken: 'should-also-be-ignored',
  });
  const [row] = auditRepo.list(db, { entityId: 'user-extra' }).data;
  assert.deepEqual(Object.keys(row.changes).sort(), ['role', 'status']);
});
