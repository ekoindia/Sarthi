'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../entities/jobs/db');
const { orgMap, cspsUnder, agentsAbove, canonCircle } = require('../orgMap');

const NOW = Date.parse('2026-10-23T05:00:00Z');

function seed() {
  const db = openDb(':memory:');
  const t = Date.now();
  for (const id of ['b1', 'b2']) db.prepare("INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, 'x', ?, 'x')").run(id, id, id, t, t);
  const me = (biz, code, rm, status = 'active') => db.prepare("INSERT INTO micro_entrepreneur (id, business_id, external_ref, full_name, rm_name, status, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, 'x', ?, 'x')").run(`${biz}_${code}`, biz, code, `Name ${code}`, rm, status, t, t);
  const sh = (biz, code, o) => db.prepare(`INSERT INTO sheet_csp (business_id, code, circle, rbo, branch_code, branch_name, branch_email, ao_name, ao_email, rm_name, rm_email, rm_mobile, dc_name, dc_email, state, district, synced_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`).run(biz, code, o.circle, o.rbo ?? null, o.branch ?? null, o.branchName ?? null, o.branchEmail ?? null, o.ao ?? null, o.aoEmail ?? null, o.rm ?? null, o.rmEmail ?? null, o.rmMobile ?? null, o.dc ?? null, o.dcEmail ?? null, o.state ?? null, o.district ?? null);
  me('b1', 'T1', 'Amuda'); sh('b1', 'T1', { circle: 'Chandigarh', rbo: '3', branch: '9001', branchName: 'SHIMLA MAIN', branchEmail: 'shimla@sbi.in', ao: 'AO SHIMLA', aoEmail: 'ao@sbi.in', rm: 'Amuda', rmEmail: 'amuda@eko.in', rmMobile: '9000000001', dc: 'Anil Sharma', dcEmail: 'anil@eko.in', state: 'HP', district: 'Shimla' });
  me('b1', 'T2', 'Amuda'); sh('b1', 'T2', { circle: 'Chandigarh', rbo: '3', branch: '9001', branchName: 'SHIMLA MAIN', ao: 'AO SHIMLA', rm: 'Amuda', dc: 'TBA', state: 'HP', district: 'Shimla' });
  me('b1', 'T3', 'Amuda', 'inactive'); sh('b1', 'T3', { circle: 'Chandigarh', rbo: '4', branch: '9002', branchName: 'KULLU', ao: 'AO SHIMLA', rm: 'Amuda', dc: 'Narottam', state: 'HP', district: 'Kullu' });
  me('b1', 'T4', 'Shiwani'); sh('b1', 'T4', { circle: 'Delhi', rbo: '3', branch: '9003', branchName: 'ROHINI', ao: 'AO ROHTAK', rm: 'Shiwani', dc: 'TBA', state: 'DELHI', district: 'North' });
  me('b1', 'T5', 'Vandana'); // a partner the sheet does not have
  me('b2', 'T1', 'Other'); sh('b2', 'T1', { circle: 'Chandigarh', rbo: '3', branch: '9001', branchName: 'OTHER BRANCH', rm: 'Other', dc: 'Someone' });
  return db;
}
const one = (db, sql, ...a) => { const r = db.prepare(sql).get(...a); return r ? { ...r } : r; };
const all = (db, sql, ...a) => db.prepare(sql).all(...a);

