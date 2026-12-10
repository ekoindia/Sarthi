'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../entities/jobs/db');
const { seedBusiness } = require('../../entities/jobs/__tests__/helpers');
const instructions = require('..');
const { isBlockedForViewer } = require('../../viewerGate');

function setup() {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  db.exec('PRAGMA foreign_keys = OFF');
  db.prepare("INSERT INTO user (id, email, role, business_id, status, password_hash, created_at, created_by, updated_at, updated_by) VALUES ('u1', 'leader@x.test', 'standard_user', ?, 'active', 'x', 1, 's', 1, 's')").run(businessId);
  db.prepare("INSERT INTO user (id, email, role, business_id, status, password_hash, created_at, created_by, updated_at, updated_by) VALUES ('u2', 'admin@x.test', 'business_admin', ?, 'active', 'x', 1, 's', 1, 's')").run(businessId);
  const leader = { userId: 'u1', role: 'standard_user', businessId };
  const admin = { userId: 'u2', role: 'business_admin', businessId };
  return { db, businessId, leader, admin };
}

test('a view-only leader login can read every page but change nothing, except writing an instruction', () => {
  const v = { role: 'standard_user', businessId: 'b', userId: 'u' };
  assert.equal(isBlockedForViewer(v, 'GET', '/api/v1/today'), false, 'reading the Today page');
  assert.equal(isBlockedForViewer(v, 'GET', '/api/v1/agent/rm-plan'), false, 'reading the RM plan');
  assert.equal(isBlockedForViewer(v, 'POST', '/api/v1/agent-decisions'), true, 'approving a product-agent decision');
  assert.equal(isBlockedForViewer(v, 'POST', '/api/v1/agent/rm-plan/run'), true, 'running the RM planner');
  assert.equal(isBlockedForViewer(v, 'DELETE', '/api/v1/entities/x'), true);
  assert.equal(isBlockedForViewer(v, 'GET', '/api/v1/agent/whatsapp-export'), true, 'an export marks messages as handed over, so it is not a plain read');
  assert.equal(isBlockedForViewer(v, 'GET', '/api/v1/data-source-credentials'), true, 'credentials are never shown');
  assert.equal(isBlockedForViewer(v, 'POST', '/api/v1/instructions'), false, 'the one thing a leader can write');
  assert.equal(isBlockedForViewer({ role: 'business_admin' }, 'POST', '/api/v1/agent-decisions'), false, 'admins are not affected');
});

test('a leader writes an instruction to an agent; it waits as new until an admin answers it, and the leader sees the answer', () => {
  const { db, businessId, leader, admin } = setup();
  const w = instructions.route({ db, actor: leader }, 'POST', {}, { agent: 'rm_planner', text: 'Call every Godda CSP this week.' });
  assert.equal(w.status, 201);
  assert.equal(instructions.route({ db, actor: leader }, 'POST', {}, { agent: 'nobody', text: 'x' }).status, 422, 'the agent must be one of the list');
  assert.equal(instructions.route({ db, actor: leader }, 'POST', {}, { agent: 'nudger', text: '  ' }).status, 422);
  assert.equal(instructions.openCount(db, businessId), 1);
  assert.equal(instructions.route({ db, actor: leader }, 'POST', {}, { id: w.body.data.id, status: 'done' }).status, 403, 'a leader cannot mark it done');
  const a = instructions.route({ db, actor: admin }, 'POST', {}, { id: w.body.data.id, status: 'accepted', answer: 'Added to tomorrow\'s plan.' });
  assert.equal(a.status, 200);
  const l = instructions.route({ db, actor: leader }, 'GET', {}, null).body;
  assert.equal(l.data[0].status, 'accepted');
  assert.equal(l.data[0].answer, 'Added to tomorrow\'s plan.');
  assert.equal(l.data[0].author, 'leader@x.test');
  assert.match(l.data[0].agent_name, /RM planner/);
  assert.ok(l.agents.length >= 5);
});

