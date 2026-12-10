'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../entities/jobs/db');
const tools = require('../tools');
const store = require('../store');
const capabilities = require('../capabilities');

const OP = { role: 'operator', businessId: null, userId: 'op1' };
const ADM = { role: 'business_admin', businessId: 'biz_a', userId: 'adm' };

function seed() {
  const db = openDb(':memory:');
  const t = Date.now();
  const biz = db.prepare("INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, 'x', ?, 'x')");
  biz.run('biz_a', 'BIZ_A', 'Business A', t, t);
  biz.run('biz_b', 'BIZ_B', 'Business B', t, t);
  return db;
}

function ctxFor(db, actor, id = 'biz_a', access = 'full') {
  const sessionId = 's1';
  db.prepare("INSERT OR IGNORE INTO workspace_session (id, business_id, title, created_by, created_at, updated_at) VALUES (?, ?, 't', ?, ?, ?)").run(sessionId, id, actor.userId, Date.now(), Date.now());
  db.prepare("INSERT OR IGNORE INTO workspace_run (id, session_id, status, started_by, started_at) VALUES ('r1', ?, 'running', ?, ?)").run(sessionId, actor.userId, Date.now());
  return { db, actor, session: { business_id: id }, sessionId, runId: 'r1', access };
}

test('the agent is offered the lookups to everyone and the actions only to those who may take them', () => {
  const names = (a) => capabilities.defs(a).map((d) => d.name);
  assert.ok(names(OP).includes('campaign_progress') && names(OP).includes('propose_campaign') && names(OP).includes('propose_instruction'));
  assert.ok(names(ADM).includes('hierarchy_find') && names(ADM).includes('propose_instruction'));
  assert.ok(!names(ADM).includes('propose_campaign') && !names(ADM).includes('propose_campaign_cancel'));
});

test('lookups work, stay inside the business, and say so when nothing is planned yet', async () => {
  const db = seed();
  const out = await tools.execute(ctxFor(db, OP), 'nudges_overview', {});
  assert.match(out.result.note, /has been planned/);
  const cal = await tools.execute(ctxFor(db, OP), 'calendar_info', {});
  assert.ok(cal.result);
  const camps = await tools.execute(ctxFor(db, OP), 'campaigns', {});
  assert.ok(camps.result);
  assert.throws(() => tools.execute(ctxFor(db, OP), 'nudges_overview', { business_id: 'biz_b' }), /only about Business A/);
});

test('a campaign for a circle with no CSPs is refused with a plain reason, and nothing is proposed', () => {
  const db = seed();
  const day = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
  assert.throws(() => tools.execute(ctxFor(db, OP), 'propose_campaign', { circle: 'Nowhere', start_date: day, days: 4, apy_per_day: 1 }), /./);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM workspace_proposal').get().n, 0);
});

test('only an operator can propose a campaign; a viewer cannot propose anything', () => {
  const db = seed();
  const day = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
  assert.throws(() => tools.execute(ctxFor(db, ADM), 'propose_campaign', { circle: 'X', start_date: day, days: 2, apy_per_day: 1 }), /Only an operator/);
  assert.throws(() => tools.execute(ctxFor(db, OP, 'biz_a', 'ask'), 'propose_instruction', { text: 'x' }), /cannot propose/);
});

test('the proposal table accepts the new kinds of action', () => {
  const db = seed();
  for (const action of ['start_campaign', 'cancel_campaign', 'give_instruction']) {
    const id = store.addProposal(db, { sessionId: ctxFor(db, OP).sessionId, runId: 'r1', action, args: { business_id: 'biz_a' }, summary: action });
    assert.ok(id);
  }
});

test('campaign progress with no id says plainly there is no campaign yet', async () => {
  const db = seed();
  assert.throws(() => tools.execute(ctxFor(db, OP), 'campaign_progress', {}), /no such campaign/);
});

