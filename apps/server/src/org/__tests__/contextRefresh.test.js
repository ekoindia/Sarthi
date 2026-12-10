'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../entities/jobs/db');
const { orgMap } = require('../../sourceSync/orgMap');
const { refreshContext } = require('../contextRefresh');
const { cspAgentView } = require('../cspAgent');
const { agentContext } = require('../../jobs/opsWatchdog/checks');

const NOW = Date.parse('2026-10-23T06:00:00Z');

function seed() {
  const db = openDb(':memory:');
  const t = Date.now();
  db.prepare("INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by) VALUES ('b1', 'b1', 'b1', ?, 'x', ?, 'x')").run(t, t);
  db.prepare("INSERT INTO micro_entrepreneur (id, business_id, external_ref, full_name, rm_name, phone_e164, status, created_at, created_by, updated_at, updated_by) VALUES ('m1', 'b1', 'T1', 'Asha Devi', 'Amuda', '+919000000001', 'active', ?, 'x', ?, 'x')").run(t, t);
  db.prepare("INSERT INTO sheet_csp (business_id, code, circle, rbo, branch_code, branch_name, rm_name, synced_at) VALUES ('b1', 'T1', 'Chandigarh', '3', '9001', 'SHIMLA MAIN', 'Amuda', 1)").run();
  orgMap(db, 'b1', { nowMs: NOW });
  db.prepare("INSERT INTO sheet_call_log (business_id, code, call_date, status, call_type, owner, remarks) VALUES ('b1', 'T1', '2026-10-20', 'connected', 'follow up', 'Amuda', 'will deposit on Monday')").run();
  db.prepare("INSERT INTO sheet_call_log (business_id, code, call_date, status, call_type, owner, remarks) VALUES ('b1', 'T1', '2026-10-10', 'no answer', 'follow up', 'Amuda', 'old')").run();
  return db;
}

test('each CSP agent gets its latest signals as context, one item per signal, replaced not piled up', () => {
  const db = seed();
  const c = refreshContext(db, 'b1', { nowMs: NOW });
  assert.equal(c.sheet_call, 1);
  const item = db.prepare("SELECT payload, created_by, valid_until FROM context_item WHERE csp_code = 'T1' AND source_agent = 'sheet_call'").get();
  assert.equal(JSON.parse(item.payload).remarks, 'will deposit on Monday', 'the latest call, not the old one');
  assert.equal(item.created_by, 'signal');
  assert.ok(item.valid_until > NOW);
  refreshContext(db, 'b1', { nowMs: NOW + 3600e3 });
  assert.equal(db.prepare("SELECT COUNT(*) n FROM context_item WHERE csp_code = 'T1' AND source_agent = 'sheet_call'").get().n, 1);
  const v = cspAgentView(db, { businessId: 'b1', cspCode: 'T1', nowMs: NOW });
  assert.ok(v.context.some((x) => x.source === 'sheet_call' && x.payload.remarks === 'will deposit on Monday'));
});

test('a CSP the hierarchy does not know gets nothing, and an empty business is a no-op', () => {
  const db = seed();
  db.prepare("INSERT INTO sheet_call_log (business_id, code, call_date, status, remarks) VALUES ('b1', 'GHOST', '2026-10-20', 'connected', 'x')").run();
  refreshContext(db, 'b1', { nowMs: NOW });
  assert.equal(db.prepare("SELECT COUNT(*) n FROM context_item WHERE csp_code = 'GHOST'").get().n, 0);
  assert.deepEqual(refreshContext(db, 'nobody', { nowMs: NOW }), { sheet_call: 0, rm_outcome: 0, growth: 0, opportunities: 0, nodes: 0, product_inputs: 0 });
});

test('the watchdog raises a finding when the context has never been refreshed or has gone stale, and is quiet when fresh', () => {
  const db = seed();
  const afternoon = Date.parse('2026-10-23T08:00:00Z');
  assert.equal(agentContext({ db, nowMs: afternoon }).some((f) => f.key === 'context_stale:b1'), true, 'never run');
  refreshContext(db, 'b1', { nowMs: afternoon - 3600e3 });
  assert.equal(agentContext({ db, nowMs: afternoon }).some((f) => f.key === 'context_stale:b1'), false, 'fresh');
  assert.equal(agentContext({ db, nowMs: afternoon + 30 * 3600e3 }).some((f) => f.key === 'context_stale:b1'), true, 'a day and more later');
});