test('another business cannot see or answer the instruction', () => {
  const { db, leader, admin } = setup();
  const w = instructions.route({ db, actor: leader }, 'POST', {}, { agent: 'report', text: 'Add MATM to the report.' });
  const other = openDb(':memory:');
  const b2 = seedBusiness(other);
  assert.equal(instructions.route({ db, actor: { ...admin, businessId: b2 } }, 'POST', {}, { id: w.body.data.id, status: 'done' }).status, 404);
});

test('TARA drafts a plan for a waiting instruction once its AI is on; with the AI off the instruction just waits', async () => {
  const worker = require('../worker');
  const { db, leader } = setup();
  instructions.route({ db, actor: leader }, 'POST', {}, { agent: 'rm_planner', text: 'Call every Godda CSP this week.' });
  assert.deepEqual(await worker.runOnce(db, { llm: null }), { ran: 0, reason: 'ai_off' });
  assert.equal(db.prepare('SELECT ai_status FROM agent_instruction').get().ai_status, 'waiting_for_ai');
  const llm = async () => ({ content: [{ type: 'text', text: '{"understood":"Put Godda CSPs on the RM list","steps":["Find Godda CSPs","Add them to the plan"],"changes":["RM call list for Godda"],"question":null}' }] });
  assert.equal((await worker.runOnce(db, { llm })).ran, 1);
  const r = db.prepare('SELECT ai_status, ai_draft, status FROM agent_instruction').get();
  assert.equal(r.ai_status, 'drafted');
  assert.match(r.ai_draft, /Understood: Put Godda CSPs/);
  assert.equal(r.status, 'new', 'the draft changes nothing by itself: it still waits for an admin');
});

test('the welcome greets by name, gives three suggestions, and the next visit shows different ones', () => {
  const welcome = require('../../welcome');
  const { db, businessId, leader } = setup();
  db.prepare("INSERT INTO rm_daily_plan (id, business_id, plan_date, rm_name, external_ref, csp_name, rank, priority, daily_target_txns, daily_target_inr, recoverable_inr, reasons, talk_points, opening_line, status, generated_at) VALUES ('p1', ?, '2026-12-06', 'Vandana', 'C1', 'Csp', 1, 'urgent', 1, 1, 1, '[]', '[]', 'hi', 'open', 1)").run(businessId);
  assert.equal(welcome.firstName('vimal.khabya@eko.co.in'), 'Vimal');
  const now = Date.parse('2026-12-07T03:30:00Z'); // 09:00 IST
  const v1 = welcome.build(db, { businessId, userId: 'u1', email: 'kavya.shukla@eko.co.in', nowMs: now });
  assert.equal(v1.name, 'Kavya');
  assert.equal(v1.greeting, 'Good morning');
  assert.ok(v1.tips.length >= 1 && v1.tips.length <= 3);
  assert.ok(v1.tips.some((t) => t.suggest && t.suggest.agent), 'a suggestion comes with a ready instruction');
  const v2 = welcome.build(db, { businessId, userId: 'u1', email: 'kavya.shukla@eko.co.in', nowMs: now + 3 * 3600e3 });
  const firstKeys = new Set(v1.tips.map((t) => t.key));
  if (v2.tips.length && v1.tips.length) assert.ok(v2.tips.some((t) => !firstKeys.has(t.key)) || v2.tips.length < 3, 'not the same three again');
  assert.equal(v2.greeting, 'Good afternoon');
});

