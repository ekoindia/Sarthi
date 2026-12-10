'use strict';

// The commission projection, version 2: a driver model. Version 1 treated every rupee of the activity part as "transactions at each CSP's own rate" and assumed the month is flat. The
// posted commission shows that is too coarse: the money comes from groups that move for different reasons, so each group gets its own driver.
//
//   Stable part      average balance (grows a little every month), rural bonus (flat), focus-product incentive (grows). Each is carried from the last posted month with ITS OWN growth, so
//                    the part that always rises is not held flat (held flat, it was 1.8% and 3.3% too low in August and September).
//   Transaction part  cash withdrawals, money transfer, mini statements, re-KYC and the rest: commission per transaction x the month's transactions. The commission per daily-report
//                    transaction is steady (about Rs 14.1 for three months), so the month's transactions are the thing to project, and they are projected from:
//                      - the level of the last month (transactions per unit of calendar weight), then steadily replaced by this month's own level as days are counted
//                      - the weekday profile (Sunday is expected at 0.37 of an average day, so a quiet Sunday never drags the projection down)
//                      - the calendar: 2nd and 4th Saturdays, festivals and the holidays the business entered
//                      - the weather (only where known: the next few days): a day with heavy rain in many districts runs lower
//                      - the day-of-month shape (the 8th-14th is busiest), available but OFF unless asked: on August and September it did not improve the projection
//   Enrolment part   PMJJBY, PMSBY and APY: commission per enrolment x the month's enrolments, projected the same way from the enrolment pace.
//
//   The RMs are projected the same way from their own CSPs' numbers and then scaled so that they add up to the business, so the two never disagree.
//   Backtested on August and September against the posted commission: mean error 1.0% (version 1: 2.4%), and a usable estimate before the first day of the month (error under 1%).

const model = require('./model');

const pad = (n) => String(n).padStart(2, '0');
const prevMonth = (ym) => { const [y, m] = ym.split('-').map(Number); const i = y * 12 + m - 2; return `${Math.floor(i / 12)}-${pad((i % 12) + 1)}`; };
const dayBefore = (ymd) => new Date(Date.parse(`${ymd}T00:00:00Z`) - 86400e3).toISOString().slice(0, 10);
const wdOf = (d) => new Date(`${d}T00:00:00Z`).getUTCDay();
const GROUPS = (product) => (/AVERAGE BALANCE/i.test(product) ? 'abm' : /RURAL COMMISSION/i.test(product) ? 'rural' : /DFS PRIORITIES/i.test(product) ? 'dfs' : /^(PMJJBY|PMSBY|APY)$/i.test(product) ? 'enrol' : 'txn');

const MAX_RATE_GAP = 2; // use a posted month at most two months back for the rates

const DEFAULTS = {
  lamK: 14,          // days of this month that count as much as the whole of last month's level (higher = slower to trust the new month)
  stableTrend: 0.5,  // share of last month's growth of balance commission and focus-product incentive carried forward (1 = all, 0 = flat); half, as only two months can be checked
  rainCoef: 0.31,    // share of the day lost per 100% of CSPs in heavy rain (half of the 0.62 the data suggests: only two such days so far)
  kDrift: 0,         // change of commission per transaction against last month (the recent drift is about -1% a month; 0 = unchanged)
  domIndex: false,   // day-of-month shape: off (no gain in the backtest)
  domShrink: 0.5,
};

/** commission of a month split into the groups, for the business and for each RM */
function splitGroups(rows, cspRm) {
  const zero = () => ({ abm: 0, rural: 0, dfs: 0, txn: 0, enrol: 0 });
  const biz = zero(); const rm = new Map();
  for (const r of rows) {
    const g = GROUPS(r.product); const c = Number(r.commission) || 0;
    biz[g] += c;
    const k = cspRm.get(r.code) || 'Unmapped';
    if (!rm.has(k)) rm.set(k, zero());
    rm.get(k)[g] += c;
  }
  return { biz, rm };
}
const stableOf = (g) => g.abm + g.rural + g.dfs;
const growth = (a, b) => (b > 0 ? Math.max(0, a / b - 1) : 0);

/**
 * Everything the projection needs about a month, worked out once: who to project (the business and each RM), and for each the level of last month, the commission per transaction,
 * the stable parts with their growth, and the enrolment rate.
 */
