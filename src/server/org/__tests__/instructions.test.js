'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { openDb } = require('../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity, seedGoal } = require('../../entities/jobs/__tests__/helpers');
const { orgMap } = require('../../sourceSync/orgMap');
const ins = require('../instructions');
const { buildWhatsAppExportRows } = require('../../agent/whatsappExport');
const { cspAgentView } = require('../cspAgent');
const { route } = require('../index');

const TODAY = '2026-10-23';
const NOW = Date.parse('2026-10-23T06:00:00Z');

function setup() {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { full_name: 'Sunita Devi', external_ref: 'T1', phone_e164: '+919812345678' });
  const paId = seedProductActivity(db, businessId, { name: 'PMSBY', kind: 'product' });
  const goalId = seedGoal(db, businessId, meId, paId);
  const planId = crypto.randomUUID();
  db.prepare(`INSERT INTO agent_plan (id, business_id, goal_id, micro_entrepreneur_id, version, status, planned_for, rationale, recommended_channel, nudge_count_in_window, is_new_since_review, last_planned_at, acknowledged_at, acknowledged_by, grounded_in, created_at, created_by, updated_at, updated_by)
              VALUES (?, ?, ?, ?, 1, 'verified', ?, 'plan', 'whatsapp', 0, 0, ?, ?, 'system:auto-ack-agent', '[]', ?, 'seed', ?, 'seed')`).run(planId, businessId, goalId, meId, TODAY, NOW, NOW, NOW, NOW);
  const nudgeId = crypto.randomUUID();
  db.prepare(`INSERT INTO nudge (id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta, scheduled_for, priority, language, status, created_at, created_by, updated_at, updated_by)
              VALUES (?, ?, ?, ?, ?, 'whatsapp', 'You are 7 short', 'Behind', 'Deposit', ?, 'normal', 'hi', 'planned', ?, 'seed', ?, 'seed')`).run(nudgeId, businessId, planId, goalId, meId, TODAY, NOW, NOW);
  db.prepare("INSERT INTO sheet_csp (business_id, code, circle, rbo, branch_code, branch_name, rm_name, synced_at) VALUES (?, 'T1', 'Chandigarh', '3', '9001', 'SHIMLA MAIN', 'Amuda', 1)").run(businessId);
  orgMap(db, businessId, { nowMs: NOW });
  const circle = db.prepare("SELECT id FROM org_node WHERE business_id = ? AND level = 'circle'").get(businessId).id;
  return { db, businessId, meId, nudgeId, circle };
}

test('an instruction given at a circle reaches every CSP under it, and can be withdrawn', () => {
  const { db, businessId, circle } = setup();
  const r = ins.give(db, { businessId, nodeId: circle, kind: 'hold', text: 'Rain this week, do not message', until: '2026-10-30', nowMs: NOW });
  assert.equal(r.reaches, 1);
  assert.match(ins.heldReason(db, businessId, 'T1', NOW), /Held by instruction until 2026-10-30/);
  assert.equal(ins.heldReason(db, businessId, 'T1', Date.parse('2026-11-02T00:00:00Z')), null, 'it ends on its date');
  assert.deepEqual(ins.withdraw(db, { businessId, id: r.id, nowMs: NOW }), { ok: true });
  assert.equal(ins.heldReason(db, businessId, 'T1', NOW), null);
  assert.ok(ins.withdraw(db, { businessId, id: r.id, nowMs: NOW }).error, 'withdrawing twice says so');
});

