'use strict';

// The DFS Incentive Slab rule (SBI Kiosk's own scheme, confirmed by reading
// the Calling Sheet's own "Slab" tab directly): any 3 of the 4 products
// PMJDY/PMJJBY/PMSBY/APY hitting a SHARED tier's count threshold unlocks
// that tier's ₹ bonus for the CSP. The threshold table is fixed — the same
// for every CSP, not category-dependent — and is exactly this:
//
//   PRODUCT  SLAB-1 SLAB-2 SLAB-3 SLAB-4 SUPER  ₹/month
//   PMJDY      8     10     12     14     30
//   PMJJBY    12     14     16     18     50
//   PMSBY     20     25     30     35    100
//   APY        3      4      5      6     15
//                                               1200/1500/1800/2200/5000
//
// These are pure functions over plain counts — no DB, no engine coupling —
// so `focusPlanner.js` (and its tests) can exercise the rule directly.

const TIERS = ['slab_1', 'slab_2', 'slab_3', 'slab_4', 'super_slab'];
const TIER_LABELS = { slab_1: 'Slab-1', slab_2: 'Slab-2', slab_3: 'Slab-3', slab_4: 'Slab-4', super_slab: 'Super Slab' };
const TIER_INCENTIVE_INR = { slab_1: 1200, slab_2: 1500, slab_3: 1800, slab_4: 2200, super_slab: 5000 };

// product_activity.external_ref -> per-tier count threshold, in TIERS order.
const THRESHOLDS = {
  pmjdy: { slab_1: 8, slab_2: 10, slab_3: 12, slab_4: 14, super_slab: 30 },
  pmjjby: { slab_1: 12, slab_2: 14, slab_3: 16, slab_4: 18, super_slab: 50 },
  pmsby: { slab_1: 20, slab_2: 25, slab_3: 30, slab_4: 35, super_slab: 100 },
  apy: { slab_1: 3, slab_2: 4, slab_3: 5, slab_4: 6, super_slab: 15 },
};

const DFS_PRODUCTS = Object.keys(THRESHOLDS);

function tierLabel(tier) {
  return TIER_LABELS[tier];
}

function tierIncentiveInr(tier) {
  return TIER_INCENTIVE_INR[tier];
}

// qualifyingTier(progressByProduct) -> the HIGHEST tier where exactly 3 of
// the 4 DFS products already meet that tier's threshold, or null if no tier
// is "one product away". `progressByProduct`: { pmjdy: 14, apy: 13, ... } —
// missing products count as 0 (not yet tracked = not yet qualified).
function qualifyingTier(progressByProduct) {
  let best = null;
  for (const tier of TIERS) {
    const qualifiedCount = DFS_PRODUCTS.filter((p) => (progressByProduct[p] ?? 0) >= THRESHOLDS[p][tier]).length;
    if (qualifiedCount === 3) best = tier; // keep scanning — a higher tier may ALSO be one-away
  }
  return best;
}

// slabUnlockCandidate(progressByProduct) -> { product, tier, gap } for the one
// unqualified DFS product with the smallest remaining gap at the best
// one-away tier, or null if no tier is one-away.
function slabUnlockCandidate(progressByProduct) {
  const tier = qualifyingTier(progressByProduct);
  if (!tier) return null;

  const unqualified = DFS_PRODUCTS.filter((p) => (progressByProduct[p] ?? 0) < THRESHOLDS[p][tier]);
  if (unqualified.length !== 1) return null; // defensive — qualifyingTier already guarantees exactly 1

  const product = unqualified[0];
  const gap = THRESHOLDS[product][tier] - (progressByProduct[product] ?? 0);
  return { product, tier, gap };
}

module.exports = { THRESHOLDS, DFS_PRODUCTS, TIERS, tierLabel, tierIncentiveInr, qualifyingTier, slabUnlockCandidate };
