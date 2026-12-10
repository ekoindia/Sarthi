'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity, seedGoal } = require('../../../entities/jobs/__tests__/helpers');
const chat = require('../chat');
const reply = require('../reply');

const NOW = Date.parse('2026-10-12T05:00:00Z');

function fixture() {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { external_ref: 'A', full_name: 'Aneeta Kumari' });
  const goal = (ref, name, target, progress) => {
    const id = seedGoal(db, businessId, meId, seedProductActivity(db, businessId, { external_ref: ref, name }), { external_ref: `g-${ref}` });
    db.prepare('UPDATE goal SET target_value = ?, progress_value = ?, current_period_end = ? WHERE id = ?').run(target, progress, '2026-10-31', id);
    return id;
  };
  const apy = goal('apy', 'APY', 12, 0);
  const jdy = goal('pmjdy', 'PMJDY', 8, 4);
  return { db, businessId, meId, apy, jdy };
}

const say = (f, agentKey, message) => {
  assert.ok(chat.post(f.db, { businessId: f.businessId, meId: f.meId, agentKey, message, nowMs: NOW }).id);
  return reply.respond(f.db, { businessId: f.businessId, meId: f.meId, agentKey, message, actor: 'u1', nowMs: NOW });
};
const lastAgentText = (f, agentKey) => chat.thread(f.db, f.businessId, f.meId, agentKey).filter((m) => m.role === 'agent').pop().body;

test('the intent is read from plain Hinglish', () => {
  assert.equal(reply.intentOf('ye itna kam kyu hai isko push kro yaar'), 'push');
  assert.equal(reply.intentOf('isko kam karo'), 'ease');
  assert.equal(reply.intentOf('ye itna kam kyu hai'), 'why');
  assert.equal(reply.intentOf('thik hai'), 'status');
});

test('a product agent answers with the real numbers, and "push" raises that goal\'s priority for 14 days', () => {
  const f = fixture();
  const r = say(f, 'planner:apy', 'ye itna kam kyu hai isko push kro yaar');
  assert.deepEqual([r.intent, r.acted], ['push', true]);
  const t = lastAgentText(f, 'planner:apy');
  assert.match(t, /APY for Aneeta Kumari: 0 done out of 12 this month \(0%\)/);
  assert.match(t, /12 more are needed in the 19 days left, about 0\.6 a day/);
  assert.match(t, /Done: I raised the priority of APY for this CSP for the next 14 days/);
  const fb = f.db.prepare("SELECT * FROM agent_feedback WHERE goal_id = ? AND status = 'active'").all(f.apy);
  assert.equal(fb.length, 1);
  assert.deepEqual([fb[0].scope, fb[0].directive_type, fb[0].effective_from, fb[0].effective_until, fb[0].created_by], ['goal', 'priority_change', '2026-10-12', '2026-10-26', 'operator:u1']);
  assert.match(fb[0].instruction, /^Push APY for Aneeta Kumari/);
  // nothing is steered for the other product
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM agent_feedback WHERE goal_id = ?').get(f.jdy).n, 0);
});

test('a second instruction replaces the first instead of stacking; "kam karo" lowers the priority', () => {
  const f = fixture();
  say(f, 'planner:apy', 'push karo');
  say(f, 'planner:apy', 'ab isko kam karo');
  const active = f.db.prepare("SELECT instruction FROM agent_feedback WHERE goal_id = ? AND status = 'active'").all(f.apy);
  assert.equal(active.length, 1);
  assert.match(active[0].instruction, /^Reduce APY/);
  assert.match(lastAgentText(f, 'planner:apy'), /lowered the priority of APY/);
});

