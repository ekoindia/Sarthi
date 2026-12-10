'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity, seedGoal } = require('../../../entities/jobs/__tests__/helpers');
const chat = require('../chat');

function fixture() {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { external_ref: 'A', full_name: 'Asha' });
  for (const [ref, name, progress, target] of [['pmjdy', 'PMJDY', 8, 10], ['pmjjby', 'PMJJBY', 3, 14]]) {
    const pa = seedProductActivity(db, businessId, { external_ref: ref, name });
    const id = seedGoal(db, businessId, meId, pa, { external_ref: `g-${ref}` });
    db.prepare('UPDATE goal SET progress_value = ?, target_value = ? WHERE id = ?').run(progress, target, id);
  }
  return { db, businessId, meId };
}

test('a CSP has one planner agent per product, and exactly one focus, sender and insights agent', () => {
  const { db, businessId, meId } = fixture();
  const v = chat.agentsFor(db, businessId, meId);
  assert.deepEqual(v.agents.map((a) => a.key), ['planner:pmjdy', 'planner:pmjjby', 'focus', 'sender', 'insights']);
  assert.deepEqual(v.agents.slice(0, 2).map((a) => [a.label, a.headline]), [['PMJDY Agent', '8 / 10'], ['PMJJBY Agent', '3 / 14']]);
  assert.equal(v.agents.find((a) => a.key === 'sender').headline, 'No message yet');
});

test('a note written to one product agent stays in that product thread only', () => {
  const { db, businessId, meId } = fixture();
  assert.ok(chat.post(db, { businessId, meId, agentKey: 'planner:pmjdy', message: 'Push PMJDY this week', nowMs: 1 }).id);
  chat.post(db, { businessId, meId, agentKey: 'sender', message: 'Hindi only', nowMs: 2 });
  assert.deepEqual(chat.thread(db, businessId, meId, 'planner:pmjdy').map((m) => m.body), ['Push PMJDY this week']);
  assert.deepEqual(chat.thread(db, businessId, meId, 'planner:pmjjby'), []);
  const v = chat.agentsFor(db, businessId, meId);
  assert.equal(v.agents.find((a) => a.key === 'planner:pmjdy').messages, 1);
  assert.equal(v.agents.find((a) => a.key === 'planner:pmjjby').messages, 0);
});

test('bad input is refused: empty text, a product the CSP has no goal for, unknown CSP, another business', () => {
  const { db, businessId, meId } = fixture();
  assert.ok(chat.post(db, { businessId, meId, agentKey: 'sender', message: '  ' }).error);
  assert.ok(chat.post(db, { businessId, meId, agentKey: 'planner:apy', message: 'x' }).error);
  assert.ok(chat.post(db, { businessId, meId, agentKey: 'planner', message: 'x' }).error);
  assert.ok(chat.post(db, { businessId, meId: 'missing', agentKey: 'sender', message: 'x' }).error);
  assert.equal(chat.agentsFor(db, 'other-business', meId), null);
  assert.equal(chat.thread(db, businessId, meId, 'nope'), null);
});

function withGeo(db, businessId, meId) {
  db.prepare('UPDATE micro_entrepreneur SET rm_name = ? WHERE id = ?').run('Amuda', meId);
  const other = seedMicroEntrepreneur(db, businessId, { external_ref: 'B', full_name: 'Bala' });
  db.prepare('UPDATE micro_entrepreneur SET rm_name = ? WHERE id = ?').run('Amuda', other);
  const ins = db.prepare('INSERT INTO csp_branch (external_ref, csp_name, branch_code, branch_name, rbo, lho, lho_source) VALUES (?, ?, ?, ?, ?, ?, ?)');
  ins.run('A', 'Asha', '3241', 'PANCHRUKHI', 'Ambala', 'Chandigarh', 'Calling Sheet');
  ins.run('B', 'Bala', '3241', 'PANCHRUKHI', null, 'Chandigarh', 'inferred from state');
  return other;
}

test('a CSP shows its LHO, RBO, Branch and RM agents, with how many CSPs each covers', () => {
  const { db, businessId, meId } = fixture();
  withGeo(db, businessId, meId);
  const u = chat.agentsFor(db, businessId, meId).upper;
  assert.deepEqual(u.map((x) => [x.level, x.name, x.covers]), [['LHO', 'Chandigarh', 2], ['RBO', 'Ambala', 1], ['Branch', 'PANCHRUKHI', 2], ['RM', 'Amuda', 2]]);
  const b = chat.agentsFor(db, businessId, db.prepare("SELECT id FROM micro_entrepreneur WHERE external_ref = 'B'").get().id).upper;
  assert.equal(b[1].key, null, 'no verified RBO: no RBO agent to write to');
  assert.match(b[0].note, /inferred/);
});

test('a note to an upper agent is shared by every CSP under it, and a CSP cannot write to someone else\'s', () => {
  const { db, businessId, meId } = fixture();
  const otherId = withGeo(db, businessId, meId);
  assert.ok(chat.post(db, { businessId, meId, agentKey: 'lho:Chandigarh', message: 'Review Ambala branches', nowMs: 1 }).id);
  assert.deepEqual(chat.thread(db, businessId, otherId, 'lho:Chandigarh').map((m) => m.body), ['Review Ambala branches']);
  assert.equal(chat.agentsFor(db, businessId, otherId).upper[0].messages, 1);
  assert.ok(chat.post(db, { businessId, meId, agentKey: 'lho:Patna', message: 'x' }).error);
  assert.ok(chat.post(db, { businessId: businessId, meId: otherId, agentKey: 'rbo:Ambala', message: 'x' }).error, 'B has no verified RBO');
  assert.deepEqual(chat.thread(db, businessId, meId, 'planner:pmjdy'), []);
});

function addNudge(db, businessId, meId, o) {
  db.exec('PRAGMA foreign_keys = OFF');
  db.prepare(
    `INSERT INTO nudge (id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta, scheduled_for, language, status, export_shape, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, 'p', 'g', ?, 'whatsapp', ?, 'why', ?, ?, 'hi', ?, ?, ?, 't', ?, 't')`
  ).run(o.id, businessId, meId, o.what, o.cta, o.date, o.status, o.shape, o.at, o.at);
  db.exec('PRAGMA foreign_keys = ON');
}

test('the messages a CSP got come with the template version and the raw text, newest first', () => {
  const { db, businessId, meId } = fixture();
  addNudge(db, businessId, meId, { id: 'n1', what: 'Namaste Asha ji, PMJDY 2 baaki', cta: 'Aaj hi karein', date: '2026-10-06', status: 'included_in_export', shape: 'target_gap_short', at: 1 });
  addNudge(db, businessId, meId, { id: 'n2', what: 'Slab-2 ke liye 3 PMJJBY', cta: '', date: '2026-10-07', status: 'planned', shape: 'slab_push', at: 2 });
  const m = chat.messagesFor(db, businessId, meId);
  assert.deepEqual([m.total, m.sent], [2, 1]);
  assert.deepEqual(m.items.map((i) => [i.id, i.template, i.version, i.sent]), [['n2', 'tara_slab_push_v1', 'v1', false], ['n1', 'tara_target_gap_v1', 'v1', true]]);
  assert.equal(m.items[1].text, 'Namaste Asha ji, PMJDY 2 baaki\n\nAaj hi karein');
  assert.equal(chat.messagesFor(db, 'other-business', meId), null);
});