function prepare({ ym, posted, labelOf, cspRm, biz, rmTxns, enrol, dayFactor, opts }) {
  const o = { ...DEFAULTS, ...opts };
  const prev = prevMonth(ym);
  const totalOf = (series, ds) => ds.reduce((a, d) => a + (series.get(d) || 0), 0);
  // The RATES (commission per transaction, per enrolment, the stable parts) come from the newest month SBI has posted. SBI posts about a month late, so early in a month last
  // month is usually not posted yet: then the month before it is used (up to MAX_RATE_GAP months back), while the LEVEL of activity still comes from last month's daily numbers.
  // Without this the whole month fell back to version 1 until last month was posted (December 2026 ran on version 1 for this reason).
  let rateYm = prev; let gap = 1;
  while (!posted.get(labelOf(rateYm)) && gap < MAX_RATE_GAP) { rateYm = prevMonth(rateYm); gap += 1; }
  const rowsPrev = posted.get(labelOf(rateYm)); const rowsPrev2 = posted.get(labelOf(prevMonth(rateYm)));
  if (!rowsPrev) return null;
  const dates = model.datesOf(ym); const datesPrev = model.datesOf(prev); const datesRate = model.datesOf(rateYm);
  const wk = model.weekdayWeights(biz, prev);
  if (!totalOf(biz, datesPrev)) return null; // no daily numbers for last month: nothing to carry forward
  if (!totalOf(biz, datesRate)) return null; // no daily numbers for the posted month: no rate per transaction
  const wUnit = (d) => wk[wdOf(d)] * dayFactor(d);
  const g1 = splitGroups(rowsPrev, cspRm); const g2 = rowsPrev2 ? splitGroups(rowsPrev2, cspRm) : null;
  const scopes = [{ level: 'business', key: 'business', series: biz, g1: g1.biz, g2: g2 ? g2.biz : null }];
  for (const [rm, series] of rmTxns) if (g1.rm.has(rm)) scopes.push({ level: 'rm', key: rm, series, g1: g1.rm.get(rm), g2: g2 && g2.rm.has(rm) ? g2.rm.get(rm) : null });
  // the day-of-month shape (only when asked): learned from complete months before this one
  const bucket = (d) => Math.min(3, Math.floor((Number(d.slice(8)) - 1) / 7));
  let dom = [1, 1, 1, 1];
  if (o.domIndex) {
    const hist = [prev, prev2].filter((m) => totalOf(biz, model.datesOf(m)));
    if (hist.length) {
      const acc = [0, 0, 0, 0];
      for (const hm of hist) {
        const ds = model.datesOf(hm); const lvl = totalOf(biz, ds) / ds.reduce((a, d) => a + wUnit(d), 0);
        const b = [0, 0, 0, 0]; const e = [0, 0, 0, 0];
        for (const d of ds) { b[bucket(d)] += biz.get(d) || 0; e[bucket(d)] += lvl * wUnit(d); }
        for (let i = 0; i < 4; i += 1) acc[i] += b[i] / e[i];
      }
      dom = acc.map((a) => 1 + (a / hist.length - 1) * o.domShrink);
    }
  }
  return { o, ym, prev, rateYm, gap, dates, datesPrev, datesRate, wk, wUnit, bucket, dom, scopes, totalOf, enrol, posted, labelOf, rowsPrev, g1, g2 };
}

/** one scope (the business or an RM) at the end of day t of the month (t = 0: before the month) */
function atDay(P, scope, t, lastDate, weather) {
  const { o, dates, datesPrev, datesRate, gap, wUnit, bucket, dom, totalOf, enrol } = P;
  const w = (d) => {
    let x = wUnit(d) * dom[bucket(d)];
    const sh = weather ? weather.get(d) : undefined;
    if (sh !== undefined && o.rainCoef) x *= Math.max(0.5, 1 - o.rainCoef * sh);
    return x;
  };
  const prevN = totalOf(scope.series, datesPrev);
  const prevLevel = prevN / datesPrev.reduce((a, d) => a + wUnit(d), 0);
  let level = prevLevel;
  const seen = dates.slice(0, t);
  if (t > 0) {
    const wSeen = seen.reduce((a, d) => a + w(d), 0);
    if (wSeen > 0) { const obs = totalOf(scope.series, seen) / wSeen; const lam = t / (t + o.lamK); level = lam * obs + (1 - lam) * prevLevel; }
  }
  let N = 0; let cum = 0;
  for (const d of dates) { if (d <= lastDate) { const v = scope.series.get(d) || 0; N += v; cum += v; } else N += level * w(d); }
  const g1 = scope.g1; const g2 = scope.g2;
  const rateN = totalOf(scope.series, datesRate); // transactions of the posted month the rates come from (last month, or the one before when last month is not posted)
  const k = (rateN > 0 ? g1.txn / rateN : 0) * (1 + o.kDrift) ** gap; // commission per transaction of the daily report
  const gr = (a, b) => (g2 ? growth(g1[a], g2[b || a]) : 0);
  // the stable parts grow from the posted month: one step of growth per month between it and this month
  const abmF = (1 + gr('abm') * o.stableTrend) ** gap; const dfsF = (1 + gr('dfs') * o.stableTrend) ** gap;
  const stable = g1.abm * abmF + g1.rural + g1.dfs * dfsF;
  // enrolments: the business pace; an RM takes last month's share of it
  const enrolPrev = totalOf(enrol, datesPrev);
  const enrolRate = totalOf(enrol, datesRate);
  const eRate = enrolRate > 0 ? P.g1Biz.enrol / enrolRate : 0;
  const seenE = totalOf(enrol, seen); const wSeen = seen.reduce((a, d) => a + w(d), 0); const wAll = dates.reduce((a, d) => a + w(d), 0);
  const lamE = t / (t + o.lamK);
  const projE = t > 0 && wSeen > 0 ? (seenE / wSeen) * wAll * lamE + enrolPrev * (1 - lamE) : enrolPrev;
  const eShare = scope.level === 'business' ? 1 : (P.g1Biz.enrol > 0 ? g1.enrol / P.g1Biz.enrol : 0);
  const E = eRate * projE * eShare;
  const D = dates.length;
  const accrued = stable * (t / D) + k * cum + eRate * seenE * eShare;
  return { projected_inr: stable + k * N + E, projected_txns: N, cum_txns: cum, accrued_inr: accrued, parts: { stable, abm: g1.abm * abmF, rural: g1.rural, dfs: g1.dfs * dfsF, rate_month: P.rateYm, txn: k * N, enrol: E, txns: N, per_txn_inr: k, level, level_last_month: prevLevel,
    // what the accrued figure is made of: the stable parts counted for the days gone, the transactions seen times the rate, the enrolments seen times theirs
    earned: { abm: g1.abm * abmF * (t / D), rural: g1.rural * (t / D), dfs: g1.dfs * dfsF * (t / D), txn: k * cum, enrol: eRate * seenE * eShare, txns: cum, enrolments: seenE * eShare, days: t, days_in_month: D } } };
}