test('a hold keeps the ordinary reminder from going out and says why; without it the reminder goes as before', async () => {
  const a = setup();
  assert.equal((await buildWhatsAppExportRows(a.db, a.businessId, TODAY, NOW)).rows.length, 1);
  const b = setup();
  ins.give(b.db, { businessId: b.businessId, cspCode: 'T1', kind: 'hold', text: 'Wedding season', until: '2026-10-30', nowMs: NOW });
  assert.equal((await buildWhatsAppExportRows(b.db, b.businessId, TODAY, NOW)).rows.length, 0);
  const n = b.db.prepare('SELECT status, withheld_reason FROM nudge WHERE id = ?').get(b.nudgeId);
  assert.equal(n.status, 'withheld');
  assert.equal(n.withheld_reason, 'operator_suppressed');
  assert.match(b.db.prepare('SELECT because FROM nudge WHERE id = ?').get(b.nudgeId).because, /Wedding season/);
  const v = cspAgentView(b.db, { businessId: b.businessId, cspCode: 'T1', nowMs: NOW });
  assert.equal(v.instructions.length, 1);
  assert.match(v.summary, /Following your instruction: Wedding season/);
  assert.match(v.messages[0].held, /Wedding season/);
});

test('the Eric reminder is never held', () => {
  const { db, businessId, nudgeId } = setup();
  db.prepare("UPDATE nudge SET logic = 'eric' WHERE id = ?").run(nudgeId);
  ins.give(db, { businessId, cspCode: 'T1', kind: 'hold', text: 'hold', until: '2026-10-30', nowMs: NOW });
  assert.equal(ins.holdNudge(db, nudgeId, NOW), false);
  assert.equal(db.prepare('SELECT status FROM nudge WHERE id = ?').get(nudgeId).status, 'planned');
});

test('a focus instruction names the product the focus agent pushes', () => {
  const { db, businessId } = setup();
  ins.give(db, { businessId, cspCode: 'T1', kind: 'focus', product: 'pmsby', text: 'Push PMSBY, camp on Sunday', until: '2026-10-30', nowMs: NOW });
  assert.deepEqual(ins.focusFor(db, businessId, 'T1', NOW), { product: 'pmsby', text: 'Push PMSBY, camp on Sunday' });
  assert.equal(ins.focusFor(db, businessId, 'T1', Date.parse('2026-11-05T00:00:00Z')), null);
});

test('bad input is refused with a plain reason, and other businesses are never touched', () => {
  const { db, businessId, circle } = setup();
  const bad = (o) => ins.give(db, { businessId, cspCode: 'T1', kind: 'info', text: 'x', nowMs: NOW, ...o }).error;
  assert.ok(bad({ kind: 'shout' }));
  assert.ok(bad({ text: '  ' }));
  assert.ok(bad({ text: 'x'.repeat(1001) }));
  assert.ok(bad({ nodeId: circle }), 'one place only');
  assert.ok(bad({ cspCode: null }), 'a place is needed');
  assert.ok(bad({ kind: 'hold' }), 'a hold needs a date');
  assert.ok(bad({ kind: 'hold', until: 'soon' }));
  assert.ok(bad({ kind: 'hold', until: '2026-01-01' }), 'past date');
  assert.ok(bad({ kind: 'focus' }), 'a focus needs a product');
  assert.ok(bad({ cspCode: 'NOPE' }));
  assert.ok(ins.give(db, { businessId: 'other', nodeId: circle, kind: 'info', text: 'x', nowMs: NOW }).error, 'a node of another business is refused');
});

test('the routes give, list and withdraw', () => {
  const { db, businessId, circle } = setup();
  const ctx = { db, actor: { userId: 'u1', role: 'business_admin', businessId } };
  const r = route(ctx, 'POST', '/instruct', {}, { nodeId: circle, kind: 'info', text: 'Festival week' });
  assert.equal(r.status, 200);
  assert.equal(route(ctx, 'GET', '/instructions', { nodeId: circle }).body.instructions.length, 1);
  assert.equal(route(ctx, 'POST', '/instruct', {}, { nodeId: circle, kind: 'hold', text: 'x' }).status, 400);
  assert.equal(route(ctx, 'POST', '/instruct/withdraw', {}, { id: r.body.id }).status, 200);
  assert.equal(route(ctx, 'GET', '/instructions', { nodeId: circle }).body.instructions.length, 0);
});

