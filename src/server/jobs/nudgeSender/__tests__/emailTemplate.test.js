'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { buildEmailContent, buildEmailContentForNudge, buildInactivityContent, pickShape } = require('../emailTemplate');
const { openDb } = require('../../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity } = require('../../../entities/jobs/__tests__/helpers');

function baseGoal(overrides = {}) {
  return {
    id: 'G1',
    goal_type: 'monthly_recurring',
    pace_status: 'at_risk',
    progress_pct: 60,
    progress_value: 3,
    target_value: 5,
    unit: 'count',
    current_period_end: '2099-01-01', // far future so daysUntil() is stable/positive
    due_date: null,
    ...overrides,
  };
}

const me = { full_name: 'Ramesh' };
const product = { name: 'PMJDY', kind: 'product' };
const nudge = { cta: 'Complete a few more transactions today.' };

test('pickShape: monthly + achieved -> achieved', () => {
  const goal = baseGoal({ pace_status: 'achieved' });
  assert.equal(pickShape({ goal, product, focusPlan: null }), 'achieved');
});

test('pickShape: monthly + this goal is the slab-unlock focus -> slab_incentive', () => {
  const goal = baseGoal();
  const focusPlan = { focus_goal_id: 'G1', focus_reason: 'slab_unlock' };
  assert.equal(pickShape({ goal, product, focusPlan }), 'slab_incentive');
});

test('pickShape: monthly + focus plan points at a DIFFERENT goal -> plain monthly_progress', () => {
  const goal = baseGoal();
  const focusPlan = { focus_goal_id: 'G-other', focus_reason: 'slab_unlock' };
  assert.equal(pickShape({ goal, product, focusPlan }), 'monthly_progress');
});

test('pickShape: monthly, no focus plan -> monthly_progress', () => {
  const goal = baseGoal();
  assert.equal(pickShape({ goal, product, focusPlan: null }), 'monthly_progress');
});

test('pickShape: one_time + activity + due_date -> compliance_deadline', () => {
  const goal = baseGoal({ goal_type: 'one_time', due_date: '2099-01-01' });
  assert.equal(pickShape({ goal, product: { kind: 'activity' }, focusPlan: null }), 'compliance_deadline');
});

test('pickShape: one_time + product (not activity) -> onetime_progress', () => {
  const goal = baseGoal({ goal_type: 'one_time', due_date: '2099-01-01' });
  assert.equal(pickShape({ goal, product: { kind: 'product' }, focusPlan: null }), 'onetime_progress');
});

test('buildEmailContent: achieved shape has a congratulatory Hindi subject and 100% progress', () => {
  const goal = baseGoal({ pace_status: 'achieved' });
  const result = buildEmailContent({ me, goal, product, nudge, focusPlan: null });
  assert.equal(result.shape, 'achieved');
  assert.match(result.subject, /बधाई/);
  assert.match(result.html, /100%/);
  assert.match(result.text, /बधाई/);
});

test('buildEmailContent: slab_incentive pulls the ₹ amount and tier out of the focus plan\'s own rationale', () => {
  const goal = baseGoal();
  const focusPlan = {
    focus_goal_id: 'G1',
    focus_reason: 'slab_unlock',
    rationale: 'APY is 2 short of the Slab-1 threshold — closing that gap unlocks a ₹1,200/month DFS incentive (3 of 4 products already qualify).',
  };
  const result = buildEmailContent({ me, goal, product, nudge, focusPlan });
  assert.equal(result.shape, 'slab_incentive');
  assert.match(result.subject, /1,200/);
  assert.match(result.html, /Slab-1/);
  assert.match(result.text, /1,200/);
});

test('buildEmailContent: html is well-formed enough to render (doctype, closed body/html, no unescaped name)', () => {
  const goal = baseGoal();
  const dangerousMe = { full_name: 'Ramesh <script>alert(1)</script>' };
  const result = buildEmailContent({ me: dangerousMe, goal, product, nudge, focusPlan: null });
  assert.match(result.html, /^<!doctype html>/i);
  assert.match(result.html, /<\/body>\s*<\/html>$/i);
  assert.ok(!result.html.includes('<script>alert'));
  assert.match(result.html, /&lt;script&gt;/);
});

test('buildEmailContent: text fallback carries the same core Hindi content as the html', () => {
  const goal = baseGoal();
  const result = buildEmailContent({ me, goal, product, nudge, focusPlan: null });
  assert.ok(result.text.includes('टारगेट'));
  assert.ok(result.html.includes('टारगेट'));
  assert.ok(result.text.includes('Ramesh') || result.text.includes('रमेश'));
});

test('buildEmailContent: compliance_deadline names the actual gap and deadline', () => {
  const goal = baseGoal({ goal_type: 'one_time', due_date: '2099-06-15', current_period_end: '2099-06-15', progress_value: 2, target_value: 5 });
  const result = buildEmailContent({ me, goal, product: { kind: 'activity', name: 'KYC दस्तावेज़' }, nudge, focusPlan: null });
  assert.equal(result.shape, 'compliance_deadline');
  assert.ok(result.text.includes('अधूरा'));
});

// Eric integration (2026-08-27): buildEmailContentForNudge special-cases
// the CSP's real 'total-transactions' Goal inside a real month-start/
// month-end window, using Eric's own commission-eligibility email instead
// of the ordinary 5-shape system.

function seedRuralCommissionSetup(db, { loginDays = 10, loginTarget = 21, txnCount = 40, txnTarget = 100 } = {}) {
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { full_name: 'Ramesh' });
  const loginPaId = seedProductActivity(db, businessId, { external_ref: 'login-days', kind: 'activity', name: 'Login Days' });
  const txnPaId = seedProductActivity(db, businessId, { external_ref: 'total-transactions', kind: 'activity', name: 'Total Transactions' });

  function seedGoal(paId, targetValue, progressValue) {
    const id = crypto.randomUUID();
    const now = Date.now();
    db.prepare(
      `INSERT INTO goal (
        id, business_id, external_ref, micro_entrepreneur_id, product_activity_id, title,
        goal_type, metric, target_value, unit, direction, period, starts_on, status,
        progress_value, progress_pct, pace_status, created_at, created_by, updated_at, updated_by
      ) VALUES (?, ?, ?, ?, ?, 'g', 'monthly_recurring', 'txn_count', ?, 'count', 'increase', 'monthly', '2020-01-01', 'active', ?, 0, 'on_track', ?, 'seed', ?, 'seed')`
    ).run(id, businessId, `G-${id.slice(0, 8)}`, meId, paId, targetValue, progressValue, now, now);
    return id;
  }

  const loginGoalId = seedGoal(loginPaId, loginTarget, loginDays);
  const txnGoalId = seedGoal(txnPaId, txnTarget, txnCount);
  return { businessId, meId, loginGoalId, txnGoalId };
}

