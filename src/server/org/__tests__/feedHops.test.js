'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../entities/jobs/db');
const { orgMap } = require('../../sourceSync/orgMap');
const feed = require('../../jobs/agentFeed/feed');
const { traceFeed, pathDown, recordHop } = require('../feedHops');

const NOW = Date.parse('2026-10-23T06:00:00Z');

function seed() {
  const db = openDb(':memory:');
  const t = Date.now();
  db.prepare("INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by) VALUES ('b1', 'b1', 'b1', ?, 'x', ?, 'x')").run(t, t);
  const me = (code, rm, phone) => db.prepare("INSERT INTO micro_entrepreneur (id, business_id, external_ref, full_name, rm_name, phone_e164, status, created_at, created_by, updated_at, updated_by) VALUES (?, 'b1', ?, ?, ?, ?, 'active', ?, 'x', ?, 'x')").run(`id_${code}`, code, `Name ${code}`, rm, phone, t, t);
  const sh = (code, o) => db.prepare("INSERT INTO sheet_csp (business_id, code, circle, rbo, branch_code, branch_name, ao_name, rm_name, dc_name, state, district, synced_at) VALUES ('b1', ?, ?, ?, ?, ?, ?, ?, ?, 'HP', 'Shimla', 1)").run(code, o.circle, o.rbo, o.branch, o.branchName, o.ao, o.rm, o.dc);
  me('T1', 'Amuda', '+919000000001'); sh('T1', { circle: 'Chandigarh', rbo: '3', branch: '9001', branchName: 'SHIMLA MAIN', ao: 'AO SHIMLA', rm: 'Amuda', dc: 'Anil Sharma' });
  me('T2', 'Amuda', null); sh('T2', { circle: 'Chandigarh', rbo: '3', branch: '9001', branchName: 'SHIMLA MAIN', ao: 'AO SHIMLA', rm: 'Amuda', dc: 'TBA' });
  me('T4', 'Shiwani', '+919000000004'); sh('T4', { circle: 'Delhi', rbo: '3', branch: '9003', branchName: 'ROHINI', ao: 'AO ROHTAK', rm: 'Shiwani', dc: 'TBA' });
  orgMap(db, 'b1', { nowMs: NOW });
  return db;
}
const steps = (j) => j.hops.map((h) => `${h.event}:${h.level}`);
const nodeId = (db, level, key) => db.prepare("SELECT id FROM org_node WHERE business_id = 'b1' AND level = ? AND key = ?").get(level, key).id;
const levelsOf = (db, ids) => ids.map((id) => db.prepare('SELECT level FROM org_node WHERE id = ?').get(id).level);

test('a feed to an RM: for every CSP, who fed it, which agent got it, who passed it down, and that it reached the CSP own agent', () => {
  const db = seed();
  const r = feed.createFeed(db, { businessId: 'b1', message: 'Diwali: keep the kiosk open till 8 pm', rms: ['Amuda'], meIds: ['id_T4'], actor: 'sumit', nowMs: NOW });
  assert.equal(r.targets, 3);
  const t = traceFeed(db, { businessId: 'b1', feedId: r.id });
  assert.equal(t.total, 3);
  const by = Object.fromEntries(t.journeys.map((j) => [j.csp_code, j]));
  assert.deepEqual(steps(by.T1), ['fed:operator', 'received:rm', 'passed_down:dc', 'reached_focus_agent:csp'], 'RM agent, then the DC agent, then the CSP');
  assert.match(by.T1.hops[0].detail, /sumit/);
  assert.match(by.T1.hops[1].agent, /RM agent: Amuda/);
  assert.match(by.T1.hops[2].agent, /DC agent: Anil Sharma/);
  assert.deepEqual(steps(by.T2), ['fed:operator', 'received:rm', 'reached_focus_agent:csp', 'blocked:csp'], 'no DC named (TBA), so none is passed through; no phone, so it stops');
  assert.equal(by.T2.hops.at(-1).detail, 'No phone number on file');
  assert.equal(by.T2.state, 'blocked');
  assert.deepEqual(steps(by.T4), ['fed:operator', 'reached_focus_agent:csp'], 'a CSP picked on its own goes straight to its own agent');
  assert.match(by.T4.message, /Diwali/);
});

test('when the message is handed to the sender, that step is added; a later reply is added too', () => {
  const db = seed();
  const r = feed.createFeed(db, { businessId: 'b1', message: 'hello', meIds: ['id_T1'], actor: 'sumit', nowMs: NOW });
  const rows = feed.claimFeedRows(db, 'b1', NOW + 1000);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].message, 'hello', 'exactly as written');
  assert.equal(recordHop(db, { businessId: 'b1', feedId: r.id, cspCode: 'T1', event: 'replied', detail: 'CSP replied: yes', nowMs: NOW + 5000 }), true);
  const j = traceFeed(db, { businessId: 'b1', feedId: r.id }).journeys[0];
  assert.deepEqual(steps(j), ['fed:operator', 'reached_focus_agent:csp', 'sent:csp', 'replied:csp']);
  assert.equal(j.state, 'replied');
  assert.equal(recordHop(db, { businessId: 'b1', feedId: r.id, cspCode: 'NOPE', event: 'sent' }), false, 'a CSP the feed never reached has no journey to add to');
});

