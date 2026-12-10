'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../../db');
const users = require('..');
const policy = require('../passwordPolicy');
const controller = require('../controller');

test('password policy: length, common passwords, repeats and the email name are each refused with a plain reason', () => {
  assert.equal(policy.check('Tr0ub4dor&3x', { email: 'a@b.in' }), null);
  assert.match(policy.check('short1', {}), /at least 10 characters/);
  assert.match(policy.check('password123', {}), /too common/);
  assert.match(policy.check('password1234', {}), /too common/);
  assert.match(policy.check('aaaaaaaaaaaa', {}), /repeated/);
  assert.match(policy.check('ekobharat123', {}), /too common/);
  assert.match(policy.check('rajesh.kumar-2026', { email: 'rajesh.kumar@x.in' }), /email name/);
  assert.equal(policy.check('a-totally-different-phrase', { email: 'rajesh.kumar@x.in' }), null);
  assert.equal(policy.MIN_LENGTH, 10);
});

function setup() {
  const db = openDb(':memory:');
  db.prepare("INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by) VALUES ('b1', 'B1', 'B', 1, 'x', 1, 'x')").run();
  users.repository.create(db, { id: 'u1', businessId: 'b1', role: 'business_admin', email: 'admin@example.com', passwordHash: users.password.hash('s3cret-pass-ok'), actorId: 'system:test' });
  return db;
}
const login = (db, email, pw) => controller.login({ db }, { email, password: pw });

test('LOCKOUT: after 8 wrong attempts the account pauses, even for the right password, and says so the same way whether or not it exists', () => {
  const db = setup();
  for (let i = 0; i < 8; i += 1) assert.equal(login(db, 'admin@example.com', `wrong-${i}`).status, 401);
  const locked = login(db, 'admin@example.com', 's3cret-pass-ok');
  assert.equal(locked.status, 429);
  assert.equal(locked.body.error.code, 'too_many_attempts');
  // an account that does not exist behaves identically once guessed at the same number of times
  for (let i = 0; i < 8; i += 1) assert.equal(login(db, 'ghost@example.com', `wrong-${i}`).status, 401);
  assert.deepEqual(login(db, 'ghost@example.com', 'anything'), locked);
  // another account is not affected
  users.repository.create(db, { id: 'u2', businessId: 'b1', role: 'business_admin', email: 'other@example.com', passwordHash: users.password.hash('another-pass-ok1'), actorId: 'system:test' });
  assert.equal(login(db, 'other@example.com', 'another-pass-ok1').status, 200);
});

test('LOCKOUT: a few misses then the right password signs in and clears the count; the pause ends after the window', () => {
  const db = setup();
  for (let i = 0; i < 5; i += 1) login(db, 'admin@example.com', `wrong-${i}`);
  assert.equal(login(db, 'admin@example.com', 's3cret-pass-ok').status, 200);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM login_attempt WHERE account = 'admin@example.com'").get().n, 0);
  for (let i = 0; i < 8; i += 1) login(db, 'admin@example.com', `wrong-${i}`);
  assert.equal(login(db, 'admin@example.com', 's3cret-pass-ok').status, 429);
  db.prepare('UPDATE login_attempt SET at = at - ?').run(16 * 60_000); // 16 minutes later
  assert.equal(login(db, 'admin@example.com', 's3cret-pass-ok').status, 200);
});

test('creating a login with a weak password is refused by the admin controller', () => {
  const db = setup();
  const ctx = { db, auth: { userId: 'u1', role: 'business_admin', businessId: 'b1' } };
  const adminController = require('../adminController');
  const weak = adminController.create(ctx, { email: 'new@example.com', password: 'password123', role: 'standard_user' });
  assert.equal(weak.status, 422);
  assert.ok(JSON.stringify(weak.body).includes('too common'));
  const ok = adminController.create(ctx, { email: 'new@example.com', password: 'a-good-long-phrase', role: 'standard_user' });
  assert.equal(ok.status, 201);
});