test('FIXING: diagnose finds a failed message that never went out, and an approved repair puts it back in the queue', async () => {
  const crypto = require('node:crypto');
  const { seedMicroEntrepreneur, seedProductActivity, seedGoal } = require('../../entities/jobs/__tests__/helpers');
  const { route } = require('../index');
  const db = seed();
  const t = Date.now();
  const me = seedMicroEntrepreneur(db, 'biz_a', { full_name: 'Sunita Devi', external_ref: 'T1' });
  const goal = seedGoal(db, 'biz_a', me, seedProductActivity(db, 'biz_a', { name: 'PMSBY', kind: 'product' }));
  const plan = crypto.randomUUID();
  db.prepare(`INSERT INTO agent_plan (id, business_id, goal_id, micro_entrepreneur_id, version, status, planned_for, rationale, recommended_channel, nudge_count_in_window, is_new_since_review, acknowledged_at, acknowledged_by, last_planned_at, created_at, created_by, updated_at, updated_by)
              VALUES (?, 'biz_a', ?, ?, 1, 'verified', ?, 'r', 'whatsapp', 0, 0, ?, 'sys', ?, ?, 'seed', ?, 'seed')`).run(plan, goal, me, new Date(t + 19800000).toISOString().slice(0, 10), t, t, t, t);
  const today = new Date(t + 19800000).toISOString().slice(0, 10);
  const nid = crypto.randomUUID();
  db.prepare(`INSERT INTO nudge (id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta, scheduled_for, priority, language, status, send_error, created_at, created_by, updated_at, updated_by)
              VALUES (?, 'biz_a', ?, ?, ?, 'whatsapp', 'hi', 'w', 'c', ?, 'normal', 'hi', 'send_failed', 'plan superseded or unacknowledged before it could be sent', ?, 'seed', ?, 'seed')`).run(nid, plan, goal, me, today, t, t);
  const found = (await tools.execute(ctxFor(db, OP), 'diagnose', {})).result;
  assert.equal(found.healthy, false);
  assert.match(found.findings.find((f) => f.key === 'failed_messages').what, /1 message marked failed.*1 of them never reached/);
  // the agent proposes the repair; approving it requeues the message
  const prop = await tools.execute(ctxFor(db, OP), 'propose_fix', { fix: 'requeue_failed_messages', reason: 'never sent' });
  assert.ok(prop.result.proposal_id);
  const sid = ctxFor(db, OP).sessionId;
  const r = await route({ db, actor: OP, deps: {}, baseUrl: 'x' }, 'POST', `/proposals/${prop.result.proposal_id}/approve`, {}, {});
  assert.equal(r.status, 200);
  assert.equal(r.body.status, 'applied');
  assert.equal(db.prepare('SELECT status FROM nudge WHERE id = ?').get(nid).status, 'planned');
  assert.ok(sid);
});

test('DATA: data_status says whether the day of data arrived and whether TARA is behind the rack; database_health reads the keys', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { DatabaseSync } = require('node:sqlite');
  const db = seed();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rack-'));
  const file = path.join(dir, 'csp_data.db');
  const rack = new DatabaseSync(file);
  rack.exec("CREATE TABLE daily_ftd (date TEXT); INSERT INTO daily_ftd VALUES ('2026-10-27');");
  rack.close();
  process.env.OPS_SOURCE_DB = file;
  try {
    const none = (await tools.execute(ctxFor(db, OP), 'data_status', {})).result;
    assert.equal(none.rack_has_data_up_to, '2026-10-27');
    assert.equal(none.tara_is_behind_the_rack, true);
    assert.equal(none.arrived, false);
    const diag = (await tools.execute(ctxFor(db, OP), 'diagnose', {})).result;
    assert.deepEqual(diag.findings.find((f) => f.key === 'data_late').fix, { fix: 'run_source_sync' });
    assert.ok((await tools.execute(ctxFor(db, OP), 'propose_fix', { fix: 'run_source_sync', reason: 'behind' })).result.proposal_id);
    const h = (await tools.execute(ctxFor(db, OP), 'database_health', {})).result;
    assert.deepEqual(h.tables_without_primary_key, []);
    assert.equal(h.rows_pointing_at_nothing, 0);
    assert.ok(h.declared_foreign_keys > 150);
  } finally { delete process.env.OPS_SOURCE_DB; fs.rmSync(dir, { recursive: true, force: true }); }
});
