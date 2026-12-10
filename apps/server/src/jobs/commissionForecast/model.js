'use strict';

// Pure forecasting maths (no I/O, no LLM) for the Commission Forecast agent.
//
// What the data supports: for every CSP and month SBI eventually posts commission per
// product (bc_products), and every day we know how many transactions each CSP did
// (daily_ftd). Commission is part STABLE and part ACTIVITY-LINKED:
//
//   stable     average-balance maintenance, the rural-commission bonus, DFS priorities
//              incentive — they do not move with the month's transaction count, so the
//              latest posted month's amount is assumed to repeat;
//   activity   everything else (AEPS, money transfer, mini statements, enrolments...) —
//              scaled by how many transactions the CSP does relative to the posted
//              reference month.
//
//   commission(month) = stable + activity_ref × (txns_month / txns_ref)
//
// Tested before use: predicting August from July this way was within 1% in total and
// 6.9% per CSP (against 11.4% for "same as last month"). For a month still running the
// remaining days are projected from the CSP's own pace against a weekday profile (quiet
// Sundays and holidays are why a straight "average so far" would be wrong).

const STABLE_PRODUCT = /AVERAGE BALANCE|RURAL COMMISSION|DFS PRIORITIES/i;
const MIN_DAYS_FOR_COMPLETE_MONTH = 25;

const pad = (n) => String(n).padStart(2, '0');
const monthKey = (date) => date.slice(0, 7); // 'YYYY-MM'
const daysInMonth = (ym) => {
  const [y, m] = ym.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
};
const datesOf = (ym) => Array.from({ length: daysInMonth(ym) }, (_, i) => `${ym}-${pad(i + 1)}`);
const weekday = (date) => new Date(`${date}T00:00:00Z`).getUTCDay();

// rows: [{ code, product, commission }] for ONE posted month -> Map code -> { stable, variable }
function splitCommission(rows) {
  const out = new Map();
  for (const r of rows) {
    const e = out.get(r.code) || { stable: 0, variable: 0 };
    if (STABLE_PRODUCT.test(r.product)) e.stable += Number(r.commission) || 0;
    else e.variable += Number(r.commission) || 0;
    out.set(r.code, e);
  }
  return out;
}

// txnsByDate: Map<date, number> for the whole business -> weights[0..6]: how busy each weekday is
// relative to an average day (Sundays come out well under 1), from one complete month.
function weekdayWeights(businessTxnsByDate, ym) {
  const sums = Array(7).fill(0);
  const counts = Array(7).fill(0);
  let total = 0;
  const dates = datesOf(ym);
  for (const d of dates) {
    const t = businessTxnsByDate.get(d) || 0;
    sums[weekday(d)] += t;
    counts[weekday(d)] += 1;
    total += t;
  }
  const mean = total / dates.length || 1;
  return sums.map((s, i) => (counts[i] ? s / counts[i] / mean : 1));
}

// Months with enough daily data to be a baseline, newest first.
function completeMonths(businessTxnsByDate) {
  const days = new Map();
  for (const [d, t] of businessTxnsByDate) if (t > 0) days.set(monthKey(d), (days.get(monthKey(d)) || 0) + 1);
  return [...days.entries()].filter(([, n]) => n >= MIN_DAYS_FOR_COMPLETE_MONTH).map(([ym]) => ym).sort().reverse();
}

const sum = (xs) => xs.reduce((a, b) => a + b, 0);

/**
 * One month's day-by-day estimate.
 *
 * cspBase: Map code -> { stable, variable, refTxns, profileTxns, rm }
 *   stable/variable: the posted reference month's commission split; refTxns: that month's
 *   transactions; profileTxns: the latest complete month's transactions (the pace baseline).
 * txns: Map code -> Map date -> transactions that day
 * weights: weekday weights; profileDays: days in the profile month
 * Returns [{ date, level, key, cum_txns, accrued_inr, projected_txns, projected_inr }] for every
 * day from the 1st to `lastDate` (inclusive), each projected using only data up to that day.
 */
