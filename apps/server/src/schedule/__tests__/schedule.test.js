'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../entities/jobs/db');
const sched = require('..');

// 19 Oct 2026, 13:30 India time
const NOW = Date.parse('2026-10-19T08:00:00Z');
const OP = { role: 'operator', userId: 'op1', businessId: null };

// the rack's real lines for TARA (as saved by backup.sh)
const RACK = [
  '0 2 * * * /home/shumit/ORCH_NEW/backup.sh',
  "10 11 * * * cd /home/shumit/ORCH_NEW/senders && flock -n .cron.lock bash -c 'set -a; source .env; set +a; .venv/bin/python daily_whatsapp_send.py' >> daily_send_cron.log 2>&1",
  '*/5 * * * * cd /home/shumit/ORCH_NEW/senders && flock -n .email.lock bash -c "set -a; source .env; set +a; .venv/bin/python email_sender.py" >> email_send.log 2>&1',
  '20 11 * * * cd /home/shumit/ORCH_NEW/senders && flock -n .daily_email.lock bash -c "source .env; .venv/bin/python daily_email_send.py" >> d.log 2>&1',
  '0 12 * * * cd /home/shumit/ORCH_NEW/senders && flock -n .daily_email.lock bash -c "source .env; .venv/bin/python daily_email_send.py" >> d.log 2>&1',
  '*/5 9-18 * * * cd /home/shumit/ORCH_NEW/senders && flock -n .voxbot.lock bash -c "source .env; .venv/bin/python voxbot_login_day_send.py" >> l.log 2>&1',
  '0 8,14,20 * * * /home/shumit/ORCH_NEW/backup.sh   # TARA database backup, 3 more times a day',
  '*/10 * * * * python3 /home/kapil/tara_mirror/mirror_csp_data.py >> /home/kapil/tara_mirror/mirror.log 2>&1',
  '@reboot sleep 15 && something',
  '# a comment',
].join('\n');

function setup() {
  const db = openDb(':memory:');
  const t = Date.now();
  for (const id of ['b1', 'b2']) db.prepare("INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, 'x', ?, 'x')").run(id, id, id, t, t);
  return db;
}
const byKey = (r, k) => r.items.find((i) => i.key === k);
const none = { backupStatusPath: '/nonexistent', sourceDbPath: '/nonexistent' };

test('cron lines become plain words, in India time', () => {
  const d = (line) => sched.describe(sched.cronToSchedule(sched.parseCronLine(line)));
  assert.equal(d('10 11 * * * x'), 'Every day at 11:10 am');
  assert.equal(d('0 2,8,14,20 * * * x'), 'Every day at 2:00 am, 8:00 am, 2:00 pm, 8:00 pm');
  assert.equal(d('*/5 9-18 * * * x'), 'Every 5 minutes, 9:00 am to 6:55 pm');
  assert.equal(d('*/10 * * * * x'), 'Every 10 minutes, all day');
  assert.equal(sched.parseCronLine('@reboot x'), null);
  assert.equal(sched.parseCronLine('# nope'), null);
});

test('the rack senders, the extra backup runs and the mirror all appear once each, with every time', () => {
  const r = sched.build(setup(), { nowMs: NOW, rackText: RACK, ...none });
  assert.equal(byKey(r, 'rack_whatsapp').when_text, 'Every day at 11:10 am');
  assert.equal(byKey(r, 'rack_email').when_text, 'Every day at 11:20 am, 12:00 pm');
  assert.equal(byKey(r, 'rack_backup').when_text, 'Every day at 2:00 am, 8:00 am, 2:00 pm, 8:00 pm');
  assert.equal(byKey(r, 'rack_calls').when_text, 'Every 5 minutes, 9:00 am to 6:55 pm');
  assert.equal(byKey(r, 'rack_invites').when_text, 'Every 5 minutes, all day');
  assert.equal(byKey(r, 'rack_mirror').when_text, 'Every 10 minutes, all day');
  assert.equal(r.items.filter((i) => i.key === 'rack_backup').length, 1);
  assert.equal(r.source.rack, 'rack');
  assert.ok(r.items.filter((i) => i.where === 'Rack server').every((i) => i.kind));
});

test('with no rack file yet, the built-in list is used and says so', () => {
  const r = sched.build(setup(), { nowMs: NOW, rackFile: '/nonexistent/rack_schedule.txt', ...none });
  assert.equal(r.source.rack, 'built-in');
  assert.ok(byKey(r, 'rack_whatsapp') && byKey(r, 'rack_backup'));
});

