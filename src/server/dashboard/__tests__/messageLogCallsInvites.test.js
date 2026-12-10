'use strict';

// The Message log is the ONE place to see everything TARA sent. Besides the nudge/agent sends it now also lists
// Login Day phone calls and Workspace invitation emails.

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../entities/jobs/db');
const { seedCallDay } = require('../../entities/jobs/__tests__/helpers');
const dashboard = require('../index');

const OP = { role: 'operator', userId: 'op1' };

function seed() {
  const db = openDb(':memory:');
  const t = Date.now();
  for (const id of ['biz', 'other']) db.prepare("INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, 'x', ?, 'x')").run(id, id, id, t, t);
  seedCallDay(db, { id: 'ld1', businessId: 'biz', circle: 'Patna', loginDate: '2026-10-20', callDate: '2026-10-20', schemeText: 'PMJJBY', status: 'calling', createdBy: 'op1', createdAt: t, updatedAt: t });
  const me = db.prepare("INSERT INTO micro_entrepreneur (id, business_id, external_ref, full_name, phone_e164, status, created_at, created_by, updated_at, updated_by) VALUES (?, 'biz', ?, ?, ?, 'active', ?, 'x', ?, 'x')");
  for (const [ref, name, phone] of [['1A1', 'Abhay', '9876543210'], ['1A2', 'Rajesh', '9876543211'], ['1A3', 'Not Yet', '9876543212']]) me.run(`me_${ref}`, ref, name, phone, t, t);
  const call = db.prepare("INSERT INTO campaign_call (id, day_id, business_id, micro_entrepreneur_id, csp_code, name, mobile, branch_name, scheme_name, call_id, status, detail, batch_id, planned_at, handed_at) VALUES (?, 'ld1', 'biz', ?, ?, ?, ?, 'SBI Patna', 'PMJJBY', ?, ?, ?, ?, ?, ?)");
  call.run('c1', 'me_1A1', '1A1', 'Abhay', '9876543210', 'LD-1', 'queued', null, 'batch1', t, t);
  call.run('c2', 'me_1A2', '1A2', 'Rajesh', '9876543211', 'LD-2', 'failed', 'Voxbot rejected', null, t, t);
  call.run('c3', 'me_1A3', '1A3', 'Not Yet', '9876543212', 'LD-3', 'planned', null, null, t, null);
  db.prepare("INSERT INTO workspace_session (id, business_id, title, created_by, created_at, updated_at) VALUES ('s1', 'biz', 't', 'op1', ?, ?)").run(t, t);
  db.prepare("INSERT INTO workspace_session (id, business_id, title, created_by, created_at, updated_at) VALUES ('s2', 'other', 't', 'op1', ?, ?)").run(t, t);
  const mail = db.prepare("INSERT INTO workspace_invite_email (id, session_id, to_email, name, subject, message, status, created_by, created_at, finished_at) VALUES (?, ?, ?, 'Name', ?, 'Hello there', ?, 'op1', ?, ?)");
  mail.run('m1', 's1', 'colleague@example.com', 'You are invited', 'sent', t, t);
  mail.run('m2', 's1', 'queued@example.com', 'Still waiting', 'pending', t, null);
  mail.run('m3', 's2', 'someone@other.com', 'Other business', 'sent', t, t);
  return db;
}

test('calls that really left TARA and sent invitations appear in the one log; waiting ones do not', () => {
  const db = seed();
  const r = dashboard.getMessageLog(db, OP, { business_id: 'biz', limit: 50 });
  const bySource = (s) => r.data.filter((x) => x.source === s);
  assert.deepEqual(bySource('login_day_call').map((x) => [x.channel, x.status, x.to]).sort(), [['call', 'send_failed', '9876543211'], ['call', 'sent', '9876543210']]);
  assert.deepEqual(bySource('workspace_invite').map((x) => [x.channel, x.status, x.to]), [['email', 'sent', 'colleague@example.com']]);
  assert.equal(r.data.length, 3, 'planned calls and queued emails have not been sent yet');
});

test('another business sees none of them; the source and channel filters work', () => {
  const db = seed();
  assert.deepEqual(dashboard.getMessageLog(db, OP, { business_id: 'other', limit: 50 }).data.map((x) => x.to), ['someone@other.com']);
  assert.equal(dashboard.getMessageLog(db, OP, { business_id: 'biz', source: 'login_day_call' }).data.length, 2);
  assert.equal(dashboard.getMessageLog(db, OP, { business_id: 'biz', channel: 'call' }).data.length, 2);
  assert.equal(dashboard.getMessageLog(db, OP, { business_id: 'biz', channel: 'whatsapp' }).data.length, 0);
});

test('each opens its own detail, and a business admin of another business is refused', () => {
  const db = seed();
  const call = dashboard.getMessageLogDetail(db, OP, 'login_day_call:c2');
  assert.equal(call.channel, 'call');
  assert.equal(call.error, 'Voxbot rejected');
  assert.match(call.content.text, /Rajesh/);
  const mail = dashboard.getMessageLogDetail(db, OP, 'workspace_invite:m1');
  assert.equal(mail.content.subject, 'You are invited');
  assert.throws(() => dashboard.getMessageLogDetail(db, { role: 'business_admin', userId: 'a', businessId: 'other' }, 'login_day_call:c1'), /outside your business scope|forbidden/);
});