/**
 * Day-by-day rows for a month, in the shape the forecast tables hold: for every day from the 1st to lastDate, the business and each RM with the transactions counted, the commission
 * accrued, and the projection to the end of the month, each using only what was known that day. Null when there is not enough history (the caller then uses version 1).
 */
function estimateMonth({ ym, lastDate, posted, labelOf, cspRm, biz, rmTxns, enrol, dayFactor, weather = null, opts = {}, dfsDelta = 0 }) {
  const P = prepare({ ym, posted, labelOf, cspRm, biz, rmTxns, enrol, dayFactor, opts });
  if (!P) return null;
  P.g1Biz = P.g1.biz;
  const rows = [];
  const upto = P.dates.filter((d) => d <= lastDate);
  for (let t = 1; t <= upto.length; t += 1) {
    const date = upto[t - 1];
    const bizR = atDay(P, P.scopes[0], t, date, weather);
    if (dfsDelta) { bizR.projected_inr += dfsDelta; bizR.parts.dfs += dfsDelta; bizR.parts.stable += dfsDelta; bizR.parts.earned.dfs += dfsDelta * (t / P.dates.length); }
    rows.push({ date, level: 'business', key: 'business', cum_txns: bizR.cum_txns, accrued_inr: bizR.accrued_inr + (dfsDelta ? dfsDelta * (t / P.dates.length) : 0), projected_txns: bizR.projected_txns, projected_inr: bizR.projected_inr, parts: bizR.parts });
    // the RMs, scaled so they add up to the business
    const rmRows = P.scopes.slice(1).map((s) => ({ s, r: atDay(P, s, t, date, weather) }));
    const sumP = rmRows.reduce((a, x) => a + x.r.projected_inr, 0); const sumA = rmRows.reduce((a, x) => a + x.r.accrued_inr, 0);
    const fP = sumP > 0 ? bizR.projected_inr / sumP : 1; const fA = sumA > 0 ? rows[rows.length - 1].accrued_inr / sumA : 1;
    for (const { s, r } of rmRows) rows.push({ date, level: 'rm', key: s.key, cum_txns: r.cum_txns, accrued_inr: r.accrued_inr * fA, projected_txns: r.projected_txns, projected_inr: r.projected_inr * fP });
  }
  return rows;
}

/** the starting estimate: the projection before any day of the month is counted */
function startingEstimate({ ym, posted, labelOf, cspRm, biz, rmTxns, enrol, dayFactor, weather = null, opts = {} }) {
  const P = prepare({ ym, posted, labelOf, cspRm, biz, rmTxns, enrol, dayFactor, opts });
  if (!P) return null;
  P.g1Biz = P.g1.biz;
  const r = atDay(P, P.scopes[0], 0, dayBefore(P.dates[0]), weather);
  const rmRows = P.scopes.slice(1).map((s) => ({ key: s.key, r: atDay(P, s, 0, dayBefore(P.dates[0]), weather) }));
  const sum = rmRows.reduce((a, x) => a + x.r.projected_inr, 0); const f = sum > 0 ? r.projected_inr / sum : 1;
  return { estimate_inr: r.projected_inr, parts: r.parts, by_rm: rmRows.map((x) => ({ rm: x.key, estimate_inr: x.r.projected_inr * f })) };
}

module.exports = { estimateMonth, startingEstimate, splitGroups, prepare, atDay, GROUPS, DEFAULTS, MAX_RATE_GAP, prevMonth };
