'use strict';

// functional-spec §4.7 AC1 — a Monthly goal with `baseline_mode=growth_pct` and no
// prior-period baseline must NOT silently compute a target off a null baseline: it either
// rejects or falls back to Absolute mode with an explicit warning. This exercises the
// bulk-upload surface of that rule (the manual-UI surface is the entities/goals track).
// Also covers the happy path where a prior baseline IS present and growth_pct resolves
// into a concrete target_value, plus the field-level validation of the two new inputs.

const test = require('node:test');
const assert = require('node:assert/strict');
const goal = require('../entities/goal');

const context = { businessId: 'biz-1', businessExternalRef: 'AEPS', today: new Date('2026-08-14T00:00:00Z') };
const ME = { id: 'me-1', status: 'active' };
const PRODUCT = { id: 'prod-1', status: 'active', is_active: true };

function baseResolver(overrides = {}) {
  return {
    findExisting: () => null,
    findMicroEntrepreneur: () => ME,
    findProductActivity: () => PRODUCT,
    findActiveGoalTriple: () => null,
    ...overrides,
  };
}

function monthlyRow(overrides = {}) {
  return {
    external_ref: 'G-AEPS-88',
    micro_entrepreneur_ref: 'ME-1',
    product_activity_ref: 'AEPS-CASHOUT',
    title: 'Aug GTV target',
    goal_type: 'monthly_recurring',
    metric: 'txn_value',
    target_value: '50000',
    unit: 'inr',
    period: 'monthly',
    ...overrides,
  };
}

function run(overrides) {
  return goal.validateRow({ raw: monthlyRow(overrides), rowNumber: 1, context, resolver: baseResolver() });
}

test('AC1: growth_pct with NO prior-period baseline falls back to Absolute with an explicit warning', () => {
  const r = run({ baseline_mode: 'growth_pct', growth_pct: '10' });
  assert.equal(r.row_status, 'valid');
  // Target is NOT computed off a null baseline — it stays the provided literal target.
  assert.equal(r.normalized.target_value, 50000);
  assert.match(r.warning, /fell back to Absolute/i);
  assert.match(r.warning, /growth_pct/);
});

test('growth_pct WITH a prior baseline resolves into a concrete target_value', () => {
  const r = run({ baseline_mode: 'growth_pct', growth_pct: '10', baseline_value: '40000' });
  assert.equal(r.row_status, 'valid');
  assert.equal(r.normalized.target_value, 44000); // 40000 × (1 + 10%)
  assert.equal(r.normalized.baseline_value, 40000);
  assert.match(r.warning, /derived from growth_pct/i);
});

test('growth_pct supports fractional percentages against the baseline', () => {
  const r = run({ baseline_mode: 'growth_pct', growth_pct: '12.5', baseline_value: '1000' });
  assert.equal(r.row_status, 'valid');
  assert.equal(r.normalized.target_value, 1125);
});

test('growth_pct is rejected without baseline_mode=growth_pct', () => {
  const r = run({ growth_pct: '10' });
  assert.equal(r.row_status, 'invalid');
  assert.match(r.error_reason, /growth_pct is only valid when baseline_mode=growth_pct/);
});

test('baseline_mode=growth_pct requires growth_pct', () => {
  const r = run({ baseline_mode: 'growth_pct' });
  assert.equal(r.row_status, 'invalid');
  assert.match(r.error_reason, /growth_pct is required/);
});

test('baseline_mode=growth_pct is rejected on a one_time goal', () => {
  const r = goal.validateRow({
    raw: monthlyRow({ goal_type: 'one_time', period: '', due_date: '2026-09-01', metric: 'doc_submitted', unit: 'count', baseline_mode: 'growth_pct', growth_pct: '10' }),
    rowNumber: 1,
    context,
    resolver: baseResolver(),
  });
  assert.equal(r.row_status, 'invalid');
  assert.match(r.error_reason, /only applies to monthly_recurring/);
});

test('growth_pct must be > 0 and within the configured cap', () => {
  const zero = run({ baseline_mode: 'growth_pct', growth_pct: '0', baseline_value: '100' });
  assert.equal(zero.row_status, 'invalid');
  assert.match(zero.error_reason, /growth_pct must be > 0/);

  const overCap = run({ baseline_mode: 'growth_pct', growth_pct: '9999', baseline_value: '100' });
  assert.equal(overCap.row_status, 'invalid');
  assert.match(overCap.error_reason, /configured cap/);
});

test('an invalid baseline_mode value is rejected', () => {
  const r = run({ baseline_mode: 'compounding' });
  assert.equal(r.row_status, 'invalid');
  assert.match(r.error_reason, /baseline_mode must be/);
});

test('baseline_mode=absolute is a no-op — the literal target is kept, no growth warning', () => {
  const r = run({ baseline_mode: 'absolute' });
  assert.equal(r.row_status, 'valid');
  assert.equal(r.normalized.target_value, 50000);
  assert.equal(r.warning, null);
});

test('backward compatibility: a plain monthly row (no baseline_mode) is unaffected', () => {
  const r = run({});
  assert.equal(r.row_status, 'valid');
  assert.equal(r.normalized.target_value, 50000);
  assert.equal(r.warning, null);
});

test('update: growth_pct resolves against the EXISTING goal baseline when the row omits it', () => {
  const existing = {
    id: 'g-1',
    external_ref: 'G-AEPS-88',
    goal_type: 'monthly_recurring',
    micro_entrepreneur_id: 'me-1',
    product_activity_id: 'prod-1',
    status: 'active',
    starts_on: '2026-08-01',
    baseline_value: 20000,
  };
  const r = goal.validateRow({
    raw: monthlyRow({ baseline_mode: 'growth_pct', growth_pct: '25', starts_on: '2026-08-01' }),
    rowNumber: 1,
    context,
    resolver: baseResolver({ findExisting: () => existing }),
  });
  assert.equal(r.row_status, 'valid');
  assert.equal(r.normalized.target_value, 25000); // 20000 × 1.25
});