test('the hierarchy is built: every part has a node and an agent, every CSP knows where it sits', () => {
  const db = seed();
  const r = orgMap(db, 'b1', { nowMs: NOW });
  assert.equal(r.csps, 5);
  const levels = Object.fromEntries(all(db, "SELECT level, COUNT(*) n FROM org_node WHERE business_id = 'b1' GROUP BY level").map((x) => [x.level, x.n]));
  assert.deepEqual(levels, { co: 1, circle: 2, rbo: 3, branch: 3, ao: 2, rm: 3, dc: 2, district: 3, state: 2 });
  assert.equal(one(db, "SELECT COUNT(*) n FROM node_agent WHERE business_id = 'b1'").n, one(db, "SELECT COUNT(*) n FROM org_node WHERE business_id = 'b1'").n, 'one agent for every part');
  const t1 = one(db, "SELECT * FROM csp_org WHERE business_id = 'b1' AND csp_code = 'T1'");
  const name = (id) => (id ? one(db, 'SELECT level, name FROM org_node WHERE id = ?', id) : null);
  assert.deepEqual([name(t1.circle_id).name, name(t1.rbo_id).level, name(t1.branch_id).name, name(t1.ao_id).name, name(t1.rm_id).name, name(t1.dc_id).name], ['Chandigarh', 'rbo', 'SHIMLA MAIN (9001)', 'AO SHIMLA', 'Amuda', 'Anil Sharma']);
  assert.equal(t1.rbo_source, 'sheet_number');
});

test('same circle spelled two ways is one circle; the sheet\'s RBO number does not mix circles', () => {
  assert.equal(canonCircle('Delhi'), 'New Delhi');
  const db = seed();
  orgMap(db, 'b1', { nowMs: NOW });
  const rbos = all(db, "SELECT key FROM org_node WHERE business_id = 'b1' AND level = 'rbo' ORDER BY key").map((r) => r.key);
  assert.deepEqual(rbos, ['Chandigarh|#3', 'Chandigarh|#4', 'New Delhi|#3'], 'RBO 3 exists in two circles and stays two nodes');
  assert.deepEqual(all(db, "SELECT key FROM org_node WHERE business_id = 'b1' AND level = 'circle' ORDER BY key").map((r) => r.key), ['Chandigarh', 'New Delhi']);
});

test('"TBA" is not a person, and what did not map is written down', () => {
  const db = seed();
  const r = orgMap(db, 'b1', { nowMs: NOW });
  assert.equal(one(db, "SELECT COUNT(*) n FROM org_node WHERE business_id = 'b1' AND level = 'dc' AND name = 'TBA'").n, 0);
  assert.equal(one(db, "SELECT dc_id FROM csp_org WHERE business_id = 'b1' AND csp_code = 'T2'").dc_id, null);
  assert.equal(r.issues_by_kind.dc_unassigned, 2);
  assert.equal(r.issues_by_kind.csp_not_in_sheet, 1, 'T5 is a partner the sheet does not have');
  assert.ok(r.issues_by_kind.rbo_unknown >= 4, 'no real RBO name in the branch master for these');
});

test('counts, the path table and contacts', () => {
  const db = seed();
  orgMap(db, 'b1', { nowMs: NOW });
  const circle = one(db, "SELECT * FROM org_node WHERE business_id = 'b1' AND level = 'circle' AND key = 'Chandigarh'");
  assert.deepEqual([circle.csp_count, circle.active_count], [3, 2], 'T1, T2, T3 are under Chandigarh; T3 is inactive');
  const branch = one(db, "SELECT * FROM org_node WHERE business_id = 'b1' AND key = '9001'");
  const above = all(db, 'SELECT n.level FROM org_path p JOIN org_node n ON n.id = p.ancestor_id WHERE p.node_id = ? ORDER BY p.depth', branch.id).map((r) => r.level);
  assert.deepEqual(above, ['branch', 'rbo', 'circle', 'co']);
  const rm = one(db, "SELECT id FROM org_node WHERE business_id = 'b1' AND level = 'rm' AND key = 'Amuda'");
  assert.deepEqual(one(db, 'SELECT email, mobile FROM org_contact WHERE node_id = ? AND role = ?', rm.id, 'rm'), { email: 'amuda@eko.in', mobile: '9000000001' });
});

