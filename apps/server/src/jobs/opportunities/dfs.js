'use strict';

// The DFS slab incentive — how SBI pays for the FOCUS PRODUCTS (PMJDY, PMJJBY, PMSBY, APY).
//
// The rule (from SBI's own table, given by the business on 2026-10-07):
//
//   Slab      PMJDY  PMJJBY  PMSBY  APY   Extra incentive   Average-balance commission paid at
//   Slab-1       8     12      20     3      ₹1,200              85%
//   Slab-2      10     14      25     4      ₹1,500              90%
//   Slab-3      12     16      30     5      ₹1,800              95%
//   Slab-4      14     18      35     6      ₹2,200             100%
//   Super       30     50     100    15      ₹5,000             100%
//
// A CSP reaches a slab when AT LEAST THREE of the four schemes meet that slab's column. This was
// checked against what SBI actually paid: the rule reproduces the posted "DFS PRIORITIES
// INCENTIVE" exactly for 98% of CSPs (546 of 559 in July, 526 of 539 in August). "All four" fits
// only 78-85%, "two of four" 86%. The same table is why Slab-4 is ₹2,200 here although the
// Calling Sheet's own target labels say ₹2,100 — the posted payouts say ₹2,200.
//
// The Calling Sheet also carries a per-CSP "DFS Slab Target" label and a per-month slab reached
// ("MTD Achievement <Month>'<yy> :: Slab"); both are read by NAME and priced from this table.

const SLABS = [
  { n: 1, name: 'Slab-1', inr: 1200, abm_pct: 85, need: { pmjdy: 8, pmjjby: 12, pmsby: 20, apy: 3 } },
  { n: 2, name: 'Slab-2', inr: 1500, abm_pct: 90, need: { pmjdy: 10, pmjjby: 14, pmsby: 25, apy: 4 } },
  { n: 3, name: 'Slab-3', inr: 1800, abm_pct: 95, need: { pmjdy: 12, pmjjby: 16, pmsby: 30, apy: 5 } },
  { n: 4, name: 'Slab-4', inr: 2200, abm_pct: 100, need: { pmjdy: 14, pmjjby: 18, pmsby: 35, apy: 6 } },
  { n: 5, name: 'Super Slab', inr: 5000, abm_pct: 100, need: { pmjdy: 30, pmjjby: 50, pmsby: 100, apy: 15 } },
];
const SCHEMES = ['pmjdy', 'pmjjby', 'pmsby', 'apy'];
const SCHEMES_NEEDED = 3; // of 4

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const num = (v) => {
  const n = Number(String(v ?? '').replace(/[^\d.]/g, ''));
  return Number.isFinite(n) ? n : 0;
};

const byName = (name) => SLABS.find((s) => s.name.toLowerCase() === String(name || '').trim().toLowerCase()) || null;
const byInr = (inr) => SLABS.find((s) => s.inr === Math.round(inr)) || null;

// Highest slab whose column is met by at least 3 of the 4 scheme counts; null for "no slab".
function slabFromCounts(counts) {
  let got = null;
  for (const s of SLABS) {
    const met = SCHEMES.filter((k) => (counts[k] || 0) >= s.need[k]).length;
    if (met >= SCHEMES_NEEDED) got = s;
  }
  return got;
}

// What is still needed to reach `slab`: the cheapest THREE schemes to complete (fewest extra
// enrolments in total), with how many more each needs. already=true when the slab is met.
function planToSlab(counts, slab) {
  const rows = SCHEMES.map((k) => ({ scheme: k, have: counts[k] || 0, threshold: slab.need[k], more: Math.max(0, slab.need[k] - (counts[k] || 0)) }));
  const met = rows.filter((r) => r.more === 0);
  if (met.length >= SCHEMES_NEEDED) return { already: true, rows, pick: met.slice(0, SCHEMES_NEEDED), extra_total: 0 };
  const open = rows.filter((r) => r.more > 0).sort((a, b) => a.more - b.more);
  const pick = [...met, ...open.slice(0, SCHEMES_NEEDED - met.length)];
  return { already: false, rows, pick, extra_total: pick.reduce((s, r) => s + r.more, 0) };
}

// "Slab-2 (₹1,500)" -> the slab by NAME (priced from the table, not from the label's own figure)
function parseSlabLabel(v) {
  const m = /^(.*?)\s*\(\s*₹\s?([\d,]+)\s*\)\s*$/.exec(String(v ?? '').trim());
  if (!m) return null;
  const slab = byName(m[1]);
  return slab ? { name: slab.name, inr: slab.inr, abm_pct: slab.abm_pct, n: slab.n, label_inr: num(m[2]) } : null;
}

function targetOf(d) {
  for (const k of Object.keys(d)) if (/^DFS Slab\s+Target$/.test(k)) return parseSlabLabel(d[k]);
  return null;
}

// name -> rupees. Kept for callers that want a dictionary; always the table's figures.
function buildSlabDictionary() {
  return new Map(SLABS.map((s) => [s.name, s.inr]));
}

// 'YYYY-MM' -> "MTD Achievement September'26 :: Slab"
function achievedKey(ym) {
  const [y, m] = ym.split('-').map(Number);
  return `MTD Achievement ${MONTH_NAMES[m - 1]}'${String(y).slice(2)} :: Slab`;
}

// Rupees the CSP's sheet row says it reached in month ym; null when the sheet has no column for it.
function achievedInr(d, ym) {
  const key = achievedKey(ym);
  if (!(key in d)) return null;
  const s = byName(d[key]);
  return s ? s.inr : 0; // "No Slab" and anything unrecognised pay nothing
}

module.exports = { SLABS, SCHEMES, SCHEMES_NEEDED, byName, byInr, slabFromCounts, planToSlab, parseSlabLabel, targetOf, buildSlabDictionary, achievedKey, achievedInr, MONTH_NAMES };
