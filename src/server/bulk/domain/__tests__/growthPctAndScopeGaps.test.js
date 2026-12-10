'use strict';

// Tester pass on top of goalGrowthPct.test.js / scopeGuard.test.js: closes two gaps the
// implementation's own tests left unexercised, both still mapped to the same acceptance
// criteria (functional-spec §4.7 AC1; §10 CC4 / security-scope-isolation §5 T2).

const test = require('node:test');
const assert = require('node:assert/strict');
const goal = require('../entities/goal');
const { requireBusinessScope, checkBusinessRefMatchesScope } = require('../businessScope');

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

// AC1: the existing suite only exercises the "no prior baseline" fallback on CREATE
// (findExisting -> null). The same rule must hold on UPDATE when the existing goal has no
// baseline_value recorded either — this is the more realistic case (an Absolute-mode goal
// being switched to growth_pct with nothing on file to grow from).
test('AC1: growth_pct on UPDATE falls back to Absolute when the existing goal ALSO has no baseline_value', () => {
  const existing = {
    id: 'g-1',
    external_ref: 'G-AEPS-88',
    goal_type: 'monthly_recurring',
    micro_entrepreneur_id: 'me-1',
    product_activity_id: 'prod-1',
    status: 'active',
    starts_on: '2026-08-01',
    baseline_value: null,
  };
  const r = goal.validateRow({
    raw: monthlyRow({ baseline_mode: 'growth_pct', growth_pct: '15', starts_on: '2026-08-01' }),
    rowNumber: 1,
    context,
    resolver: baseResolver({ findExisting: () => existing }),
  });
  assert.equal(r.row_status, 'valid');
  assert.equal(r.normalized.target_value, 50000); // kept literal, not computed off null
  assert.match(r.warning, /fell back to Absolute/i);
});

// AC1 field rule: cap is "> 0 and ≤ configured cap" — the boundary itself must be accepted,
// not just over-cap rejected (already covered by goalGrowthPct.test.js).
test('AC1: growth_pct exactly at the configured cap (500) is accepted, not rejected', () => {
  const r = goal.validateRow({
    raw: monthlyRow({ baseline_mode: 'growth_pct', growth_pct: '500', baseline_value: '100' }),
    rowNumber: 1,
    context,
    resolver: baseResolver(),
  });
  assert.equal(r.row_status, 'valid');
  assert.equal(r.normalized.target_value, 600); // 100 * (1 + 500%)
});

// CC4 / T2: a caller that supplies a present-but-blank-string businessId (e.g. an
// upstream form field that submitted "" rather than omitting the key entirely) must be
// denied exactly like a wholly absent one -- "null must never mean all" extends to the
// empty-string degenerate case reaching the row validator, not just the gate unit itself.
test('CC4/T2: a goal row validated with businessId="" is denied at the row level, not just the gate unit', () => {
  const r = goal.validateRow({
    raw: monthlyRow({}),
    rowNumber: 1,
    context: { businessId: '', businessExternalRef: 'AEPS', today: context.today },
    resolver: baseResolver(),
  });
  assert.equal(r.row_status, 'invalid');
  assert.match(r.error_reason, /business scope is required/i);
});

// CC4 regression guard: the scope gate must never suppress the pre-existing cross-business
// business_ref check -- both gates are independent and both must be able to fire together,
// so tightening one can't accidentally swallow the other's error.
test('CC4: an unscoped context AND a mismatched business_ref both surface as errors, not just one', () => {
  const scopeResult = requireBusinessScope({ businessId: '' });
  const refResult = checkBusinessRefMatchesScope(
    { business_ref: 'DMT' },
    { businessId: '', businessExternalRef: 'AEPS' }
  );
  assert.equal(scopeResult.ok, false);
  assert.equal(refResult.ok, false);

  const r = goal.validateRow({
    raw: monthlyRow({ business_ref: 'DMT' }),
    rowNumber: 1,
    context: { businessId: '', businessExternalRef: 'AEPS', today: context.today },
    resolver: baseResolver(),
  });
  assert.equal(r.row_status, 'invalid');
  assert.match(r.error_reason, /business scope is required/i);
  assert.match(r.error_reason, /business_ref 'DMT' does not match/i);
});
