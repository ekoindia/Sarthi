'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { openDb } = require('../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity, seedGoal } = require('../../entities/jobs/__tests__/helpers');
const gateway = require('../focusGateway');
const { buildWhatsAppExportRows } = require('../../agent/whatsappExport');
const { cspAgentView } = require('../cspAgent');

const TODAY = '2026-09-23';
const NOW = Date.parse('2026-09-23T06:00:00Z');

function setup() {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { full_name: 'Sunita Devi', external_ref: '1A850002', phone_e164: '+919812345678' });
  const paId = seedProductActivity(db, businessId, { name: 'PMSBY', kind: 'product' });
  const goalId = seedGoal(db, businessId, meId, paId);
  db.prepare('UPDATE goal SET target_value = 10, progress_value = 3, progress_pct = 30, pace_status = ? WHERE id = ?').run('at_risk', goalId);
  const planId = crypto.randomUUID();
  db.prepare(`INSERT INTO agent_plan (id, business_id, goal_id, micro_entrepreneur_id, version, status, planned_for, rationale, recommended_channel, nudge_count_in_window, is_new_since_review, last_planned_at, acknowledged_at, acknowledged_by, grounded_in, created_at, created_by, updated_at, updated_by)
              VALUES (?, ?, ?, ?, 1, 'verified', ?, 'Period 2026-09: 30% (3/10), pace at_risk', 'whatsapp', 0, 0, ?, ?, 'system:auto-ack-agent', '[{"label":"Progress trend +1"}]', ?, 'seed', ?, 'seed')`).run(planId, businessId, goalId, meId, TODAY, NOW, NOW, NOW, NOW);
  const nudgeId = crypto.randomUUID();
  db.prepare(`INSERT INTO nudge (id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta, scheduled_for, priority, language, status, created_at, created_by, updated_at, updated_by)
              VALUES (?, ?, ?, ?, ?, 'whatsapp', 'You are 7 short', 'Behind on target.', 'Deposit more.', ?, 'normal', 'hi', 'planned', ?, 'seed', ?, 'seed')`).run(nudgeId, businessId, planId, goalId, meId, TODAY, NOW, NOW);
  return { db, businessId, meId, nudgeId };
}
const outputs = (db) => db.prepare('SELECT * FROM csp_focus_output').all();

test('a planner nudge handed to the rack sender is written against the CSP agent: the logic, why, and the facts it was built on', async () => {
  const { db, businessId, nudgeId } = setup();
  const { rows } = await buildWhatsAppExportRows(db, businessId, TODAY, NOW);
  assert.equal(rows.length, 1, 'the nudge is still handed over exactly as before');
  const o = outputs(db);
  assert.equal(o.length, 1);
  assert.deepEqual([o[0].logic, o[0].status, o[0].channel, o[0].nudge_id, o[0].audience], ['planner', 'queued', 'whatsapp', nudgeId, 'csp']);
  assert.equal(o[0].because, 'Behind on target.');
  const ctx = db.prepare('SELECT * FROM context_item WHERE id = ?').get(JSON.parse(o[0].context_item_ids)[0]);
  const payload = JSON.parse(ctx.payload);
  assert.equal(payload.plan, 'Period 2026-09: 30% (3/10), pace at_risk');
  assert.deepEqual(payload.signals, ['Progress trend +1']);
  assert.deepEqual({ ...db.prepare('SELECT logic, because FROM nudge WHERE id = ?').get(nudgeId) }, { logic: 'planner', because: 'Behind on target.' });
  // asking again changes nothing: one record per nudge
  assert.equal(gateway.recordNudge(db, nudgeId, { status: 'queued', now: NOW }), o[0].id);
  assert.equal(outputs(db).length, 1);
});

test('TARA\'s own send of a nudge goes through the same record, sends exactly as before, and marks the result', async () => {
  const { db, nudgeId } = setup();
  const r = await gateway.routeNudge(db, nudgeId, { now: NOW, send: async () => ({ ok: true, id: 'm1' }) });
  assert.deepEqual(r, { ok: true, id: 'm1' });
  assert.equal(outputs(db)[0].status, 'sent');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM contact_log').get().n, 1);
  await assert.rejects(() => gateway.routeNudge(db, nudgeId, { now: NOW, send: async () => { throw new Error('smtp down'); } }), /smtp down/);
  assert.equal(outputs(db)[0].status, 'failed');
});

test('a logic hint wins over a guess, and a missing record table never stops the nudge', async () => {
  const { db, nudgeId } = setup();
  const r1 = await gateway.routeNudge(db, nudgeId, { now: NOW, logic: 'eyes', send: async () => ({ ok: true }) });
  assert.equal(r1.ok, true);
  assert.equal(outputs(db)[0].logic, 'eyes');
  const s2 = setup();
  s2.db.exec('DROP TABLE csp_focus_output;');
  let sent = false;
  const r2 = await gateway.routeNudge(s2.db, s2.nudgeId, { now: NOW, send: async () => { sent = true; return { ok: true }; } });
  assert.equal(sent, true);
  assert.equal(r2.ok, true);
});

test('the CSP agent shows the planner nudge in "what went out" and in the logic outputs', async () => {
  const { db, businessId, nudgeId } = setup();
  await buildWhatsAppExportRows(db, businessId, TODAY, NOW);
  const v = cspAgentView(db, { businessId, cspCode: '1A850002', nowMs: NOW });
  assert.equal(v.outputs.length, 1);
  assert.equal(v.outputs[0].logic_words, 'Product reminder');
  assert.equal(v.messages[0].id, nudgeId);
  assert.equal(v.messages[0].logic, 'planner');
  assert.equal(v.messages[0].basis.plan, 'Period 2026-09: 30% (3/10), pace at_risk');
  assert.deepEqual(v.messages[0].basis.signals, ['Progress trend +1']);
  assert.equal(v.messages[0].basis.approved_by, 'system:auto-ack-agent');
});