test('the agents above a CSP, and every CSP under a part of the bank', () => {
  const db = seed();
  orgMap(db, 'b1', { nowMs: NOW });
  const levels = agentsAbove(db, 'b1', 'T1').map((a) => a.level).sort();
  assert.deepEqual(levels, ['ao', 'branch', 'circle', 'co', 'dc', 'district', 'rbo', 'rm', 'state']);
  assert.ok(agentsAbove(db, 'b1', 'T1').every((a) => a.agent), 'each of them has an agent');
  const chandigarh = one(db, "SELECT id FROM org_node WHERE business_id = 'b1' AND level = 'circle' AND key = 'Chandigarh'").id;
  assert.deepEqual(cspsUnder(db, 'b1', chandigarh).sort(), ['T1', 'T2', 'T3']);
  const co = one(db, "SELECT id FROM org_node WHERE business_id = 'b1' AND level = 'co'").id;
  assert.equal(cspsUnder(db, 'b1', co).length, 5);
  assert.deepEqual(cspsUnder(db, 'b2', chandigarh), [], 'another business cannot reach this part');
});

test('information saved once at a part reaches every CSP under it, and nobody else', () => {
  const db = seed();
  orgMap(db, 'b1', { nowMs: NOW });
  const circle = one(db, "SELECT id FROM org_node WHERE business_id = 'b1' AND level = 'circle' AND key = 'Chandigarh'").id;
  db.prepare("INSERT INTO context_item (id, business_id, scope_node_id, source_agent, kind, payload, priority, valid_from, created_at) VALUES ('c1', 'b1', ?, 'feed', 'feed_message', '{\"text\":\"hello\"}', 'operator_verbatim', ?, ?)").run(circle, NOW, NOW);
  const readBy = (code) => {
    const ids = agentsAbove(db, 'b1', code).map((a) => a.id);
    return all(db, `SELECT id FROM context_item WHERE business_id = 'b1' AND scope_node_id IN (${ids.map(() => '?').join(',')})`, ...ids).map((r) => r.id);
  };
  assert.deepEqual(readBy('T1'), ['c1']);
  assert.deepEqual(readBy('T3'), ['c1']);
  assert.deepEqual(readBy('T4'), [], 'a CSP in another circle never sees it');
});

test('running it again changes nothing; a part nobody belongs to any more is retired, not deleted', () => {
  const db = seed();
  orgMap(db, 'b1', { nowMs: NOW });
  const before = all(db, "SELECT id FROM org_node WHERE business_id = 'b1' ORDER BY id").map((r) => r.id);
  orgMap(db, 'b1', { nowMs: NOW + 1000 });
  assert.deepEqual(all(db, "SELECT id FROM org_node WHERE business_id = 'b1' ORDER BY id").map((r) => r.id), before, 'same parts, same ids');
  assert.equal(one(db, "SELECT COUNT(*) n FROM csp_org WHERE business_id = 'b1'").n, 5);
  db.prepare("DELETE FROM sheet_csp WHERE business_id = 'b1' AND code = 'T4'").run();
  db.prepare("UPDATE micro_entrepreneur SET deleted_at = 1 WHERE business_id = 'b1' AND external_ref = 'T4'").run();
  orgMap(db, 'b1', { nowMs: NOW + 2000 });
  const rohini = one(db, "SELECT status, csp_count FROM org_node WHERE business_id = 'b1' AND key = '9003'");
  assert.deepEqual(rohini, { status: 'retired', csp_count: 0 });
});

