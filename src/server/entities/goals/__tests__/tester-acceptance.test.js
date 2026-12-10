'use strict';

// Independent acceptance-criteria verification for the Goals (C2) CRUD module,
// written by the Tester role — separate from the implementer's own unit tests
// (controller/repository/validation/http.test.js) AND separate from the
// implementer's own `acceptance.test.js` (committed alongside the feature in
// 9a7d9ff, not written independently by this role). Maps directly to the
// NUMBERED acceptance criteria in docs/functional-spec.md §4.7 ("Measurable
// Goals" AC1-AC6) and the cross-cutting criteria in §10 that apply to this
// entity, plus the wire-contract rules in docs/api-contract.md §4.
//
// This file does not re-derive every scenario the implementer's acceptance.test.js
// already covers (AC1/AC2/AC4/AC5/AC6/CC1/CC4 persistence-level checks) — see
// docs/tracks/entities-goals/test-report.md for which criteria those cover and
// which this file adds independently, most notably CC3 (dependent-count
// confirmation on deactivate), which no existing test in this module exercises.

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../db');
const controller = require('../controller');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity } = require('./helpers');

function setup() {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { external_ref: 'ME-1' });
  const paId = seedProductActivity(db, businessId, { external_ref: 'PA-1' });
  return { db, businessId, meId, paId };
}

function adminCtx(db, businessId) {
  return { db, auth: { role: 'business_admin', userId: 'admin-1', businessId } };
}

function goalBody(meId, paId, overrides = {}) {
  return {
    external_ref: 'G-1',
    micro_entrepreneur_id: meId,
    product_activity_id: paId,
    title: 'Aug GTV target',
    goal_type: 'monthly_recurring',
    metric: 'txn_value',
    target_value: 50000,
    unit: 'inr',
    ...overrides,
  };
}

// --- CC3 ---------------------------------------------------------------
// functional-spec §10: "Deactivating any object with downstream dependents
// (... Goal -> in-flight agent plan) always surfaces a dependent-count
// confirmation before the action completes, and never silently orphans an
// in-flight agent plan." The Businesses module (docs/tracks/entities-businesses)
// implements this as a two-step preview-then-confirm=true flow on DELETE. This
// module's DELETE (controller.remove) takes no `confirm` parameter at all and
// cancels unconditionally on the first call — verified here as a real,
// currently-unmet gap against CC3, not assumed away.
//
// controller.create() now fires a real, immediate Plan for every newly-created
// active Goal on its own (see controller.js#planNewGoalNow) — so this test no
// longer needs to seed a fake agent_plan row by hand; the Goal already has a
// real one by the time `created` comes back.
test('CC3: deactivating a Goal with an in-flight agent plan does NOT surface a dependent-count confirmation (gap)', () => {
  const { db, businessId, meId, paId } = setup();
  const created = controller.create(adminCtx(db, businessId), goalBody(meId, paId)).body;

  const planBefore = db.prepare('SELECT status FROM agent_plan WHERE goal_id = ? AND superseded_by IS NULL').get(created.id);
  assert.ok(planBefore, 'the Goal should already have a real, current Plan from creation');

  // No confirm=true is passed (mirroring how a first, un-confirmed DELETE call
  // would arrive from a UI) — the Businesses module would return a preview with
  // `confirmation_required: true` and dependent counts at this point instead of
  // performing the action.
  const removed = controller.remove(adminCtx(db, businessId), created.id, {});
  assert.equal(removed.status, 200);
  assert.equal(removed.body.status, 'cancelled');
  assert.equal(
    'confirmation_required' in removed.body,
    false,
    'expected no confirmation_required field — this documents the CC3 gap, not a pass'
  );

  // The agent_plan row is left exactly as it was, pointing at a now-cancelled
  // Goal, with no flag or cascade recorded anywhere in this module — "never
  // silently orphans an in-flight agent plan" is not actually enforced.
  const planAfter = db.prepare('SELECT status FROM agent_plan WHERE goal_id = ? AND superseded_by IS NULL').get(created.id);
  assert.equal(planAfter.status, planBefore.status, 'agent_plan is left unflagged, exactly as it was, after its Goal was cancelled');
});