const MONTH_START = new Date(Date.UTC(2026, 7, 3));
const MID_MONTH = new Date(Date.UTC(2026, 7, 15));

test('buildEmailContentForNudge uses Eric\'s real commission email for the total-transactions Goal inside a real window', () => {
  const db = openDb(':memory:');
  const { businessId, meId, txnGoalId } = seedRuralCommissionSetup(db, { loginDays: 10, loginTarget: 21, txnCount: 40, txnTarget: 100 });
  const goal = { id: txnGoalId, goal_type: 'monthly_recurring', progress_value: 40, target_value: 100, pace_status: 'at_risk', unit: 'count' };
  const result = buildEmailContentForNudge(
    db,
    businessId,
    { me: { id: meId, full_name: 'Ramesh' }, goal, product: { external_ref: 'total-transactions', name: 'Total Transactions' } },
    MONTH_START
  );
  assert.equal(result.shape, 'rural_commission');
  assert.match(result.subject, /₹2,000/);
  assert.ok(result.ruralCommissionMeta);
  assert.equal(result.ruralCommissionMeta.phase, 'month_start');
});

test('buildEmailContentForNudge falls through to the ordinary shape system outside a real month-start/month-end window', () => {
  const db = openDb(':memory:');
  const { businessId, meId, txnGoalId } = seedRuralCommissionSetup(db);
  const goal = { id: txnGoalId, goal_type: 'monthly_recurring', progress_value: 40, target_value: 100, pace_status: 'at_risk', unit: 'count', current_period_end: '2099-01-01' };
  const result = buildEmailContentForNudge(db, businessId, { me: { id: meId, full_name: 'Ramesh' }, goal, product: { external_ref: 'total-transactions', name: 'Total Transactions' } }, MID_MONTH);
  assert.notEqual(result.shape, 'rural_commission');
});

test('buildEmailContentForNudge falls through when the Goal is NOT total-transactions', () => {
  const db = openDb(':memory:');
  const { businessId, meId, loginGoalId } = seedRuralCommissionSetup(db);
  const goal = { id: loginGoalId, goal_type: 'monthly_recurring', progress_value: 10, target_value: 21, pace_status: 'at_risk', unit: 'count', current_period_end: '2099-01-01' };
  const result = buildEmailContentForNudge(db, businessId, { me: { id: meId, full_name: 'Ramesh' }, goal, product: { external_ref: 'login-days', name: 'Login Days' } }, MONTH_START);
  assert.notEqual(result.shape, 'rural_commission');
});

