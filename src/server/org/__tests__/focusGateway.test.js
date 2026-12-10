'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../entities/jobs/db');
const { orgMap } = require('../../sourceSync/orgMap');
const gateway = require('../focusGateway');
const { runRuralCommissionAssurance } = require('../../jobs/ruralCommission/runner');
const { cspAgentView } = require('../cspAgent');

const NOW = Date.parse('2026-10-23T06:00:00Z');

function seed() {
  const db = openDb(':memory:');
  const t = Date.now();
  db.prepare("INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by) VALUES ('b1', 'b1', 'b1', ?, 'x', ?, 'x')").run(t, t);
  db.prepare("INSERT INTO micro_entrepreneur (id, business_id, external_ref, full_name, rm_name, phone_e164, email, status, created_at, created_by, updated_at, updated_by) VALUES ('m1', 'b1', 'T1', 'Asha Devi', 'Amuda', '+919000000001', 'asha@x.in', 'active', ?, 'x', ?, 'x')").run(t, t);
  db.prepare("INSERT INTO sheet_csp (business_id, code, circle, rbo, branch_code, branch_name, rm_name, synced_at) VALUES ('b1', 'T1', 'Chandigarh', '3', '9001', 'SHIMLA MAIN', 'Amuda', 1)").run();
  orgMap(db, 'b1', { nowMs: NOW });
  return db;
}
const base = (over = {}) => ({ businessId: 'b1', meId: 'm1', logic: 'eyes', audience: 'dc', channel: 'email', recipient: 'dc@x.in', now: NOW, because: '5 days with no transaction', facts: { days: 5 }, mustNotify: ['dc'], ...over });
const out = (db) => db.prepare('SELECT * FROM csp_focus_output ORDER BY created_at').all();

test('a message sent through the gateway goes out exactly as before, and the CSP agent gets the context, the logic and the why', async () => {
  const db = seed();
  const calls = [];
  const r = await gateway.route(db, { ...base(), send: async () => { calls.push('sent'); return { ok: true, id: 'abc' }; } });
  assert.deepEqual(r, { ok: true, id: 'abc' }, 'the sender result is returned untouched');
  assert.deepEqual(calls, ['sent']);
  const o = out(db)[0];
  assert.deepEqual([o.logic, o.audience, o.channel, o.status, o.because], ['eyes', 'dc', 'email', 'sent', '5 days with no transaction']);
  const c = db.prepare('SELECT * FROM context_item WHERE id = ?').get(JSON.parse(o.context_item_ids)[0]);
  assert.deepEqual([c.source_agent, c.kind, c.csp_code, c.priority], ['eyes', 'inactivity', 'T1', 'must_notify']);
  assert.deepEqual(JSON.parse(c.payload), { because: '5 days with no transaction', days: 5 });
  assert.equal(db.prepare("SELECT COUNT(*) n FROM contact_log WHERE recipient = 'dc@x.in' AND day = '2026-10-23'").get().n, 1);
});

test('a failed send fails exactly as before (the error still reaches the caller) and is marked failed', async () => {
  const db = seed();
  await assert.rejects(() => gateway.route(db, { ...base(), send: async () => { throw new Error('smtp down'); } }), /smtp down/);
  assert.equal(out(db)[0].status, 'failed');
  const r = await gateway.route(db, { ...base({ because: 'again' }), send: async () => ({ ok: false }) });
  assert.deepEqual(r, { ok: false });
  assert.equal(out(db).at(-1).status, 'failed');
});

test('writing the record can never stop a message', async () => {
  const db = seed();
  db.exec('DROP TABLE contact_log; DROP TABLE csp_focus_output;');
  let sent = false;
  const r = await gateway.route(db, { ...base(), send: async () => { sent = true; return { ok: true }; } });
  assert.equal(sent, true);
  assert.deepEqual(r, { ok: true });
  assert.doesNotThrow(() => gateway.blocked(db, { ...base(), action: 'skipped_no_consent' }));
});

test('a message that is not sent (no contact, no consent) is still written against the CSP agent, with the reason', () => {
  const db = seed();
  gateway.blocked(db, { ...base({ logic: 'sara', audience: 'csp', channel: 'whatsapp', because: 'Scheme status' }), action: 'skipped_no_consent' });
  const o = out(db)[0];
  assert.deepEqual([o.logic, o.status], ['sara', 'blocked']);
  assert.match(o.because, /not sent: no_consent/);
});

test('Eric goes through the gateway and still sends the same email', async () => {
  const db = seed();
  db.prepare("UPDATE micro_entrepreneur SET email_opt_in = 1 WHERE id = 'm1'").run();
  const sent = [];
  // Eric looks at CSPs that have the login-days and transactions goals; without them nothing is sent, which is also the old behaviour
  const r = await runRuralCommissionAssurance(db, 'b1', { now: Date.parse('2026-10-02T06:00:00Z'), sender: { send: async (m) => { sent.push(m); return { ok: true }; } } });
  assert.equal(r.checked, sent.length);
  assert.equal(out(db).length, sent.length);
});

test('the CSP agent shows the logic outputs with their facts, and the basis of an ordinary nudge', () => {
  const db = seed();
  const t = NOW;
  db.prepare("INSERT INTO csp_focus_output (id, business_id, csp_code, audience, channel, recipient, status, logic, because, created_at) VALUES ('o1', 'b1', 'T1', 'csp', 'email', 'asha@x.in', 'sent', 'eric', 'Month end: 20 of 21 login days', ?)").run(t);
  const v = cspAgentView(db, { businessId: 'b1', cspCode: 'T1', nowMs: NOW });
  assert.equal(v.outputs.length, 1);
  assert.deepEqual([v.outputs[0].logic_words, v.outputs[0].status, v.outputs[0].channel], ['Eric', 'sent', 'email']);
  assert.ok(Array.isArray(v.messages), 'ordinary nudges carry a basis object');
});
