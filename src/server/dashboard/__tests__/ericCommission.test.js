'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { openDb } = require('../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur } = require('../../entities/jobs/__tests__/helpers');
const dashboard = require('..');

function seedAction(
  db,
  {
    businessId,
    meId,
    monthKey = '2026-08',
    phase = 'month_start',
    loginDays = 10,
    loginTarget = 21,
    txnCount = 40,
    txnTarget = 100,
    eligible = 0,
    action = 'messaged',
    detail = null,
    createdAt,
  }
) {
  const id = crypto.randomUUID();
  const now = createdAt || Date.now();
  db.prepare(
    `INSERT INTO csp_rural_commission_action (
      id, business_id, micro_entrepreneur_id, month_key, phase, login_days, login_target,
      txn_count, txn_target, eligible, action, detail, created_at, created_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'seed')`
  ).run(id, businessId, meId, monthKey, phase, loginDays, loginTarget, txnCount, txnTarget, eligible ? 1 : 0, action, detail, now);
  return id;
}

function setup(db) {
  const businessId = seedBusiness(db);
  const actor = { role: 'business_admin', userId: 'admin-1', businessId };
  const meId = seedMicroEntrepreneur(db, businessId, { full_name: 'Abhimanyu Kumar Singh' });
  return { businessId, actor, meId };
}

// The two real Goals Eric's eligibility is actually judged against
// (ruralCommission/runner.js) — a distinct product_activity per metric, with
// a real target_value/progress_value so getEricCommissionSummary/Log's live
// join has something real to read.
function seedEricGoal(db, businessId, meId, { productRef, target, progress }) {
  // product_activity is shared across every CSP in a Business (UNIQUE on
  // business_id+external_ref) — reuse the existing row for this productRef
  // if a prior call already created it, same as the real app's own
  // productsRepo.upsert() would.
  const now = Date.now();
  const existing = db.prepare('SELECT id FROM product_activity WHERE business_id = ? AND external_ref = ?').get(businessId, productRef);
  const paId = existing ? existing.id : crypto.randomUUID();
  if (!existing) {
    db.prepare(
      `INSERT INTO product_activity (id, business_id, external_ref, name, kind, default_metric, default_unit, is_active, created_at, created_by, updated_at, updated_by)
       VALUES (?, ?, ?, ?, 'activity', 'txn_count', 'count', 1, ?, 'seed', ?, 'seed')`
    ).run(paId, businessId, productRef, productRef, now, now);
  }
  db.prepare(
    `INSERT INTO goal (
      id, business_id, external_ref, micro_entrepreneur_id, product_activity_id, title,
      goal_type, metric, target_value, unit, direction, period, starts_on, status,
      current_period_start, current_period_end, progress_value, progress_pct, pace_status,
      created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, ?, ?, 'monthly_recurring', 'txn_count', ?, 'count', 'increase', 'monthly', '2026-08-01', 'active', '2026-08-01', '2026-08-31', ?, ?, 'on_track', ?, 'seed', ?, 'seed')`
  ).run(crypto.randomUUID(), businessId, `G-${productRef}-${meId.slice(0, 6)}`, meId, paId, productRef, target, progress, Math.round((progress / target) * 100), now, now);
}

function seedEligibleEricGoals(db, businessId, meId, { eligible }) {
  seedEricGoal(db, businessId, meId, { productRef: 'login-days', target: 21, progress: eligible ? 25 : 10 });
  seedEricGoal(db, businessId, meId, { productRef: 'total-transactions', target: 100, progress: eligible ? 120 : 40 });
}

test('getEricCommissionSummary counts real rows for the given month, split by real outcome, plus a LIVE eligible count off the real current Goals', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId } = setup(db);
  const meId2 = seedMicroEntrepreneur(db, businessId, { full_name: 'Second CSP' });
  const meId3 = seedMicroEntrepreneur(db, businessId, { full_name: 'Third CSP' });
  const meId4 = seedMicroEntrepreneur(db, businessId, { full_name: 'Fourth CSP' });

  seedEligibleEricGoals(db, businessId, meId, { eligible: true });
  seedEligibleEricGoals(db, businessId, meId2, { eligible: false });
  seedAction(db, { businessId, meId, action: 'messaged' });
  seedAction(db, { businessId, meId: meId2, action: 'messaged' });
  seedAction(db, { businessId, meId: meId3, action: 'skipped_no_consent' });
  seedAction(db, { businessId, meId: meId4, action: 'send_failed' });

  const result = dashboard.getEricCommissionSummary(db, actor, { month: '2026-08' });
  assert.equal(result.dispatched, 4);
  assert.equal(result.messaged, 2);
  assert.equal(result.skipped, 1);
  assert.equal(result.failed, 1);
  assert.equal(result.eligible, 1);
  assert.equal(result.month, '2026-08');
});

test('getEricCommissionSummary only counts the requested month, not other months', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId } = setup(db);
  seedAction(db, { businessId, meId, monthKey: '2026-07', action: 'messaged' });
  seedAction(db, { businessId, meId, monthKey: '2026-08', action: 'send_failed' });

  const result = dashboard.getEricCommissionSummary(db, actor, { month: '2026-08' });
  assert.equal(result.dispatched, 1);
  assert.equal(result.failed, 1);
  assert.equal(result.messaged, 0);
});

test('getEricCommissionLog returns real per-CSP rows with recipient, real login/txn goal figures and eligibility', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId } = setup(db);
  seedEligibleEricGoals(db, businessId, meId, { eligible: true });
  seedAction(db, { businessId, meId, phase: 'month_end', action: 'messaged' });

  const result = dashboard.getEricCommissionLog(db, actor, { month: '2026-08' });
  assert.equal(result.data.length, 1);
  const row = result.data[0];
  assert.equal(row.phase, 'month_end');
  assert.equal(row.login_days, 25);
  assert.equal(row.login_target, 21);
  assert.equal(row.txn_count, 120);
  assert.equal(row.txn_target, 100);
  assert.equal(row.eligible, true);
  assert.equal(row.action, 'messaged');
  assert.equal(row.recipient.name, 'Abhimanyu Kumar Singh');
  assert.ok(row.dispatched_at);
});

