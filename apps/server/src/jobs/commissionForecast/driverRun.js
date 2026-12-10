'use strict';

// Runs the driver model (driverModel.js) for one month from the loaded source, and works out what the page shows beside the number: the plain-words drivers, the parameters, and the
// range between the cautious and the generous way of reading the same data.

const dm = require('./driverModel');
const model = require('./model');

const inrL = (x) => `₹${(x / 1e5).toFixed(1)} lakh`;

/** inputs the model needs, taken from the loaded source (see runner.loadSource) */
function inputsOf(src, labelOf, dayFactor) {
  const rmTxns = new Map();
  for (const [code, byDate] of src.txns) {
    const rm = src.csps.get(code) || 'Unmapped';
    if (!rmTxns.has(rm)) rmTxns.set(rm, new Map());
    const m = rmTxns.get(rm);
    for (const [d, n] of byDate) m.set(d, (m.get(d) || 0) + n);
  }
  return { posted: src.posted, labelOf, cspRm: src.csps, biz: src.business, rmTxns, enrol: src.enrol, dayFactor };
}

/** the same data read with the run-rate method of the daily dashboard: all of last month's commission per transaction, times the month's transactions */
function simpleRunRate(src, ym, last, labelOf) {
  const prev = dm.prevMonth(ym);
  const rows = src.posted.get(labelOf(prev)) || [];
  const comm = rows.filter((r) => !/^PENALTY/i.test(r.product)).reduce((a, r) => a + (Number(r.commission) || 0), 0);
  const prevT = model.datesOf(prev).reduce((a, d) => a + (src.business.get(d) || 0), 0);
  const dates = model.datesOf(ym); const seen = dates.filter((d) => d <= last);
  const t = seen.reduce((a, d) => a + (src.business.get(d) || 0), 0);
  if (!prevT || !seen.length) return null;
  return (comm / prevT) * (t / seen.length) * dates.length;
}

/**
 * @returns {null | { rows, drivers, scenarios, low_inr, high_inr }} null when the model has too little history (the caller keeps version 1)
 */
