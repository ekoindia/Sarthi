'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../entities/jobs/db');
const settings = require('..');
const today = require('../../today');
const activity = require('../../activity');
const rmPlanRunner = require('../../jobs/rmPlan/runner');

const NOW = Date.parse('2026-10-19T08:00:00Z');
const OP = { role: 'operator', userId: 'op1', businessId: null };

function seed() {
  const db = openDb(':memory:');
  const t = Date.now();
  for (const id of ['biz', 'other']) db.prepare("INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, 'x', ?, 'x')").run(id, id, id, t, t);
  return db;
}
const call = (db, actor, method, query, body = {}) => settings.route({ db, actor }, method, query, body);

test('a business that has set nothing gets the defaults: ₹1 crore goal, "CSP"', () => {
  const db = seed();
  assert.deepEqual(settings.get(db, 'biz'), { month_plan_in_digest: true, monthly_goal_inr: 1_00_00_000, cost_whatsapp_inr: 0, cost_email_inr: 0, cost_call_inr: 0, monthly_message_limit: 0, partner_label: 'CSP' });
  assert.equal(settings.monthlyGoal(db, 'biz'), 1_00_00_000);
});

test('settings are saved per business and never leak to another', () => {
  const db = seed();
  const r = call(db, OP, 'PUT', {}, { businessId: 'biz', settings: { monthly_goal_inr: '2,50,00,000', partner_label: 'agent' } });
  assert.equal(r.status, 200);
  assert.deepEqual({ goal: r.body.settings.monthly_goal_inr, label: r.body.settings.partner_label }, { goal: 2_50_00_000, label: 'agent' });
  assert.equal(settings.monthlyGoal(db, 'other'), 1_00_00_000);
  assert.equal(call(db, OP, 'GET', { businessId: 'biz' }).body.settings.partner_label, 'agent');
});

test('bad values are refused with a plain reason and change nothing', () => {
  const db = seed();
  for (const bad of [{ monthly_goal_inr: 'lots' }, { monthly_goal_inr: 5000 }, { monthly_goal_inr: 12.5 }, { partner_label: '<b>x</b>' }, { partner_label: '' }, { colour: 'red' }]) {
    const r = call(db, OP, 'PUT', {}, { businessId: 'biz', settings: bad });
    assert.equal(r.status, 422, JSON.stringify(bad));
    assert.ok(r.body.error.message.length > 10);
  }
  // one bad value in a patch means none of it is saved
  assert.equal(call(db, OP, 'PUT', {}, { businessId: 'biz', settings: { monthly_goal_inr: 3_00_00_000, partner_label: '1' } }).status, 422);
  assert.equal(settings.monthlyGoal(db, 'biz'), 1_00_00_000);
});

test('access: operator names a business, an admin is pinned to their own, everyone else is refused', () => {
  const db = seed();
  assert.equal(call(db, OP, 'GET', {}).status, 400);
  assert.equal(call(db, OP, 'GET', { businessId: 'nope' }).status, 404);
  const admin = { userId: 'a', role: 'business_admin', businessId: 'other' };
  call(db, admin, 'PUT', {}, { businessId: 'biz', settings: { partner_label: 'merchant' } });
  assert.equal(settings.get(db, 'other').partner_label, 'merchant', 'the admin changed their own business');
  assert.equal(settings.get(db, 'biz').partner_label, 'CSP', 'the business they named was untouched');
  for (const role of ['rm', 'standard_user', 'workspace_guest']) assert.equal(call(db, { userId: 'u', role, businessId: 'biz' }, 'GET', { businessId: 'biz' }).status, 403);
  assert.equal(call(db, null, 'GET', {}).status, 401);
});

test('a change is written to the activity log; saving the same value again is not', () => {
  const db = seed();
  call(db, OP, 'PUT', {}, { businessId: 'biz', settings: { monthly_goal_inr: 2_00_00_000 } });
  call(db, OP, 'PUT', {}, { businessId: 'biz', settings: { monthly_goal_inr: 2_00_00_000 } });
  const rows = activity.list(db, 'biz');
  assert.equal(rows.length, 1);
  assert.match(rows[0].summary, /Monthly commission goal.*20000000/);
});

test('the goal a business sets is the one Today measures against', () => {
  const db = seed();
  db.prepare("INSERT INTO forecast_daily (business_id, month, as_of, level, node_key, cum_txns, accrued_inr, projected_txns, projected_inr, computed_at) VALUES ('biz', 'Oct 2026', '2026-10-18', 'business', 'all', 0, 4500000, 0, 8500000, 1)").run();
  assert.equal(today.build(db, 'biz', NOW).month.status, 'behind');
  assert.equal(today.build(db, 'biz', NOW).month.gap_inr, 15_00_000);
  call(db, OP, 'PUT', {}, { businessId: 'biz', settings: { monthly_goal_inr: 80_00_000 } });
  const m = today.build(db, 'biz', NOW).month;
  assert.equal(m.target_inr, 80_00_000);
  assert.equal(m.status, 'on_track');
  assert.equal(m.gap_inr, 0);
});

test('the partner word is used in Today\'s own sentences', () => {
  const db = seed();
  db.prepare("INSERT INTO forecast_daily (business_id, month, as_of, level, node_key, cum_txns, accrued_inr, projected_txns, projected_inr, computed_at) VALUES ('biz', 'Oct 2026', '2026-10-18', 'business', 'all', 0, 4500000, 0, 8500000, 1)").run();
  db.prepare("INSERT INTO opportunity (business_id, as_of, lever_key, title, monthly_inr, realistic_inr, csp_count, basis, how, detail, computed_at) VALUES ('biz', '2026-10-18', 'k', 'Revive dormant', 900000, 400000, 120, 'data', 'Call them', '{}', 1)").run();
  assert.match(today.build(db, 'biz', NOW).actions[0].detail, /120 CSPs/);
  call(db, OP, 'PUT', {}, { businessId: 'biz', settings: { partner_label: 'agent' } });
  assert.match(today.build(db, 'biz', NOW).actions[0].detail, /120 agents/);
});

test('the RM plan overview reports the business\'s own goal', () => {
  const db = seed();
  call(db, OP, 'PUT', {}, { businessId: 'biz', settings: { monthly_goal_inr: 5_00_00_000 } });
  assert.equal(rmPlanRunner.overview(db, { businessId: 'biz', date: '2026-10-19' }).target.business_target_inr, 5_00_00_000);
  assert.equal(rmPlanRunner.overview(db, { businessId: 'other', date: '2026-10-19' }).target.business_target_inr, 1_00_00_000);
});

test('the monthly target line in the scheme message is on by default, and an operator can switch it off and on, but only with a yes or a no', () => {
  const db = seed();
  assert.equal(settings.get(db, 'biz').month_plan_in_digest, true);
  assert.equal(call(db, OP, 'PUT', {}, { businessId: 'biz', settings: { month_plan_in_digest: false } }).status, 200);
  assert.equal(settings.get(db, 'biz').month_plan_in_digest, false);
  assert.equal(call(db, OP, 'PUT', {}, { businessId: 'biz', settings: { month_plan_in_digest: 'true' } }).status, 200);
  assert.equal(settings.get(db, 'biz').month_plan_in_digest, true);
  assert.equal(call(db, OP, 'PUT', {}, { businessId: 'biz', settings: { month_plan_in_digest: 'maybe' } }).status, 422);
  assert.equal(settings.get(db, 'biz').month_plan_in_digest, true, 'a bad value changes nothing');
});
