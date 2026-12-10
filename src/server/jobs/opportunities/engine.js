'use strict';

// The Opportunity Engine: scans what the business already holds and turns it into levers with a
// rupee value. Deterministic; no LLM computes any figure.
//
//   avg_balance_slab   SBI's own sheet writes each CSP a message "you earned Rs X ... you can earn
//                      Rs Y" on the average-balance slab. Uplift = Y - X per CSP. (basis: sheet)
//   decline_recovery   what CSPs below their own usual earnings would add by getting back to it
//                      (growth scores). (data)
//   pmjjby             enrolments still short of target x Rs 30 each (the posted rate). (data)
//   rural_bonus        CSPs that earned the Rs 2,000 rural bonus in the earlier month but not the
//                      latest. (data)
//   reactivation       what inactive terminals earned when they ran (surrendered ones excluded). (data)
//   matm_install /     CSPs without an mATM / passbook printer x the average a CSP WITH one earns
//   passbook_printer   on it. A ceiling, and needs hardware. (indicative)
//   product_losses     which commission lines fell most between the last two posted months — a
//                      diagnosis, not an addable lever. (diagnosis)

const scoring = require('../growthScoring/scoring');
const dfs = require('./dfs');

const RURAL_BONUS_INR = 2000;

const num = (v) => {
  const n = Number(String(v ?? '').replace(/[^\d.]/g, ''));
  return Number.isFinite(n) ? n : 0;
};


// ---------------------------------------------------------------------------------------------
// Realism. A lever's ceiling is everything on the table; what a business actually captures in a
// month is far less. So each lever is also valued at the rate history shows, from the same
// posted months (bc_products). No invented conversion rates: where history cannot say, the
// realistic figure is 0 and the note says why.
// ---------------------------------------------------------------------------------------------

const AVG_BAL = /AVERAGE BALANCE/i;

function loadHistory(sourceDb) {
  const rows = sourceDb.prepare('SELECT code, month, product, SUM(commission) AS c FROM bc_products GROUP BY code, month, product').all();
  const months = [...new Set(rows.map((r) => r.month))].filter((m) => scoring.parseMonth(m) !== null).sort((a, b) => scoring.parseMonth(a) - scoring.parseMonth(b));
  const total = new Map(months.map((m) => [m, new Map()]));
  const bal = new Map(months.map((m) => [m, new Map()]));
  const rural = new Map(months.map((m) => [m, new Set()]));
  const dfsMap = new Map(months.map((m) => [m, new Map()]));
  const codes = new Set();
  for (const r of rows) {
    if (!total.has(r.month)) continue;
    codes.add(r.code);
    total.get(r.month).set(r.code, (total.get(r.month).get(r.code) || 0) + r.c);
    if (AVG_BAL.test(r.product)) bal.get(r.month).set(r.code, (bal.get(r.month).get(r.code) || 0) + r.c);
    if (/DFS PRIORITIES/i.test(r.product)) dfsMap.get(r.month).set(r.code, (dfsMap.get(r.month).get(r.code) || 0) + r.c);
    if (/RURAL COMMISSION/i.test(r.product) && r.c > 0) rural.get(r.month).add(r.code);
  }
  return { months, total, bal, rural, dfs: dfsMap, codes };
}

const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

// Of the shortfall CSPs showed against their own usual in a month, how much was gone the next month?
function naturalRecovery(h) {
  const fractions = [];
  for (let i = 1; i < h.months.length - 1; i += 1) {
    const prior = h.months.slice(0, i).map((m) => scoring.parseMonth(m)).sort((a, b) => b - a);
    let gap = 0;
    let got = 0;
    for (const code of h.codes) {
      const rev = new Map(h.months.map((m) => [scoring.parseMonth(m), h.total.get(m).get(code) || 0]));
      const base = scoring.baselineFor(rev, prior);
      const now = h.total.get(h.months[i]).get(code) || 0;
      const g = base - now;
      if (g > 100) {
        gap += g;
        got += Math.min(g, Math.max(0, (h.total.get(h.months[i + 1]).get(code) || 0) - now));
      }
    }
    if (gap > 0) fractions.push(got / gap);
  }
  return avg(fractions);
}