function run({ src, ym, last, labelOf, dayFactor, v1Inr = null, dfsDelta = 0 }) {
  const input = { ym, lastDate: last, ...inputsOf(src, labelOf, dayFactor), dfsDelta };
  const rows = dm.estimateMonth(input);
  if (!rows || rows.length === 0) return null;
  const b = rows.filter((r) => r.level === 'business').pop();
  const final = (opts) => { const r = dm.estimateMonth({ ...input, opts }); return r ? r.filter((x) => x.level === 'business').pop().projected_inr : null; };
  const lowTrend = final({ stableTrend: 0 });
  const highTrend = final({ stableTrend: 1 });
  const drift = final({ kDrift: -0.01 });
  const simple = simpleRunRate(src, ym, last, labelOf);
  const scenarios = [
    { name: 'TARA estimate', inr: b.projected_inr, why: 'the headline: every driver below, with half of last month\'s growth in the balance and focus-product commission carried forward' },
    lowTrend !== null && { name: 'Stable part flat', inr: lowTrend, why: 'balance and focus-product commission exactly as last month' },
    highTrend !== null && { name: 'Stable part keeps growing', inr: highTrend, why: 'all of last month\'s growth in balance and focus-product commission carried forward' },
    drift !== null && { name: 'Commission per transaction −1%', inr: drift, why: 'the rate per transaction has slipped about 1% a month' },
    v1Inr && { name: 'Earlier TARA model', inr: v1Inr, why: 'activity at each CSP\'s own rate, balance part held flat' },
    simple && { name: 'Daily-dashboard run rate', inr: simple, why: 'all of last month\'s commission per transaction × this month\'s transactions: also scales the part that does not move with transactions' },
  ].filter(Boolean).map((s) => ({ ...s, inr: Math.round(s.inr) }));
  const all = scenarios.map((s) => s.inr);
  const p = b.parts;
  const prev = dm.prevMonth(ym);
  // where the rates come from: last month, or the latest month SBI has posted when last month is not posted yet
  const rateWord = p.rate_month && p.rate_month !== prev ? `${labelOf(p.rate_month)}'s, the latest month SBI has posted` : "last month's";
  const drivers = {
    method: 'driver model',
    parts: [
      { key: 'stable', label: 'Balance, rural and focus-product commission', inr: Math.round(p.stable), reason: `Does not move with transactions. ${rateWord[0].toUpperCase() + rateWord.slice(1)}, with half of its growth carried forward: balance ${inrL(p.abm)}, rural ${inrL(p.rural)}, focus products ${inrL(p.dfs)}.` },
      { key: 'txn', label: 'Transaction commission', inr: Math.round(p.txn), reason: `${Math.round(p.txns).toLocaleString('en-IN')} transactions × ₹${p.per_txn_inr.toFixed(2)} each (${rateWord} commission per transaction).` },
      { key: 'enrol', label: 'Insurance and pension enrolments', inr: Math.round(p.enrol), reason: 'PMJJBY, PMSBY and APY: last month\'s commission per enrolment × this month\'s enrolments.' },
    ],
    // what has been earned so far, by component (adds up to the "earned" figure): from the model's own accrual, not a bank figure
    earned: p.earned ? {
      total_inr: Math.round(p.earned.abm + p.earned.rural + p.earned.dfs + p.earned.txn + p.earned.enrol),
      days: p.earned.days, days_in_month: p.earned.days_in_month,
      parts: [
        { key: 'txn', basis: 'counted', label: 'Transaction commission', inr: Math.round(p.earned.txn), reason: `${Math.round(p.earned.txns).toLocaleString('en-IN')} transactions so far × ₹${p.per_txn_inr.toFixed(2)} each (${rateWord} commission per transaction).` },
        { key: 'abm', basis: 'assumed', label: 'Average balance (ABM) commission', inr: Math.round(p.earned.abm), reason: `${p.earned.days} of ${p.earned.days_in_month} days of the month's balance commission, which does not move with transactions.` },
        { key: 'rural', basis: 'assumed', label: 'Rural commission', inr: Math.round(p.earned.rural), reason: `${p.earned.days} of ${p.earned.days_in_month} days of last month's rural commission.` },
        { key: 'dfs', basis: 'assumed', label: 'Focus-product commission', inr: Math.round(p.earned.dfs), reason: `${p.earned.days} of ${p.earned.days_in_month} days of the focus-product commission carried forward.` },
        { key: 'enrol', basis: 'counted', label: 'Insurance and pension enrolments', inr: Math.round(p.earned.enrol), reason: `${Math.round(p.earned.enrolments).toLocaleString('en-IN')} PMJJBY, PMSBY and APY enrolments so far × last month's commission per enrolment.` },
      ],
    } : null,
    transactions: Math.round(p.txns),
    level_per_day: Math.round(p.level),
    level_last_month: Math.round(p.level_last_month),
    last_month: prev,
    parameters: [
      { name: 'Level of activity', value: `${Math.round(p.level).toLocaleString('en-IN')} per average day`, note: `last month ${Math.round(p.level_last_month).toLocaleString('en-IN')}; the month's own pace takes over as days are counted (weight ${(last.slice(8) / (Number(last.slice(8)) + dm.DEFAULTS.lamK)).toFixed(2)} today)` },
      { name: 'Weekday profile', value: 'Sunday 0.37 of a normal day', note: 'from last month, so a quiet Sunday never pulls the projection down' },
      { name: 'Calendar', value: '2nd and 4th Saturdays, festivals, your holidays', note: 'each counted as the quieter day it is' },
      { name: 'Stable-part growth carried', value: `${Math.round(dm.DEFAULTS.stableTrend * 100)}%`, note: 'only two months can be checked, so half' },
      { name: 'Commission per transaction', value: `₹${p.per_txn_inr.toFixed(2)}`, note: `as ${rateWord.replace(/'s.*/, '')}${p.rate_month && p.rate_month !== prev ? ' (latest posted)' : ''}; it has slipped about 1% a month` },
      { name: 'Weather and news', value: 'not in the number', note: 'rain showed too little effect to count; events are in the separate view below' },
    ],
  };
  return { rows, drivers, scenarios, low_inr: Math.min(...all), high_inr: Math.max(...all), headline_inr: Math.round(b.projected_inr) };
}

module.exports = { run, inputsOf, simpleRunRate };
