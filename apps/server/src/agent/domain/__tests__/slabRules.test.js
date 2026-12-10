'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { qualifyingTier, slabUnlockCandidate, tierIncentiveInr } = require('../slabRules');

test('qualifyingTier is null when fewer than 3 of 4 products meet any shared tier', () => {
  // pmjdy/apy clear slab_1 (8/3), pmjjby/pmsby don't (12/20) — only 2 of 4.
  assert.equal(qualifyingTier({ pmjdy: 10, apy: 5, pmjjby: 1, pmsby: 1 }), null);
});

test('qualifyingTier finds the highest tier where exactly 3 of 4 products already qualify', () => {
  // slab_1 thresholds: pmjdy 8, pmjjby 12, apy 3 — cleared, but each stays
  // below its OWN slab_2 threshold (10/14/4) too, so slab_1 is unambiguously
  // the only one-away tier here; pmsby=1 stays short of slab_1 (20).
  assert.equal(qualifyingTier({ pmjdy: 9, pmjjby: 13, pmsby: 1, apy: 3 }), 'slab_1');
});

test('qualifyingTier picks the HIGHEST one-away tier when multiple tiers are one-away', () => {
  // All three of pmjdy/pmjjby/apy clear slab_2 too (10/14/4); pmsby stays short everywhere.
  assert.equal(qualifyingTier({ pmjdy: 10, pmjjby: 14, pmsby: 1, apy: 4 }), 'slab_2');
});

test('slabUnlockCandidate returns the one unqualified product and its exact gap', () => {
  // Each of pmjdy/pmjjby/apy clears slab_1 but NOT slab_2, so slab_1 is the
  // only one-away tier (unambiguous, unlike qualifyingTier's own "highest
  // one-away tier" test above which deliberately picks a case with two).
  const result = slabUnlockCandidate({ pmjdy: 9, pmjjby: 13, pmsby: 17, apy: 3 });
  assert.deepEqual(result, { product: 'pmsby', tier: 'slab_1', gap: 3 }); // 20 - 17
});

test('slabUnlockCandidate is null when no tier is one-away', () => {
  assert.equal(slabUnlockCandidate({ pmjdy: 0, pmjjby: 0, pmsby: 0, apy: 0 }), null);
});

test('a missing product counts as 0 progress, not "not applicable"', () => {
  // Only pmjdy/apy tracked at all; both clear slab_1, but that's just 2 of 4 — no unlock.
  assert.equal(qualifyingTier({ pmjdy: 10, apy: 5 }), null);
});

test('tierIncentiveInr reports the real ₹ payout per tier', () => {
  assert.equal(tierIncentiveInr('slab_1'), 1200);
  assert.equal(tierIncentiveInr('super_slab'), 5000);
});