test('an instruction given at a circle is written down at every agent below it, each from the agent above', () => {
  const { db, businessId, circle } = setup();
  const r = ins.give(db, { businessId, nodeId: circle, kind: 'info', text: 'Festival week', nowMs: NOW });
  const rows = db.prepare('SELECT node_id, received_from_node_id, depth, note FROM agent_input WHERE context_item_id = ? ORDER BY depth').all(r.id);
  assert.ok(rows.length >= 2, 'the circle and the parts under it');
  assert.equal(rows[0].node_id, circle);
  assert.equal(rows[0].received_from_node_id, null, 'given here by the operator');
  assert.ok(rows.slice(1).every((x) => x.received_from_node_id), 'everything below received it from an agent above');
  const chain = ins.chainFor(db, businessId, 'T1', NOW);
  assert.ok(chain.length >= 2);
  assert.equal(chain[0].depth, 0);
  assert.match(chain[0].agent, /^LHO: /);
  assert.equal(chain[0].text, 'Festival week');
});

test('each product has its own agent for the CSP, written when the focus agent plans, and the CSP view lists them', async () => {
  const { db, businessId, meId } = setup();
  const paId = seedProductActivity(db, businessId, { name: 'PMJJBY', kind: 'product' });
  seedGoal(db, businessId, meId, paId);
  const { SqliteAgentDataStore } = require('../../agent/ports/sqliteDataStore');
  const { planMeFocus } = require('../../agent/focusPlanner');
  const store = new SqliteAgentDataStore(db, businessId);
  await planMeFocus(store, meId, { asOf: TODAY, now: NOW });
  const v = cspAgentView(db, { businessId, cspCode: 'T1', nowMs: NOW });
  assert.equal(v.product_agents.length, 2);
  assert.equal(v.product_agents.filter((p) => p.is_focus).length, 1, 'exactly one is the focus');
  assert.ok(v.product_agents.every((p) => p.insight.length > 0));
});

test('messages made before the gateway get a record against their CSP agent, once, with their original time', () => {
  const { db, businessId, nudgeId } = setup();
  const { backfillNudges } = require('../backfill');
  db.prepare("UPDATE nudge SET status = 'sent', sent_at = ? WHERE id = ?").run(NOW - 3600e3, nudgeId);
  assert.deepEqual(backfillNudges(db, businessId, { nowMs: NOW }), { checked: 1, written: 1 });
  const o = db.prepare('SELECT status, logic, created_at FROM csp_focus_output WHERE nudge_id = ?').get(nudgeId);
  assert.deepEqual([o.status, o.logic, o.created_at], ['sent', 'planner', NOW - 3600e3]);
  assert.deepEqual(backfillNudges(db, businessId, { nowMs: NOW }), { checked: 0, written: 0 }, 'running again changes nothing');
  assert.equal(cspAgentView(db, { businessId, cspCode: 'T1', nowMs: NOW }).outputs.length, 1);
});

test('a backfill run stops at its cap and the next run carries on from where it left off', () => {
  const { db, businessId, nudgeId } = setup();
  const { backfillNudges } = require('../backfill');
  for (let i = 0; i < 4; i += 1) {
    db.prepare(`INSERT INTO nudge (id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta, scheduled_for, priority, language, status, created_at, created_by, updated_at, updated_by)
                SELECT 'extra' || ?, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta, scheduled_for, priority, language, status, created_at, created_by, updated_at, updated_by FROM nudge WHERE id = ?`).run(i, nudgeId);
  }
  assert.equal(db.prepare('SELECT COUNT(*) n FROM nudge WHERE business_id = ?').get(businessId).n, 5);
  assert.equal(backfillNudges(db, businessId, { nowMs: NOW, limit: 3 }).written, 3);
  assert.equal(backfillNudges(db, businessId, { nowMs: NOW, limit: 3 }).written, 2);
  assert.deepEqual(backfillNudges(db, businessId, { nowMs: NOW, limit: 3 }), { checked: 0, written: 0 });
  assert.equal(db.prepare('SELECT COUNT(*) n FROM csp_focus_output WHERE business_id = ?').get(businessId).n, 5);
});


