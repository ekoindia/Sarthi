'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const repository = require('../repository');
const { openTestDb, auditRecord } = require('./testDb');

test('append inserts a row and returns it in the API wire shape (target_* -> entity_*)', () => {
  const db = openTestDb();
  const rec = repository.append(db, auditRecord('biz_a', { createdAt: 1785300000000 }));

  assert.match(rec.id, /^[0-9a-f-]{36}$/);
  assert.equal(rec.business_id, 'biz_a');
  assert.equal(rec.actor_user_id, 'u_admin_1');
  assert.equal(rec.actor_role, 'business_admin');
  assert.equal(rec.entity_type, 'user'); // renamed from target_entity_type
  assert.equal(rec.entity_id, 'u_target_1'); // renamed from target_entity_id
  assert.equal(rec.action, 'create');
  assert.deepEqual(rec.changes, {
    role: { old: null, new: 'standard_user' },
    status: { old: null, new: 'active' },
  });
  assert.equal(rec.created_at, 1785300000000);

  // and it is actually persisted
  const { data, totalCount } = repository.list(db, {});
  assert.equal(totalCount, 1);
  assert.equal(data[0].id, rec.id);
});

test('append generates created_at from the clock when not supplied', () => {
  const db = openTestDb();
  const before = Date.now();
  const rec = repository.append(db, auditRecord('biz_a'));
  assert.equal(typeof rec.created_at, 'number');
  assert.ok(rec.created_at >= before);
});

test('append accepts targetEntityId/targetEntityType aliases', () => {
  const db = openTestDb();
  const rec = repository.append(db, {
    businessId: 'biz_a',
    actorUserId: 'u1',
    actorRole: 'operator',
    targetEntityId: 'u_x',
    targetEntityType: 'user',
    action: 'deactivate',
    changes: { status: { old: 'active', new: 'deactivated' } },
  });
  assert.equal(rec.entity_id, 'u_x');
  assert.equal(rec.entity_type, 'user');
});

test('append throws (writing nothing) on invalid input — fail-closed', () => {
  const db = openTestDb();
  const bad = [
    { field: 'businessId', rec: auditRecord('biz_a', { businessId: undefined }) },
    { field: 'actorUserId', rec: auditRecord('biz_a', { actorUserId: '' }) },
    { field: 'actorRole', rec: auditRecord('biz_a', { actorRole: 'root' }) },
    { field: 'entityId', rec: auditRecord('biz_a', { entityId: undefined }) },
    { field: 'entityType', rec: auditRecord('biz_a', { entityType: 'business' }) },
    { field: 'action', rec: auditRecord('biz_a', { action: 'delete' }) },
    { field: 'changes', rec: auditRecord('biz_a', { changes: 'nope' }) },
  ];
  for (const { field, rec } of bad) {
    assert.throws(() => repository.append(db, rec), new RegExp(field, 'i'), `should reject ${field}`);
  }
  assert.equal(repository.list(db, {}).totalCount, 0);
});

test('append participates in the caller transaction — rollback drops the audit row (atomicity)', () => {
  const db = openTestDb();
  db.exec('BEGIN');
  repository.append(db, auditRecord('biz_a'));
  db.exec('ROLLBACK');
  assert.equal(repository.list(db, {}).totalCount, 0);
});

test('the table is append-only — UPDATE and DELETE are rejected by the migration triggers', () => {
  const db = openTestDb();
  const rec = repository.append(db, auditRecord('biz_a'));
  assert.throws(
    () => db.prepare('UPDATE user_audit_log SET action = ? WHERE id = ?').run('deactivate', rec.id),
    /append-only/
  );
  assert.throws(
    () => db.prepare('DELETE FROM user_audit_log WHERE id = ?').run(rec.id),
    /append-only/
  );
  assert.equal(repository.list(db, {}).totalCount, 1);
});

test('list orders most-recent-first (created_at DESC, id DESC)', () => {
  const db = openTestDb();
  repository.append(db, auditRecord('biz_a', { action: 'create', createdAt: 1000 }));
  repository.append(db, auditRecord('biz_a', { action: 'deactivate', changes: { status: { old: 'active', new: 'deactivated' } }, createdAt: 2000 }));
  repository.append(db, auditRecord('biz_a', { action: 'reactivate', changes: { status: { old: 'deactivated', new: 'active' } }, createdAt: 3000 }));

  const { data } = repository.list(db, {});
  assert.deepEqual(data.map((r) => r.action), ['reactivate', 'deactivate', 'create']);
});

test('list cursor pagination walks the whole set with no gaps or repeats', () => {
  const db = openTestDb();
  for (let i = 0; i < 5; i++) {
    repository.append(db, auditRecord('biz_a', { entityId: `u_${i}`, createdAt: 1000 + i }));
  }

  const seen = [];
  let cursor;
  for (let guard = 0; guard < 10; guard++) {
    const page = repository.list(db, { limit: 2, cursor });
    seen.push(...page.data.map((r) => r.entity_id));
    if (!page.nextCursor) break;
    cursor = page.nextCursor;
  }
  assert.deepEqual(seen, ['u_4', 'u_3', 'u_2', 'u_1', 'u_0']);
  assert.equal(new Set(seen).size, 5);
});

test('list AND-combines filters (actor, entity, action, time range, business)', () => {
  const db = openTestDb();
  repository.append(db, auditRecord('biz_a', { actorUserId: 'admin1', entityId: 'u_9', action: 'create', createdAt: 100 }));
  repository.append(db, auditRecord('biz_a', { actorUserId: 'admin1', entityId: 'u_9', action: 'deactivate', changes: { status: { old: 'active', new: 'deactivated' } }, createdAt: 200 }));
  repository.append(db, auditRecord('biz_a', { actorUserId: 'admin2', entityId: 'u_9', action: 'deactivate', changes: { status: { old: 'active', new: 'deactivated' } }, createdAt: 300 }));
  repository.append(db, auditRecord('biz_b', { actorUserId: 'admin1', entityId: 'u_9', action: 'deactivate', changes: { status: { old: 'active', new: 'deactivated' } }, createdAt: 400 }));

  const byActor = repository.list(db, { actorUserId: 'admin1' });
  assert.equal(byActor.totalCount, 3);

  const intersect = repository.list(db, { actorUserId: 'admin1', action: 'deactivate', businessId: 'biz_a' });
  assert.equal(intersect.totalCount, 1);
  assert.equal(intersect.data[0].created_at, 200);

  const ranged = repository.list(db, { from: 150, to: 350 });
  assert.deepEqual(ranged.data.map((r) => r.created_at), [300, 200]);
});

test('list businessIds filter scopes to several businesses (operator multi-view)', () => {
  const db = openTestDb();
  repository.append(db, auditRecord('biz_a', { createdAt: 1 }));
  repository.append(db, auditRecord('biz_b', { createdAt: 2 }));
  const both = repository.list(db, { businessIds: ['biz_a', 'biz_b'] });
  assert.equal(both.totalCount, 2);
  const onlyA = repository.list(db, { businessIds: ['biz_a'] });
  assert.equal(onlyA.totalCount, 1);
});

test('decodeCursor rejects a tampered cursor', () => {
  assert.equal(repository.decodeCursor('not-a-real-cursor!!'), null);
  assert.equal(repository.decodeCursor(Buffer.from('{"id":123}', 'utf8').toString('base64url')), null);
});