test('buildEmailContentForNudge respects real dedup: already actioned this window falls through', () => {
  const db = openDb(':memory:');
  const { businessId, meId, txnGoalId } = seedRuralCommissionSetup(db);
  db.prepare(
    `INSERT INTO csp_rural_commission_action (
      id, business_id, micro_entrepreneur_id, month_key, phase, login_days, login_target,
      txn_count, txn_target, eligible, action, detail, created_at, created_by
    ) VALUES (?, ?, ?, '2026-08', 'month_start', 10, 21, 40, 100, 0, 'messaged', NULL, ?, 'seed')`
  ).run(crypto.randomUUID(), businessId, meId, Date.now());

  const goal = { id: txnGoalId, goal_type: 'monthly_recurring', progress_value: 40, target_value: 100, pace_status: 'at_risk', unit: 'count', current_period_end: '2099-01-01' };
  const result = buildEmailContentForNudge(db, businessId, { me: { id: meId, full_name: 'Ramesh' }, goal, product: { external_ref: 'total-transactions', name: 'Total Transactions' } }, MONTH_START);
  assert.notEqual(result.shape, 'rural_commission');
});

// E.Y.E.S integration (2026-09-07): buildEmailContentForNudge checks
// buildInactivityContent FIRST, ahead of Eric — real inactivity outranks
// commission eligibility. Real progress_event seeding matches
// jobs/inactivityControl/__tests__/runner.test.js's own helper exactly,
// since buildInactivityContent calls the SAME checkNewCheckpoint().

