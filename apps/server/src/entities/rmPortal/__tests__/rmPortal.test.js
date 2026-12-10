'use strict';

// Real SQL against a real (in-memory) migrated DB. Covers the RM portal:
// auto-provisioning one login per distinct rm_name, the daily call list (scoped
// strictly to that RM's own assigned CSPs, reusing each Nudge's own real `why`
// as the call topic), and the revenue rollup (₹2,000/CSP/month commission
// eligibility vs. this RM's proportional share of the business's ₹1cr/month target).

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { openDb } = require('../../jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity, seedGoal } = require('../../jobs/__tests__/helpers');
const usersRepository = require('../../users/repository');
const password = require('../../users/password');
const repository = require('../repository');
const controller = require('../controller');

const TODAY = '2026-09-29';

function setRmName(db, meId, rmName) {
  db.prepare('UPDATE micro_entrepreneur SET rm_name = ? WHERE id = ?').run(rmName, meId);
}

function seedPlan(db, { businessId, goalId, meId, planFor = TODAY }) {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO agent_plan (
      id, business_id, goal_id, micro_entrepreneur_id, version, status, planned_for,
      rationale, recommended_channel, nudge_count_in_window, is_new_since_review,
      last_planned_at, acknowledged_at, acknowledged_by, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, 1, 'verified', ?, 'test', 'whatsapp', 0, 0, ?, ?, 'system:auto-ack-agent', ?, 'seed', ?, 'seed')`
  ).run(id, businessId, goalId, meId, planFor, now, now, now, now);
  return id;
}

function seedNudge(db, { businessId, planId, goalId, meId, what, why, priority = 'normal', scheduledFor = TODAY, status = 'planned' }) {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO nudge (
      id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta,
      scheduled_for, priority, language, status, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, ?, 'whatsapp', ?, ?, 'Call them today.', ?, ?, 'hi', ?, ?, 'seed', ?, 'seed')`
  ).run(id, businessId, planId, goalId, meId, what || 'Test message', why || 'Behind on target.', scheduledFor, priority, status, now, now);
  return id;
}

function seedRmCsp(db, businessId, { rmName, fullName, externalRef, phone }) {
  const meId = seedMicroEntrepreneur(db, businessId, { full_name: fullName, external_ref: externalRef, phone_e164: phone });
  setRmName(db, meId, rmName);
  const paId = seedProductActivity(db, businessId, { name: 'PMSBY', kind: 'product' });
  const goalId = seedGoal(db, businessId, meId, paId);
  const planId = seedPlan(db, { businessId, goalId, meId });
  const nudgeId = seedNudge(db, { businessId, planId, goalId, meId, why: `${fullName} needs a nudge.` });
  return { meId, goalId, planId, nudgeId };
}

// -- repository -----------------------------------------------------------

test('distinctRmNames returns every real rm_name on an active CSP, once each', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  seedRmCsp(db, businessId, { rmName: 'Vandana', fullName: 'Alice', externalRef: 'ME-1', phone: '+919000000001' });
  seedRmCsp(db, businessId, { rmName: 'Vandana', fullName: 'Bob', externalRef: 'ME-2', phone: '+919000000002' });
  seedRmCsp(db, businessId, { rmName: 'Shiwani', fullName: 'Carol', externalRef: 'ME-3', phone: '+919000000003' });

  const names = repository.distinctRmNames(db, businessId).sort();
  assert.deepEqual(names, ['Shiwani', 'Vandana']);
});

test('callListForRm only returns today\'s planned nudges for THIS rm_name\'s CSPs, using the nudge\'s own why as the topic', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const mine = seedRmCsp(db, businessId, { rmName: 'Vandana', fullName: 'Alice', externalRef: 'ME-1', phone: '+919000000001' });
  seedRmCsp(db, businessId, { rmName: 'Shiwani', fullName: 'Carol', externalRef: 'ME-3', phone: '+919000000003' });

  const rows = repository.callListForRm(db, { businessId, rmName: 'Vandana', dateStr: TODAY });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].me_id, mine.meId);
  assert.equal(rows[0].why, 'Alice needs a nudge.');
});

