// Maps DB-level constraints in 0008_user_audit_log.sql to docs/product/audit-trail-prd.md
// (AC10/AC11: append-only, no update/delete path) and docs/architecture/audit-log-migration.md §3/§6.
// Only checks what the schema itself can enforce (CHECK/FK/NOT NULL/TRIGGER); capture
// wiring and the read endpoint are separate, out-of-scope build steps.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { freshDb, tableColumns, insertBusiness, id } = require('./helpers');

function expectSqliteError(fn, pattern) {
  assert.throws(fn, (err) => {
    assert.match(err.message, pattern);
    return true;
  });
}

function insertAuditRow(db, businessId, overrides = {}) {
  const row = Object.assign(
    {
      id: id('audit'),
      business_id: businessId,
      actor_user_id: id('actor'),
      actor_role: 'business_admin',
      target_entity_type: 'user',
      target_entity_id: id('target'),
      action: 'create',
      changes: JSON.stringify({ role: { old: null, new: 'standard_user' } }),
      created_at: 1,
    },
    overrides
  );
  db.prepare(
    `INSERT INTO user_audit_log
       (id, business_id, actor_user_id, actor_role, target_entity_type, target_entity_id,
        action, changes, created_at)
     VALUES (@id, @business_id, @actor_user_id, @actor_role, @target_entity_type,
        @target_entity_id, @action, @changes, @created_at)`
  ).run(row);
  return row.id;
}

test('user_audit_log has the columns docs/architecture/audit-log-migration.md §3.2 specifies', () => {
  const db = freshDb();
  assert.deepEqual(tableColumns(db, 'user_audit_log'), [
    'id',
    'business_id',
    'actor_user_id',
    'actor_role',
    'target_entity_type',
    'target_entity_id',
    'action',
    'changes',
    'created_at',
  ]);
});

test('a valid create/deactivate/reactivate row inserts cleanly', () => {
  const db = freshDb();
  const biz = insertBusiness(db);
  assert.doesNotThrow(() => insertAuditRow(db, biz, { action: 'create' }));
  assert.doesNotThrow(() => insertAuditRow(db, biz, { action: 'deactivate' }));
  assert.doesNotThrow(() => insertAuditRow(db, biz, { action: 'reactivate' }));
});

test('action is constrained to create/deactivate/reactivate', () => {
  const db = freshDb();
  const biz = insertBusiness(db);
  expectSqliteError(
    () => insertAuditRow(db, biz, { action: 'role_change' }),
    /CHECK constraint failed/
  );
});

test('actor_role reuses the same 3-value enum as user.role', () => {
  const db = freshDb();
  const biz = insertBusiness(db);
  expectSqliteError(
    () => insertAuditRow(db, biz, { actor_role: 'superadmin' }),
    /CHECK constraint failed/
  );
});

test('target_entity_type defaults to user and rejects any other value', () => {
  const db = freshDb();
  const biz = insertBusiness(db);
  const rowId = id('audit');
  db.prepare(
    `INSERT INTO user_audit_log
       (id, business_id, actor_user_id, actor_role, target_entity_id, action, changes, created_at)
     VALUES (?, ?, ?, 'business_admin', ?, 'create', '{}', 1)`
  ).run(rowId, biz, id('actor'), id('target'));
  const row = db
    .prepare('SELECT target_entity_type FROM user_audit_log WHERE id = ?')
    .get(rowId);
  assert.equal(row.target_entity_type, 'user');

  expectSqliteError(
    () => insertAuditRow(db, biz, { target_entity_type: 'business' }),
    /CHECK constraint failed/
  );
});

test('business_id must reference an existing business (FK enforced)', () => {
  const db = freshDb();
  expectSqliteError(
    () => insertAuditRow(db, 'no-such-business'),
    /FOREIGN KEY constraint failed/
  );
});

test('changes is NOT NULL — a mutation with no diff is not a valid row', () => {
  const db = freshDb();
  const biz = insertBusiness(db);
  assert.throws(() =>
    db
      .prepare(
        `INSERT INTO user_audit_log
           (id, business_id, actor_user_id, actor_role, target_entity_id, action, created_at)
         VALUES (?, ?, ?, 'business_admin', ?, 'create', 1)`
      )
      .run(id('audit'), biz, id('actor'), id('target'))
  );
});

// docs/product/audit-trail-prd.md AC10/AC11 — append-only: no UPDATE or DELETE ever succeeds,
// enforced at the engine layer regardless of which application code path attempts it.
test('AC10/AC11: UPDATE against user_audit_log is rejected by trigger', () => {
  const db = freshDb();
  const biz = insertBusiness(db);
  const rowId = insertAuditRow(db, biz);
  expectSqliteError(
    () => db.prepare("UPDATE user_audit_log SET action = 'deactivate' WHERE id = ?").run(rowId),
    /append-only/
  );
});

test('AC10/AC11: DELETE against user_audit_log is rejected by trigger', () => {
  const db = freshDb();
  const biz = insertBusiness(db);
  const rowId = insertAuditRow(db, biz);
  expectSqliteError(
    () => db.prepare('DELETE FROM user_audit_log WHERE id = ?').run(rowId),
    /append-only/
  );
});