test('the lookups the gateway and the backfill run on every message use an index, never a scan of the whole output table', () => {
  const db = seed();
  const plan = (q) => db.prepare('EXPLAIN QUERY PLAN ' + q).all().map((r) => r.detail).join(' | ');
  assert.doesNotMatch(plan('SELECT id FROM csp_focus_output WHERE nudge_id = ?'), /SCAN/);
  assert.doesNotMatch(plan('SELECT n.id FROM nudge n WHERE n.business_id = ? AND NOT EXISTS (SELECT 1 FROM csp_focus_output o WHERE o.nudge_id = n.id)'), /SCAN o/);
});

test('a signal travels down the hierarchy: each agent holds it for the CSPs under it, from the agent above, narrower at every step', () => {
  const db = seed();
  const t = Date.now();
  db.prepare("INSERT INTO micro_entrepreneur (id, business_id, external_ref, full_name, rm_name, phone_e164, status, created_at, created_by, updated_at, updated_by) VALUES ('m2', 'b1', 'T2', 'Ravi Kumar', 'Amuda', '+919000000002', 'active', ?, 'x', ?, 'x')").run(t, t);
  db.prepare("INSERT INTO sheet_csp (business_id, code, circle, rbo, branch_code, branch_name, rm_name, synced_at) VALUES ('b1', 'T2', 'Chandigarh', '3', '9002', 'MANALI', 'Amuda', 1)").run();
  db.prepare("INSERT INTO sheet_call_log (business_id, code, call_date, status, remarks) VALUES ('b1', 'T2', '2026-10-21', 'no answer', 'x')").run();
  orgMap(db, 'b1', { nowMs: NOW });
  const c = refreshContext(db, 'b1', { nowMs: NOW });
  assert.ok(c.nodes > 0);
  const rows = db.prepare(`SELECT n.level, n.name, i.depth, i.csp_count, i.note, p.level AS from_level, c.created_by, c.scope_node_id
                             FROM agent_input i JOIN org_node n ON n.id = i.node_id JOIN context_item c ON c.id = i.context_item_id
                             LEFT JOIN org_node p ON p.id = i.received_from_node_id WHERE c.source_agent = 'sheet_call' AND c.kind = 'rollup' ORDER BY i.depth, n.name`).all();
  const by = (level, name) => rows.find((r) => r.level === level && (!name || r.name.includes(name)));
  assert.equal(by('co').csp_count, 2, 'the top agent works it out from every CSP');
  assert.equal(by('co').from_level, null);
  assert.equal(by('rbo').csp_count, 2);
  assert.equal(by('rbo').from_level, 'circle', 'the RBO got it from the LHO above');
  assert.equal(by('branch', '9001').csp_count, 1, 'each branch holds only its own CSPs');
  assert.equal(by('branch', '9001').from_level, 'rbo');
  assert.ok(rows.every((r) => r.created_by === 'signal' && r.scope_node_id));
  assert.ok(by('branch', '9001').depth > by('rbo').depth && by('rbo').depth > by('co').depth);
  // the CSP sees what every agent above it holds, and the chain says who passed it to whom
  const v = cspAgentView(db, { businessId: 'b1', cspCode: 'T1', nowMs: NOW });
  assert.ok(v.context.some((x) => x.kind === 'rollup' && /RBO|3/.test(x.from) && x.payload.text), 'a rollup from an agent above');
  assert.ok(v.chain.some((x) => x.level === 'branch' && /narrowed/.test(x.note)), 'the chain shows the hand-down');
  // running again replaces, never piles up, and never trips over the records that point at it
  const n1 = db.prepare('SELECT COUNT(*) n FROM context_item').get().n;
  const i1 = db.prepare('SELECT COUNT(*) n FROM agent_input').get().n;
  refreshContext(db, 'b1', { nowMs: NOW + 3600e3 });
  assert.equal(db.prepare('SELECT COUNT(*) n FROM context_item').get().n, n1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM agent_input').get().n, i1);
});

test('signals never count as instructions: they cannot hold or redirect a message', () => {
  const db = seed();
  refreshContext(db, 'b1', { nowMs: NOW });
  const { activeFor, heldReason } = require('../instructions');
  assert.deepEqual(activeFor(db, 'b1', 'T1', NOW), []);
  assert.equal(heldReason(db, 'b1', 'T1', NOW), null);
});
