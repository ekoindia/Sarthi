'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../db');
const controller = require('../controller');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity } = require('./helpers');

function setup() {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { external_ref: 'ME-1' });
  const paId = seedProductActivity(db, businessId, { external_ref: 'PA-1' });
  return { db, businessId, meId, paId };
}

function operatorCtx(db) {
  return { db, auth: { role: 'operator', userId: 'op-1' } };
}

function adminCtx(db, businessId) {
  return { db, auth: { role: 'business_admin', userId: 'admin-1', businessId } };
}

// A literal past starts_on goes stale the moment real time passes it —
// validation.js#validateCreate rejects any starts_on before today's real
// system clock. todayIsoDate() is always valid.
function todayIsoDate() {
  const now = new Date();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}-${String(now.getUTCDate()).padStart(2, '0')}`;
}

function goalBody(meId, paId, overrides = {}) {
  return {
    external_ref: 'G-1',
    micro_entrepreneur_id: meId,
    product_activity_id: paId,
    title: 'Aug GTV target',
    goal_type: 'monthly_recurring',
    metric: 'txn_value',
    target_value: 50000,
    unit: 'inr',
    starts_on: todayIsoDate(),
    ...overrides,
  };
}

test('create requires auth', () => {
  const { db } = setup();
  const result = controller.create({ db, auth: null }, {});
  assert.equal(result.status, 401);
});

test('operator create requires business_id in body', () => {
  const { db, meId, paId } = setup();
  const result = controller.create(operatorCtx(db), goalBody(meId, paId));
  assert.equal(result.status, 400);
});

test('operator create succeeds with explicit business_id', () => {
  const { db, businessId, meId, paId } = setup();
  const result = controller.create(operatorCtx(db), goalBody(meId, paId, { business_id: businessId }));
  assert.equal(result.status, 201);
  assert.equal(result.body.status, 'active');
  assert.equal(result.body.business_id, businessId);
});

test('admin:own create is implicitly scoped and rejects a mismatched business_id', () => {
  const { db, businessId, meId, paId } = setup();
  const ok = controller.create(adminCtx(db, businessId), goalBody(meId, paId));
  assert.equal(ok.status, 201);

  const mismatch = controller.create(
    adminCtx(db, businessId),
    goalBody(meId, paId, { external_ref: 'G-2', business_id: 'someone-else' })
  );
  assert.equal(mismatch.status, 403);
});

test('create is 409 on duplicate external_ref within a Business', () => {
  const { db, businessId, meId, paId } = setup();
  controller.create(adminCtx(db, businessId), goalBody(meId, paId));
  const dup = controller.create(adminCtx(db, businessId), goalBody(meId, paId));
  assert.equal(dup.status, 409);
});

test('create is 409 on a second active goal for the same ME+Product+Metric triple', () => {
  const { db, businessId, meId, paId } = setup();
  controller.create(adminCtx(db, businessId), goalBody(meId, paId, { external_ref: 'G-1' }));
  const dup = controller.create(adminCtx(db, businessId), goalBody(meId, paId, { external_ref: 'G-2' }));
  assert.equal(dup.status, 409);
  assert.match(dup.body.error.message, /already exists/);
});

test('create is 422 on invalid field data', () => {
  const { db, businessId, meId, paId } = setup();
  const result = controller.create(
    adminCtx(db, businessId),
    goalBody(meId, paId, { target_value: -5 })
  );
  assert.equal(result.status, 422);
  assert.ok(result.body.error.field_errors.some((e) => e.field === 'target_value'));
});

test('get / list are tenant-scoped: an admin cannot read another Business\'s Goal', () => {
  const { db, businessId, meId, paId } = setup();
  const created = controller.create(adminCtx(db, businessId), goalBody(meId, paId)).body;

  const otherBusiness = seedBusiness(db, { external_ref: 'OTHER' });
  const readByOther = controller.get(adminCtx(db, otherBusiness), created.id);
  assert.equal(readByOther.status, 404);

  const readByOwner = controller.get(adminCtx(db, businessId), created.id);
  assert.equal(readByOwner.status, 200);

  const readByOperator = controller.get(operatorCtx(db), created.id);
  assert.equal(readByOperator.status, 200);
});

test('list requires business_id/business_ids for an operator, is auto-scoped for admin', () => {
  const { db, businessId, meId, paId } = setup();
  controller.create(adminCtx(db, businessId), goalBody(meId, paId));

  const missing = controller.list(operatorCtx(db), {});
  assert.equal(missing.status, 400);

  const scoped = controller.list(operatorCtx(db), { business_id: businessId });
  assert.equal(scoped.status, 200);
  assert.equal(scoped.body.data.length, 1);

  const adminList = controller.list(adminCtx(db, businessId), {});
  assert.equal(adminList.status, 200);
  assert.equal(adminList.body.data.length, 1);
});

test('patch applies a partial update and rejects immutable-field changes', () => {
  const { db, businessId, meId, paId } = setup();
  const created = controller.create(adminCtx(db, businessId), goalBody(meId, paId)).body;

  const ok = controller.patch(adminCtx(db, businessId), created.id, { priority: 'high' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.priority, 'high');

  const immutable = controller.patch(adminCtx(db, businessId), created.id, { goal_type: 'one_time' });
  assert.equal(immutable.status, 422);
});

test('patch is 409 on a terminal-status goal', () => {
  const { db, businessId, meId, paId } = setup();
  const created = controller.create(adminCtx(db, businessId), goalBody(meId, paId)).body;
  controller.patch(adminCtx(db, businessId), created.id, { status: 'cancelled' });

  const blocked = controller.patch(adminCtx(db, businessId), created.id, { priority: 'high' });
  assert.equal(blocked.status, 409);
});

test('remove soft-deletes (status -> cancelled) and is idempotent', () => {
  const { db, businessId, meId, paId } = setup();
  const created = controller.create(adminCtx(db, businessId), goalBody(meId, paId)).body;

  const removed = controller.remove(adminCtx(db, businessId), created.id);
  assert.equal(removed.status, 200);
  assert.equal(removed.body.status, 'cancelled');

  const afterRemove = controller.get(adminCtx(db, businessId), created.id);
  assert.equal(afterRemove.status, 404);
});
