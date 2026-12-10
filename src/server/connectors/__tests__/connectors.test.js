'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../entities/jobs/db');
const { seedCallDay } = require('../../entities/jobs/__tests__/helpers');
const connectors = require('..');

const NOW = Date.parse('2026-10-19T08:00:00Z'); // 19 Oct 2026, 1:30 pm India time
const OP = { role: 'operator', userId: 'op1', businessId: null };
const none = { backupStatusPath: '/nonexistent', sourceDbPath: '/nonexistent', rackText: '*/5 9-18 * * * x voxbot_login_day_send.py\n10 11 * * * x daily_whatsapp_send.py' };

function setup() {
  const db = openDb(':memory:');
  db.exec('PRAGMA foreign_keys = OFF'); // this test writes made-up rows (CSPs and calls that were never created)
  for (const id of ['b1', 'b2']) db.prepare("INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, 'x', ?, 'x')").run(id, id, id, NOW, NOW);
  return db;
}
const run = (db, o) => db.prepare('INSERT INTO external_send_run (id, business_id, channel, run_date, status, claimed, sent, failed, started_at, updated_at, finished_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
  .run(o.id, o.biz || 'b1', o.channel, o.date || '2026-10-19', o.status || 'completed', o.claimed ?? o.sent, o.sent, o.failed || 0, o.at, o.at, o.at);
const get = (r, k) => r.connectors.find((c) => c.key === k);

test('a sender that ran this morning without failures is Working, and shows today and the week', () => {
  const db = setup();
  run(db, { id: 'r1', channel: 'whatsapp', sent: 900, failed: 3, at: NOW - 2 * 3600e3 });
  run(db, { id: 'r2', channel: 'whatsapp', sent: 800, failed: 0, at: NOW - 26 * 3600e3, date: '2026-10-18' });
  const r = connectors.build(db, { area: 'messages', businessId: 'b1', nowMs: NOW, scheduleOpts: none });
  const wa = get(r, 'whatsapp');
  assert.equal(wa.status, 'healthy');
  assert.equal(wa.status_text, 'Working');
  assert.deepEqual(wa.today, { sent: 900, failed: 3 });
  assert.equal(wa.week.runs, 2);
  assert.equal(wa.runs_at, 'Every day at 11:10 am');
  assert.equal(get(r, 'email').status, 'idle', 'no email run reported');
});

test('many failures, an aborted run or a long silence is flagged, in plain words', () => {
  const db = setup();
  run(db, { id: 'r1', channel: 'email', sent: 50, failed: 50, at: NOW - 3600e3 });
  let r = connectors.build(db, { area: 'messages', businessId: 'b1', nowMs: NOW, scheduleOpts: none });
  assert.equal(get(r, 'email').status, 'warning');
  assert.match(get(r, 'email').why, /50 of 100/);
  run(db, { id: 'r2', channel: 'whatsapp', sent: 0, status: 'aborted', at: NOW - 3600e3 });
  r = connectors.build(db, { area: 'messages', businessId: 'b1', nowMs: NOW, scheduleOpts: none });
  assert.equal(get(r, 'whatsapp').status, 'problem');
  const db2 = setup();
  run(db2, { id: 'r3', channel: 'whatsapp', sent: 10, at: NOW - 40 * 3600e3, date: '2026-10-17' });
  assert.equal(get(connectors.build(db2, { area: 'messages', businessId: 'b1', nowMs: NOW, scheduleOpts: none }), 'whatsapp').status, 'warning');
});

test('a business only sees its own sender runs', () => {
  const db = setup();
  run(db, { id: 'r1', channel: 'whatsapp', sent: 100, at: NOW - 3600e3, biz: 'b2' });
  const r = connectors.build(db, { area: 'messages', businessId: 'b1', nowMs: NOW, scheduleOpts: none });
  assert.equal(get(r, 'whatsapp').status, 'idle');
  assert.equal(connectors.build(db, { area: 'messages', businessId: 'b2', nowMs: NOW, scheduleOpts: none }).connectors[0].today.sent, 100);
});

test('the AI-calling connector: idle with no calls, Working when calls were handed over, a warning when due calls are not picked up', () => {
  const db = setup();
  assert.equal(get(connectors.build(db, { area: 'calls', businessId: 'b1', nowMs: NOW, scheduleOpts: none }), 'voxbot').status, 'idle');
  seedCallDay(db, { id: 'd1', businessId: 'b1', circle: 'Patna', loginDate: '2026-10-20', callDate: '2026-10-19', status: 'calling', createdBy: 'op1', createdAt: NOW - 3 * 3600e3, updatedAt: NOW - 3 * 3600e3 });
  const call = (id, status, at, handed) => db.prepare("INSERT INTO campaign_call (id, day_id, business_id, micro_entrepreneur_id, csp_code, name, scheme_name, call_id, status, planned_at, handed_at) VALUES (?, 'd1', 'b1', ?, ?, 'n', 's', ?, ?, ?, ?)").run(id, id, id, id, status, at, handed);
  call('c1', 'queued', NOW - 3 * 3600e3, NOW - 2 * 3600e3);
  call('c2', 'queued', NOW - 3 * 3600e3, NOW - 2 * 3600e3);
  let v = get(connectors.build(db, { area: 'calls', businessId: 'b1', nowMs: NOW, scheduleOpts: none }), 'voxbot');
  assert.equal(v.status, 'healthy');
  assert.deepEqual(v.today, { sent: 2, failed: 0 });
  assert.equal(v.runs_at, 'Every 5 minutes, 9:00 am to 6:55 pm');
  call('c3', 'planned', NOW - 3 * 3600e3, null);
  v = get(connectors.build(db, { area: 'calls', businessId: 'b1', nowMs: NOW, scheduleOpts: none }), 'voxbot');
  assert.equal(v.status, 'warning');
  assert.match(v.why, /not picked them up/);
});

test('only operators and business admins may look; a business admin is pinned to their own business', () => {
  const db = setup();
  run(db, { id: 'r1', channel: 'whatsapp', sent: 100, at: NOW - 3600e3, biz: 'b2' });
  assert.equal(connectors.route({ db, actor: null, now: NOW }, {}).status, 401);
  assert.equal(connectors.route({ db, actor: { role: 'standard_user', userId: 'u', businessId: 'b1' }, now: NOW }, {}).status, 403);
  const admin = connectors.route({ db, actor: { role: 'business_admin', userId: 'a', businessId: 'b1' }, now: NOW, opts: none }, { businessId: 'b2' });
  assert.equal(admin.status, 200);
  assert.equal(admin.body.connectors[0].today.sent, 0, 'the admin of b1 cannot ask for b2');
  assert.equal(connectors.route({ db, actor: OP, now: NOW, opts: none }, { area: 'calls' }).body.area, 'calls');
});