function estimateMonth({ ym, lastDate, cspBase, txns, weights, profileDays, perCspAtLastDay = false, dayFactor = () => 1 }) {
  const dates = datesOf(ym);
  const D = dates.length;
  const upto = dates.filter((d) => d <= lastDate);

  // business-level activity-linked rate, used for CSPs with no reference transactions
  let bizVar = 0;
  let bizRef = 0;
  for (const b of cspBase.values()) {
    if (b.refTxns > 0) {
      bizVar += b.variable;
      bizRef += b.refTxns;
    }
  }
  const bizRate = bizRef > 0 ? bizVar / bizRef : 0;

  const out = [];
  const cumByCsp = new Map(); // running cumulative per CSP
  const rmOf = new Map();
  for (const [code, b] of cspBase) {
    cumByCsp.set(code, 0);
    rmOf.set(code, b.rm || 'Unmapped');
  }

  let elapsed = 0;
  for (const date of upto) {
    elapsed += 1;
    for (const code of cumByCsp.keys()) cumByCsp.set(code, cumByCsp.get(code) + ((txns.get(code) || new Map()).get(date) || 0));

    // the business pace so far versus the profile month, used to steady early-month noise
    let bizMtd = 0;
    let bizExp = 0;
    const expectedOf = (b, upToIdx) => {
      let e = 0;
      for (let i = 0; i < upToIdx; i += 1) e += (b.profileTxns / profileDays) * weights[weekday(dates[i])] * dayFactor(dates[i]);
      return e;
    };
    for (const [code, b] of cspBase) {
      bizMtd += cumByCsp.get(code);
      bizExp += expectedOf(b, elapsed);
    }
    const bizRatio = bizExp > 0 ? bizMtd / bizExp : 1;
    const lambda = elapsed / (elapsed + 7); // trust a CSP's own pace more as the month goes on

    const rows = new Map(); // key -> accumulators
    const add = (level, key, v) => {
      const k = `${level}|${key}`;
      const e = rows.get(k) || { level, key, cum_txns: 0, accrued_inr: 0, projected_txns: 0, projected_inr: 0 };
      e.cum_txns += v.cum;
      e.accrued_inr += v.accrued;
      e.projected_txns += v.projTxns;
      e.projected_inr += v.projInr;
      rows.set(k, e);
    };

    for (const [code, b] of cspBase) {
      const cum = cumByCsp.get(code);
      const hasRef = b.refTxns > 0;
      // a CSP that earned "activity" commission without any recorded transactions: treat as stable
      const stable = b.stable + (hasRef ? 0 : b.variable);
      const rate = hasRef ? b.variable / b.refTxns : bizRate;
      const exp = expectedOf(b, elapsed);
      const ownRatio = exp > 0 ? cum / exp : bizRatio;
      const ratio = Math.min(3, Math.max(0.2, lambda * ownRatio + (1 - lambda) * bizRatio));
      let remainingExp = 0;
      for (let i = elapsed; i < D; i += 1) remainingExp += (b.profileTxns / profileDays) * weights[weekday(dates[i])] * dayFactor(dates[i]);
      const projTxns = cum + (elapsed >= D ? 0 : ratio * remainingExp);
      const accrued = stable * (elapsed / D) + rate * cum;
      const projInr = stable + rate * projTxns;
      const v = { cum, accrued, projTxns, projInr };
      add('business', 'business', v);
      add('rm', rmOf.get(code), v);
      if (perCspAtLastDay && elapsed === upto.length) add('csp', code, v);
    }
    for (const e of rows.values()) out.push({ date, ...e });
  }
  return out;
}

module.exports = { STABLE_PRODUCT, splitCommission, weekdayWeights, completeMonths, estimateMonth, datesOf, daysInMonth, monthKey, sum };
