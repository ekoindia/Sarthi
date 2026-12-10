'use strict';

// Acceptance-criteria mapping for the Goals CRUD module, per
// docs/specs/functional-spec.md §4.7 (AC1-AC6) and the api-contract §4 wire rules that
// implement them. AC1/AC3 (growth_pct baseline mode, deferred period-effective
// target changes) reference bulk-upload/business-configured fields not present in
// the frozen migration schema for this entity (see NOTE below) — flagged as N/A to
// this module rather than silently skipped.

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

// AC1 (partial — see NOTE): `docs/architecture/data-model.md` §1.4's `baseline_value`/
// `baseline_as_of` are present in the schema, but the CSV-only `baseline_mode:
// growth_pct` business-configuration described in functional-spec §4.2/§4.4 has no
// column in db/migrations/0002_entities_goals.sql (frozen, owned by the db-schema
// track) — this module cannot compute a growth-% effective target. What IS in
// scope and verified here: a Goal created without a resolvable baseline simply
// persists `baseline_value: null` rather than silently fabricating a number.
test('AC1 (schema subset): creating a Goal with no baseline data does not fabricate a target', () => {
  const { db, businessId, meId, paId } = setup();
  const result = controller.create(adminCtx(db, businessId), {
    external_ref: 'G-1',
    micro_entrepreneur_id: meId,
    product_activity_id: paId,
    title: 'Aug GTV target',
    goal_type: 'monthly_recurring',
    metric: 'txn_value',
    target_value: 50000,
    unit: 'inr',
  });
  assert.equal(result.status, 201);
  assert.equal(result.body.baseline_value, null);
  assert.equal(result.body.target_value, 50000);
});

// AC2: a one_time Goal past its deadline is not auto-transitioned by this module
// (no scheduler exists here — that is agent-engine/dashboard-rollup territory,
// data-architecture §1.4.1 "written inside the same transaction that recomputes
// the Goal's rollup", owned by the Achievements module). What this module DOES
// guarantee: a one_time Goal's `due_date` must be a future date at creation, so an
// already-expired Goal can never be created in the first place.
test('AC2 (creation guard only): a one_time Goal cannot be created with a past or today due_date', () => {
  const { db, businessId, meId, paId } = setup();
  const result = controller.create(adminCtx(db, businessId), {
    external_ref: 'G-EXPIRED',
    micro_entrepreneur_id: meId,
    product_activity_id: paId,
    title: 'Already late',
    goal_type: 'one_time',
    metric: 'doc_submitted',
    target_value: 1,
    unit: 'count',
    due_date: '2020-01-01',
  });
  assert.equal(result.status, 422);
  assert.ok(result.body.error.field_errors.some((e) => e.field === 'due_date'));
});

// AC3: not applicable — no bulk-upload endpoint exists in this module (out of
// scope for this track's CRUD-only mandate, matching the Businesses track's
// precedent, docs/product/tracks/entities-businesses/test-report.md AC3/AC4). Retroactive
// target-change scheduling is a bulk-upload-diff-preview behavior with nothing to
// exercise via manual CRUD.
test('AC3: N/A — no bulk-upload endpoint in this CRUD-only module', () => {
  assert.equal(true, true);
});

// AC4: duplicate-active-Goal guard, both on create and on an update that would
// reactivate a second Goal into the same (ME, Product/Activity, Metric) triple.
test('AC4: a second Active Goal for the same ME+Product/Activity+Metric is rejected', () => {
  const { db, businessId, meId, paId } = setup();
  const first = controller.create(adminCtx(db, businessId), {
    external_ref: 'G-1',
    micro_entrepreneur_id: meId,
    product_activity_id: paId,
    title: 'First',
    goal_type: 'monthly_recurring',
    metric: 'txn_value',
    target_value: 50000,
    unit: 'inr',
  });
  assert.equal(first.status, 201);

  const secondCreate = controller.create(adminCtx(db, businessId), {
    external_ref: 'G-2',
    micro_entrepreneur_id: meId,
    product_activity_id: paId,
    title: 'Second',
    goal_type: 'monthly_recurring',
    metric: 'txn_value',
    target_value: 10000,
    unit: 'inr',
  });
  assert.equal(secondCreate.status, 409);

  // Also rejected via an update that would bring a second, differently-metric'd
  // Goal into collision by changing its metric to match the first Goal's.
  const other = controller.create(adminCtx(db, businessId), {
    external_ref: 'G-3',
    micro_entrepreneur_id: meId,
    product_activity_id: paId,
    title: 'Third',
    goal_type: 'monthly_recurring',
    metric: 'earnings',
    target_value: 1000,
    unit: 'inr',
  });
  assert.equal(other.status, 201);

  const patchIntoCollision = controller.patch(adminCtx(db, businessId), other.body.id, {
    metric: 'txn_value',
  });
  assert.equal(patchIntoCollision.status, 409);
});