test('a retired part holds nothing in context: its agent is paused and what was handed to it is dropped', () => {
  const db = seed();
  orgMap(db, 'b1', { nowMs: NOW });
  const rm = one(db, "SELECT id FROM org_node WHERE business_id = 'b1' AND level = 'rm' LIMIT 1").id;
  const t = Date.now();
  db.prepare("INSERT INTO context_item (id, business_id, scope_node_id, csp_code, source_agent, kind, payload, priority, valid_from, created_by, created_at) VALUES ('r1', 'b1', ?, NULL, 'growth', 'rollup', '{}', 'normal', ?, 'x', ?)").run(rm, t, t);
  db.prepare("INSERT INTO agent_input (id, business_id, context_item_id, node_id, received_from_node_id, depth, csp_count, note, created_at) VALUES ('a1', 'b1', 'r1', ?, NULL, 0, 1, 'x', ?)").run(rm, t);
  // nobody belongs to that RM any more
  const gone = all(db, "SELECT csp_code FROM csp_org WHERE business_id = 'b1' AND rm_id = ?", rm).map((r) => r.csp_code);
  assert.ok(gone.length > 0 && gone.length < 5, 'that RM has some CSPs and the others remain');
  for (const code of gone) {
    db.prepare("UPDATE micro_entrepreneur SET deleted_at = 1 WHERE business_id = 'b1' AND external_ref = ?").run(code);
    db.prepare("DELETE FROM sheet_csp WHERE business_id = 'b1' AND code = ?").run(code);
  }
  orgMap(db, 'b1', { nowMs: NOW + 5000 });
  assert.equal(one(db, 'SELECT status FROM org_node WHERE id = ?', rm).status, 'retired');
  assert.equal(one(db, 'SELECT status FROM node_agent WHERE node_id = ?', rm).status, 'paused');
  assert.ok(one(db, "SELECT valid_until FROM context_item WHERE id = 'r1'").valid_until < NOW + 5000, 'its reading is expired');
  assert.equal(one(db, "SELECT COUNT(*) n FROM agent_input WHERE node_id = ?", rm).n, 0);
});

test('two businesses keep their own parts even with the same names', () => {
  const db = seed();
  orgMap(db, 'b1', { nowMs: NOW }); orgMap(db, 'b2', { nowMs: NOW });
  const a = one(db, "SELECT id FROM org_node WHERE business_id = 'b1' AND level = 'circle' AND key = 'Chandigarh'").id;
  const b = one(db, "SELECT id FROM org_node WHERE business_id = 'b2' AND level = 'circle' AND key = 'Chandigarh'").id;
  assert.notEqual(a, b);
  assert.equal(one(db, "SELECT name FROM org_node WHERE business_id = 'b2' AND key = '9001'").name, 'OTHER BRANCH (9001)');
});

// ---- trying to break the tables ----------------------------------------------------------------------------------------------
const refuses = (db, sql, ...a) => assert.throws(() => db.prepare(sql).run(...a), /constraint|FOREIGN KEY|CHECK|UNIQUE/i, sql.slice(0, 80));

test('BREAK IT: the database refuses nonsense in the hierarchy tables', () => {
  const db = seed();
  orgMap(db, 'b1', { nowMs: NOW });
  const t = NOW;
  refuses(db, "INSERT INTO org_node (id, business_id, level, key, name, synced_at) VALUES ('x1', 'b1', 'galaxy', 'k', 'n', ?)", t);           // unknown level
  refuses(db, "INSERT INTO org_node (id, business_id, level, key, name, synced_at) VALUES ('x2', 'b1', 'circle', 'Chandigarh', 'dup', ?)", t); // same part twice
  refuses(db, "INSERT INTO org_node (id, business_id, level, key, name, synced_at) VALUES ('x3', 'nobody', 'circle', 'k', 'n', ?)", t);      // no such business
  refuses(db, "INSERT INTO org_node (id, business_id, level, key, name, parent_id, synced_at) VALUES ('x4', 'b1', 'circle', 'k4', 'n', 'x4', ?)", t); // its own parent
  refuses(db, "INSERT INTO org_node (id, business_id, level, key, name, status, synced_at) VALUES ('x5', 'b1', 'circle', 'k5', 'n', 'maybe', ?)", t);
  refuses(db, "INSERT INTO org_path (business_id, node_id, ancestor_id, depth) VALUES ('b1', 'ghost', 'ghost2', 0)");                          // parts that do not exist
  refuses(db, "INSERT INTO csp_org (business_id, csp_code, circle_id) VALUES ('b1', 'ZZ', 'ghost')");                                          // a place that does not exist
  refuses(db, "INSERT INTO csp_org (business_id, csp_code, rbo_source) VALUES ('b1', 'ZZ', 'guess')");
  refuses(db, "INSERT INTO node_agent (node_id, business_id, name, status, created_at, updated_at) VALUES ('ghost', 'b1', 'n', 'active', 1, 1)");
});

