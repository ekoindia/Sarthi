'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../entities/jobs/db');
const { orgMap } = require('../../sourceSync/orgMap');
const feed = require('../../jobs/agentFeed/feed');
const { cspAgentView, logicOf } = require('../cspAgent');
const { route } = require('../index');

const NOW = Date.parse('2026-10-23T06:00:00Z');

function seed() {
  const db = openDb(':memory:');
  const t = Date.now();
  db.prepare("INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by) VALUES ('b1', 'b1', 'b1', ?, 'x', ?, 'x')").run(t, t);
  db.prepare("INSERT INTO micro_entrepreneur (id, business_id, external_ref, full_name, rm_name, phone_e164, status, created_at, created_by, updated_at, updated_by) VALUES ('m1', 'b1', 'T1', 'Asha Devi', 'Amuda', '+919000000001', 'active', ?, 'x', ?, 'x')").run(t, t);
  db.prepare("INSERT INTO sheet_csp (business_id, code, circle, rbo, branch_code, branch_name, ao_name, rm_name, dc_name, state, district, synced_at) VALUES ('b1', 'T1', 'Chandigarh', '3', '9001', 'SHIMLA MAIN', 'AO SHIMLA', 'Amuda', 'Anil Sharma', 'HP', 'Shimla', 1)").run();
  orgMap(db, 'b1', { nowMs: NOW });
  return db;
}

test('one CSP agent: the plan and why, what the RM was told, what each logic recorded, what it knows from above, and how fed things reached it', () => {
  const db = seed();
  db.prepare("INSERT INTO csp_focus_plan (id, business_id, micro_entrepreneur_id, version, status, planned_for, focus_reason, rationale, considered, last_planned_at, created_at, created_by, updated_at, updated_by) VALUES ('fp1', 'b1', 'm1', 1, 'running', '2026-10-23', 'slab_unlock', 'One PMJJBY away from Slab-3', '[]', ?, ?, 'x', ?, 'x')").run(NOW, NOW, NOW);
  db.prepare("INSERT INTO rm_daily_plan (id, business_id, plan_date, rm_name, external_ref, micro_entrepreneur_id, csp_name, rank, priority, daily_target_txns, daily_target_inr, recoverable_inr, reasons, talk_points, opening_line, status, generated_at) VALUES ('p1', 'b1', '2026-10-23', 'Amuda', 'T1', 'm1', 'Asha Devi', 1, 'urgent', 20, 500, 4000, '[\"Earnings fell Rs 12,000\"]', '[\"Ask for 20 a day\"]', 'Namaste', 'open', ?)").run(NOW);
  db.prepare("INSERT INTO csp_inactivity_action (id, business_id, micro_entrepreneur_id, checkpoint_days, days_inactive, action, detail, escalated, created_at, created_by) VALUES ('i1', 'b1', 'm1', 5, 5, 'messaged', 'told the CSP and the DC', 1, ?, 'x')").run(NOW);
  db.prepare("INSERT INTO sheet_call_log (business_id, code, call_date, status, owner, remarks) VALUES ('b1', 'T1', '2026-10-21', 'Connected', 'Amuda', 'will do')").run();
  const circle = db.prepare("SELECT id FROM org_node WHERE business_id = 'b1' AND level = 'circle'").get().id;
  db.prepare("INSERT INTO context_item (id, business_id, scope_node_id, source_agent, kind, payload, valid_from, created_at) VALUES ('c1', 'b1', ?, 'feed', 'feed_message', '{\"text\":\"rain this week\"}', ?, ?)").run(circle, NOW, NOW);
  db.prepare("INSERT INTO context_item (id, business_id, csp_code, source_agent, kind, payload, valid_from, valid_until, created_at) VALUES ('c2', 'b1', 'T1', 'feed', 'old', '{}', 1, 2, 1)").run();
  feed.createFeed(db, { businessId: 'b1', message: 'Diwali hours', meIds: ['m1'], actor: 'sumit', nowMs: NOW });

  const v = cspAgentView(db, { businessId: 'b1', cspCode: 'T1', nowMs: NOW });
  assert.equal(v.csp.name, 'Asha Devi');
  assert.equal(v.focus.why, 'it is the product that unlocks the next DFS slab');
  assert.equal(v.focus.rationale, 'One PMJJBY away from Slab-3');
  assert.deepEqual(v.rm.map((r) => [r.rm, r.priority, r.why[0], r.outcome]), [['Amuda', 'urgent', 'Earnings fell Rs 12,000', 'open']]);
  assert.deepEqual(v.logic_records.map((r) => [r.logic, r.logic_words]), [['eyes', 'E.Y.E.S']]);
  assert.match(v.logic_records[0].what, /5 days with no transaction/);
  assert.deepEqual(v.context.map((c) => c.id), ['c1'], 'what the LHO agent holds reaches this CSP; the expired one does not');
  assert.match(v.context[0].from, /Chandigarh/);
  assert.deepEqual(v.agents_above.map((a) => a.level).sort(), ['ao', 'branch', 'circle', 'co', 'dc', 'district', 'rbo', 'rm', 'state']);
  assert.equal(v.sheet_calls[0].remarks, 'will do');
  assert.equal(v.fed[0].message, 'Diwali hours');
  assert.match(v.summary, /Amuda is to call \(urgent: Earnings fell Rs 12,000\)/);
});

test('which logic sent a message is worked out for every automatic message, old ones included', () => {
  assert.equal(logicOf({ export_shape: 'sara_digest' }), 'sara');
  assert.equal(logicOf({ export_shape: 'eyes_inactive' }), 'eyes');
  assert.equal(logicOf({ export_shape: 'commission' }), 'eric');
  assert.equal(logicOf({ export_shape: 'feed' }), 'feed');
  assert.equal(logicOf({ export_shape: 'monthly_progress' }), 'planner');
  assert.equal(logicOf({ export_shape: null }), 'planner');
  assert.equal(logicOf({ export_shape: 'sara_digest', logic: 'eyes' }), 'eyes', 'a recorded logic wins over a guess');
});

test('the CSP agent API needs a business and a CSP of that business', () => {
  const db = seed();
  const op = { role: 'operator', userId: 'o' };
  const ok = route({ db, actor: op }, 'GET', '/csp', { businessId: 'b1', code: 'T1' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.csp.code, 'T1');
  assert.equal(route({ db, actor: op }, 'GET', '/csp', { businessId: 'b1', code: 'NOPE' }).status, 404);
  assert.equal(route({ db, actor: op }, 'GET', '/csp', { code: 'T1' }).status, 400);
  assert.equal(route({ db, actor: { role: 'standard_user', userId: 'u' } }, 'GET', '/csp', { businessId: 'b1', code: 'T1' }).status, 403);
});