// AC5: pausing a Goal (status -> paused) is permitted, is persisted, and its
// Achievement history / the Goal record itself remains fully readable — this
// module's obligation is the state transition and continued readability; whether
// the agent's active planning set actually excludes a paused Goal is
// agent-engine's responsibility (a different track/module) and is out of scope
// here, consistent with how Business's AC5 (channel enforcement) was scoped in
// docs/product/tracks/entities-businesses/test-report.md.
test('AC5 (persistence half): pausing a Goal persists status=paused and keeps it fully readable', () => {
  const { db, businessId, meId, paId } = setup();
  const created = controller.create(adminCtx(db, businessId), {
    external_ref: 'G-1',
    micro_entrepreneur_id: meId,
    product_activity_id: paId,
    title: 'Aug GTV target',
    goal_type: 'monthly_recurring',
    metric: 'txn_value',
    target_value: 50000,
    unit: 'inr',
  }).body;

  const paused = controller.patch(adminCtx(db, businessId), created.id, { status: 'paused' });
  assert.equal(paused.status, 200);
  assert.equal(paused.body.status, 'paused');

  const stillReadable = controller.get(adminCtx(db, businessId), created.id);
  assert.equal(stillReadable.status, 200);
  assert.equal(stillReadable.body.status, 'paused');
});

// AC6: the Goal detail response always carries all five measurable dimensions
// (Metric, Target, Unit, Period/Deadline, Baseline) together on both create and
// get responses, never target alone.
test('AC6: Goal responses always include all five measurable dimensions', () => {
  const { db, businessId, meId, paId } = setup();
  const monthly = controller.create(adminCtx(db, businessId), {
    external_ref: 'G-MONTHLY',
    micro_entrepreneur_id: meId,
    product_activity_id: paId,
    title: 'Monthly',
    goal_type: 'monthly_recurring',
    metric: 'txn_value',
    target_value: 50000,
    unit: 'inr',
    baseline_value: 40000,
    baseline_as_of: '2026-07-31',
  }).body;
  for (const field of ['metric', 'target_value', 'unit', 'period', 'baseline_value']) {
    assert.ok(field in monthly, `expected ${field} on the Goal response`);
  }
  assert.equal(monthly.period, 'monthly');
  assert.equal(monthly.baseline_value, 40000);

  const paKyc = seedProductActivity(db, businessId, {
    external_ref: 'PA-KYC',
    default_metric: 'doc_submitted',
    default_unit: 'count',
  });
  const oneTime = controller.create(adminCtx(db, businessId), {
    external_ref: 'G-ONE',
    micro_entrepreneur_id: meId,
    product_activity_id: paKyc,
    title: 'One-time',
    goal_type: 'one_time',
    metric: 'doc_submitted',
    target_value: 2,
    unit: 'count',
    due_date: '2099-01-01',
  }).body;
  for (const field of ['metric', 'target_value', 'unit', 'due_date', 'baseline_value']) {
    assert.ok(field in oneTime, `expected ${field} on the Goal response`);
  }
  assert.equal(oneTime.due_date, '2099-01-01');
});

// Cross-cutting CC1 (functional-spec §10): create/edit records who and when.
test('CC1: created_by/updated_by/created_at/updated_at are recorded and visible', async () => {
  const { db, businessId, meId, paId } = setup();
  const created = controller.create(adminCtx(db, businessId), {
    external_ref: 'G-1',
    micro_entrepreneur_id: meId,
    product_activity_id: paId,
    title: 'Aug GTV target',
    goal_type: 'monthly_recurring',
    metric: 'txn_value',
    target_value: 50000,
    unit: 'inr',
  }).body;
  assert.equal(created.created_by, 'admin-1');
  assert.equal(created.updated_by, 'admin-1');

  await new Promise((r) => setTimeout(r, 2));
  const patched = controller.patch(
    { db, auth: { role: 'business_admin', userId: 'admin-2', businessId } },
    created.id,
    { priority: 'high' }
  ).body;
  assert.equal(patched.created_by, 'admin-1');
  assert.equal(patched.updated_by, 'admin-2');
  assert.notEqual(patched.updated_at, created.updated_at);
});

// Cross-cutting CC4: Business-scoping is enforced identically on every route, not
// bypassable via a business_id query/body override.
test('CC4: an admin cannot widen scope via a business_id override on any route', () => {
  const { db, businessId, meId, paId } = setup();
  const created = controller.create(adminCtx(db, businessId), {
    external_ref: 'G-1',
    micro_entrepreneur_id: meId,
    product_activity_id: paId,
    title: 'Aug GTV target',
    goal_type: 'monthly_recurring',
    metric: 'txn_value',
    target_value: 50000,
    unit: 'inr',
  }).body;

  const otherBusiness = seedBusiness(db, { external_ref: 'OTHER' });
  const listAsOther = controller.list(adminCtx(db, otherBusiness), { business_id: businessId });
  assert.equal(listAsOther.status, 200);
  assert.equal(listAsOther.body.data.length, 0);

  const patchAsOther = controller.patch(adminCtx(db, otherBusiness), created.id, { priority: 'high' });
  assert.equal(patchAsOther.status, 404);

  const deleteAsOther = controller.remove(adminCtx(db, otherBusiness), created.id);
  assert.equal(deleteAsOther.status, 404);
});
