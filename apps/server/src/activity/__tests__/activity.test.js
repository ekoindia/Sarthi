'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../entities/jobs/db');
const activity = require('..');
const consent = require('../../consent');
const loginDay = require('../../loginDay');

const OP = { role: 'operator', businessId: null, userId: 'op1' };

function seed() {
  const db = openDb(':memory:');
  const t = Date.now();
  for (const id of ['biz', 'other']) db.prepare("INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, 'x', ?, 'x')").run(id, id, id, t, t);
  const me = db.prepare("INSERT INTO micro_entrepreneur (id, business_id, external_ref, full_name, phone_e164, status, created_at, created_by, updated_at, updated_by) VALUES (?, 'biz', ?, ?, ?, 'active', ?, 'x', ?, 'x')");
  const br = db.prepare("INSERT INTO csp_branch (external_ref, csp_name, branch_code, branch_name, district, state, rbo, lho, lho_source) VALUES (?, ?, '1', 'B', 'D', 'S', 'R', 'Patna', 'Calling Sheet')");
  me.run('id_1A1', '1A1', 'Abhay', '+919876543210', t, t); br.run('1A1', 'Abhay');
  me.run('id_1A2', '1A2', 'Rajesh', '+919876543211', t, t); br.run('1A2', 'Rajesh'); // stays callable when 1A1 opts out
  return db;
}

test('the log is append-only: rows can be added but never changed or removed', () => {
  const db = seed();
  activity.record(db, OP, { businessId: 'biz', action: 'x', summary: 'did a thing' });
  assert.throws(() => db.prepare("UPDATE activity_log SET summary = 'edited'").run(), /append-only/);
  assert.throws(() => db.prepare('DELETE FROM activity_log').run(), /append-only/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM activity_log').get().n, 1);
});

test('phone numbers and emails are partly hidden in the log', () => {
  assert.equal(activity.mask('+919876543210'), '98xxxxxx10');
  assert.equal(activity.mask('abhay@example.com'), 'ab***@example.com');
});

test('changing the do-not-contact list, and starting or cancelling Login Day calls, are logged against the right business', () => {
  const db = seed();
  consent.route({ db, actor: OP }, 'POST', {}, { businessId: 'biz', contact: '9876543210', channel: 'call', status: 'opted_out' });
  const made = loginDay.route({ db, actor: OP }, 'POST', '', {}, { businessId: 'biz', circle: 'Patna', loginDate: '2030-10-20', callDate: '2030-10-20' });
  assert.equal(made.status, 201);
  loginDay.route({ db, actor: OP }, 'POST', `/${made.body.id}/cancel`, {}, {});
  const rows = activity.list(db, 'biz');
  assert.deepEqual(rows.map((r) => r.action).sort(), ['consent.opted_out', 'login_day.cancel', 'login_day.start']);
  const consentRow = rows.find((r) => r.action === 'consent.opted_out');
  assert.match(consentRow.summary, /98xxxxxx10/);
  assert.ok(!consentRow.summary.includes('9876543210'), 'the full number is not written to the log');
  assert.deepEqual(activity.list(db, 'other'), [], 'another business sees none of it');
});

test('a failed action is not logged as done', () => {
  const db = seed();
  loginDay.route({ db, actor: OP }, 'POST', '', {}, { businessId: 'biz', circle: 'Nowhere', loginDate: '2030-10-20' });
  assert.deepEqual(activity.list(db, 'biz'), []);
});

test('access: operator names a business, an admin only sees their own, everyone else is refused', () => {
  const db = seed();
  activity.record(db, OP, { businessId: 'biz', action: 'a', summary: 'one' });
  activity.record(db, OP, { businessId: 'other', action: 'a', summary: 'two' });
  const r = (actor, query) => activity.route({ db, actor }, query);
  assert.equal(r(OP, { businessId: 'biz' }).body.data[0].summary, 'one');
  assert.equal(r(OP, {}).status, 400);
  assert.equal(r({ userId: 'a', role: 'business_admin', businessId: 'other' }, { businessId: 'biz' }).body.data[0].summary, 'two');
  for (const role of ['rm', 'standard_user', 'workspace_guest']) assert.equal(r({ userId: 'u', role, businessId: 'biz' }, { businessId: 'biz' }).status, 403);
  assert.equal(r(null, {}).status, 401);
});
