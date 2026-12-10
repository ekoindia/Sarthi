'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { openDb } = require('../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity, seedGoal } = require('../../entities/jobs/__tests__/helpers');
const { activity } = require('../activity');
const { route } = require('../index');

const NOW = Date.parse('2026-10-27T06:00:00Z');

function setup() {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { full_name: 'Sunita Devi', external_ref: 'T1' });
  const goalId = seedGoal(db, businessId, meId, seedProductActivity(db, businessId, { name: 'PMSBY', kind: 'product' }));
  const planId = crypto.randomUUID();
  db.prepare(`INSERT INTO agent_plan (id, business_id, goal_id, micro_entrepreneur_id, version, status, planned_for, rationale, recommended_channel, nudge_count_in_window, is_new_since_review, last_planned_at, created_at, created_by, updated_at, updated_by)
              VALUES (?, ?, ?, ?, 1, 'verified', '2026-10-27', 'behind on PMSBY', 'whatsapp', 0, 0, ?, ?, 'seed', ?, 'seed')`).run(planId, businessId, goalId, meId, NOW, NOW, NOW);
  db.prepare(`INSERT INTO nudge (id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta, scheduled_for, priority, language, status, created_at, created_by, updated_at, updated_by)
              VALUES (?, ?, ?, ?, ?, 'whatsapp', 'PMSBY 3 karwao', 'Behind', 'Do it', '2026-10-27', 'normal', 'hi', 'included_in_export', ?, 'seed', ?, 'seed')`).run(crypto.randomUUID(), businessId, planId, goalId, meId, NOW, NOW);
  db.prepare(`INSERT INTO rm_daily_plan (id, business_id, plan_date, rm_name, external_ref, csp_name, rank, priority, daily_target_txns, daily_target_inr, recoverable_inr, reasons, talk_points, opening_line, status, generated_at)
              VALUES (?, ?, '2026-10-27', 'Amuda', 'T1', 'Sunita Devi', 1, 'urgent', 1, 1, 1, ?, ?, 'Namaste', 'open', ?)`).run(crypto.randomUUID(), businessId, JSON.stringify(['Earnings fell']), JSON.stringify(['Ask about terminal']), NOW);
  const ld = crypto.randomUUID();
  require('../../entities/jobs/__tests__/helpers').seedCallDay(db, { id: ld, businessId, circle: 'Delhi', loginDate: '2026-10-28', callDate: '2026-10-28', schemeText: 'APY PMJJBY PMSBY', status: 'scheduled', createdAt: NOW, updatedAt: NOW });
  db.prepare("INSERT INTO campaign_call (id, day_id, business_id, micro_entrepreneur_id, csp_code, name, mobile, branch_name, scheme_name, call_id, status, planned_at) VALUES (?, ?, ?, ?, 'T1', 'Sunita Devi', '9812345678', 'B', 'PMSBY', ?, 'planned', ?)").run(crypto.randomUUID(), ld, businessId, meId, crypto.randomUUID(), NOW);
  return { db, businessId };
}

test('plan view: a line per day with the plans made and how many messages are in each state; a click on a day lists the messages', () => {
  const { db, businessId } = setup();
  const r = activity(db, { businessId, kind: 'plan', nowMs: NOW, day: '2026-10-27' });
  const d = r.days.find((x) => x.day === '2026-10-27');
  assert.equal(d.messages, 1);
  assert.deepEqual(d.states, [{ channel: 'whatsapp', status: 'included_in_export', n: 1 }]);
  assert.deepEqual(d.plans, { verified: 1 });
  assert.equal(r.messages[0].csp, 'Sunita Devi');
  assert.equal(r.messages[0].plan, 'behind on PMSBY');
});

test('RM calls and AI calls each list what is planned, with the reasons and the state of each call', () => {
  const { db, businessId } = setup();
  const rm = activity(db, { businessId, kind: 'rm_calls', nowMs: NOW });
  assert.equal(rm.days[0].calls, 1);
  assert.deepEqual(rm.days[0].items[0].why, ['Earnings fell']);
  const ai = activity(db, { businessId, kind: 'ai_calls', nowMs: NOW });
  assert.equal(ai.days[0].circle, 'Delhi');
  assert.deepEqual(ai.days[0].counts, { planned: 1 });
  assert.equal(ai.days[0].calls[0].csp, 'Sunita Devi');
  assert.equal(activity(db, { businessId, kind: 'nope' }).error, 'Choose plan, rm_calls or ai_calls.');
});

test('the route is for operators and that business\'s own admin only, never a guest or another business', () => {
  const { db, businessId } = setup();
  const call = (actor) => route({ db, actor, deps: {} }, 'GET', `/businesses/${businessId}/activity`, { kind: 'plan' }, {});
  assert.equal(call({ role: 'operator', userId: 'o' }).status, 200);
  assert.equal(call({ role: 'business_admin', businessId, userId: 'a' }).status, 200);
  assert.equal(call({ role: 'business_admin', businessId: 'other', userId: 'a' }).status, 403);
  assert.equal(call({ role: 'guest', userId: 'g', email: 'g@x.in' }).status, 403);
});
