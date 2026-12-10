'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../entities/jobs/db');
const { seedDemo, BUSINESS_ID } = require('../seed');
const today = require('../../today');
const agents = require('../../agentsOverview');
const dashboard = require('../../dashboard');
const settings = require('../../businessSettings/store');
const { tenDigitMobile } = require('../../loginDay/store');

const NOW = Date.parse('2026-10-19T08:00:00Z');
const OP = { role: 'operator', userId: 'op1', businessId: null };

function seeded() {
  const db = openDb(':memory:');
  const t = Date.now();
  db.prepare("INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by) VALUES ('real', 'REAL', 'Real Business', ?, 'x', ?, 'x')").run(t, t);
  db.prepare("INSERT INTO micro_entrepreneur (id, business_id, external_ref, full_name, phone_e164, status, created_at, created_by, updated_at, updated_by) VALUES ('m1', 'real', 'R1', 'Real Person', '+919876543210', 'active', 1, 'x', 1, 'x')").run();
  seedDemo(db, { now: NOW, actor: OP });
  return db;
}

test('the demo business is created with a month of plausible activity and its own goal and wording', () => {
  const db = seeded();
  assert.equal(settings.get(db, BUSINESS_ID).monthly_goal_inr, 25_00_000);
  assert.equal(settings.get(db, BUSINESS_ID).partner_label, 'agent');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM micro_entrepreneur WHERE business_id = ?').get(BUSINESS_ID).n, 36);
  const d = today.build(db, BUSINESS_ID, NOW);
  assert.equal(d.month.available, true);
  assert.equal(d.month.target_inr, 25_00_000);
  assert.ok(d.month.accrued_inr > 0 && d.month.projected_inr > 0);
  assert.equal(d.waiting.proposals, 1, 'one change is waiting for a decision');
  assert.ok(d.week.messages_total > 20, 'a week of messages');
  assert.equal(d.week.messages_by_day.length, 7);
  assert.ok(d.actions.length >= 2);
});

test('every agent shows activity or a normal quiet state, and nothing needs attention', () => {
  const db = seeded();
  const a = agents.build(db, BUSINESS_ID, NOW);
  assert.equal(a.summary.need_attention, 0, JSON.stringify(a.agents.filter((x) => x.health === 'attention')));
  const by = Object.fromEntries(a.agents.map((x) => [x.key, x]));
  assert.ok(by.sara.today.done > 0);
  assert.ok(by.eyes.today.done > 0);
  assert.equal(by.growth.health, 'ok');
  assert.equal(by.rm_plan.health, 'ok');
  assert.ok(agents.recent(db, BUSINESS_ID, 'opportunities').items.length >= 3);
  assert.ok(agents.recent(db, BUSINESS_ID, 'rm_plan').items.length >= 3);
});

test('the Messages log lists the demo\'s sends and Login Day calls', () => {
  const db = seeded();
  const log = dashboard.getMessageLog(db, OP, { business_id: BUSINESS_ID, limit: 100 });
  const sources = new Set(log.data.map((r) => r.source));
  for (const s of ['nudge', 'scheme_digest', 'inactivity_checkin', 'login_day_call']) assert.ok(sources.has(s), s);
});

test('SAFE: nothing in the demo can ever message or call anyone', () => {
  const db = seeded();
  const n = (sql, ...p) => db.prepare(sql).get(...p).n;
  assert.equal(n("SELECT COUNT(*) n FROM goal WHERE business_id = ? AND status = 'active'", BUSINESS_ID), 0, 'no active goals: the schedulers never find this business');
  assert.equal(n('SELECT COUNT(*) n FROM sheet_sync WHERE business_id = ?', BUSINESS_ID), 0);
  assert.equal(n("SELECT COUNT(*) n FROM nudge WHERE business_id = ? AND status <> 'sent'", BUSINESS_ID), 0, 'no message is waiting to go out');
  assert.equal(n("SELECT COUNT(*) n FROM campaign_call WHERE business_id = ? AND status IN ('planned','claimed')", BUSINESS_ID), 0, 'no call is waiting to be placed');
  assert.equal(n("SELECT COUNT(*) n FROM campaign_day d JOIN campaign cp ON cp.id = d.campaign_id WHERE cp.business_id = ? AND d.call_status IN ('scheduled','calling')", BUSINESS_ID), 0);
  const rows = db.prepare('SELECT phone_e164, email FROM micro_entrepreneur WHERE business_id = ?').all(BUSINESS_ID);
  assert.ok(rows.every((r) => !r.phone_e164 && !r.email), 'no phone numbers or email addresses');
  assert.ok(rows.every((r) => tenDigitMobile(r.phone_e164) === null));
  // and the pending proposal could not start a real call: there is nobody with a usable number in that circle
  const { contacts } = require('../../loginDay/store').contactsFor(db, BUSINESS_ID, 'Demo South');
  assert.equal(contacts.length, 0);
});

test('refreshing resets the demo to the same fresh copy and never touches another business', () => {
  const db = seeded();
  const counts = () => ['micro_entrepreneur', 'nudge', 'goal', 'campaign_call', 'forecast_daily'].map((t) => db.prepare(`SELECT COUNT(*) n FROM ${t} WHERE business_id = ?`).get(BUSINESS_ID).n);
  const first = counts();
  seedDemo(db, { now: NOW, actor: OP });
  assert.deepEqual(counts(), first);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM micro_entrepreneur WHERE business_id = 'real'").get().n, 1);
  assert.equal(db.prepare("SELECT phone_e164 FROM micro_entrepreneur WHERE id = 'm1'").get().phone_e164, '+919876543210');
});

test('the endpoint is operator-only', () => {
  const demo = require('..');
  const db = openDb(':memory:');
  assert.equal(demo.route({ db, actor: null, now: NOW }).status, 401);
  for (const role of ['business_admin', 'rm', 'standard_user', 'workspace_guest']) assert.equal(demo.route({ db, actor: { userId: 'u', role, businessId: 'x' }, now: NOW }).status, 403, role);
  const r = demo.route({ db, actor: OP, now: NOW });
  assert.equal(r.status, 200);
  assert.equal(r.body.businessId, BUSINESS_ID);
});
