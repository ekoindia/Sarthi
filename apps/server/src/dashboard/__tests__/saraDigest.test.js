'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { openDb } = require('../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur } = require('../../entities/jobs/__tests__/helpers');
const dashboard = require('..');

function seedAction(db, { businessId, meId, dayKey = '2026-08-27', focusProduct = 'pmsby', action = 'messaged', detail = null, variantKey = 'v1', progressAtSend = 5, createdAt }) {
  const id = crypto.randomUUID();
  const now = createdAt || Date.now();
  db.prepare(
    `INSERT INTO csp_focus_digest_action (
      id, business_id, micro_entrepreneur_id, day_key, focus_product, action, detail,
      variant_key, progress_value_at_send, created_at, created_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'seed')`
  ).run(id, businessId, meId, dayKey, focusProduct, action, detail, variantKey, progressAtSend, now);
  return id;
}

function setup(db) {
  const businessId = seedBusiness(db);
  const actor = { role: 'business_admin', userId: 'admin-1', businessId };
  const meId = seedMicroEntrepreneur(db, businessId, { full_name: 'Abhimanyu Kumar Singh' });
  return { businessId, actor, meId };
}

test('getSaraDigestSummary counts real rows for the given day, split by real outcome', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId } = setup(db);
  const meId2 = seedMicroEntrepreneur(db, businessId, { full_name: 'Second CSP' });
  const meId3 = seedMicroEntrepreneur(db, businessId, { full_name: 'Third CSP' });
  const meId4 = seedMicroEntrepreneur(db, businessId, { full_name: 'Fourth CSP' });

  seedAction(db, { businessId, meId, action: 'messaged' });
  seedAction(db, { businessId, meId: meId2, action: 'messaged' });
  seedAction(db, { businessId, meId: meId3, action: 'skipped_no_consent' });
  seedAction(db, { businessId, meId: meId4, action: 'send_failed' });

  const result = dashboard.getSaraDigestSummary(db, actor, { date: '2026-08-27' });
  assert.equal(result.dispatched, 4);
  assert.equal(result.messaged, 2);
  assert.equal(result.skipped, 1);
  assert.equal(result.failed, 1);
  assert.equal(result.date, '2026-08-27');
});

test('getSaraDigestSummary only counts the requested day, not other days', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId } = setup(db);
  seedAction(db, { businessId, meId, dayKey: '2026-08-26', action: 'messaged' });
  seedAction(db, { businessId, meId, dayKey: '2026-08-27', action: 'send_failed' });

  const result = dashboard.getSaraDigestSummary(db, actor, { date: '2026-08-27' });
  assert.equal(result.dispatched, 1);
  assert.equal(result.failed, 1);
  assert.equal(result.messaged, 0);
});

test('getSaraDigestLog returns real per-CSP rows with recipient, focus product, variant and detail', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId } = setup(db);
  seedAction(db, { businessId, meId, focusProduct: 'pmsby', action: 'messaged', variantKey: 'v3', progressAtSend: 12 });

  const result = dashboard.getSaraDigestLog(db, actor, { date: '2026-08-27' });
  assert.equal(result.data.length, 1);
  const row = result.data[0];
  assert.equal(row.focus_product, 'pmsby');
  assert.equal(row.action, 'messaged');
  assert.equal(row.variant_key, 'v3');
  assert.equal(row.progress_value_at_send, 12);
  assert.equal(row.recipient.name, 'Abhimanyu Kumar Singh');
  assert.ok(row.dispatched_at);
});

test('getSaraDigestLog filters by status', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId } = setup(db);
  seedAction(db, { businessId, meId, action: 'messaged' });
  const meId2 = seedMicroEntrepreneur(db, businessId, { full_name: 'Failed CSP' });
  seedAction(db, { businessId, meId: meId2, action: 'send_failed', detail: 'smtp timeout' });

  const result = dashboard.getSaraDigestLog(db, actor, { date: '2026-08-27', status: 'send_failed' });
  assert.equal(result.data.length, 1);
  assert.equal(result.data[0].recipient.name, 'Failed CSP');
  assert.equal(result.data[0].detail, 'smtp timeout');
});