test('product agents sit under the CSP: a focus instruction reaches only its own product, information and the CSP readings reach them all', () => {
  const { db, businessId, meId, circle } = setup();
  const pa = require('../productAgents');
  const { refreshContext } = require('../contextRefresh');
  const g1 = db.prepare('SELECT id FROM goal WHERE micro_entrepreneur_id = ?').get(meId).id;
  const g2 = seedGoal(db, businessId, meId, seedProductActivity(db, businessId, { name: 'PMJJBY', kind: 'product' }));
  pa.refresh(db, {
    businessId, cspCode: 'T1', focusGoalId: g1, now: NOW,
    considered: [
      { goal_id: g1, product_name: 'PMSBY', pace_status: 'behind', progress_value: 1, target_value: 8, gap: 7 },
      { goal_id: g2, product_name: 'PMJJBY', pace_status: 'on_track', progress_value: 3, target_value: 4, gap: 1 },
    ],
  });
  db.prepare("INSERT INTO sheet_call_log (business_id, code, call_date, status, remarks) VALUES (?, 'T1', '2026-10-20', 'connected', 'will deposit')").run(businessId);
  const focus = ins.give(db, { businessId, nodeId: circle, kind: 'focus', product: 'PMJJBY', text: 'Push PMJJBY this week', until: '2026-10-30', nowMs: NOW });
  ins.give(db, { businessId, nodeId: circle, kind: 'info', text: 'Flood in the area', nowMs: NOW });
  refreshContext(db, businessId, { nowMs: NOW });

  const list = pa.listFor(db, businessId, 'T1', NOW);
  const jjby = list.find((x) => x.product === 'PMJJBY');
  const sbi = list.find((x) => x.product === 'PMSBY');
  assert.ok(jjby.received.some((r) => r.kind === 'focus' && /Push PMJJBY/.test(r.text) && /LHO/.test(r.from)), 'the product it names gets the focus instruction, from the LHO above');
  assert.ok(!sbi.received.some((r) => r.kind === 'focus'), 'another product does not');
  for (const p of [jjby, sbi]) {
    assert.ok(p.received.some((r) => r.text === 'Flood in the area'), 'information reaches every product agent');
    assert.ok(p.received.some((r) => r.kind === 'sheet_call'), 'so does the CSP reading');
  }
  // running again adds nothing new; a withdrawn instruction stops reaching them
  const n = db.prepare('SELECT COUNT(*) n FROM product_agent_input').get().n;
  refreshContext(db, businessId, { nowMs: NOW + 1000 });
  assert.equal(db.prepare('SELECT COUNT(*) n FROM product_agent_input').get().n, n);
  ins.withdraw(db, { businessId, id: focus.id, nowMs: NOW + 2000 });
  assert.ok(!pa.listFor(db, businessId, 'T1', NOW + 3000).find((x) => x.product === 'PMJJBY').received.some((r) => r.kind === 'focus'));
});

test('an instruction given at one CSP reaches only that CSP\'s product agents, the moment it is given', () => {
  const { db, businessId, meId } = setup();
  const pa = require('../productAgents');
  const g1 = db.prepare('SELECT id FROM goal WHERE micro_entrepreneur_id = ?').get(meId).id;
  pa.refresh(db, { businessId, cspCode: 'T1', focusGoalId: g1, now: NOW, considered: [{ goal_id: g1, product_name: 'PMSBY', pace_status: 'behind', progress_value: 1, target_value: 8, gap: 7 }] });
  ins.give(db, { businessId, cspCode: 'T1', kind: 'hold', text: 'Wedding season', until: '2026-10-30', nowMs: NOW });
  const got = pa.listFor(db, businessId, 'T1', NOW)[0].received;
  assert.equal(got.length, 1);
  assert.match(got[0].note, /Given at this CSP/);
});