// The real fix, 2026-09-04: a Sheet Sync bug had left EVERY row logged this
// month with wrong target numbers (a ₹42,328 commission figure read as a
// transaction-count target). The audit row itself never gets rewritten
// (that's real, deliberate, append-only history), but a human checking a
// CSP's status right now needs the TRUTH, not the mistake that was fixed —
// so the endpoint reads it fresh off the current Goal every time, not off
// whatever was frozen into the row when it was logged.
test('getEricCommissionLog shows the LIVE Goal figures, not the (possibly stale/wrong) numbers frozen into the row when it was logged', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId } = setup(db);
  // The row as it was actually logged — wrong, stale numbers (login_target
  // 21 correct, but txn_target a nonsensical 42328, and 0 achieved).
  seedAction(db, { businessId, meId, loginDays: 31, loginTarget: 21, txnCount: 0, txnTarget: 42328, eligible: 0, action: 'send_failed' });
  // The real Goal, as it stands right now (e.g. after the target-mapping bug
  // was fixed and re-synced) — genuinely eligible now, unlike the frozen row.
  seedEricGoal(db, businessId, meId, { productRef: 'login-days', target: 21, progress: 31 });
  seedEricGoal(db, businessId, meId, { productRef: 'total-transactions', target: 100, progress: 120 });

  const result = dashboard.getEricCommissionLog(db, actor, { month: '2026-08' });
  const row = result.data[0];
  assert.equal(row.login_days, 31);
  assert.equal(row.login_target, 21);
  assert.equal(row.txn_count, 120); // live, not the frozen 0
  assert.equal(row.txn_target, 100); // live, not the frozen 42328
  assert.equal(row.eligible, true); // recomputed live too, not the frozen `eligible: 0`
  // The historical record of what actually happened is untouched:
  assert.equal(row.action, 'send_failed');
});

test('getEricCommissionLog falls back to the row\'s own frozen figures when no live Goal exists for that CSP', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId } = setup(db);
  seedAction(db, { businessId, meId, loginDays: 5, loginTarget: 21, txnCount: 2, txnTarget: 50, eligible: 0, action: 'skipped_no_consent' });

  const result = dashboard.getEricCommissionLog(db, actor, { month: '2026-08' });
  const row = result.data[0];
  assert.equal(row.login_days, 5);
  assert.equal(row.login_target, 21);
  assert.equal(row.txn_count, 2);
  assert.equal(row.txn_target, 50);
  assert.equal(row.eligible, false);
});

test('getEricCommissionLog filters by status and by phase', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId } = setup(db);
  seedAction(db, { businessId, meId, phase: 'month_start', action: 'messaged' });
  const meId2 = seedMicroEntrepreneur(db, businessId, { full_name: 'Failed CSP' });
  seedAction(db, { businessId, meId: meId2, phase: 'month_end', action: 'send_failed', detail: 'smtp timeout' });

  const byStatus = dashboard.getEricCommissionLog(db, actor, { month: '2026-08', status: 'send_failed' });
  assert.equal(byStatus.data.length, 1);
  assert.equal(byStatus.data[0].recipient.name, 'Failed CSP');
  assert.equal(byStatus.data[0].detail, 'smtp timeout');

  const byPhase = dashboard.getEricCommissionLog(db, actor, { month: '2026-08', phase: 'month_start' });
  assert.equal(byPhase.data.length, 1);
  assert.equal(byPhase.data[0].recipient.name, 'Abhimanyu Kumar Singh');
});

test('getEricCommissionLog searches by real CSP name', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId } = setup(db);
  seedAction(db, { businessId, meId, action: 'messaged' });

  const found = dashboard.getEricCommissionLog(db, actor, { month: '2026-08', q: 'Abhimanyu' });
  assert.equal(found.data.length, 1);
  const notFound = dashboard.getEricCommissionLog(db, actor, { month: '2026-08', q: 'Nobody' });
  assert.equal(notFound.data.length, 0);
});

test('a business_admin never sees another Business\'s Eric commission activity', () => {
  const db = openDb(':memory:');
  const businessA = seedBusiness(db);
  const businessB = seedBusiness(db);
  const meA = seedMicroEntrepreneur(db, businessA, { full_name: 'InBusinessA' });
  const meB = seedMicroEntrepreneur(db, businessB, { full_name: 'InBusinessB' });
  seedAction(db, { businessId: businessA, meId: meA, action: 'messaged' });
  seedAction(db, { businessId: businessB, meId: meB, action: 'messaged' });

  const summary = dashboard.getEricCommissionSummary(db, { role: 'business_admin', userId: 'admin-a', businessId: businessA }, { month: '2026-08' });
  assert.equal(summary.dispatched, 1);

  const log = dashboard.getEricCommissionLog(db, { role: 'business_admin', userId: 'admin-a', businessId: businessA }, { month: '2026-08' });
  assert.equal(log.data.length, 1);
  assert.equal(log.data[0].recipient.name, 'InBusinessA');
});

test('an operator without a business_id gets a scope error, same as every other dashboard endpoint', () => {
  const db = openDb(':memory:');
  try {
    dashboard.getEricCommissionSummary(db, { role: 'operator', userId: 'op-1' }, {});
    assert.fail('expected a scope error to throw');
  } catch (err) {
    assert.equal(err.code, 'business_scope_required');
  }
});