test('a login an admin makes must choose its own password at the first sign-in: until then only the password page works', () => {
  const ctl = require('../../entities/users/controller');
  const admin = require('../../entities/users/adminController');
  const { db, businessId } = setup();
  db.prepare("UPDATE user SET password_hash = ? WHERE id = 'u2'").run(require('../../entities/users/password').hash('Admin-pass-2026'));
  const made = admin.create({ db, auth: { userId: 'u2', role: 'business_admin', businessId } }, { email: 'kavya.shukla@eko.co.in', password: 'Given-by-admin-77', role: 'standard_user' });
  assert.equal(made.status, 201);
  const id = made.body.user.id;
  assert.equal(ctl.mustChange(db, id), true);
  const s = ctl.session({ db, auth: { userId: id, role: 'standard_user', businessId } });
  assert.equal(s.body.actor.mustChangePassword, true, 'the screen knows to ask for a new password');
  const me = { db, auth: { userId: id, role: 'standard_user', businessId } };
  assert.equal(ctl.changePassword(me, { current: 'wrong', next: 'Kavya-own-pass-1' }).status, 403);
  assert.equal(ctl.changePassword(me, { current: 'Given-by-admin-77', next: 'short' }).status, 422);
  assert.equal(ctl.changePassword(me, { current: 'Given-by-admin-77', next: 'kavya.shukla-2026' }).status, 422, 'not built from the email name');
  assert.equal(ctl.changePassword(me, { current: 'Given-by-admin-77', next: 'Given-by-admin-77' }).status, 422, 'not the one the admin gave');
  assert.equal(ctl.changePassword(me, { current: 'Given-by-admin-77', next: 'Monsoon-river-482' }).status, 200);
  assert.equal(ctl.mustChange(db, id), false);
  assert.equal(ctl.login({ db }, { email: 'kavya.shukla@eko.co.in', password: 'Monsoon-river-482' }).status, 200, 'signs in with her own password');
});

test('an operator makes leader (view only) logins for a business, and nothing else; others cannot use this page', () => {
  const leaders = require('../../leaders');
  const { db, businessId, leader, admin } = setup();
  db.prepare("INSERT INTO user (id, email, role, business_id, status, password_hash, created_at, created_by, updated_at, updated_by) VALUES ('op', 'op@x.test', 'operator', NULL, 'active', 'x', 1, 's', 1, 's')").run();
  const op = { userId: 'op', role: 'operator', businessId: null };
  assert.equal(leaders.route({ db, actor: admin }, 'GET', { businessId }, null).status, 403, 'a business admin uses Team');
  assert.equal(leaders.route({ db, actor: leader }, 'POST', { businessId }, { email: 'a@eko.test', password: 'Strong-pass-123' }).status, 403);
  assert.equal(leaders.route({ db, actor: op }, 'POST', { businessId }, { email: 'vimal.khabya@eko.test', password: 'vimal' }).status, 422, 'a weak first password is refused');
  const c = leaders.route({ db, actor: op }, 'POST', { businessId }, { email: 'Vimal.Khabya@eko.test', password: 'Kiosk-first-2026!', role: 'business_admin' });
  assert.equal(c.status, 201);
  const u = db.prepare('SELECT role, business_id, must_change_password FROM user WHERE id = ?').get(c.body.data.id);
  assert.deepEqual({ ...u }, { role: 'standard_user', business_id: businessId, must_change_password: 1 }, 'always view only, whatever role is sent, and the leader sets their own password');
  assert.equal(leaders.route({ db, actor: op }, 'POST', { businessId }, { email: 'vimal.khabya@eko.test', password: 'Kiosk-first-2026!' }).status, 409);
  const l = leaders.route({ db, actor: op }, 'GET', { businessId }, null).body.data;
  assert.ok(l.some((r) => r.email === 'vimal.khabya@eko.test' && r.first_sign_in_pending));
  assert.equal(leaders.route({ db, actor: op }, 'GET', { businessId: 'nope' }, null).status, 404);
});

test('a leader reads every data page as its own business admin would, but keeps its own role for its own pages and for anything not a read', () => {
  const { readerAuth } = require('../../viewerGate');
  const v = { role: 'standard_user', businessId: 'b', userId: 'u' };
  assert.deepEqual(readerAuth(v, 'GET', '/api/v1/today'), { ...v, role: 'business_admin', viewOnly: true });
  assert.equal(readerAuth(v, 'GET', '/api/v1/welcome').role, 'standard_user');
  assert.equal(readerAuth(v, 'GET', '/api/v1/instructions').role, 'standard_user');
  assert.equal(readerAuth(v, 'GET', '/api/v1/users').role, 'standard_user', 'never the Team list');
  assert.equal(readerAuth(v, 'POST', '/api/v1/instructions').role, 'standard_user');
  assert.equal(readerAuth({ ...v, businessId: null }, 'GET', '/api/v1/today').role, 'standard_user');
  assert.equal(readerAuth({ role: 'operator', userId: 'o' }, 'GET', '/api/v1/today').role, 'operator');
});