test('E.Y.E.S, Eric and SARA stay out of the chain: each acts on the CSP directly and is recorded per message; a hold stops E.Y.E.S and SARA, never Eric', () => {
  const { db, businessId, nudgeId } = setup();
  require('../focusGateway').recordNudge(db, nudgeId, { status: 'sent', logic: 'sara', now: NOW });
  ins.give(db, { businessId, cspCode: 'T1', kind: 'hold', text: 'Wedding season', until: '2026-10-30', nowMs: NOW });
  const v = cspAgentView(db, { businessId, cspCode: 'T1', nowMs: NOW });
  const la = Object.fromEntries(v.logic_agents.map((a) => [a.logic, a]));
  assert.deepEqual(Object.keys(la), ['eyes', 'eric', 'sara']);
  assert.equal(la.sara.messages, 1);
  assert.equal(la.sara.sent, 1);
  assert.equal(la.sara.last.status, 'sent');
  assert.ok(la.sara.last.because);
  assert.match(la.sara.route, /Straight to the CSP/);
  assert.equal(la.eyes.messages, 0);
  assert.equal(la.eyes.last, null);
  assert.match(la.eyes.held_now, /Held by instruction/);
  assert.match(la.sara.held_now, /Held by instruction/);
  assert.equal(la.eric.held_now, null);
  assert.equal(la.eric.never_held, true);
  assert.ok(!v.chain.some((c) => /eyes|e\.y\.e\.s|eric|sara/i.test(c.agent)), 'none of them is an agent in the chain');
});

test('OVERRIDE: a hold given now stops what is already planned, at once, not at the next plan', async () => {
  const { db, businessId, circle, nudgeId } = setup();
  const r = ins.give(db, { businessId, nodeId: circle, kind: 'hold', text: 'Do not message this week', until: '2099-01-01', nowMs: NOW });
  assert.equal(db.prepare('SELECT status FROM nudge WHERE id = ?').get(nudgeId).status, 'planned', 'saving alone changes nothing');
  const out = await ins.applyNow(db, { businessId, nodeId: circle, kind: 'hold' });
  assert.equal(out.applied, 1);
  const n = db.prepare('SELECT status, withheld_reason FROM nudge WHERE id = ?').get(nudgeId);
  assert.equal(n.status, 'withheld');
  assert.equal(n.withheld_reason, 'operator_suppressed');
  assert.ok(r.id);
});

test('applyNow never throws, and does nothing for information-only instructions', async () => {
  const { db, businessId, circle, nudgeId } = setup();
  assert.deepEqual(await ins.applyNow(db, { businessId, nodeId: circle, kind: 'info' }), { applied: 0 });
  assert.equal((await ins.applyNow(db, { businessId, nodeId: 'nope', kind: 'hold' })).applied, 0);
  assert.equal(db.prepare('SELECT status FROM nudge WHERE id = ?').get(nudgeId).status, 'planned');
});

test('what an instruction did is written on it, so the screen can show the agent doing it', async () => {
  const { db, businessId, circle } = setup();
  const r = ins.give(db, { businessId, nodeId: circle, kind: 'hold', text: 'Rain', until: '2099-01-01', nowMs: NOW });
  await ins.applyNow(db, { id: r.id, businessId, nodeId: circle, kind: 'hold' });
  const shown = ins.listAt(db, { businessId, nodeId: circle, nowMs: NOW })[0];
  assert.equal(shown.effect.state, 'done');
  assert.match(shown.effect.words, /Held 1 message already planned for 1 CSP/);
  const info = ins.give(db, { businessId, nodeId: circle, kind: 'info', text: 'FYI', nowMs: NOW });
  await ins.applyNow(db, { id: info.id, businessId, nodeId: circle, kind: 'info' });
  assert.match(ins.listAt(db, { businessId, nodeId: circle, nowMs: NOW }).find((i) => i.id === info.id).effect.words, /names nothing to do/);
});

