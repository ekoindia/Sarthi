'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../entities/jobs/db');
const consent = require('..');
const loginDayStore = require('../../loginDay/store');

const OP = { role: 'operator', businessId: null, userId: 'op1' };

function seed() {
  const db = openDb(':memory:');
  const t = Date.now();
  for (const id of ['biz', 'other']) {
    db.prepare("INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, 'x', ?, 'x')").run(id, id, id, t, t);
  }
  const me = db.prepare("INSERT INTO micro_entrepreneur (id, business_id, external_ref, full_name, phone_e164, status, created_at, created_by, updated_at, updated_by) VALUES (?, 'biz', ?, ?, ?, 'active', ?, 'x', ?, 'x')");
  const br = db.prepare("INSERT INTO csp_branch (external_ref, csp_name, branch_code, branch_name, district, state, rbo, lho, lho_source) VALUES (?, ?, '1', 'B', 'D', 'S', 'R', 'Patna', 'Calling Sheet')");
  for (const [ref, name, phone] of [['1A1', 'Abhay', '+919876543210'], ['1A2', 'Rajesh', '919876543211']]) { me.run(`id_${ref}`, ref, name, phone, t, t); br.run(ref, name); }
  return db;
}

test('phones and emails are normalised so the same person always matches', () => {
  assert.equal(consent.normalise('+91 98765 43210'), '9876543210');
  assert.equal(consent.normalise('09876543210'), '9876543210');
  assert.equal(consent.normalise(' Abhay@Example.COM '), 'abhay@example.com');
  assert.equal(consent.normalise('123'), '');
});

test('opted-out contacts are blocked on that channel only; "all" blocks every channel; opting back in lifts it', () => {
  const db = seed();
  consent.set(db, { businessId: 'biz', channel: 'whatsapp', contact: '+919876543210', status: 'opted_out', reason: 'asked on call', by: 'op1' });
  assert.equal(consent.isBlocked(db, 'biz', 'whatsapp', '9876543210'), true);
  assert.equal(consent.isBlocked(db, 'biz', 'email', '9876543210'), false);
  consent.set(db, { businessId: 'biz', channel: 'all', contact: '9876543211', status: 'opted_out', by: 'op1' });
  for (const ch of ['whatsapp', 'email', 'call', 'sms']) assert.equal(consent.isBlocked(db, 'biz', ch, '+91 98765 43211'), true, ch);
  consent.set(db, { businessId: 'biz', channel: 'all', contact: '9876543211', status: 'opted_in', by: 'op1' });
  assert.equal(consent.isBlocked(db, 'biz', 'call', '9876543211'), false);
});

test('one business\'s opt-out never affects another business', () => {
  const db = seed();
  consent.set(db, { businessId: 'biz', channel: 'all', contact: '9876543210', status: 'opted_out', by: 'op1' });
  assert.equal(consent.isBlocked(db, 'other', 'call', '9876543210'), false);
});

test('Login Day will not call someone on the list, and says why', () => {
  const db = seed();
  consent.set(db, { businessId: 'biz', channel: 'call', contact: '9876543210', status: 'opted_out', by: 'op1' });
  const { contacts, skipped } = loginDayStore.contactsFor(db, 'biz', 'Patna');
  assert.deepEqual(contacts.map((c) => c.csp_code), ['1A2']);
  assert.deepEqual(skipped.map((s) => [s.csp_code, s.reason]), [['1A1', 'on the do-not-contact list']]);
});

test('the API: operator names the business, an admin is pinned to their own, others are refused, bad input is a clear error', () => {
  const db = seed();
  const r = (actor, method, query, body = {}) => consent.route({ db, actor }, method, query, body);
  assert.equal(r(OP, 'POST', {}, { businessId: 'biz', contact: '9876543210', channel: 'call', reason: 'asked' }).status, 200);
  assert.equal(r(OP, 'GET', { businessId: 'biz' }).body.data[0].contact, '9876543210');
  const admin = { userId: 'a1', role: 'business_admin', businessId: 'other' };
  assert.deepEqual(r(admin, 'GET', { businessId: 'biz' }).body.data, [], 'the admin only ever sees their own business');
  for (const role of ['rm', 'standard_user', 'workspace_guest']) assert.equal(r({ userId: 'u', role, businessId: 'biz' }, 'GET', { businessId: 'biz' }).status, 403);
  assert.equal(r(null, 'GET', {}).status, 401);
  assert.equal(r(OP, 'POST', {}, { businessId: 'biz', contact: 'abc' }).status, 422);
  assert.equal(r(OP, 'POST', {}, { businessId: 'biz', contact: '9876543210', channel: 'pigeon' }).status, 422);
  assert.equal(r(OP, 'GET', { businessId: 'nope' }).status, 404);
});
