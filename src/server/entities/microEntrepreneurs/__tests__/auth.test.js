'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const auth = require('../auth');

test('resolveActor: no headers/session -> null (fails closed, not operator default)', () => {
  assert.equal(auth.resolveActor({ headers: {} }), null);
});

test('resolveActor: business_admin header without x-business-id -> null', () => {
  assert.equal(auth.resolveActor({ headers: { 'x-role': 'business_admin' } }), null);
});

test('resolveActor: unrecognized role -> null', () => {
  assert.equal(auth.resolveActor({ headers: { 'x-role': 'superadmin' } }), null);
});

test('resolveActor: prefers req.actor set by real session middleware over headers', () => {
  const req = { actor: { role: 'operator', businessId: null }, headers: { 'x-role': 'business_admin' } };
  assert.equal(auth.resolveActor(req).role, 'operator');
});

test('scopeForList: unauthenticated -> 401', () => {
  const result = auth.scopeForList(null, {});
  assert.equal(result.ok, false);
  assert.equal(result.status, 401);
});

test('scopeForList: operator with no business scope at all -> 422', () => {
  const result = auth.scopeForList({ role: 'operator', businessId: null }, {});
  assert.equal(result.ok, false);
  assert.equal(result.status, 422);
});

test('scopeForList: operator with business_ids=all expands server-side', () => {
  const result = auth.scopeForList({ role: 'operator', businessId: null }, { business_ids: ['all'] });
  assert.equal(result.ok, true);
  assert.equal(result.all, true);
});

test('scopeForList: business_admin naming another business_id -> 403', () => {
  const result = auth.scopeForList({ role: 'business_admin', businessId: 'b1' }, { business_id: 'b2' });
  assert.equal(result.ok, false);
  assert.equal(result.status, 403);
});

test('scopeForList: business_admin with no business_id passed is implicitly scoped to own', () => {
  const result = auth.scopeForList({ role: 'business_admin', businessId: 'b1' }, {});
  assert.equal(result.ok, true);
  assert.deepEqual(result.businessIds, ['b1']);
});

test('scopeForCreate: operator with no business_id in body -> 422', () => {
  const result = auth.scopeForCreate({ role: 'operator', businessId: null }, undefined);
  assert.equal(result.ok, false);
  assert.equal(result.status, 422);
});

test('scopeForCreate: business_admin body business_id mismatch -> 403', () => {
  const result = auth.scopeForCreate({ role: 'business_admin', businessId: 'b1' }, 'b2');
  assert.equal(result.ok, false);
  assert.equal(result.status, 403);
});

test('scopeForCreate: business_admin body business_id omitted -> defaults to own', () => {
  const result = auth.scopeForCreate({ role: 'business_admin', businessId: 'b1' }, undefined);
  assert.equal(result.ok, true);
  assert.equal(result.businessId, 'b1');
});

// functional-spec §2.5 AC1 — cross-tenant existence must not be confirmed (404, not 403).
test('scopeForRow: business_admin accessing another Business\'s row -> 404, not 403', () => {
  const result = auth.scopeForRow({ role: 'business_admin', businessId: 'b1' }, { business_id: 'b2' });
  assert.equal(result.ok, false);
  assert.equal(result.status, 404);
});

test('scopeForRow: operator may access any Business\'s row', () => {
  const result = auth.scopeForRow({ role: 'operator', businessId: null }, { business_id: 'b2' });
  assert.equal(result.ok, true);
});

test('scopeForRow: missing row -> 404', () => {
  const result = auth.scopeForRow({ role: 'operator', businessId: null }, null);
  assert.equal(result.ok, false);
  assert.equal(result.status, 404);
});