test('getSaraDigestLog searches by real CSP name', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId } = setup(db);
  seedAction(db, { businessId, meId, action: 'messaged' });

  const found = dashboard.getSaraDigestLog(db, actor, { date: '2026-08-27', q: 'Abhimanyu' });
  assert.equal(found.data.length, 1);
  const notFound = dashboard.getSaraDigestLog(db, actor, { date: '2026-08-27', q: 'Nobody' });
  assert.equal(notFound.data.length, 0);
});

test('a business_admin never sees another Business\'s SARA digest activity', () => {
  const db = openDb(':memory:');
  const businessA = seedBusiness(db);
  const businessB = seedBusiness(db);
  const meA = seedMicroEntrepreneur(db, businessA, { full_name: 'InBusinessA' });
  const meB = seedMicroEntrepreneur(db, businessB, { full_name: 'InBusinessB' });
  seedAction(db, { businessId: businessA, meId: meA, action: 'messaged' });
  seedAction(db, { businessId: businessB, meId: meB, action: 'messaged' });

  const summary = dashboard.getSaraDigestSummary(db, { role: 'business_admin', userId: 'admin-a', businessId: businessA }, { date: '2026-08-27' });
  assert.equal(summary.dispatched, 1);

  const log = dashboard.getSaraDigestLog(db, { role: 'business_admin', userId: 'admin-a', businessId: businessA }, { date: '2026-08-27' });
  assert.equal(log.data.length, 1);
  assert.equal(log.data[0].recipient.name, 'InBusinessA');
});

test('an operator without a business_id gets a scope error, same as every other dashboard endpoint', () => {
  const db = openDb(':memory:');
  try {
    dashboard.getSaraDigestSummary(db, { role: 'operator', userId: 'op-1' }, {});
    assert.fail('expected a scope error to throw');
  } catch (err) {
    assert.equal(err.code, 'business_scope_required');
  }
});

// csp_focus_digest_action has no target_value of its own (migrations 0030/0031's
// header) — getSaraDigestLog fills it in from the CSP's current csp_focus_plan.considered
// JSON (focusPlanner.js's own real per-goal record), keyed by product.
function seedFocusPlan(db, { businessId, meId, considered, focusGoalId = null }) {
  const now = Date.now();
  db.prepare(
    `INSERT INTO csp_focus_plan (
      id, business_id, micro_entrepreneur_id, version, status, planned_for, focus_goal_id,
      rationale, considered, last_planned_at, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, 1, 'verified', '2026-08-27', ?, 'seed', ?, ?, ?, 'seed', ?, 'seed')`
  ).run(crypto.randomUUID(), businessId, meId, focusGoalId, JSON.stringify(considered), now, now, now);
}

test('getSaraDigestLog attaches the real goal (target/progress) from the CSP\'s current focus plan', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId } = setup(db);
  seedAction(db, { businessId, meId, focusProduct: 'pmsby', action: 'messaged' });
  seedFocusPlan(db, {
    businessId,
    meId,
    considered: [
      { goal_id: 'g1', product: 'pmsby', progress_value: 3, target_value: 10 },
      { goal_id: 'g2', product: 'pmjjby', progress_value: 1, target_value: 5 },
    ],
  });

  const result = dashboard.getSaraDigestLog(db, actor, { date: '2026-08-27' });
  assert.equal(result.data.length, 1);
  assert.deepEqual(result.data[0].goal, { target_value: 10, progress_value: 3 });
});

test('getSaraDigestLog leaves goal null when the CSP has no current focus plan, or none of its considered entries match the sent product', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId } = setup(db);
  seedAction(db, { businessId, meId, focusProduct: 'pmsby', action: 'messaged' });

  const noPlan = dashboard.getSaraDigestLog(db, actor, { date: '2026-08-27' });
  assert.equal(noPlan.data[0].goal, null);

  seedFocusPlan(db, { businessId, meId, considered: [{ goal_id: 'g2', product: 'pmjjby', progress_value: 1, target_value: 5 }] });
  const noMatch = dashboard.getSaraDigestLog(db, actor, { date: '2026-08-27' });
  assert.equal(noMatch.data[0].goal, null);
});