test('callListForRm never returns a nudge from an unacknowledged plan', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { full_name: 'Dave', external_ref: 'ME-4' });
  setRmName(db, meId, 'Vandana');
  const paId = seedProductActivity(db, businessId);
  const goalId = seedGoal(db, businessId, meId, paId);
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO agent_plan (
      id, business_id, goal_id, micro_entrepreneur_id, version, status, planned_for,
      rationale, recommended_channel, nudge_count_in_window, is_new_since_review,
      last_planned_at, acknowledged_at, acknowledged_by, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, 1, 'verified', ?, 'test', 'whatsapp', 0, 0, ?, NULL, NULL, ?, 'seed', ?, 'seed')`
  ).run(id, businessId, goalId, meId, TODAY, now, now, now);
  seedNudge(db, { businessId, planId: id, goalId, meId });

  const rows = repository.callListForRm(db, { businessId, rmName: 'Vandana', dateStr: TODAY });
  assert.equal(rows.length, 0);
});

test('commissionEligibilityForRm: eligible only once BOTH login-days and total-transactions goals are met', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { full_name: 'Eve', external_ref: 'ME-5' });
  setRmName(db, meId, 'Vandana');
  const loginPa = seedProductActivity(db, businessId, { external_ref: 'login-days', name: 'Login Days' });
  const txnPa = seedProductActivity(db, businessId, { external_ref: 'total-transactions', name: 'Total Transactions' });
  const loginGoalId = seedGoal(db, businessId, meId, loginPa, { external_ref: 'g-login' });
  const txnGoalId = seedGoal(db, businessId, meId, txnPa, { external_ref: 'g-txn' });
  db.prepare('UPDATE goal SET target_value = 21, progress_value = 21 WHERE id = ?').run(loginGoalId);
  db.prepare('UPDATE goal SET target_value = 100, progress_value = 50 WHERE id = ?').run(txnGoalId); // short

  const rows = repository.commissionEligibilityForRm(db, { businessId, rmName: 'Vandana' });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].eligible, false);

  db.prepare('UPDATE goal SET progress_value = 100 WHERE id = ?').run(txnGoalId);
  const rows2 = repository.commissionEligibilityForRm(db, { businessId, rmName: 'Vandana' });
  assert.equal(rows2[0].eligible, true);
});

// -- controller -------------------------------------------------------------

function seedAdmin(db, businessId) {
  const id = crypto.randomUUID();
  usersRepository.create(db, {
    id, businessId, role: 'business_admin', email: `admin-${id}@x.test`,
    passwordHash: password.hash('irrelevant'), actorId: 'seed',
  });
  return { role: 'business_admin', businessId, userId: id };
}

test('provisionAccounts (business_admin): creates one rm account per distinct rm_name, skips already-provisioned ones on a second call', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  seedRmCsp(db, businessId, { rmName: 'Vandana', fullName: 'Alice', externalRef: 'ME-1', phone: '+919000000001' });
  seedRmCsp(db, businessId, { rmName: 'Shiwani', fullName: 'Carol', externalRef: 'ME-3', phone: '+919000000003' });
  const admin = seedAdmin(db, businessId);

  const first = controller.provisionAccounts({ db, auth: admin });
  assert.equal(first.status, 201);
  assert.equal(first.body.created.length, 2);
  const names = first.body.created.map((c) => c.rm_name).sort();
  assert.deepEqual(names, ['Shiwani', 'Vandana']);
  // Plaintext password is real and usable to log in.
  const row = usersRepository.findByEmail(db, first.body.created[0].email);
  assert.equal(password.verify(first.body.created[0].password, row.password_hash), true);

  const second = controller.provisionAccounts({ db, auth: admin });
  assert.equal(second.status, 201);
  assert.equal(second.body.created.length, 0);
  assert.deepEqual(second.body.skipped_already_provisioned.sort(), ['Shiwani', 'Vandana']);
});

test('provisionAccounts is refused for anyone other than business_admin', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const res = controller.provisionAccounts({ db, auth: { role: 'standard_user', businessId, userId: 'u-1' } });
  assert.equal(res.status, 403);
});

function seedRmUser(db, businessId, rmName) {
  const id = crypto.randomUUID();
  usersRepository.create(db, {
    id, businessId, role: 'rm', email: `rm-${id}@x.test`,
    passwordHash: password.hash('irrelevant'), actorId: 'seed', rmName,
  });
  return { role: 'rm', businessId, userId: id };
}

test('callList: an RM only ever sees their own assigned CSPs, never another RM\'s', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  seedRmCsp(db, businessId, { rmName: 'Vandana', fullName: 'Alice', externalRef: 'ME-1', phone: '+919000000001' });
  seedRmCsp(db, businessId, { rmName: 'Shiwani', fullName: 'Carol', externalRef: 'ME-3', phone: '+919000000003' });
  const vandana = seedRmUser(db, businessId, 'Vandana');

  const res = controller.callList({ db, auth: vandana }, { date: TODAY });
  assert.equal(res.status, 200);
  assert.equal(res.body.call_count, 1);
  assert.equal(res.body.calls[0].name, 'Alice');
  assert.equal(res.body.calls[0].topic, 'Alice needs a nudge.');
});

test('callList is refused for a business_admin (this route is RM-only)', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const admin = seedAdmin(db, businessId);
  const res = controller.callList({ db, auth: admin }, {});
  assert.equal(res.status, 403);
});

function seedGrowth(db, businessId, { metric = 'commission', month, level, key, name, rm = null, revenue, comparator, status, rank = 1, provisional = 0 }) {
  db.prepare(
    `INSERT INTO growth_score (business_id, metric, month, level, node_key, node_name, parent_key, rm_name, revenue, baseline, comparator,
       growth_pct, delta, status, provisional, rank_in_parent, sibling_count, child_count, computed_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, 2, 1, 1)`
  ).run(businessId, metric, month, level, key, name, rm, revenue, comparator, comparator, comparator > 0 ? ((revenue - comparator) / comparator) * 100 : null, revenue - comparator, status, provisional, rank);
}

function setupTwoRms(db, businessId) {
  const loginPa = seedProductActivity(db, businessId, { external_ref: 'login-days', name: 'Login Days' });
  const txnPa = seedProductActivity(db, businessId, { external_ref: 'total-transactions', name: 'Total Transactions' });
  for (const [rm, ref] of [['Vandana', 'ME-1'], ['Shiwani', 'ME-2']]) {
    const meId = seedMicroEntrepreneur(db, businessId, { full_name: `CSP ${ref}`, external_ref: ref });
    setRmName(db, meId, rm);
    const l = seedGoal(db, businessId, meId, loginPa, { external_ref: `g-login-${ref}` });
    const t = seedGoal(db, businessId, meId, txnPa, { external_ref: `g-txn-${ref}` });
    db.prepare('UPDATE goal SET target_value = 21, progress_value = 21 WHERE id = ?').run(l);
    db.prepare('UPDATE goal SET target_value = 100, progress_value = 100 WHERE id = ?').run(t);
  }
}

test('revenue: reports the real RM commission from growth scoring (not a per-CSP placeholder), against a book-size share of the 1cr target', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  setupTwoRms(db, businessId);
  const vandana = seedRmUser(db, businessId, 'Vandana');

  seedGrowth(db, businessId, { month: 'Aug-26', level: 'rm', key: 'Vandana', name: 'Vandana', revenue: 2_000_000, comparator: 2_500_000, status: 'degrow', rank: 2 });
  seedGrowth(db, businessId, { month: 'Aug-26', level: 'rm', key: 'Shiwani', name: 'Shiwani', revenue: 3_000_000, comparator: 2_500_000, status: 'grow', rank: 1 });
  seedGrowth(db, businessId, { month: 'Aug-26', level: 'business', key: 'business', name: 'Whole business', revenue: 5_000_000, comparator: 5_000_000, status: 'stable' });
  seedGrowth(db, businessId, { month: 'Aug-26', level: 'csp', key: 'ME-1', name: 'CSP ME-1', rm: 'Vandana', revenue: 2_000_000, comparator: 2_500_000, status: 'degrow' });
  // live activity, newest month is the open one
  seedGrowth(db, businessId, { metric: 'activity', month: 'Oct-26', level: 'rm', key: 'Vandana', name: 'Vandana', revenue: 900, comparator: 1000, status: 'degrow', provisional: 1 });
  db.prepare("INSERT INTO growth_escalation (id, business_id, metric, level, node_key, node_name, rm_name, ledger, opened_at, last_seen_at) VALUES ('e1', ?, 'commission', 'csp', 'ME-1', 'CSP ME-1', 'Vandana', '{}', 1, 1)").run(businessId);

  const res = controller.revenue({ db, auth: vandana });
  assert.equal(res.status, 200);
  const b = res.body;
  assert.equal(b.csp_count, 1);
  assert.equal(b.proportional_target_inr, controller.BUSINESS_MONTHLY_TARGET_INR / 2);
  assert.equal(b.commission.month, 'Aug-26');
  assert.equal(b.commission.revenue_inr, 2_000_000);
  assert.equal(b.commission.status, 'degrow');
  assert.equal(b.commission.rank, 2);
  assert.equal(b.commission.rank_of, 2);
  assert.equal(b.commission.business_revenue_inr, 5_000_000);
  assert.equal(b.commission.target_progress_pct, 40); // 20 lakh of a 50 lakh share
  assert.equal(b.activity.provisional, true);
  assert.equal(b.activity.transactions, 900);
  assert.equal(b.declining_two_months_count, 1);
  assert.equal(b.csps[0].declining_two_months, true);
  assert.equal(b.rural_commission_eligible_count, 1);
  assert.equal(b.current_month_revenue_inr, undefined, 'the old Rs 2,000 placeholder is gone');
});

test('revenue: before growth scoring has ever run, commission and activity are null — never an invented number', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  setupTwoRms(db, businessId);
  const res = controller.revenue({ db, auth: seedRmUser(db, businessId, 'Vandana') });
  assert.equal(res.status, 200);
  assert.equal(res.body.commission, null);
  assert.equal(res.body.activity, null);
});

test('callList: each call carries the real commission trend of the CSP and whether it has declined two months running', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  seedRmCsp(db, businessId, { rmName: 'Vandana', fullName: 'Asha', externalRef: 'ME-9', phone: '+919000000001' });
  seedGrowth(db, businessId, { month: 'Aug-26', level: 'csp', key: 'ME-9', name: 'Asha', rm: 'Vandana', revenue: 100, comparator: 500, status: 'degrow' });
  db.prepare("INSERT INTO growth_escalation (id, business_id, metric, level, node_key, node_name, rm_name, ledger, opened_at, last_seen_at) VALUES ('e2', ?, 'commission', 'csp', 'ME-9', 'Asha', 'Vandana', '{}', 1, 1)").run(businessId);

  const res = controller.callList({ db, auth: seedRmUser(db, businessId, 'Vandana') }, { date: TODAY });
  assert.equal(res.body.calls.length, 1);
  assert.equal(res.body.calls[0].commission_status, 'degrow');
  assert.equal(res.body.calls[0].declining_two_months, true);
});

test('plan: an RM reads only their own generated plan (with a Sunday saying why), and records outcomes only on their own calls', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const vandana = seedRmUser(db, businessId, 'Vandana');
  const shiwani = seedRmUser(db, businessId, 'Shiwani');
  const day = '2026-10-08';
  db.prepare(
    `INSERT INTO rm_day_target (business_id, plan_date, rm_name, is_working_day, day_note, working_days_in_month, working_days_left, monthly_target_inr, monthly_target_txns,
       mtd_txns, est_mtd_inr, daily_target_txns, daily_target_inr, csp_count, calls_planned, potential_inr, generated_at) VALUES (?, ?, 'Vandana', 1, NULL, 26, 21, 5000000, 160000, 900, 27000, 7900, 237000, 181, 1, 5000, 1)`
  ).run(businessId, day);
  db.prepare(
    `INSERT INTO rm_daily_plan (id, business_id, plan_date, rm_name, external_ref, csp_name, phone, rank, priority, daily_target_txns, daily_target_inr, recoverable_inr, reasons, talk_points, opening_line, generated_at)
     VALUES ('p1', ?, ?, 'Vandana', 'X1', 'Asha', '+919000000001', 1, 'urgent', 12, 360, 5000, '["No transactions this month"]', '["Check the terminal"]', 'Namaste Asha ji', 1)`
  ).run(businessId, day);

  const res = controller.plan({ db, auth: vandana }, { date: day });
  assert.equal(res.status, 200);
  assert.equal(res.body.is_working_day, true);
  assert.equal(res.body.target.daily_target_txns, 7900);
  assert.equal(res.body.calls[0].talk_points[0], 'Check the terminal');

  assert.equal(controller.plan({ db, auth: shiwani }, { date: day }).body.calls.length, 0, 'another RM sees none of it');
  const sunday = controller.plan({ db, auth: vandana }, { date: '2026-10-11' });
  assert.equal(sunday.body.is_working_day, false);
  assert.equal(sunday.body.rest_reason, 'Sunday');
  assert.equal(sunday.body.next_working_day, '2026-10-12');

  assert.equal(controller.planOutcome({ db, auth: shiwani }, { id: 'p1', status: 'done' }).status, 404);
  assert.equal(controller.planOutcome({ db, auth: vandana }, { id: 'p1', status: 'bogus' }).status, 422);
  assert.equal(controller.planOutcome({ db, auth: vandana }, { id: 'p1', status: 'promised', note: 'tomorrow' }).status, 200);
  assert.equal(controller.plan({ db, auth: vandana }, { date: day }).body.calls[0].status, 'promised');
});

test('provisioning with an admin-typed password: RMs sign in with their NAME; a wrong password, a short one, or an ambiguous name does not work', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  seedRmCsp(db, businessId, { rmName: 'Vandana', fullName: 'A', externalRef: 'ME-1', phone: '+919000000001' });
  seedRmCsp(db, businessId, { rmName: 'Shiwani', fullName: 'B', externalRef: 'ME-2', phone: '+919000000002' });
  const admin = seedAdmin(db, businessId);
  const usersController = require('../../users/controller');

  assert.equal(controller.provisionAccounts({ db, auth: admin }, { password: 'abc' }).status, 422);
  const res = controller.provisionAccounts({ db, auth: admin }, { password: 'Secret1' });
  assert.equal(res.status, 201);
  assert.deepEqual(res.body.created.map((c) => c.username).sort(), ['Shiwani', 'Vandana']);
  assert.equal(res.body.created[0].password, null, 'the typed password is not echoed back');

  const ok = usersController.login({ db }, { email: 'vandana', password: 'Secret1' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.actor.role, 'rm');
  assert.equal(usersController.login({ db }, { email: 'Vandana', password: 'wrong' }).status, 401);
  assert.equal(usersController.login({ db }, { email: 'Nobody', password: 'Secret1' }).status, 401);
  // a business admin cannot be reached by a bare name
  assert.equal(usersController.login({ db }, { email: 'admin', password: 'Secret1' }).status, 401);

  // two active RMs with the same name in different businesses -> ambiguous, refuses rather than guessing
  const other = seedBusiness(db);
  seedRmCsp(db, other, { rmName: 'Vandana', fullName: 'C', externalRef: 'ME-3', phone: '+919000000003' });
  controller.provisionAccounts({ db, auth: seedAdmin(db, other) }, { password: 'Secret1' });
  assert.equal(usersController.login({ db }, { email: 'Vandana', password: 'Secret1' }).status, 401);
});

test('an Operator (no business of their own) can provision RM logins by naming the business; an unknown business is refused', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  seedRmCsp(db, businessId, { rmName: 'Vandana', fullName: 'A', externalRef: 'ME-1', phone: '+919000000001' });
  const operator = { role: 'operator', userId: 'op-1', businessId: null };
  assert.equal(controller.provisionAccounts({ db, auth: operator }, { password: 'Secret1' }).status, 403, 'must name a business');
  assert.equal(controller.provisionAccounts({ db, auth: operator }, { password: 'Secret1', businessId: 'nope' }).status, 404);
  const res = controller.provisionAccounts({ db, auth: operator }, { password: 'Secret1', businessId });
  assert.equal(res.status, 201);
  assert.equal(res.body.created[0].username, 'Vandana');
  assert.equal(controller.provisionAccounts({ db, auth: { role: 'standard_user', userId: 'x', businessId } }, {}).status, 403);
});

test('an admin can list RM logins (names only) and set a new password; the old one stops working, the new one works, and only that RM changes', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  seedRmCsp(db, businessId, { rmName: 'Vandana', fullName: 'A', externalRef: 'ME-1', phone: '+919000000001' });
  seedRmCsp(db, businessId, { rmName: 'Shiwani', fullName: 'B', externalRef: 'ME-2', phone: '+919000000002' });
  const admin = seedAdmin(db, businessId);
  const usersController = require('../../users/controller');
  controller.provisionAccounts({ db, auth: admin }, { password: 'First1' });

  const list = controller.listAccounts({ db, auth: admin }, {});
  assert.deepEqual(list.body.accounts.map((a) => a.username), ['Shiwani', 'Vandana']);
  assert.ok(!JSON.stringify(list.body).includes('hash'), 'never exposes a password or hash');

  assert.equal(controller.resetPassword({ db, auth: admin }, { rm_name: 'Vandana', password: 'abc' }).status, 422);
  assert.equal(controller.resetPassword({ db, auth: admin }, { rm_name: 'Nobody', password: 'Second2' }).status, 404);
  assert.equal(controller.resetPassword({ db, auth: admin }, { rm_name: 'Vandana', password: 'Second2' }).status, 200);

  assert.equal(usersController.login({ db }, { email: 'Vandana', password: 'First1' }).status, 401);
  assert.equal(usersController.login({ db }, { email: 'Vandana', password: 'Second2' }).status, 200);
  assert.equal(usersController.login({ db }, { email: 'Shiwani', password: 'First1' }).status, 200, 'other RMs untouched');
  assert.equal(controller.resetPassword({ db, auth: { role: 'rm', userId: 'x', businessId } }, { rm_name: 'Vandana', password: 'Third33' }).status, 403, 'an RM cannot reset passwords');
});

test('history, my-CSPs and one CSP history: scoped to the RM, with outcomes, notes and the month tally', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  seedRmCsp(db, businessId, { rmName: 'Vandana', fullName: 'Asha', externalRef: 'ME-1', phone: '+919000000001' });
  seedRmCsp(db, businessId, { rmName: 'Shiwani', fullName: 'Bala', externalRef: 'ME-2', phone: '+919000000002' });
  const vandana = seedRmUser(db, businessId, 'Vandana');
  const row = (id, date, ref, rm, status, note, rank = 1) =>
    db.prepare(
      `INSERT INTO rm_daily_plan (id, business_id, plan_date, rm_name, external_ref, csp_name, phone, rank, priority, daily_target_txns, daily_target_inr, recoverable_inr, reasons, talk_points, opening_line, status, note, outcome_at, generated_at)
       VALUES (?, ?, ?, ?, ?, ?, '+91', ?, 'urgent', 0, 0, 0, '["Earnings below usual"]', '[]', '', ?, ?, 1, 1)`
    ).run(id, businessId, date, rm, ref, `csp ${ref}`, rank, status, note);
  const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
  const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
  row('h1', yesterday, 'ME-1', 'Vandana', 'done', 'will increase');
  row('h2', yesterday, 'ME-9', 'Vandana', 'unreachable', null, 2);
  row('h3', today, 'ME-1', 'Vandana', 'open', null);
  row('h4', yesterday, 'ME-2', 'Shiwani', 'done', 'someone elses call');

  const h = controller.history({ db, auth: vandana }, {});
  assert.equal(h.status, 200);
  assert.deepEqual(h.body.days.map((d) => d.date), [today, yesterday]);
  const y = h.body.days.find((d) => d.date === yesterday);
  assert.deepEqual([y.total, y.spoke, y.unreachable], [2, 1, 1]);
  assert.equal(y.calls[0].note, 'will increase');
  assert.ok(!JSON.stringify(h.body).includes("someone else"), 'never other RM calls');

  const list = controller.csps({ db, auth: vandana });
  assert.deepEqual(list.body.csps.map((c) => c.external_ref), ['ME-1']);
  assert.deepEqual(list.body.csps[0].last_contact, { date: yesterday, status: 'done', note: 'will increase' });

  const one = controller.cspDetail({ db, auth: vandana }, { ref: 'ME-1' });
  assert.equal(one.body.history.length, 2);
  assert.equal(controller.cspDetail({ db, auth: vandana }, { ref: 'ME-2' }).status, 404, 'a CSP of another RM is not visible');
  assert.equal(controller.history({ db, auth: seedAdmin(db, businessId) }, {}).status, 403);
});
