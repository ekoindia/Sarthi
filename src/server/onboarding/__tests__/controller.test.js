'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../entities/businesses/db');
const usersRepository = require('../../entities/users/repository');
const password = require('../../entities/users/password');
const onboarding = require('../controller');

const OPERATOR = { role: 'operator', businessId: null, userId: 'op-1' };
function admin(businessId) {
  return { role: 'business_admin', businessId, userId: 'admin-1' };
}
function ctxFor(db, auth) {
  return { db, auth };
}

test('an operator onboards a new Business and its first admin login in one call', () => {
  const db = openDb(':memory:');
  const res = onboarding.create(ctxFor(db, OPERATOR), {
    name: 'SBI Rural Kiosk Network',
    contact_email: 'admin@sbi-rural.example',
    products: ['PMJDY', 'APY'],
  });

  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(res.body.business.name, 'SBI Rural Kiosk Network');
  assert.equal(res.body.business.status, 'active');
  assert.equal(res.body.admin.email, 'admin@sbi-rural.example');
  assert.ok(res.body.temporary_password.length >= 8);
  assert.equal(res.body.products_created.length, 2);

  // The login actually works: findByEmail + verify against the returned plaintext.
  const userRow = usersRepository.findByEmail(db, 'admin@sbi-rural.example');
  assert.equal(userRow.role, 'business_admin');
  assert.equal(userRow.business_id, res.body.business.id);
  assert.ok(password.verify(res.body.temporary_password, userRow.password_hash));
});

test('a business_admin (not an operator) is forbidden from onboarding a new Business', () => {
  const db = openDb(':memory:');
  const res = onboarding.create(ctxFor(db, admin('some-biz')), {
    name: 'Sneaky Co',
    contact_email: 'a@b.example',
  });
  assert.equal(res.status, 403);
});

test('an unauthenticated call is rejected', () => {
  const db = openDb(':memory:');
  const res = onboarding.create({ db, auth: null }, { name: 'X', contact_email: 'a@b.example' });
  assert.equal(res.status, 401);
});

test('rejects a missing/invalid contact_email before touching the database', () => {
  const db = openDb(':memory:');
  const res = onboarding.create(ctxFor(db, OPERATOR), { name: 'Valid Name', contact_email: 'not-an-email' });
  assert.equal(res.status, 422);
  assert.equal(res.body.error.field_errors[0].field, 'contact_email');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM business').get().c, 0);
});

test('rejects an email that already has a login, before creating the Business', () => {
  const db = openDb(':memory:');
  usersRepository.create(db, {
    id: 'existing-user',
    businessId: null,
    role: 'operator',
    email: 'taken@example.com',
    passwordHash: password.hash('whatever123'),
    actorId: 'seed',
  });

  const res = onboarding.create(ctxFor(db, OPERATOR), { name: 'Valid Name', contact_email: 'taken@example.com' });

  assert.equal(res.status, 409);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM business').get().c, 0);
});

test('two different business names that slugify the same still both get created, with distinct external_refs', () => {
  const db = openDb(':memory:');
  const first = onboarding.create(ctxFor(db, OPERATOR), { name: 'Acme Co!!!', contact_email: 'a1@example.com' });
  const second = onboarding.create(ctxFor(db, OPERATOR), { name: 'Acme Co???', contact_email: 'a2@example.com' });

  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  assert.notEqual(first.body.business.external_ref, second.body.business.external_ref);
});

test('an invalid product name is skipped with an error entry, without failing the whole onboarding', () => {
  const db = openDb(':memory:');
  const res = onboarding.create(ctxFor(db, OPERATOR), {
    name: 'Valid Name',
    contact_email: 'a@example.com',
    products: ['Good Product', 'x'.repeat(200)], // over the product name length limit
  });

  assert.equal(res.status, 201);
  assert.equal(res.body.products_created.length, 1);
  assert.equal(res.body.product_errors.length, 1);
});