test('the instruction carries a step log: what it found and what it held, message by message', async () => {
  const { db, businessId, circle } = setup();
  const r = ins.give(db, { businessId, nodeId: circle, kind: 'hold', text: 'Rain', until: '2099-01-01', nowMs: NOW });
  await ins.applyNow(db, { id: r.id, businessId, nodeId: circle, kind: 'hold' });
  const { steps } = ins.listAt(db, { businessId, nodeId: circle, nowMs: NOW })[0].effect;
  assert.deepEqual(steps.map((x) => x.title).slice(0, 2), ['Found the CSPs it reaches', 'Broke it down for every agent below']);
  const held = steps.find((x) => x.title === 'Held them');
  assert.match(held.lines[0], /Held the whatsapp message to Sunita Devi \(T1\): "You are 7 short"/);
});

test('BREAKDOWN: a sentence given at the circle reaches every agent below as ITS part, in its own numbers', async () => {
  const { db, businessId, circle } = setup();
  const text = 'Har CSP ko roz APY 1, PMJJBY 2 aur PMSBY 3 karwane hain';
  const r = ins.give(db, { businessId, nodeId: circle, kind: 'info', text, nowMs: NOW });
  const notes = db.prepare('SELECT n.level, i.note FROM agent_input i JOIN org_node n ON n.id = i.node_id WHERE i.context_item_id = ?').all(r.id);
  const at = (level) => notes.find((x) => x.level === level).note;
  assert.match(at('circle'), /Given here\. For your 1 CSP a day: APY 1, PMJJBY 2, PMSBY 3/);
  assert.notEqual(at('rbo'), at('circle'), 'each level is told something of its own');
  assert.match(at('rbo'), /From the LHO agent/);
  assert.match(at('rbo'), /Split it across your branches/);
  assert.match(at('branch'), /From the RBO agent[^]*follow up the ones that are behind/);
  const chain = ins.chainFor(db, businessId, 'T1', NOW);
  const last = chain.find((c) => c.agent === 'CSP: T1');
  assert.match(last.note, /Your target a day: APY 1, PMJJBY 2, PMSBY 3/);
});

test('BREAKDOWN: when the AI is connected it writes each level\'s part once, and every agent below is rewritten with it; if it fails the figures still stand', async () => {
  const { db, businessId, circle } = setup();
  const bd = require('../breakdown');
  const r = ins.give(db, { businessId, nodeId: circle, kind: 'focus', product: 'APY', text: 'Push APY, 1 per CSP a day', nowMs: NOW });
  const llm = async () => ({ content: [{ type: 'text', text: JSON.stringify({ rbo: 'Ask each branch for its APY count at 4 pm.', csp: 'Aaj 1 APY karwao.' }) }] });
  const out = await bd.run(db, { instructionId: r.id, businessId, nodeId: circle, llm });
  assert.equal(out.ai, true);
  const rbo = db.prepare("SELECT i.note FROM agent_input i JOIN org_node n ON n.id = i.node_id WHERE i.context_item_id = ? AND n.level = 'rbo'").get(r.id).note;
  assert.match(rbo, /Ask each branch for its APY count at 4 pm/);
  const broken = await bd.run(db, { instructionId: r.id, businessId, nodeId: circle, llm: async () => { throw new Error('down'); } });
  assert.equal(broken.ai, false);
  assert.deepEqual(broken.figures, [{ product: 'APY', per: 1 }]);
});

test('the CSP view lists every plan made for it: each product plan, what is lined up to go out, and calls planned', () => {
  const { db, businessId } = setup();
  const v = cspAgentView(db, { businessId, cspCode: 'T1', nowMs: NOW });
  assert.equal(v.plans_made.plans.length, 1);
  assert.equal(v.plans_made.plans[0].status, 'verified');
  assert.equal(v.plans_made.plans[0].why, 'plan');
  assert.equal(v.plans_made.lined_up.length, 1);
  assert.equal(v.plans_made.lined_up[0].channel, 'whatsapp');
  assert.equal(v.plans_made.lined_up[0].status, 'planned');
  assert.match(v.plans_made.lined_up[0].text, /You are 7 short/);
  assert.deepEqual(v.plans_made.rm_calls, []);
});
