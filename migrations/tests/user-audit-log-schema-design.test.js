// Independent verification (Tester pass) of 0008_user_audit_log.sql against the design
// commitments in docs/architecture/audit-log-migration.md §3.3 (indexes) and docs/product/audit-trail-prd.md
// AC5 (no credential leakage) / AC11 (atomicity, schema half only — the transactional
// wiring of mutation+audit write is downstream application code, out of scope here).
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { freshDb, insertBusiness, id } = require('./helpers');

function indexNames(db) {
  return db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='user_audit_log' AND sql IS NOT NULL"
    )
    .all()
    .map((r) => r.name)
    .sort();
}

test('all five query-shape indexes from the design doc exist', () => {
  const db = freshDb();
  assert.deepEqual(indexNames(db), [
    'idx_user_audit_log_business_action',
    'idx_user_audit_log_business_actor',
    'idx_user_audit_log_business_created',
    'idx_user_audit_log_business_target',
    'idx_user_audit_log_created',
  ]);
});

test('the only FK on user_audit_log is business_id -> business(id); no FK to user', () => {
  const db = freshDb();
  const fks = db.prepare('PRAGMA foreign_key_list(user_audit_log)').all();
  assert.equal(fks.length, 1);
  assert.equal(fks[0].table, 'business');
  assert.equal(fks[0].from, 'business_id');
});

test('actor_user_id and target_entity_id survive a deactivated/removed user reference (by-value, no FK)', () => {
  const db = freshDb();
  const biz = insertBusiness(db);
  const goneUserId = id('user-gone');
  // No row in `user` for goneUserId at all — by-value columns must not require one.
  assert.doesNotThrow(() =>
    db
      .prepare(
        `INSERT INTO user_audit_log
           (id, business_id, actor_user_id, actor_role, target_entity_id, action, changes, created_at)
         VALUES (?, ?, ?, 'business_admin', ?, 'create', '{}', 1)`
      )
      .run(id('audit'), biz, goneUserId, goneUserId)
  );
});

test('no column name suggests credential storage (AC5, schema-level)', () => {
  const db = freshDb();
  const columns = db
    .prepare('PRAGMA table_info(user_audit_log)')
    .all()
    .map((r) => r.name.toLowerCase());
  const forbidden = /password|passwd|secret|credential|scrypt|hash/;
  for (const col of columns) {
    assert.doesNotMatch(col, forbidden, `column "${col}" looks credential-related`);
  }
});

test('a mutation rolled back mid-transaction leaves no audit row (AC11, schema half)', () => {
  const db = freshDb();
  const biz = insertBusiness(db);
  const rowId = id('audit');
  db.exec('BEGIN');
  db.prepare(
    `INSERT INTO user_audit_log
       (id, business_id, actor_user_id, actor_role, target_entity_id, action, changes, created_at)
     VALUES (?, ?, ?, 'business_admin', ?, 'create', '{}', 1)`
  ).run(rowId, biz, id('actor'), id('target'));
  db.exec('ROLLBACK');

  const row = db.prepare('SELECT id FROM user_audit_log WHERE id = ?').get(rowId);
  assert.equal(row, undefined, 'rolled-back transaction must leave no audit record');
});