test('a "why" question changes nothing and explains; other agents answer from facts and say they changed nothing', () => {
  const f = fixture();
  const r = say(f, 'planner:apy', 'ye itna kam kyu hai');
  assert.equal(r.acted, false);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM agent_feedback').get().n, 0);
  assert.match(lastAgentText(f, 'planner:apy'), /Nothing has been done on it yet this month/);
  say(f, 'focus', 'kya push ho raha hai');
  assert.match(lastAgentText(f, 'focus'), /I did not change anything/);
  say(f, 'sender', 'kab bheja');
  assert.match(lastAgentText(f, 'sender'), /I have not sent this CSP any message yet/);
  say(f, 'insights', 'kya dikha');
  assert.match(lastAgentText(f, 'insights'), /have not reviewed this CSP yet/);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM agent_feedback').get().n, 0);
});

test('the reply sits in the same thread as the note, after it, marked as the agent', () => {
  const f = fixture();
  say(f, 'planner:pmjdy', 'status batao');
  const t = chat.thread(f.db, f.businessId, f.meId, 'planner:pmjdy');
  assert.deepEqual(t.map((m) => m.role), ['operator', 'agent']);
  assert.equal(chat.thread(f.db, f.businessId, f.meId, 'planner:apy').length, 0);
  assert.equal(reply.respond(f.db, { businessId: f.businessId, meId: 'missing', agentKey: 'focus', message: 'x', nowMs: NOW }), null);
});

test('an LHO agent answers with what it has been told in the Hierarchy: its instructions, what passed down, and that the focus has no end date', () => {
  const f = fixture();
  const { orgMap } = require('../../../sourceSync/orgMap');
  const ins = require('../../../org/instructions');
  f.db.prepare("INSERT INTO sheet_csp (business_id, code, circle, rbo, branch_code, branch_name, rm_name, synced_at) VALUES (?, 'A', 'Chandigarh', '3', '9001', 'SHIMLA MAIN', 'Amuda', 1)").run(f.businessId);
  f.db.prepare("INSERT INTO csp_branch (external_ref, csp_name, branch_code, branch_name, district, state, rbo, lho, lho_source) VALUES ('A', 'Aneeta', '9001', 'SHIMLA MAIN', 'D', 'S', '3', 'Chandigarh', 'Calling Sheet')").run();
  orgMap(f.db, f.businessId, { nowMs: NOW });
  const circle = f.db.prepare("SELECT id, name FROM org_node WHERE business_id = ? AND level = 'circle'").get(f.businessId);
  ins.give(f.db, { businessId: f.businessId, nodeId: circle.id, kind: 'focus', product: 'PMJJBY', text: 'Push PMJJBY in Hinglish', nowMs: NOW });
  ins.give(f.db, { businessId: f.businessId, nodeId: circle.id, kind: 'hold', text: 'Rain, no messages', until: '2026-10-30', nowMs: NOW });
  const key = 'lho:Chandigarh';
  say(f, key, 'do you have information for tomorrow');
  const text = lastAgentText(f, key);
  assert.match(text, /What I have been told \(2\)/);
  assert.match(text, /FOCUS PMJJBY[^\n]*no end date[^\n]*Push PMJJBY in Hinglish/);
  assert.match(text, /HOLD until 2026-10-30: Rain, no messages/);
  assert.doesNotMatch(text, /do not steer the plans yet/);
});

test('"push pmjdy in the LHO" written to a shared agent becomes a real focus instruction passed down, not only a note; a plain question stays a note', () => {
  const f = fixture();
  const { orgMap } = require('../../../sourceSync/orgMap');
  const ins = require('../../../org/instructions');
  f.db.prepare("INSERT INTO sheet_csp (business_id, code, circle, rbo, branch_code, branch_name, rm_name, synced_at) VALUES (?, 'A', 'Chandigarh', '3', '9001', 'SHIMLA MAIN', 'Amuda', 1)").run(f.businessId);
  f.db.prepare("INSERT INTO csp_branch (external_ref, csp_name, branch_code, branch_name, district, state, rbo, lho, lho_source) VALUES ('A', 'Aneeta', '9001', 'SHIMLA MAIN', 'D', 'S', '3', 'Chandigarh', 'Calling Sheet')").run();
  orgMap(f.db, f.businessId, { nowMs: NOW });
  const circle = f.db.prepare("SELECT id FROM org_node WHERE business_id = ? AND level = 'circle'").get(f.businessId);
  const key = 'lho:Chandigarh';
  say(f, key, 'how is it going');
  assert.equal(ins.listAt(f.db, { businessId: f.businessId, nodeId: circle.id, nowMs: NOW }).length, 0, 'a question is only a note');
  say(f, key, 'push for pmjdy in chandigarh lho');
  const text = lastAgentText(f, key);
  assert.match(text, /Done: I told .* to push PMJDY/);
  const given = ins.listAt(f.db, { businessId: f.businessId, nodeId: circle.id, nowMs: NOW });
  assert.equal(given.length, 1);
  assert.equal(given[0].kind, 'focus');
  assert.match(String(given[0].product), /pmjdy/i);
  assert.doesNotMatch(text, /Your note is saved/);
});

