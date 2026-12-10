'use strict';

// Independent verification for functional-spec §4.7 AC1 ("Creating a Monthly goal
// with baseline_mode=growth_pct and no prior-period data is rejected or falls back
// to Absolute with a warning, rather than silently computing off a null baseline"),
// tracked as coverage gap C2 / task COV-02 in docs/specs/coverage-completion-plan.md.
//
// Scope note: this track (`track/it2_coverage-goals-businesse`) is restricted to
// `apps/server/src/entities/goals/__tests__/` and
// `apps/server/src/entities/businesses/__tests__/` only — it does not own
// `db/migrations/`, `validation.js`, or any other non-test file. COV-02's closing
// action (a new migration adding `baseline_mode`/`growth_pct` columns, plus a
// reject/fallback rule in `validation.js`) is out of this track's file scope and
// therefore not implemented here. This file instead pins down, with real assertions
// against the actual schema and the actual `validateCreate`/`controller.create`
// code path, exactly what currently happens — so the gap is verified and tracked
// rather than assumed, and so a future change to close COV-02 has a test that will
// start failing (loudly) the moment the target behavior changes, rather than the
// gap being silently rediscovered again.

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../db');
const controller = require('../controller');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity } = require('./helpers');

function setup() {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { external_ref: 'ME-GP' });
  const paId = seedProductActivity(db, businessId, { external_ref: 'PA-GP' });
  return { db, businessId, meId, paId };
}

function adminCtx(db, businessId) {
  return { db, auth: { role: 'business_admin', userId: 'admin-gp', businessId } };
}

test('AC1 (schema): the goal table has no baseline_mode or growth_pct column yet', () => {
  const { db } = setup();
  const columns = db.prepare('PRAGMA table_info(goal)').all().map((c) => c.name);
  // This is the exact gap COV-02 closes: today there is no column to hold a
  // growth-% baseline mode at all, so the reject/fallback rule required by AC1
  // has nothing to key off. Asserting the absence here (rather than assuming it)
  // means this test starts failing the moment a migration adds the column,
  // which is the intended signal to also update/replace this test.
  assert.equal(columns.includes('baseline_mode'), false);
  assert.equal(columns.includes('growth_pct'), false);
});

test('AC1 (current behavior): baseline_mode=growth_pct on create is silently ignored, not rejected and not computed', () => {
  const { db, businessId, meId, paId } = setup();
  const res = controller.create(adminCtx(db, businessId), {
    external_ref: 'G-GROWTH',
    micro_entrepreneur_id: meId,
    product_activity_id: paId,
    title: 'Growth-based target',
    goal_type: 'monthly_recurring',
    metric: 'txn_value',
    target_value: 50000,
    unit: 'inr',
    // Neither baseline_value nor baseline_as_of is supplied — the exact
    // "no prior-period data" scenario AC1 describes.
    baseline_mode: 'growth_pct',
    growth_pct: 20,
  });

  // Per AC1, this should be REJECTED (422) or should FALL BACK to Absolute mode
  // with a warning surfaced to the caller. Today it does neither: the unknown
  // `baseline_mode`/`growth_pct` fields are silently dropped (not in
  // WRITABLE_FIELDS) and the Goal is created successfully with a null baseline,
  // with no warning of any kind in the response.
  assert.equal(res.status, 201, 'create currently succeeds instead of rejecting');
  assert.equal(res.body.baseline_value, null, 'no baseline is computed from growth_pct');
  assert.equal('baseline_mode' in res.body, false, 'baseline_mode is not persisted or echoed');
  assert.equal('growth_pct' in res.body, false, 'growth_pct is not persisted or echoed');
  assert.equal('warning' in res.body, false, 'no fallback warning is surfaced');
  assert.equal(res.body.warnings, undefined, 'no fallback warning is surfaced');
});

test('AC1 (current behavior): the same create, with an explicit baseline_value, behaves identically to growth_pct being absent', () => {
  // Confirms the silent-ignore behavior above is really "unknown field dropped",
  // not some partial growth_pct handling that happens to only trigger when a
  // baseline is also missing.
  const a = setup();
  const withGrowthFields = controller.create(adminCtx(a.db, a.businessId), {
    external_ref: 'G-A',
    micro_entrepreneur_id: a.meId,
    product_activity_id: a.paId,
    title: 'A',
    goal_type: 'monthly_recurring',
    metric: 'txn_value',
    target_value: 10000,
    unit: 'inr',
    baseline_value: 8000,
    baseline_mode: 'growth_pct',
    growth_pct: 25,
  });

  const b = setup();
  const withoutGrowthFields = controller.create(adminCtx(b.db, b.businessId), {
    external_ref: 'G-B',
    micro_entrepreneur_id: b.meId,
    product_activity_id: b.paId,
    title: 'B',
    goal_type: 'monthly_recurring',
    metric: 'txn_value',
    target_value: 10000,
    unit: 'inr',
    baseline_value: 8000,
  });

  assert.equal(withGrowthFields.status, 201);
  assert.equal(withoutGrowthFields.status, 201);
  assert.equal(withGrowthFields.body.baseline_value, withoutGrowthFields.body.baseline_value);
  assert.equal(withGrowthFields.body.target_value, withoutGrowthFields.body.target_value);
});