test('the daily jobs inside TARA are shown in India time (their own times are stored in UTC)', () => {
  const r = sched.build(setup(), { nowMs: NOW, rackText: RACK, ...none });
  assert.equal(byKey(r, 'growth').when_text, 'Every day at 11:35 am');
  assert.equal(byKey(r, 'opportunities').when_text, 'Every day at 11:37 am');
  assert.equal(byKey(r, 'rm_plan').when_text, 'Every day at 11:40 am');
  assert.equal(byKey(r, 'forecast').when_text, 'Every day at 11:50 am');
  assert.match(byKey(r, 'sheet_snapshot').when_text, /^Every hour/); // 9 am to 8 pm
  assert.equal(byKey(r, 'job:agentSweep').when_text, 'Every day at 10:00 am'); // saved as 04:30 UTC
});

test('sheet syncs show their own saved time; manual ones say so; admins only see their own business', () => {
  const db = setup();
  const t = Date.now();
  const ins = db.prepare("INSERT INTO sheet_sync (id, business_id, name, enabled, data_source, conditions, identity_field, full_name_field, product_external_ref, product_name, metric, unit, goal_type, period, target_value, value_field, cadence, time_of_day, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, 1, '{}', '[]', 'id', 'name', 'p', 'P', 'txn_count', 'count', 'one_time', NULL, 1, 'v', ?, ?, ?, 'x', ?, 'x')");
  try {
    ins.run('s1', 'b1', 'PMJJBY', 'daily', '05:30', t, t);
    ins.run('s2', 'b2', 'Other sheet', 'daily', '06:00', t, t);
    ins.run('s3', 'b1', 'Manual one', 'manual', null, t, t);
  } catch (e) {
    // the exact column set differs between versions; fall back to the minimum the table needs
    throw e;
  }
  const all = sched.build(db, { nowMs: NOW, rackText: RACK, ...none });
  assert.equal(byKey(all, 'sync:PMJJBY').when_text, 'Every day at 11:00 am');
  assert.equal(byKey(all, 'sync:Manual one').when_text, 'Only when you press Run');
  assert.equal(byKey(all, 'sync:Manual one').enabled, false);
  assert.ok(byKey(all, 'sync:Other sheet'));
  const mine = sched.build(db, { nowMs: NOW, businessId: 'b1', rackText: RACK, ...none });
  assert.ok(byKey(mine, 'sync:PMJJBY'));
  assert.equal(byKey(mine, 'sync:Other sheet'), undefined);
});

test('"next up" lists the next daily events in order, from the current time', () => {
  const r = sched.build(setup(), { nowMs: NOW, rackText: RACK, ...none }); // 1:30 pm
  assert.ok(r.upcoming.length >= 3);
  assert.deepEqual(r.upcoming.map((u) => u.at), [...r.upcoming.map((u) => u.at)].sort((a, b) => a - b));
  assert.ok(r.upcoming.every((u) => u.at > NOW));
  assert.equal(r.upcoming[0].key, 'rack_backup'); // 2:00 pm is the next daily event after 1:30 pm
  const every = byKey(r, 'rack_invites');
  assert.ok(every.next_run_at > NOW && every.next_run_at - NOW <= 5 * 60000);
  const calls = byKey(r, 'rack_calls'); // 1:30 pm is inside 9:00-18:55
  assert.ok(calls.next_run_at - NOW <= 5 * 60000);
});

test('last-run times come from the real records', () => {
  const db = setup();
  db.prepare("INSERT INTO external_send_run (id, business_id, channel, run_date, status, claimed, sent, failed, unclassified, started_at, updated_at) VALUES ('e1', 'b1', 'whatsapp', '2026-10-19', 'completed', 10, 10, 0, 0, ?, ?)").run(NOW - 3 * 3600e3, NOW);
  db.prepare("INSERT INTO growth_run (id, business_id, trigger, started_at, finished_at, status) VALUES ('g1', 'b1', 'cron', ?, ?, 'completed')").run(NOW - 2 * 3600e3, NOW - 2 * 3600e3 + 5000);
  const r = sched.build(db, { nowMs: NOW, rackText: RACK, ...none });
  assert.equal(byKey(r, 'rack_whatsapp').last_run_at, NOW - 3 * 3600e3);
  assert.equal(byKey(r, 'growth').last_run_at, NOW - 2 * 3600e3 + 5000);
  assert.equal(byKey(r, 'rack_email').last_run_at, null);
});

test('access: operator and business admin only', () => {
  const db = setup();
  const r = (actor) => sched.route({ db, actor, now: NOW, opts: { rackText: RACK, ...none } }, {});
  assert.equal(r(OP).status, 200);
  assert.equal(r({ userId: 'a', role: 'business_admin', businessId: 'b1' }).status, 200);
  for (const role of ['rm', 'standard_user', 'workspace_guest']) assert.equal(r({ userId: 'u', role, businessId: 'b1' }).status, 403);
  assert.equal(r(null).status, 401);
});
