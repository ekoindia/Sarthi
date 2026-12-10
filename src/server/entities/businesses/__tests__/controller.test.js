'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../db');
const controller = require('../controller');

const OPERATOR = { role: 'operator', businessId: null, userId: 'op-1' };
function admin(businessId) {
  return { role: 'business_admin', businessId, userId: 'admin-1' };
}

function ctxFor(db, auth) {
  return { db, auth };
}

function createBusiness(db, overrides = {}) {
  const res = controller.create(ctxFor(db, OPERATOR), {
    external_ref: 'AEPS',
    name: 'Eko Trading',
    ...overrides,
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body;
}

// AC1 (functional-spec §1.6): operator can create a Business with required fields,
// it appears in the list as `active`.
test('AC1: operator creates a Business and it appears in the list as active', () => {
  const db = openDb(':memory:');
  const created = createBusiness(db);
  assert.equal(created.status, 'active');

  const listed = controller.list(ctxFor(db, OPERATOR), {});
  assert.equal(listed.status, 200);
  assert.equal(listed.body.data.length, 1);
  assert.equal(listed.body.data[0].id, created.id);
});

// AC2: a Business Admin cannot create, edit identity fields of, or deactivate any
// Business — 403 in every case.
test('AC2: business_admin is forbidden from create/identity-patch/delete', () => {
  const db = openDb(':memory:');
  const created = createBusiness(db);
  const adminAuth = admin(created.id);

  const createAttempt = controller.create(ctxFor(db, adminAuth), { external_ref: 'X', name: 'X' });
  assert.equal(createAttempt.status, 403);

  const patchAttempt = controller.patch(ctxFor(db, adminAuth), created.id, { name: 'Renamed' });
  assert.equal(patchAttempt.status, 403);

  const deleteAttempt = controller.remove(ctxFor(db, adminAuth), created.id, {});
  assert.equal(deleteAttempt.status, 403);
});

test('business_admin CAN patch non-identity fields (contact_email, notes)', () => {
  const db = openDb(':memory:');
  const created = createBusiness(db);
  const adminAuth = admin(created.id);

  const res = controller.patch(ctxFor(db, adminAuth), created.id, { notes: 'from admin' });
  assert.equal(res.status, 200);
  assert.equal(res.body.notes, 'from admin');
});

test('business_admin cannot read/patch a Business that is not their own (404, not 403)', () => {
  const db = openDb(':memory:');
  const created = createBusiness(db);
  const otherAdmin = admin('some-other-business-id');

  const getRes = controller.get(ctxFor(db, otherAdmin), created.id);
  assert.equal(getRes.status, 404);

  const patchRes = controller.patch(ctxFor(db, otherAdmin), created.id, { notes: 'hi' });
  assert.equal(patchRes.status, 404);
});

test('business_admin list is pinned to their own business (0-or-1 item)', () => {
  const db = openDb(':memory:');
  const created = createBusiness(db);
  createBusiness(db, { external_ref: 'OTHER', name: 'Other Biz' });

  const res = controller.list(ctxFor(db, admin(created.id)), {});
  assert.equal(res.status, 200);
  assert.equal(res.body.data.length, 1);
  assert.equal(res.body.data[0].id, created.id);
});

// AC3 (api-contract §1): duplicate external_ref on manual create is 409, not a
// silent upsert.
test('AC3: creating a duplicate external_ref is 409', () => {
  const db = openDb(':memory:');
  createBusiness(db);
  const dup = controller.create(ctxFor(db, OPERATOR), { external_ref: 'AEPS', name: 'Another Name' });
  assert.equal(dup.status, 409);
});

test('422 validation error surfaces field_errors', () => {
  const db = openDb(':memory:');
  const res = controller.create(ctxFor(db, OPERATOR), { external_ref: '', name: '' });
  assert.equal(res.status, 422);
  assert.ok(res.body.error.field_errors.length >= 2);
});

test('PATCH with JSON Merge Patch: omitted unchanged, null clears nullable field', () => {
  const db = openDb(':memory:');
  const created = createBusiness(db, { notes: 'original' });
  const res = controller.patch(ctxFor(db, OPERATOR), created.id, { notes: null });
  assert.equal(res.status, 200);
  assert.equal(res.body.notes, null);
  assert.equal(res.body.name, created.name); // unchanged
});

// AC6 (functional-spec §1.6): archiving surfaces the dependent-count confirmation
// before actually archiving; confirm=true performs the archive.
test('AC6: DELETE without confirm previews dependents; confirm=true archives', () => {
  const db = openDb(':memory:');
  const created = createBusiness(db);

  const preview = controller.remove(ctxFor(db, OPERATOR), created.id, {});
  assert.equal(preview.status, 200);
  assert.equal(preview.body.confirmation_required, true);
  assert.deepEqual(preview.body.dependents, { micro_entrepreneurs: 0, goals: 0 });

  const stillActive = controller.get(ctxFor(db, OPERATOR), created.id);
  assert.equal(stillActive.body.status, 'active');

  const archived = controller.remove(ctxFor(db, OPERATOR), created.id, { confirm: 'true' });
  assert.equal(archived.status, 200);
  assert.equal(archived.body.status, 'archived');
});

test('unauthenticated request (no req.auth) is 401', () => {
  const db = openDb(':memory:');
  const res = controller.list({ db, auth: undefined }, {});
  assert.equal(res.status, 401);
});