function seedInactivitySetup(db) {
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { full_name: 'Ramesh', email: 'ramesh@example.com' });
  db.prepare('UPDATE micro_entrepreneur SET email_opt_in = 1 WHERE id = ?').run(meId);
  const paId = seedProductActivity(db, businessId, { external_ref: 'pmjdy', kind: 'activity', name: 'PMJDY' });
  const goalId = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO goal (
      id, business_id, external_ref, micro_entrepreneur_id, product_activity_id, title,
      goal_type, metric, target_value, unit, direction, period, starts_on, status,
      progress_value, progress_pct, pace_status, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, ?, 'g', 'monthly_recurring', 'txn_count', 5, 'count', 'increase', 'monthly', '2020-01-01', 'active', 0, 0, 'on_track', ?, 'seed', ?, 'seed')`
  ).run(goalId, businessId, `G-${goalId.slice(0, 8)}`, meId, paId, now, now);
  return { businessId, meId, goalId };
}

function seedRealActivityDaysAgo(db, { businessId, goalId, meId, daysAgo, now = Date.now() }) {
  const DAY_MS = 24 * 60 * 60 * 1000;
  const at = now - daysAgo * DAY_MS;
  db.prepare(
    `INSERT INTO progress_event (
      id, business_id, goal_id, micro_entrepreneur_id, occurred_on, recorded_at, value, value_kind,
      unit, period_key, source, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, ?, ?, 1, 'delta', 'inr', 'lifetime', 'system_feed', ?, 'seed', ?, 'seed')`
  ).run(crypto.randomUUID(), businessId, goalId, meId, new Date(at).toISOString().slice(0, 10), at, at, at);
}

test('buildInactivityContent uses E.Y.E.S content for a sole-active-goal CSP with a real new checkpoint crossed', () => {
  const db = openDb(':memory:');
  const { businessId, meId, goalId } = seedInactivitySetup(db);
  const now = Date.now();
  seedRealActivityDaysAgo(db, { businessId, goalId, meId, daysAgo: 6, now });

  const goal = { id: goalId, business_id: businessId, goal_type: 'monthly_recurring', progress_value: 0, target_value: 5, pace_status: 'at_risk', unit: 'count' };
  const result = buildInactivityContent(db, businessId, { me: { id: meId, full_name: 'Ramesh' }, goal, focusPlan: null }, new Date(now));

  assert.ok(result, 'sole active Goal is a valid carrier');
  assert.equal(result.shape, 'eyes_inactivity');
  assert.ok(result.eyesMeta);
  assert.equal(result.eyesMeta.checkpointDays, 5);
  assert.equal(result.eyesMeta.daysInactive, 6);
  assert.equal(result.eyesMeta.escalated, true);
});

test('buildInactivityContent returns null when this Goal is not the ME\'s focus Goal AND they have more than one active Goal (not a valid carrier)', () => {
  const db = openDb(':memory:');
  const { businessId, meId, goalId } = seedInactivitySetup(db);
  // A second active Goal makes this ME's single-Goal "sole carrier" fallback invalid.
  const otherPaId = seedProductActivity(db, businessId, { external_ref: 'apy', kind: 'activity', name: 'APY' });
  db.prepare(
    `INSERT INTO goal (
      id, business_id, external_ref, micro_entrepreneur_id, product_activity_id, title,
      goal_type, metric, target_value, unit, direction, period, starts_on, status,
      progress_value, progress_pct, pace_status, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, ?, 'g2', 'monthly_recurring', 'txn_count', 5, 'count', 'increase', 'monthly', '2020-01-01', 'active', 0, 0, 'on_track', ?, 'seed', ?, 'seed')`
  ).run(crypto.randomUUID(), businessId, `G2-${crypto.randomUUID().slice(0, 8)}`, meId, otherPaId, Date.now(), Date.now());

  const now = Date.now();
  seedRealActivityDaysAgo(db, { businessId, goalId, meId, daysAgo: 6, now });

  const goal = { id: goalId, business_id: businessId, goal_type: 'monthly_recurring', progress_value: 0, target_value: 5, pace_status: 'at_risk', unit: 'count' };
  const result = buildInactivityContent(db, businessId, { me: { id: meId, full_name: 'Ramesh' }, goal, focusPlan: null }, new Date(now));
  assert.equal(result, null, 'no focus plan AND more than one active Goal — no unambiguous carrier');
});

test('buildInactivityContent returns null when no new checkpoint has been crossed', () => {
  const db = openDb(':memory:');
  const { businessId, meId, goalId } = seedInactivitySetup(db);
  const now = Date.now();
  seedRealActivityDaysAgo(db, { businessId, goalId, meId, daysAgo: 1, now }); // too recent

  const goal = { id: goalId, business_id: businessId, goal_type: 'monthly_recurring', progress_value: 0, target_value: 5, pace_status: 'at_risk', unit: 'count' };
  const result = buildInactivityContent(db, businessId, { me: { id: meId, full_name: 'Ramesh' }, goal, focusPlan: null }, new Date(now));
  assert.equal(result, null);
});

test('buildEmailContentForNudge checks E.Y.E.S BEFORE Eric — real inactivity outranks commission eligibility on the same Goal', () => {
  const db = openDb(':memory:');
  // total-transactions doubles as this ME's sole active Goal here (no login-days Goal seeded),
  // so it's a valid E.Y.E.S carrier AND would otherwise be Eric's real target Goal.
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { full_name: 'Ramesh', email: 'ramesh@example.com' });
  db.prepare('UPDATE micro_entrepreneur SET email_opt_in = 1 WHERE id = ?').run(meId);
  const paId = seedProductActivity(db, businessId, { external_ref: 'total-transactions', kind: 'activity', name: 'Total Transactions' });
  const goalId = crypto.randomUUID();
  const seededAt = Date.now();
  const now = MONTH_START.getTime(); // checkNewCheckpoint's "now" — activity must be seeded relative to THIS, not Date.now()
  db.prepare(
    `INSERT INTO goal (
      id, business_id, external_ref, micro_entrepreneur_id, product_activity_id, title,
      goal_type, metric, target_value, unit, direction, period, starts_on, status,
      progress_value, progress_pct, pace_status, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, ?, 'g', 'monthly_recurring', 'txn_count', 100, 'count', 'increase', 'monthly', '2020-01-01', 'active', 40, 0, 'on_track', ?, 'seed', ?, 'seed')`
  ).run(goalId, businessId, `G-${goalId.slice(0, 8)}`, meId, paId, seededAt, seededAt);
  seedRealActivityDaysAgo(db, { businessId, goalId, meId, daysAgo: 6, now });

  const goal = { id: goalId, business_id: businessId, goal_type: 'monthly_recurring', progress_value: 40, target_value: 100, pace_status: 'at_risk', unit: 'count' };
  const result = buildEmailContentForNudge(
    db,
    businessId,
    { me: { id: meId, full_name: 'Ramesh' }, goal, product: { external_ref: 'total-transactions', name: 'Total Transactions' }, focusPlan: null },
    MONTH_START
  );

  assert.equal(result.shape, 'eyes_inactivity');
  assert.ok(result.eyesMeta);
  assert.ok(!result.ruralCommissionMeta, 'E.Y.E.S wins — Eric never even gets checked');
});