test('a shared agent lets the model decide: a hold with a date, a question that passes nothing, an unusable decision falls back to the word rules', async () => {
  const f = fixture();
  const { orgMap } = require('../../../sourceSync/orgMap');
  const ins = require('../../../org/instructions');
  f.db.prepare("INSERT INTO sheet_csp (business_id, code, circle, rbo, branch_code, branch_name, rm_name, synced_at) VALUES (?, 'A', 'Chandigarh', '3', '9001', 'SHIMLA MAIN', 'Amuda', 1)").run(f.businessId);
  f.db.prepare("INSERT INTO csp_branch (external_ref, csp_name, branch_code, branch_name, district, state, rbo, lho, lho_source) VALUES ('A', 'Aneeta', '9001', 'SHIMLA MAIN', 'D', 'S', '3', 'Chandigarh', 'Calling Sheet')").run();
  orgMap(f.db, f.businessId, { nowMs: NOW });
  const circle = f.db.prepare("SELECT id FROM org_node WHERE business_id = ? AND level = 'circle'").get(f.businessId);
  const key = 'lho:Chandigarh';
  const llmSaying = (obj) => async () => ({ content: [{ type: 'text', text: JSON.stringify(obj) }] });
  const ask = async (message, runLlm) => { assert.ok(chat.post(f.db, { businessId: f.businessId, meId: f.meId, agentKey: key, message, nowMs: NOW }).id); await reply.respondAi(f.db, { businessId: f.businessId, meId: f.meId, agentKey: key, message, actor: 'u1', nowMs: NOW }, { runLlm }); return lastAgentText(f, key); };
  const listed = () => ins.listAt(f.db, { businessId: f.businessId, nodeId: circle.id, nowMs: NOW });

  let t = await ask('barish hai, 3 din reminders mat bhejo', llmSaying({ action: 'hold', until: '2026-11-05', text: 'Heavy rain: no ordinary reminders until 5 November.', reply: 'Rain is forecast, so I am holding reminders.' }));
  assert.match(t, /Rain is forecast/);
  assert.match(t, /HOLD until 2026-11-05/);
  assert.equal(listed().length, 1);
  assert.equal(listed()[0].kind, 'hold');

  t = await ask('kya chal raha hai', llmSaying({ action: 'none', reply: 'That is a question.', text: '' }));
  assert.match(t, /Nothing was passed down/);
  assert.equal(listed().length, 1);

  t = await ask('hold till 1999-01-01', llmSaying({ action: 'hold', until: '1999-01-01', text: 'x is a long enough text', reply: 'r' }));
  assert.match(t, /did not give a usable decision/);

  t = await ask('push pmjdy', async () => { throw new Error('the Claude CLI took too long'); });
  assert.match(t, /could not be reached/);
  assert.match(t, /Done: I told .* to push PMJDY/); // the word rules still act
});

test('decide.clean keeps only a product that exists and a future date within 60 days', () => {
  const d = require('../decide');
  assert.equal(d.clean('{"action":"focus","product":"nonsense","text":"push it please"}', '2026-11-02'), null);
  assert.equal(d.clean('{"action":"hold","until":"2027-06-01","text":"hold for long time"}', '2026-11-02'), null);
  assert.equal(d.clean('{"action":"focus","product":"PMJDY","text":"Push PMJDY accounts"}', '2026-11-02').product, 'pmjdy');
});

