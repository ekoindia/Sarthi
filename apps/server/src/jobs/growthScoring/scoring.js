'use strict';

// Pure scoring maths (no I/O, no LLM) — the Kiosk OS spec §5 rules, adapted to
// what TARA actually has: monthly COMMISSION per CSP as the revenue measure.
//
//   baseline  median of the node's revenue over the 3 closed months before the
//             scored month; if the node has fewer than 3 closed months of
//             history, or was dormant (zero) in any of them, the last closed
//             month's revenue instead.
//   status    Grow   revenue > comparator * 1.02 and gap > Rs 250
//             Degrow revenue < comparator * 0.98 and gap > Rs 250
//             Stable otherwise.
//   open month  an unfinished month is compared against the baseline scaled
//             to the days elapsed (provisional) — otherwise every CSP would
//             read "Degrow" on the 3rd of every month.
//   parents   sum of children's revenue and baselines; status from the sums.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const BAND = 0.02;
const MATERIAL_INR = 250;
const UNMAPPED = 'Unmapped';

function parseMonth(label) {
  const m = /^([A-Za-z]{3})-(\d{2})$/.exec(String(label || ''));
  if (!m) return null;
  const i = MONTHS.findIndex((x) => x.toLowerCase() === m[1].toLowerCase());
  return i < 0 ? null : (2000 + Number(m[2])) * 12 + i;
}

function monthLabel(idx) {
  return `${MONTHS[idx % 12]}-${String(Math.floor(idx / 12) - 2000).padStart(2, '0')}`;
}

function median(values) {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

// revenueByMonth: Map<monthIdx, number>; priorMonthIdxs: closed months before
// the scored month, most recent first (only months the dataset has).
function baselineFor(revenueByMonth, priorMonthIdxs) {
  if (priorMonthIdxs.length === 0) return 0;
  const lastClosed = revenueByMonth.get(priorMonthIdxs[0]) || 0;
  const three = priorMonthIdxs.slice(0, 3).map((i) => revenueByMonth.get(i) || 0);
  if (three.length < 3 || three.some((v) => v <= 0)) return lastClosed;
  return median(three);
}

function statusFor(revenue, comparator, materiality = MATERIAL_INR) {
  if (revenue > comparator * (1 + BAND) && revenue - comparator > materiality) return 'grow';
  if (revenue < comparator * (1 - BAND) && comparator - revenue > materiality) return 'degrow';
  return 'stable';
}

function measure(revenue, baseline, fraction, materiality) {
  const comparator = baseline * fraction;
  return {
    revenue,
    baseline,
    comparator,
    delta: revenue - comparator,
    growth_pct: comparator > 0 ? ((revenue - comparator) / comparator) * 100 : null,
    status: statusFor(revenue, comparator, materiality),
  };
}

// Rank by growth %, then absolute growth, then node code (spec §5.6).
function rankSiblings(rows) {
  const sorted = [...rows].sort((a, b) => {
    const ag = a.growth_pct === null ? -Infinity : a.growth_pct;
    const bg = b.growth_pct === null ? -Infinity : b.growth_pct;
    if (bg !== ag) return bg - ag;
    if (b.delta !== a.delta) return b.delta - a.delta;
    return String(a.node_key).localeCompare(String(b.node_key));
  });
  sorted.forEach((r, i) => {
    r.rank_in_parent = i + 1;
    r.sibling_count = sorted.length;
  });
}

const clean = (v) => (v && String(v).trim() ? String(v).trim() : UNMAPPED);

// csps: [{ code, name, rm_name, district, circle }]
// history: Map<code, Map<monthIdx, revenue>>
// datasetMonths: every monthIdx the dataset has
// month: monthIdx to score; openMonthIdx: the still-running month
// fraction: share of the open month elapsed (ignored for closed months)
// materiality: the smallest gap that counts as a real change, in the metric's
// own unit (Rs 250 for commission; a few transactions for activity)
function scoreMonth({ csps, history, datasetMonths, month, openMonthIdx, fraction = 1, materiality = MATERIAL_INR }) {
  const prior = datasetMonths.filter((m) => m < month && m < openMonthIdx).sort((a, b) => b - a);
  const provisional = month >= openMonthIdx ? 1 : 0;
  const f = provisional ? fraction : 1;

  const cspRows = csps.map((c) => {
    const rev = history.get(c.code) || new Map();
    const circle = clean(c.circle);
    const district = `${circle}/${clean(c.district)}`;
    return {
      level: 'csp', node_key: c.code, node_name: c.name || c.code, parent_key: district, rm_name: clean(c.rm_name),
      child_count: 0, provisional, ...measure(rev.get(month) || 0, baselineFor(rev, prior), f, materiality), _circle: circle, _district: district,
    };
  });

  const rollup = (level, keyOf, nameOf, parentOf, rmOf) => {
    const groups = new Map();
    for (const r of cspRows) {
      const k = keyOf(r);
      const g = groups.get(k) || { revenue: 0, baseline: 0, n: 0, first: r };
      g.revenue += r.revenue;
      g.baseline += r.baseline;
      g.n += 1;
      groups.set(k, g);
    }
    return [...groups.entries()].map(([k, g]) => ({
      level, node_key: k, node_name: nameOf(k), parent_key: parentOf(g.first), rm_name: rmOf ? rmOf(g.first) : null,
      child_count: g.n, provisional, ...measure(g.revenue, g.baseline, f, materiality),
    }));
  };

  const districts = rollup('district', (r) => r._district, (k) => k.split('/')[1], (r) => r._circle);
  const circles = rollup('circle', (r) => r._circle, (k) => k, () => 'business');
  const rms = rollup('rm', (r) => r.rm_name, (k) => k, () => 'business');
  const business = rollup('business', () => 'business', () => 'Whole business', () => null);

  for (const level of [cspRows, districts, circles, rms]) {
    const byParent = new Map();
    for (const r of level) {
      const list = byParent.get(r.parent_key) || [];
      list.push(r);
      byParent.set(r.parent_key, list);
    }
    for (const list of byParent.values()) rankSiblings(list);
  }

  const out = [...cspRows, ...districts, ...circles, ...rms, ...business];
  for (const r of out) {
    delete r._circle;
    delete r._district;
  }
  return out;
}

// Degrow in the two most recent closed months => tripwire. Newest first.
function tripwire(statusesNewestFirst) {
  return statusesNewestFirst.length >= 2 && statusesNewestFirst[0] === 'degrow' && statusesNewestFirst[1] === 'degrow';
}

module.exports = { parseMonth, monthLabel, median, baselineFor, statusFor, measure, scoreMonth, tripwire, BAND, MATERIAL_INR };