test('the journey of one CSP across every feed that reached it', () => {
  const db = seed();
  feed.createFeed(db, { businessId: 'b1', message: 'first', meIds: ['id_T1'], nowMs: NOW });
  feed.createFeed(db, { businessId: 'b1', message: 'second', rms: ['Amuda'], nowMs: NOW + 1000 });
  const t = traceFeed(db, { businessId: 'b1', cspCode: 'T1' });
  assert.deepEqual(t.journeys.map((j) => j.message), ['first', 'second']);
  assert.equal(traceFeed(db, { businessId: 'b1', cspCode: 'T4' }).total, 0, 'T4 was never fed anything');
});

test('a feed to a part of the bank passes down through the agents of that bank chain', () => {
  const db = seed();
  const circle = nodeId(db, 'circle', 'Chandigarh');
  assert.deepEqual(levelsOf(db, pathDown(db, 'b1', circle, 'T1')), ['circle', 'rbo', 'branch'], 'LHO agent, RBO agent, branch agent');
  const co = db.prepare("SELECT id FROM org_node WHERE business_id = 'b1' AND level = 'co'").get().id;
  assert.deepEqual(levelsOf(db, pathDown(db, 'b1', co, 'T1')), ['co', 'circle', 'rbo', 'branch']);
  const ao = nodeId(db, 'ao', 'Chandigarh|AO SHIMLA');
  assert.equal(pathDown(db, 'b1', ao, 'T1').length, 1, 'the AO agent hands it straight to the CSP');
  assert.deepEqual(levelsOf(db, pathDown(db, 'b1', nodeId(db, 'circle', 'New Delhi'), 'T4')), ['circle', 'rbo', 'branch']);
});

test('BREAK IT: the hop table refuses nonsense', () => {
  const db = seed();
  const r = feed.createFeed(db, { businessId: 'b1', message: 'x', meIds: ['id_T1'], nowMs: NOW });
  const ins = (event, step = 1, node = null) => db.prepare("INSERT INTO feed_hop (business_id, feed_id, csp_code, step, event, level, node_id, at) VALUES ('b1', ?, 'T1', ?, ?, 'csp', ?, 1)").run(r.id, step, event, node);
  assert.doesNotThrow(() => ins('sent', 9));
  assert.throws(() => ins('teleported'), /CHECK|constraint/i);
  assert.throws(() => ins('sent', -1), /CHECK|constraint/i);
  assert.throws(() => ins('sent', 1, 'no-such-part'), /FOREIGN KEY|constraint/i);
  assert.throws(() => db.prepare("INSERT INTO feed_hop (business_id, feed_id, csp_code, step, event, level, at) VALUES ('b1', 'no-such-feed', 'T1', 1, 'sent', 'csp', 1)").run(), /FOREIGN KEY|constraint/i);
});

test('the Feed agent tree is built from the hierarchy tables: circle, RBO (only when verified), branch, AO and DC', () => {
  const db = seed();
  const tree = feed.hierarchy(db, 'b1');
  const csps = tree.rms.flatMap((r) => r.csps);
  const t1 = csps.find((c) => c.code === 'T1');
  assert.deepEqual([t1.lho, t1.branch, t1.branch_code, t1.ao, t1.dc], ['Chandigarh', 'SHIMLA MAIN', '9001', 'AO SHIMLA', 'Anil Sharma']);
  assert.equal(t1.rbo, null, 'the sheet only has an RBO number, so the page still says "RBO not verified"');
  const t4 = csps.find((c) => c.code === 'T4');
  assert.equal(t4.lho, 'New Delhi', 'Delhi and New Delhi are one circle');
});

test('the hierarchy API: operators and business admins see their own business tree; everyone else is refused', () => {
  const { route } = require('../index');
  const db = seed();
  const op = { role: 'operator', userId: 'o' };
  assert.equal(route({ db, actor: null }, 'GET', '/tree', {}).status, 401);
  assert.equal(route({ db, actor: { role: 'standard_user', userId: 'u' } }, 'GET', '/tree', { businessId: 'b1' }).status, 403);
  assert.equal(route({ db, actor: op }, 'GET', '/tree', {}).status, 400);
  const t = route({ db, actor: op }, 'GET', '/tree', { businessId: 'b1' });
  assert.equal(t.status, 200);
  assert.equal(t.body.totals.csps, 3);
  assert.ok(t.body.nodes.every((n) => n.agent), 'every part shows its agent');
  assert.ok(t.body.issues.some((i) => i.kind === 'rbo_unknown' && /RBO name not known/.test(i.words)));
  const circle = t.body.nodes.find((n) => n.level === 'circle' && n.name === 'Chandigarh');
  const d = route({ db, actor: op }, 'GET', '/node', { businessId: 'b1', id: circle.id });
  assert.deepEqual(d.body.csps.map((c) => c.code).sort(), ['T1', 'T2']);
  assert.deepEqual(d.body.above.map((a) => a.level), ['co']);
  assert.ok(d.body.below.length >= 1);
  const admin = { role: 'business_admin', userId: 'a', businessId: 'b1' };
  assert.equal(route({ db, actor: admin }, 'GET', '/node', { businessId: 'other', id: circle.id }).status, 200, 'a business admin is pinned to their own business whatever they ask for');
  assert.equal(route({ db, actor: { role: 'business_admin', userId: 'a', businessId: 'nobody' } }, 'GET', '/node', { id: circle.id }).status, 404);
});
