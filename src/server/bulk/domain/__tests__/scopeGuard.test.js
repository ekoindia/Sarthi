'use strict';

// Deny-by-default backend data scoping for bulk uploads (functional-spec §10 CC4;
// docs/architecture/security-scope-isolation.md §5 T2 — "null must never mean all"). Every non-Business
// bulk entity must be pinned to exactly one Business before any row is validated; an
// absent/blank scope is a hard rejection, never a platform-wide fan-out. Proves the guard
// itself and that it is wired identically into every non-Business validator (goal,
// micro_entrepreneur, product_activity, progress_event) so no bulk surface can run unscoped.

const test = require('node:test');
const assert = require('node:assert/strict');
const { requireBusinessScope } = require('../businessScope');
const goal = require('../entities/goal');
const microEntrepreneur = require('../entities/microEntrepreneur');
const productActivity = require('../entities/productActivity');
const progressEvent = require('../entities/progressEvent');

test('requireBusinessScope accepts a present businessId', () => {
  assert.deepEqual(requireBusinessScope({ businessId: 'biz-1' }), { ok: true });
});

test('requireBusinessScope rejects an absent, null, blank, or undefined businessId', () => {
  for (const ctx of [{}, { businessId: null }, { businessId: '' }, { businessId: '   ' }, undefined]) {
    const r = requireBusinessScope(ctx);
    assert.equal(r.ok, false, `expected deny for ${JSON.stringify(ctx)}`);
    assert.match(r.error, /business scope is required/i);
    assert.match(r.error, /never applied platform-wide/i);
  }
});

// A resolver that would happily return rows if asked — proving the guard rejects BEFORE
// any tenant-agnostic lookup could leak/attach cross-tenant data.
function permissiveResolver() {
  const ME = { id: 'me-1', status: 'active' };
  const PRODUCT = { id: 'prod-1', status: 'active', is_active: true };
  return {
    findExisting: () => null,
    findByExternalRef: () => null,
    findMicroEntrepreneur: () => ME,
    findProductActivity: () => PRODUCT,
    findActiveGoalTriple: () => null,
    findGoal: () => ({ id: 'g-1', status: 'active' }),
    findExistingEvent: () => null,
  };
}

const UNSCOPED = { businessExternalRef: 'AEPS', today: new Date('2026-08-14T00:00:00Z') }; // no businessId

const cases = [
  {
    name: 'goal',
    mod: goal,
    raw: {
      external_ref: 'G-1', micro_entrepreneur_ref: 'ME-1', product_activity_ref: 'P-1',
      title: 'T', goal_type: 'monthly_recurring', metric: 'txn_value', target_value: '100', unit: 'inr', period: 'monthly',
    },
  },
  {
    name: 'micro_entrepreneur',
    mod: microEntrepreneur,
    raw: { external_ref: 'ME-1', full_name: 'Asha', phone_e164: '+919876543210' },
  },
  {
    name: 'product_activity',
    mod: productActivity,
    raw: { external_ref: 'P-1', name: 'Cashout', kind: 'product', default_metric: 'txn_value', default_unit: 'inr' },
  },
  {
    name: 'progress_event',
    mod: progressEvent,
    raw: { goal_ref: 'G-1', occurred_on: '2026-08-10', value: '10', value_kind: 'delta' },
  },
];

for (const c of cases) {
  test(`${c.name}: an unscoped upload (no businessId) is rejected, never applied`, () => {
    const r = c.mod.validateRow({ raw: c.raw, rowNumber: 1, context: UNSCOPED, resolver: permissiveResolver() });
    assert.equal(r.row_status, 'invalid');
    assert.match(r.error_reason, /business scope is required/i);
  });

  test(`${c.name}: the same row WITH a business scope is not blocked by the scope gate`, () => {
    const scoped = { ...UNSCOPED, businessId: 'biz-1' };
    const r = c.mod.validateRow({ raw: c.raw, rowNumber: 1, context: scoped, resolver: permissiveResolver() });
    // May still be invalid for unrelated reasons, but never for the scope gate.
    if (r.error_reason) assert.doesNotMatch(r.error_reason, /business scope is required/i);
  });
}