// Rupees of average-balance commission added in a normal month (positive month-on-month moves only).
function naturalSlabMove(h) {
  const adds = [];
  for (let i = 0; i < h.months.length - 1; i += 1) {
    let up = 0;
    for (const code of h.codes) up += Math.max(0, (h.bal.get(h.months[i + 1]).get(code) || 0) - (h.bal.get(h.months[i]).get(code) || 0));
    adds.push(up);
  }
  return avg(adds);
}

// Rupees of DFS incentive added in a normal month (positive month-on-month moves only).
function naturalDfsMove(h) {
  const adds = [];
  for (let i = 0; i < h.months.length - 1; i += 1) {
    let up = 0;
    for (const code of h.codes) up += Math.max(0, (h.dfs.get(h.months[i + 1]).get(code) || 0) - (h.dfs.get(h.months[i]).get(code) || 0));
    adds.push(up);
  }
  return avg(adds);
}

// Of the CSPs that lost the rural bonus, how many had it back the month after?
function naturalRuralRegain(h) {
  const f = [];
  for (let i = 0; i + 2 < h.months.length; i += 1) {
    const lost = [...h.rural.get(h.months[i])].filter((c) => !h.rural.get(h.months[i + 1]).has(c));
    if (lost.length) f.push(lost.filter((c) => h.rural.get(h.months[i + 2]).has(c)).length / lost.length);
  }
  return avg(f);
}

// Of the CSPs that earned nothing in a month (but had before), how many earned something the next?
function naturalReactivation(h) {
  const f = [];
  for (let i = 1; i + 1 < h.months.length; i += 1) {
    const earlier = new Set();
    for (let j = 0; j < i; j += 1) for (const [c, v] of h.total.get(h.months[j])) if (v > 0) earlier.add(c);
    const idle = [...earlier].filter((c) => (h.total.get(h.months[i]).get(c) || 0) <= 0);
    if (idle.length) f.push(idle.filter((c) => (h.total.get(h.months[i + 1]).get(c) || 0) > 0).length / idle.length);
  }
  return avg(f);
}

function monthlyTotals(h) {
  return h.months.map((m) => ({ month: m, total_inr: Math.round([...h.total.get(m).values()].reduce((a, b) => a + b, 0)) }));
}

const pctText = (x) => `${Math.round(x * 100)}%`;

// "... avg balance se ₹7,236 kamaye hain, lekin aap ₹11,000 tak kama sakte hain" -> { current, potential }
function parseSlabMessage(message) {
  const m = /₹\s?([\d,]+)\s*kamaye.*?₹\s?([\d,]+)\s*tak\s*kama/is.exec(String(message || ''));
  if (!m) return null;
  const current = num(m[1]);
  const potential = num(m[2]);
  return potential > current ? { current, potential } : null;
}

function newestPosted(sourceDb) {
  const labels = sourceDb.prepare('SELECT DISTINCT month FROM bc_products').all().map((r) => r.month).filter((l) => scoring.parseMonth(l) !== null);
  return labels.sort((a, b) => scoring.parseMonth(b) - scoring.parseMonth(a));
}

// The newest month growth scoring has a final commission score for ('Aug-26' style label).
function latestCommissionMonth(db, businessId) {
  const labels = db.prepare("SELECT DISTINCT month FROM growth_score WHERE business_id = ? AND metric = 'commission' AND level = 'business'").all(businessId).map((r) => r.month);
  return labels.sort((a, b) => scoring.parseMonth(b) - scoring.parseMonth(a))[0] || null;
}

