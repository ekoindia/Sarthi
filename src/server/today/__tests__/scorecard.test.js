'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../db');
const scorecard = require('../scorecard');

const NOW = Date.parse('2026-12-02T08:00:00Z');

function setup() {
  const db = openDb(':memory:');
  db.prepare("INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by) VALUES ('b1', 'b1', 'SBI Kiosk', 1, 'x', 1, 'x')").run();
  return db;
}

test('a business with no data still gets four honest rows and nothing throws', () => {
  const r = scorecard.build(setup(), 'b1', NOW);
  assert.equal(r.agents.length, 4);
  for (const a of r.agents) assert.ok(a.autonomy.text && a.improving.text);
});

test('autonomy and learning come from real rows: replaced plans are not failures, the best wording is named, decisions awaiting approval count against autonomy', () => {
  const db = setup();
  db.exec('PRAGMA foreign_keys = OFF'); // the nudge rows here need no real plan or goal behind them
  const nud = db.prepare("INSERT INTO nudge (id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta, scheduled_for, language, status, send_error, created_at, created_by, updated_at, updated_by, priority) VALUES (?, 'b1', 'p1', 'g1', 'm1', 'whatsapp', 'w', 'y', 'c', '2026-12-02', 'hi', ?, ?, ?, 'system:agent-sweep', ?, 'x', 'normal')");
  const t = NOW - 3600e3;
  for (let i = 0; i < 8; i += 1) nud.run(`s${i}`, 'included_in_export', null, t, t);
  nud.run('f1', 'send_failed', 'provider down', t, t);
  for (let i = 0; i < 5; i += 1) nud.run(`r${i}`, 'send_failed', 'plan superseded or unacknowledged before it could be sent', t, t);
  db.prepare("INSERT INTO focus_digest_variant_stat (business_id, variant_key, sent_count, delivered_count, progressed_count, updated_at) VALUES ('b1','v1',1000,950,20,1),('b1','v2',1000,950,60,1)").run();
  db.prepare("INSERT INTO agent_decision (id, business_id, agent_key, day, kind, title, audience_size, expected_units, score, reasoning, action, status, created_at) VALUES ('d1','b1','lever','2026-12-02','rm_calls','t',10,1,1,'r','{}','proposed',1),('d2','b1','pace','2026-12-02','escalate','t',0,0,1,'r','{}','executed',1)").run();
  const r = scorecard.build(db, 'b1', NOW);
  const by = Object.fromEntries(r.agents.map((a) => [a.agent.split(' ')[0], a]));
  assert.equal(by.Nudger.autonomy.pct, Math.round((8 / 9) * 100), '5 replaced plans are left out');
  assert.match(by.Nudger.autonomy.text, /5 replaced/);
  assert.equal(by.SARA.improving.verdict, 'learning');
  assert.match(by.SARA.improving.text, /v2/);
  assert.match(by.SARA.improving.text, /not a controlled test/);
  assert.equal(by.Product.autonomy.pct, 50);
  assert.equal(by.Product.improving.verdict, 'too early');
});
