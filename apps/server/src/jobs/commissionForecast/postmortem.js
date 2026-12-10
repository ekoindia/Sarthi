'use strict';

// Why a closed month fell short of the target, from the posted commission itself (bc_products in the rack database):
// what moved against the month before, who moved it, and how thin the tail is. Plain numbers only; the words are
// written by the dashboard from these figures.

const scoring = require('../growthScoring/scoring');

const FRIENDLY = {
  'AVERAGE BALANCE MAINTENANCE': 'Average balance commission',
  'AEPS ONUS WITHDRAWAL': 'AEPS cash withdrawals (SBI customers)',
  'AEPS ACQUIRER WITHDRAWAL': 'AEPS cash withdrawals (other banks)',
  'AEPS ONUS DEPOSIT': 'AEPS cash deposits',
  'AEPS MINI STATEMENT - ONUS': 'AEPS mini statements',
  'DFS PRIORITIES INCENTIVE': 'Focus-products slab incentive',
  'MONEY TRANSFER': 'Money transfer',
  'RURAL COMMISSION': 'Rural bonus',
  APY: 'APY enrolments',
  PMJJBY: 'PMJJBY enrolments',
  PMSBY: 'PMSBY enrolments',
  'ACCOUNT REKYC': 'Account re-KYC',
  'CASH WITHDRAWAL': 'Cash withdrawal',
  'EKYC CERTIFICATE GENERATION FOR CKYC': 'CKYC certificates',
};
const friendly = (p) => FRIENDLY[p] || String(p || '').toLowerCase().replace(/(^|\s)\w/g, (m) => m.toUpperCase());
const MOVER_MIN_INR = 10_000;

function postMortem(sourceDb, db, { businessId, month, targetInr, minMoverInr = MOVER_MIN_INR }) {
  const prevMonth = scoring.monthLabel(scoring.parseMonth(month) - 1);
  const older = [2, 3].map((k) => scoring.monthLabel(scoring.parseMonth(month) - k));
  const rows = sourceDb.prepare('SELECT code, product, month, SUM(commission) AS c FROM bc_products WHERE month IN (?, ?) GROUP BY code, product, month').all(month, prevMonth);
  // the best of the three months before, so "fell short" is also measured against the best the business has done lately
  const totals = sourceDb.prepare('SELECT month, SUM(commission) AS c FROM bc_products WHERE month IN (?, ?, ?) GROUP BY month').all(prevMonth, ...older);
  const best = totals.reduce((m, r) => (m === null || r.c > m.c ? r : m), null);
  const byCsp = new Map();
  const byProduct = new Map();
  let now = 0;
  let prev = 0;
  for (const r of rows) {
    const c = Number(r.c) || 0;
    const isNow = r.month === month;
    if (isNow) now += c;
    else prev += c;
    const csp = byCsp.get(r.code) || { now: 0, prev: 0 };
    csp[isNow ? 'now' : 'prev'] += c;
    byCsp.set(r.code, csp);
    const p = byProduct.get(r.product) || { now: 0, prev: 0 };
    p[isNow ? 'now' : 'prev'] += c;
    byProduct.set(r.product, p);
  }
  if (!now) return null;

  const movers = [...byProduct].map(([product, v]) => ({ product, label: friendly(product), now_inr: Math.round(v.now), prev_inr: Math.round(v.prev), change_inr: Math.round(v.now - v.prev) }))
    .filter((m) => Math.abs(m.change_inr) >= minMoverInr);
  const down = movers.filter((m) => m.change_inr < 0).sort((a, b) => a.change_inr - b.change_inr).slice(0, 4);
  const up = movers.filter((m) => m.change_inr > 0).sort((a, b) => b.change_inr - a.change_inr).slice(0, 2);

  let fallers = 0;
  let gainers = 0;
  let falls = 0;
  let gains = 0;
  const drops = [];
  for (const [code, v] of byCsp) {
    const d = v.now - v.prev;
    if (v.prev > 0 && d < 0) { fallers += 1; falls += -d; drops.push({ code, drop_inr: Math.round(-d) }); }
    else if (d > 0) { gainers += 1; gains += d; }
  }
  drops.sort((a, b) => b.drop_inr - a.drop_inr);
  const names = new Map(db.prepare('SELECT external_ref AS code, full_name AS name FROM micro_entrepreneur WHERE business_id = ?').all(businessId).map((r) => [r.code, r.name]));
  const worst = drops.slice(0, 3).map((d) => ({ ...d, name: names.get(d.code) || d.code }));

  const earned = [...byCsp.values()].map((v) => v.now).filter((x) => x > 0).sort((a, b) => b - a);
  const top10 = earned.slice(0, Math.max(1, Math.floor(earned.length / 10))).reduce((a, b) => a + b, 0);
  return {
    month,
    prev_month: prevMonth,
    actual_inr: Math.round(now),
    prev_inr: Math.round(prev),
    change_inr: Math.round(now - prev),
    change_pct: prev > 0 ? Math.round(((now - prev) / prev) * 1000) / 10 : null,
    best_recent: best ? { month: best.month, inr: Math.round(best.c) } : null,
    target_inr: targetInr,
    gap_inr: Math.max(0, Math.round(targetInr - now)),
    pct_of_target: Math.round((now / targetInr) * 1000) / 10,
    down,
    up,
    csps: {
      total: earned.length,
      fell: fallers,
      rose: gainers,
      falls_inr: Math.round(falls),
      gains_inr: Math.round(gains),
      under_2k: earned.filter((x) => x < 2000).length,
      under_5k: earned.filter((x) => x < 5000).length,
      top10pct_share: earned.length ? Math.round((top10 / earned.reduce((a, b) => a + b, 0)) * 100) : null,
    },
    worst,
  };
}

module.exports = { postMortem };