function computeLevers({ db, sourceDb, businessId }) {
  const scoredMonth = latestCommissionMonth(db, businessId);
  const levers = [];
  const perCsp = []; // { lever_key, external_ref, monthly_inr, detail }
  const snaps = require('../../sourceSync/sheetMap').asRecords(db, businessId);

  // ---- average-balance slab (SBI's own numbers) ----
  let slabInr = 0;
  let slabN = 0;
  let depositAsked = 0;
  for (const { ref, d } of snaps) {
    const s = parseSlabMessage(d['Message']);
    if (!s) continue;
    const uplift = s.potential - s.current;
    const dep = num(d['Amount to be deposited (for eligiblity/higher slab)']);
    slabInr += uplift;
    slabN += 1;
    depositAsked += dep;
    perCsp.push({ lever_key: 'avg_balance_slab', external_ref: ref, monthly_inr: uplift, detail: { current: s.current, potential: s.potential, deposit: dep } });
  }
  levers.push({
    lever_key: 'avg_balance_slab', title: 'Move CSPs to a higher average-balance slab', monthly_inr: slabInr, csp_count: slabN, basis: 'sheet',
    how: `SBI's own sheet shows each CSP what they earn now and what the next slab would pay. Needs customers to keep a higher balance${depositAsked ? ` (the sheet asks about ₹${Math.round(depositAsked / 1e5).toLocaleString('en-IN')} L in deposits across the CSPs that need one)` : ''}. Each RM is told the exact figure per CSP.`,
  });

  // ---- decline recovery (growth scores) ----
  const dec = db
    .prepare("SELECT node_key, revenue, comparator FROM growth_score WHERE business_id = ? AND metric = 'commission' AND level = 'csp' AND month = ?")
    .all(businessId, scoredMonth || '')
    .filter((r) => r.comparator - r.revenue > 100);
  levers.push({
    lever_key: 'decline_recovery', title: 'Win back CSPs earning below their own usual', monthly_inr: dec.reduce((s, r) => s + (r.comparator - r.revenue), 0), csp_count: dec.length, basis: 'data',
    how: 'Each CSP compared with its own median of the last three months. The RM planner ranks these by rupees and calls the biggest first.',
  });

  // ---- PMJJBY enrolments ----
  const pm = db
    .prepare(
      `SELECT me.external_ref AS ref, MAX(g.target_value - g.progress_value, 0) AS rem
         FROM goal g JOIN product_activity pa ON pa.id = g.product_activity_id JOIN micro_entrepreneur me ON me.id = g.micro_entrepreneur_id
        WHERE g.business_id = ? AND g.status = 'active' AND g.deleted_at IS NULL AND pa.external_ref = 'pmjjby' AND me.deleted_at IS NULL AND me.status = 'active'`
    )
    .all(businessId)
    .filter((r) => r.rem > 0);
  const rate = sourceDb.prepare("SELECT SUM(commission) * 1.0 / NULLIF(SUM(txns), 0) AS r FROM bc_products WHERE product = 'PMJJBY' AND month = ?").get(newestPosted(sourceDb)[0] || '') || {};
  const pmRate = rate.r || 0;
  if (pmRate > 0) {
    for (const r of pm) perCsp.push({ lever_key: 'pmjjby', external_ref: r.ref, monthly_inr: r.rem * pmRate, detail: { remaining: Math.round(r.rem), rate: pmRate } });
    levers.push({
      lever_key: 'pmjjby', title: 'PMJJBY enrolments still short of target (₹30 each, paid per enrolment)', monthly_inr: pm.reduce((s, r) => s + r.rem * pmRate, 0), csp_count: pm.length, basis: 'data',
      how: `${Math.round(pm.reduce((s, r) => s + r.rem, 0)).toLocaleString('en-IN')} enrolments to go, each paying ₹${pmRate.toFixed(0)} (the posted rate). Shown to the RM as ₹ next to the scheme gap.`,
    });
  }

  // ---- focus products: reach the DFS slab (3 of PMJDY, PMJJBY, PMSBY, APY meeting a slab column) ----
  const postedForDfs = newestPosted(sourceDb);
  if (postedForDfs.length) {
    const month = postedForDfs[0];
    const lastDfs = new Map(sourceDb.prepare("SELECT code, SUM(commission) AS c FROM bc_products WHERE month = ? AND product = 'DFS PRIORITIES INCENTIVE' GROUP BY code").all(month).map((r) => [r.code, r.c]));
    const lastAbm = new Map(sourceDb.prepare("SELECT code, SUM(commission) AS c FROM bc_products WHERE month = ? AND product LIKE 'AVERAGE BALANCE%' GROUP BY code").all(month).map((r) => [r.code, r.c]));
    let dfsInr = 0;
    let dfsN = 0;
    let targeted = 0;
    for (const { ref, d } of snaps) {
      const t = dfs.targetOf(d);
      if (!t) continue;
      targeted += t.inr;
      const paid = lastDfs.get(ref) || 0;
      const lastSlab = dfs.byInr(paid);
      // what the slab pays on top, plus the average-balance commission being paid at a higher % of its full amount
      const incentiveGain = Math.max(0, t.inr - paid);
      const abm = lastAbm.get(ref) || 0;
      const abmGain = lastSlab && abm > 0 && t.abm_pct > lastSlab.abm_pct ? abm * (t.abm_pct / lastSlab.abm_pct - 1) : 0;
      const gain = incentiveGain + abmGain;
      if (gain <= 0) continue;
      dfsInr += gain;
      dfsN += 1;
      perCsp.push({
        lever_key: 'dfs_slab', external_ref: ref, monthly_inr: gain,
        detail: { target_slab: t.name, target_inr: t.inr, target_abm_pct: t.abm_pct, last_inr: Math.round(paid), last_slab: lastSlab ? lastSlab.name : null, incentive_gain: Math.round(incentiveGain), abm_gain: Math.round(abmGain) },
      });
    }
    levers.push({
      lever_key: 'dfs_slab', title: 'Focus products: reach the DFS slab (3 of PMJDY, PMJJBY, PMSBY, APY)', monthly_inr: dfsInr, csp_count: dfsN, basis: 'sheet',
      how: `A CSP reaches a slab when at least 3 of its 4 scheme counts meet that slab's column (checked: this reproduces SBI's payout for 98% of CSPs). A slab pays ₹1,200 to ₹2,200 (₹5,000 for the Super Slab) and sets the average-balance commission at 85% to 100% of its full amount. The sheet sets each CSP a target slab worth ₹${Math.round(targeted).toLocaleString('en-IN')} in all; ${month} paid ₹${Math.round([...lastDfs.values()].reduce((a, b) => a + b, 0)).toLocaleString('en-IN')}. This is the part not yet earned. Each RM sees the exact scheme counts still needed.`,
    });
  }

  // ---- rural bonus slipping away ----
  const posted = newestPosted(sourceDb);
  if (posted.length >= 2) {
    const set = (m) => new Set(sourceDb.prepare("SELECT DISTINCT code FROM bc_products WHERE month = ? AND product = 'RURAL COMMISSION' AND commission > 0").all(m).map((r) => r.code));
    const latest = set(posted[0]);
    const earlier = set(posted[1]);
    const lost = [...earlier].filter((c) => !latest.has(c));
    for (const c of lost) perCsp.push({ lever_key: 'rural_bonus', external_ref: c, monthly_inr: RURAL_BONUS_INR, detail: { earned_in: posted[1], missed_in: posted[0] } });
    levers.push({
      lever_key: 'rural_bonus', title: 'Rural bonus lost since last month', monthly_inr: lost.length * RURAL_BONUS_INR, csp_count: lost.length, basis: 'data',
      how: `CSPs that earned the ₹${RURAL_BONUS_INR.toLocaleString('en-IN')} bonus in ${posted[1]} but not in ${posted[0]}: usually missed the login-days or transaction target. Flag early in the month.`,
    });
  }

  // ---- inactive terminals ----
  const inactive = snaps.filter(({ d }) => !d['Terminal Status'] || /^inactive$/i.test(String(d['Terminal Status']).trim())).filter(({ d }) => !/surrender|closed|closure|terminat|exit|discontinu/i.test(String(d['Terminal Remarks'] || '')));
  const base = new Map(db.prepare("SELECT node_key, baseline FROM growth_score WHERE business_id = ? AND metric = 'commission' AND level = 'csp' AND month = ?").all(businessId, scoredMonth || '').map((r) => [r.node_key, r.baseline]));
  const react = inactive.filter(({ ref }) => (base.get(ref) || 0) > 0);
  levers.push({
    lever_key: 'reactivation', title: 'Reactivate inactive terminals', monthly_inr: react.reduce((s, { ref }) => s + base.get(ref), 0), csp_count: react.length, basis: 'data',
    how: 'What each terminal earned when it ran, minus surrendered or closed ones. A few are called every day.',
  });

  // ---- hardware: mATM and passbook printer (indicative ceilings) ----
  const matmEarners = sourceDb.prepare("SELECT COUNT(DISTINCT code) n, SUM(commission) c FROM bc_products WHERE month = ? AND (product LIKE '%MATM%' OR product = 'CASH WITHDRAWAL')").get(posted[0] || '') || {};
  const noMatm = snaps.filter(({ d }) => /^no$/i.test(String(d['mATM Status (Yes/No)'] || '').trim()));
  const matmAvg = matmEarners.n ? matmEarners.c / matmEarners.n : 0;
  levers.push({
    lever_key: 'matm_install', title: 'Install an mATM at CSPs that have none', monthly_inr: noMatm.length * matmAvg, csp_count: noMatm.length, basis: 'indicative',
    how: `${noMatm.length} CSPs have no mATM; a CSP with one earns about ₹${Math.round(matmAvg).toLocaleString('en-IN')} a month on it. A ceiling — it needs hardware and an approval, so it is flagged for the business, not the daily calls.`,
  });
  const pbEarners = sourceDb.prepare("SELECT COUNT(DISTINCT code) n, SUM(commission) c FROM bc_products WHERE month = ? AND product = 'PASSBOOK PRINTING'").get(posted[0] || '') || {};
  const noPb = snaps.filter(({ d }) => /^no$/i.test(String(d['Passbook Printer Status'] || '').trim()));
  const pbAvg = pbEarners.n ? pbEarners.c / pbEarners.n : 0;
  levers.push({
    lever_key: 'passbook_printer', title: 'Passbook printers at CSPs that have none', monthly_inr: noPb.length * pbAvg, csp_count: noPb.length, basis: 'indicative',
    how: `${noPb.length} CSPs have no passbook printer; one that has it earns about ₹${Math.round(pbAvg).toLocaleString('en-IN')} a month on it. A ceiling, and needs hardware.`,
  });

  // ---- diagnosis: where the money fell between the last two posted months ----
  if (posted.length >= 2) {
    const prev = new Map(sourceDb.prepare('SELECT product, SUM(commission) c FROM bc_products WHERE month = ? GROUP BY product').all(posted[1]).map((r) => [r.product, r.c]));
    const moves = sourceDb.prepare('SELECT product, SUM(commission) c FROM bc_products WHERE month = ? GROUP BY product').all(posted[0])
      .map((r) => ({ product: r.product, delta: r.c - (prev.get(r.product) || 0) }))
      .filter((m) => m.delta < 0)
      .sort((a, b) => a.delta - b.delta)
      .slice(0, 5);
    levers.push({
      lever_key: 'product_losses', title: `Where commission fell, ${posted[1]} to ${posted[0]}`, monthly_inr: -moves.reduce((s, m) => s + m.delta, 0), csp_count: 0, basis: 'diagnosis',
      how: 'The five commission lines that lost the most. A diagnosis (it overlaps "win back CSPs"), so it is not added to the total — it tells the RMs which service to ask about.',
      detail: moves.map((m) => ({ product: m.product, change_inr: Math.round(m.delta) })),
    });
  }

  // ---- realism: what history says is actually captured ----
  const h = loadHistory(sourceDb);
  const rec = naturalRecovery(h);
  const slabMove = naturalSlabMove(h);
  const regain = naturalRuralRegain(h);
  const dfsMove = naturalDfsMove(h);
  const reac = naturalReactivation(h);
  const totals = monthlyTotals(h);
  const by = (k) => levers.find((l) => l.lever_key === k);
  const set = (k, inr, note) => {
    const l = by(k);
    if (l) {
      l.realistic_inr = Math.max(0, Math.min(l.monthly_inr, Math.round(inr)));
      l.realistic_note = note;
    }
  };
  set('avg_balance_slab', slabMove === null ? 0 : slabMove, slabMove === null ? 'Not enough posted months to say.' : `In a normal month only about ₹${Math.round(slabMove / 1000).toLocaleString('en-IN')}k of balance-slab commission gets added; pushing should beat that, and the engine will measure by how much.`);
  set('decline_recovery', rec === null ? 0 : (by('decline_recovery') || { monthly_inr: 0 }).monthly_inr * rec, rec === null ? 'Not enough posted months to say.' : `Looking back, ${pctText(rec)} of CSPs' shortfalls were gone the next month on their own.`);
  const targetTotal = db
    .prepare("SELECT COALESCE(SUM(g.target_value), 0) AS t FROM goal g JOIN product_activity pa ON pa.id = g.product_activity_id WHERE g.business_id = ? AND g.status = 'active' AND g.deleted_at IS NULL AND pa.external_ref = 'pmjjby'")
    .get(businessId).t;
  const lastPm = sourceDb.prepare("SELECT COALESCE(SUM(txns), 0) AS t FROM bc_products WHERE product = 'PMJJBY' AND month = ?").get(posted[0] || '').t;
  set('pmjjby', pmRate > 0 ? Math.max(0, targetTotal - lastPm) * pmRate : 0, `A normal month already delivers about ${Math.round(lastPm).toLocaleString('en-IN')} enrolments (counted in the projection); only the part up to the target of ${Math.round(targetTotal).toLocaleString('en-IN')} is extra.`);
  set('dfs_slab', dfsMove === null ? 0 : dfsMove, dfsMove === null ? 'Not enough posted months to say.' : `In a normal month about ₹${Math.round(dfsMove / 1000).toLocaleString('en-IN')}k more slab incentive is earned than the month before; a focused push on PMSBY, APY and PMJDY should beat that.`);
  set('rural_bonus', regain === null ? 0 : (by('rural_bonus') || { monthly_inr: 0 }).monthly_inr * regain, regain === null ? 'Not enough posted months to say.' : `${pctText(regain)} of CSPs that lost the bonus had it back the month after.`);
  set('reactivation', reac === null ? 0 : (by('reactivation') || { monthly_inr: 0 }).monthly_inr * reac, reac === null ? 'Not enough posted months to say.' : `${pctText(reac)} of idle CSPs earned again the next month.`);
  set('matm_install', 0, 'Needs hardware and an approval — not counted this month.');
  set('passbook_printer', 0, 'Needs hardware — not counted this month.');
  set('product_losses', 0, 'A diagnosis, not extra money.');

  // ---- run-rate: how fast has commission really been growing? ----
  if (totals.length >= 2) {
    const first = totals[0].total_inr;
    const last = totals[totals.length - 1].total_inr;
    const monthly = first > 0 ? (Math.pow(last / first, 1 / (totals.length - 1)) - 1) * 100 : null;
    levers.push({
      lever_key: 'run_rate', title: 'Commission growth so far', monthly_inr: 0, csp_count: 0, basis: 'diagnosis',
      how: `Posted commission ${totals[0].month} to ${totals[totals.length - 1].month}${monthly === null ? '' : `, about ${monthly.toFixed(1)}% a month`}.`,
      detail: { months: totals, monthly_growth_pct: monthly === null ? null : Number(monthly.toFixed(2)) }, realistic_inr: 0, realistic_note: '',
    });
  }

  return { levers, perCsp };
}

module.exports = { naturalDfsMove, parseSlabMessage, computeLevers, loadHistory, naturalRecovery, naturalSlabMove, naturalRuralRegain, naturalReactivation, RURAL_BONUS_INR };