test('writing the same push twice leaves one instruction, not two', async () => {
  const f = fixture();
  const { orgMap } = require('../../../sourceSync/orgMap');
  const ins = require('../../../org/instructions');
  f.db.prepare("INSERT INTO sheet_csp (business_id, code, circle, rbo, branch_code, branch_name, rm_name, synced_at) VALUES (?, 'A', 'Chandigarh', '3', '9001', 'SHIMLA MAIN', 'Amuda', 1)").run(f.businessId);
  f.db.prepare("INSERT INTO csp_branch (external_ref, csp_name, branch_code, branch_name, district, state, rbo, lho, lho_source) VALUES ('A', 'Aneeta', '9001', 'SHIMLA MAIN', 'D', 'S', '3', 'Chandigarh', 'Calling Sheet')").run();
  orgMap(f.db, f.businessId, { nowMs: NOW });
  const circle = f.db.prepare("SELECT id FROM org_node WHERE business_id = ? AND level = 'circle'").get(f.businessId);
  say(f, 'lho:Chandigarh', 'push pmjdy');
  say(f, 'lho:Chandigarh', 'push pmjdy');
  assert.equal(ins.listAt(f.db, { businessId: f.businessId, nodeId: circle.id, nowMs: NOW }).length, 1);
});

test('every shared-agent message is logged for Telemetry: who decided, what, how long, and the instruction it made; Telemetry reads it back with how it was applied', async () => {
  const f = fixture();
  const { orgMap } = require('../../../sourceSync/orgMap');
  f.db.prepare("INSERT INTO sheet_csp (business_id, code, circle, rbo, branch_code, branch_name, rm_name, synced_at) VALUES (?, 'A', 'Chandigarh', '3', '9001', 'SHIMLA MAIN', 'Amuda', 1)").run(f.businessId);
  f.db.prepare("INSERT INTO csp_branch (external_ref, csp_name, branch_code, branch_name, district, state, rbo, lho, lho_source) VALUES ('A', 'Aneeta', '9001', 'SHIMLA MAIN', 'D', 'S', '3', 'Chandigarh', 'Calling Sheet')").run();
  orgMap(f.db, f.businessId, { nowMs: NOW });
  const key = 'lho:Chandigarh';
  const runLlm = async () => ({ content: [{ type: 'text', text: JSON.stringify({ action: 'focus', product: 'pmjdy', text: 'Push PMJDY accounts this month', reply: 'You asked for PMJDY.' }) }] });
  assert.ok(chat.post(f.db, { businessId: f.businessId, meId: f.meId, agentKey: key, message: 'push pmjdy', nowMs: NOW }).id);
  await reply.respondAi(f.db, { businessId: f.businessId, meId: f.meId, agentKey: key, message: 'push pmjdy', actor: 'u1', nowMs: NOW }, { runLlm });
  assert.ok(chat.post(f.db, { businessId: f.businessId, meId: f.meId, agentKey: key, message: 'push apy', nowMs: NOW }).id);
  await reply.respondAi(f.db, { businessId: f.businessId, meId: f.meId, agentKey: key, message: 'push apy', actor: 'u1', nowMs: NOW }, { runLlm: async () => { throw new Error('the Claude CLI took too long'); } });
  const tel = require('../../../org/telemetry').compute(f.db, f.businessId, NOW);
  assert.equal(tel.told.length, 2);
  const [apy, pm] = tel.told; // newest first
  assert.equal(apy.decided_by, 'ai_failed');
  assert.match(apy.error, /took too long/);
  assert.equal(pm.decided_by, 'ai');
  assert.equal(pm.action, 'focus');
  assert.equal(pm.product, 'pmjdy');
  assert.equal(pm.passed_down, 'Push PMJDY accounts this month');
  assert.equal(pm.instruction_status, 'active');
  assert.equal(pm.agent, 'Chandigarh');
});