test('BREAK IT: information must be meant for exactly one thing', () => {
  const db = seed();
  orgMap(db, 'b1', { nowMs: NOW });
  const node = one(db, "SELECT id FROM org_node WHERE business_id = 'b1' AND level = 'circle' LIMIT 1").id;
  const ins = (scope, csp, prio = 'normal') => db.prepare("INSERT INTO context_item (id, business_id, scope_node_id, csp_code, source_agent, kind, priority, valid_from, created_at) VALUES (?, 'b1', ?, ?, 'feed', 'k', ?, 1, 1)").run(`ci${Math.random()}`, scope, csp, prio);
  assert.doesNotThrow(() => ins(node, null));
  assert.doesNotThrow(() => ins(null, 'T1'));
  assert.throws(() => ins(node, 'T1'), /CHECK|constraint/i, 'both a part and a CSP');
  assert.throws(() => ins(null, null), /CHECK|constraint/i, 'neither');
  assert.throws(() => ins('ghost', null), /FOREIGN KEY|constraint/i, 'a part that does not exist');
  assert.throws(() => ins(node, null, 'urgent!!'), /CHECK|constraint/i);

  db.prepare("INSERT INTO agent_feed (id, business_id, message, created_by, created_at) VALUES ('f1', 'b1', 'hi', 'x', 1)").run();
  assert.equal(one(db, 'SELECT verbatim FROM agent_feed WHERE id = ?', 'f1').verbatim, 1, 'a feed is verbatim unless told otherwise');
});

test('BREAK IT: the contact log refuses bad days; outputs refuse unknown audiences and channels', () => {
  const db = seed();
  refuses(db, "INSERT INTO contact_log (business_id, recipient, channel, day, created_at) VALUES ('b1', '+91999', 'whatsapp', '23/10/2026', 1)");
  refuses(db, "INSERT INTO csp_focus_output (id, business_id, csp_code, audience, channel, logic, because, created_at) VALUES ('o1', 'b1', 'T1', 'stranger', 'whatsapp', 'feed', 'x', 1)");
  refuses(db, "INSERT INTO csp_focus_output (id, business_id, csp_code, audience, channel, logic, because, created_at) VALUES ('o2', 'b1', 'T1', 'csp', 'pigeon', 'feed', 'x', 1)");
  refuses(db, "INSERT INTO csp_focus_output (id, business_id, csp_code, audience, channel, logic, created_at) VALUES ('o3', 'b1', 'T1', 'csp', 'whatsapp', 'feed', 1)"); // no "because"
  assert.doesNotThrow(() => db.prepare("INSERT INTO csp_focus_output (id, business_id, csp_code, audience, channel, logic, because, created_at) VALUES ('o4', 'b1', 'T1', 'rm', 'rm_call', 'eyes', '5 days with no transaction', 1)").run());
});

test('a feed is a message (sent as written) or context (information for an agent, nothing sent); anything else is refused', () => {
  const db = seed();
  const ins = (mode) => db.prepare("INSERT INTO agent_feed (id, business_id, message, created_by, created_at, mode) VALUES (?, 'b1', 'hi', 'x', 1, ?)").run(`f${Math.random()}`, mode);
  assert.doesNotThrow(() => ins('message'));
  assert.doesNotThrow(() => ins('context'));
  assert.throws(() => ins('shout'), /CHECK|constraint/i);
  db.prepare("INSERT INTO agent_feed (id, business_id, message, created_by, created_at) VALUES ('old', 'b1', 'old feed', 'x', 1)").run();
  assert.equal(one(db, "SELECT mode FROM agent_feed WHERE id = 'old'").mode, 'message', 'feeds made before this change stay messages');
});
