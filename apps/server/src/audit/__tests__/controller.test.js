'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const controller = require('../controller');
const repository = require('../repository');
const { openTestDb, auditRecord } = require('./testDb');

const OPERATOR = { role: 'operator', businessId: null, userId: 'op1' };
function admin(businessId) {
  return { role: 'business_admin', businessId, userId: 'adm1' };
}
function standard(businessId) {
  return { role: 'standard_user', businessId, userId: 'std1' };
}
function ctx(db, auth) {
  return { db, auth };
}

function seedTwoBusinesses(db) {
  repository.append(db, auditRecord('biz_a', { entityId: 'u_a1', createdAt: 100 }));
  repository.append(db, auditRecord('biz_a', { entityId: 'u_a2', createdAt: 200 }));
  repository.append(db, auditRecord('biz_b', { entityId: 'u_b1', createdAt: 300 }));
}

test('no session -> 401 unauthorized', () => {
  const db = openTestDb();
  const res = controller.list(ctx(db, null), {});
  assert.equal(res.status, 401);
  assert.equal(res.body.error.code, 'unauthorized');
});

test('standard_user -> 403 forbidden (capability denied before any tenancy work)', () => {
  const db = openTestDb();
  const res = controller.list(ctx(db, standard('biz_a')), {});
  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, 'forbidden');
});

test('operator sees platform-wide, most-recent-first', () => {
  const db = openTestDb();
  seedTwoBusinesses(db);
  const res = controller.list(ctx(db, OPERATOR), {});
  assert.equal(res.status, 200);
  assert.equal(res.body.page.total_count, 3);
  assert.deepEqual(res.body.data.map((r) => r.entity_id), ['u_b1', 'u_a2', 'u_a1']);
});

test('operator can narrow to one business via business_id', () => {
  const db = openTestDb();
  seedTwoBusinesses(db);
  const res = controller.list(ctx(db, OPERATOR), { business_id: 'biz_a' });
  assert.equal(res.body.page.total_count, 2);
  assert.ok(res.body.data.every((r) => r.business_id === 'biz_a'));
});

test('operator can narrow to several businesses via repeated business_ids', () => {
  const db = openTestDb();
  seedTwoBusinesses(db);
  const res = controller.list(ctx(db, OPERATOR), { business_ids: ['biz_a', 'biz_b'] });
  assert.equal(res.body.page.total_count, 3);
});

test('business_admin is scoped to their own business — never sees another', () => {
  const db = openTestDb();
  seedTwoBusinesses(db);
  const res = controller.list(ctx(db, admin('biz_a')), {});
  assert.equal(res.status, 200);
  assert.equal(res.body.page.total_count, 2);
  assert.ok(res.body.data.every((r) => r.business_id === 'biz_a'));
});

test('business_admin naming a foreign business_id -> 403', () => {
  const db = openTestDb();
  seedTwoBusinesses(db);
  const res = controller.list(ctx(db, admin('biz_a')), { business_id: 'biz_b' });
  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, 'forbidden');
});

test('business_admin naming their OWN business_id is allowed (no-op scope)', () => {
  const db = openTestDb();
  seedTwoBusinesses(db);
  const res = controller.list(ctx(db, admin('biz_a')), { business_id: 'biz_a' });
  assert.equal(res.status, 200);
  assert.equal(res.body.page.total_count, 2);
});

test('business_admin supplying business_ids at all -> 403 (cannot resolve to their one business)', () => {
  const db = openTestDb();
  seedTwoBusinesses(db);
  const res = controller.list(ctx(db, admin('biz_a')), { business_ids: ['biz_a', 'biz_b'] });
  assert.equal(res.status, 403);
});

test('limit out of bounds -> 400 validation_error', () => {
  const db = openTestDb();
  for (const bad of ['0', '201', 'abc', '1.5']) {
    const res = controller.list(ctx(db, OPERATOR), { limit: bad });
    assert.equal(res.status, 400, `limit=${bad}`);
    assert.equal(res.body.error.code, 'validation_error');
  }
});

test('unsupported entity_type / action -> 422 with field_errors', () => {
  const db = openTestDb();
  const res = controller.list(ctx(db, OPERATOR), { entity_type: 'business', action: 'role_change' });
  assert.equal(res.status, 422);
  assert.equal(res.body.error.code, 'validation_error');
  const fields = res.body.error.field_errors.map((f) => f.field);
  assert.ok(fields.includes('entity_type'));
  assert.ok(fields.includes('action'));
});

test('to earlier than from -> 422', () => {
  const db = openTestDb();
  const res = controller.list(ctx(db, OPERATOR), { from: '2000', to: '1000' });
  assert.equal(res.status, 422);
  assert.ok(res.body.error.field_errors.some((f) => f.field === 'to'));
});

test('from/to accept ISO-8601 and filter on created_at', () => {
  const db = openTestDb();
  repository.append(db, auditRecord('biz_a', { entityId: 'old', createdAt: Date.parse('2026-01-01T00:00:00Z') }));
  repository.append(db, auditRecord('biz_a', { entityId: 'new', createdAt: Date.parse('2026-06-01T00:00:00Z') }));
  const res = controller.list(ctx(db, OPERATOR), { from: '2026-03-01T00:00:00Z' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.data.map((r) => r.entity_id), ['new']);
});

test('malformed cursor -> 422', () => {
  const db = openTestDb();
  const res = controller.list(ctx(db, OPERATOR), { cursor: 'tampered!!' });
  assert.equal(res.status, 422);
  assert.ok(res.body.error.field_errors.some((f) => f.field === 'cursor'));
});

test('response envelope shape matches the contract (data + page)', () => {
  const db = openTestDb();
  seedTwoBusinesses(db);
  const res = controller.list(ctx(db, OPERATOR), { limit: '2' });
  assert.ok(Array.isArray(res.body.data));
  assert.equal(res.body.page.limit, 2);
  assert.equal(res.body.page.total_count, 3);
  assert.equal(typeof res.body.page.next_cursor, 'string'); // more than one page
  // record object fields
  const rec = res.body.data[0];
  assert.deepEqual(Object.keys(rec).sort(), [
    'action', 'actor_role', 'actor_user_id', 'business_id', 'changes',
    'created_at', 'entity_id', 'entity_type', 'id',
  ]);
});

test('empty filtered result is 200 with empty data, not 404', () => {
  const db = openTestDb();
  seedTwoBusinesses(db);
  const res = controller.list(ctx(db, OPERATOR), { actor_user_id: 'nobody' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.data, []);
  assert.equal(res.body.page.total_count, 0);
  assert.equal(res.body.page.next_cursor, null);
});