// --- AC4 (independent re-verification, extra angle) -------------------------
// The implementer's own acceptance.test.js verifies the create-time and
// patch-into-collision cases. This adds the case where the *first* Goal is
// paused (not active) — a second create for the same triple must then be
// allowed, since the uniqueness guard is scoped to *active* goals only
// (migrations/0002_entities_goals.sql `ux_goal_active_triple`).
test('AC4: a second Goal for the same ME+Product/Activity+Metric IS allowed once the first is no longer active', () => {
  const { db, businessId, meId, paId } = setup();
  const first = controller.create(adminCtx(db, businessId), goalBody(meId, paId, { external_ref: 'G-1' })).body;
  const paused = controller.patch(adminCtx(db, businessId), first.id, { status: 'paused' });
  assert.equal(paused.status, 200);

  const second = controller.create(adminCtx(db, businessId), goalBody(meId, paId, { external_ref: 'G-2' }));
  assert.equal(second.status, 201);
});

// --- AC6 (independent re-verification, extra angle) --------------------------
// The implementer's acceptance.test.js checks the five dimensions are present
// on create. This adds the same check after a PATCH and after status changes
// to paused, since AC6 is phrased as a standing "detail view" requirement, not
// just a create-time one.
test('AC6: all five measurable dimensions remain present after PATCH and status changes', () => {
  const { db, businessId, meId, paId } = setup();
  const created = controller.create(
    adminCtx(db, businessId),
    goalBody(meId, paId, { baseline_value: 40000, baseline_as_of: '2026-07-31' })
  ).body;

  const patched = controller.patch(adminCtx(db, businessId), created.id, { target_value: 60000 }).body;
  for (const field of ['metric', 'target_value', 'unit', 'period', 'baseline_value']) {
    assert.ok(field in patched, `expected ${field} on the patched Goal response`);
  }
  assert.equal(patched.target_value, 60000);

  const paused = controller.patch(adminCtx(db, businessId), created.id, { status: 'paused' }).body;
  for (const field of ['metric', 'target_value', 'unit', 'period', 'baseline_value']) {
    assert.ok(field in paused, `expected ${field} on the paused Goal response`);
  }
});

// --- Supporting wire-contract check (api-contract §4) -----------------------
// "422 if goal_type=monthly_recurring and due_date is set (or the reverse)".
// The implementer's tests cover the missing-due_date-for-one_time case; this
// adds the reverse (due_date supplied for a monthly_recurring goal).
test('create is 422 when due_date is supplied for a monthly_recurring goal', () => {
  const { db, businessId, meId, paId } = setup();
  const result = controller.create(
    adminCtx(db, businessId),
    goalBody(meId, paId, { goal_type: 'monthly_recurring', due_date: '2099-01-01' })
  );
  assert.equal(result.status, 422);
  assert.ok(result.body.error.field_errors.some((e) => e.field === 'due_date'));
});

// --- Supporting wire-contract check (api-contract §4) -----------------------
// "422 ... if unit is incompatible with metric" — independent check using a
// metric/unit pair not exercised by the implementer's own validation.test.js.
test('create is 422 when unit is incompatible with metric (doc_submitted + inr)', () => {
  const { db, businessId, meId, paId } = setup();
  const paDocs = seedProductActivity(db, businessId, {
    external_ref: 'PA-DOCS',
    default_metric: 'doc_submitted',
    default_unit: 'count',
  });
  const result = controller.create(
    adminCtx(db, businessId),
    goalBody(meId, paDocs, {
      external_ref: 'G-DOCS',
      goal_type: 'one_time',
      metric: 'doc_submitted',
      unit: 'inr',
      due_date: '2099-01-01',
    })
  );
  assert.equal(result.status, 422);
  assert.ok(result.body.error.field_errors.some((e) => e.field === 'unit'));
});

// --- AC2 (independent re-verification of the "no scheduler" finding) --------
// Confirms — independently of the implementer's own framing — that nothing in
// this module transitions a Goal to `missed` once its due_date has passed.
// This is expected (no scheduler is part of a CRUD module) but is asserted
// explicitly here as a real, currently-unmet gap against the full AC2 text,
// not silently assumed.
test('AC2: a one_time Goal past its due_date is NOT auto-transitioned to missed by anything in this module', () => {
  const { db, businessId, meId, paId } = setup();
  // Create with a valid future due_date (required at creation), then move the
  // due_date into the past directly at the DB layer to simulate time passing —
  // this module has no cron/background job to react to that, so the status
  // must remain whatever it was (active).
  const created = controller.create(
    adminCtx(db, businessId),
    goalBody(meId, paId, {
      goal_type: 'one_time',
      metric: 'doc_submitted',
      unit: 'count',
      due_date: '2099-01-01',
    })
  ).body;
  db.prepare("UPDATE goal SET due_date = '2020-01-01' WHERE id = ?").run(created.id);

  const fetched = controller.get(adminCtx(db, businessId), created.id);
  assert.equal(fetched.body.due_date, '2020-01-01');
  assert.equal(fetched.body.status, 'active', 'no scheduler exists in this module to flip status to missed');
});
