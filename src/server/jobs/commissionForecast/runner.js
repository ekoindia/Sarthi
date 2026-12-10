'use strict';

// Commission Forecast agent: estimates the commission SBI has not posted yet (see model.js),
// day by day for every month after the latest posted one, freezes each finished month's
// estimate, and — the moment SBI's real commission for a month shows up in csp_data.db —
// records the actual and how far off the estimate was. Deterministic; no LLM.

const crypto = require('node:crypto');
const { openSource } = require('../opsWatchdog/runner');
const { mappedSource } = require('../../sourceSync/mapped');
const { istParts } = require('../opsWatchdog/checks');
const scoring = require('../growthScoring/scoring');
const model = require('./model');
const dfs = require('../opportunities/dfs');
const { postMortem } = require('./postmortem');
const calendarContext = require('../../org/calendarContext');
const driverRun = require('./driverRun');

const BUSINESS_TARGET_INR = 1_00_00_000; // the default; a business can set its own (businessSettings)
const businessSettings = require('../../businessSettings/store');
const DEFAULT_BAND_PCT = 8;

const ymOfIdx = (idx) => `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, '0')}`;
const idxOfYm = (ym) => {
  const [y, m] = ym.split('-').map(Number);
  return y * 12 + (m - 1);
};
const labelOfYm = (ym) => scoring.monthLabel(idxOfYm(ym));
const ymOfLabel = (label) => ymOfIdx(scoring.parseMonth(label));

function loadSource(sourceDb) {
  const csps = new Map(sourceDb.prepare('SELECT code, rm_name FROM csp_master').all().map((r) => [r.code, (r.rm_name || '').trim() || 'Unmapped']));
  const posted = new Map(); // label -> rows
  for (const r of sourceDb.prepare('SELECT code, month, product, SUM(commission) AS commission FROM bc_products GROUP BY code, month, product').all()) {
    if (scoring.parseMonth(r.month) === null) continue;
    if (!posted.has(r.month)) posted.set(r.month, []);
    posted.get(r.month).push(r);
  }
  const txns = new Map(); // code -> Map(date -> n)
  const business = new Map(); // date -> n
  for (const r of sourceDb.prepare("SELECT code, date, SUM(txn_count) AS t FROM daily_ftd WHERE date >= '2020-01-01' GROUP BY code, date").all()) {
    if (!txns.has(r.code)) txns.set(r.code, new Map());
    txns.get(r.code).set(r.date, r.t || 0);
    business.set(r.date, (business.get(r.date) || 0) + (r.t || 0));
  }
  const enrol = new Map(); // date -> new PMJJBY + PMSBY + APY enrolments
  try {
    for (const r of sourceDb.prepare("SELECT date, SUM(COALESCE(pmjjby,0) + COALESCE(pmsby,0) + COALESCE(apy,0)) AS e FROM daily_ftd WHERE date >= '2020-01-01' GROUP BY date").all()) enrol.set(r.date, r.e || 0);
  } catch { /* a source without enrolment columns: the enrolment part is then projected as zero */ }
  return { csps, posted, txns, business, enrol };
}

function monthTxns(txns, ym) {
  const m = new Map();
  for (const [code, byDate] of txns) {
    let t = 0;
    for (const [d, n] of byDate) if (d.startsWith(ym)) t += n;
    m.set(code, t);
  }
  return m;
}

function buildBase({ csps, posted, txns }, refLabel, profileYm) {
  const split = model.splitCommission(posted.get(refLabel) || []);
  const ref = monthTxns(txns, ymOfLabel(refLabel));
  const prof = monthTxns(txns, profileYm);
  const base = new Map();
  for (const code of new Set([...csps.keys(), ...split.keys()])) {
    const s = split.get(code) || { stable: 0, variable: 0 };
    base.set(code, { stable: s.stable, variable: s.variable, refTxns: ref.get(code) || 0, profileTxns: prof.get(code) || 0, rm: csps.get(code) || 'Unmapped' });
  }
  return base;
}

// For a month that is over but whose commission SBI has not posted, the Calling Sheet already
// says which DFS slab each CSP reached. That is a far better guess for the DFS incentive than
// "same as last month": replace each CSP's stable DFS amount with the slab's rupees. (Checked on
// August: priced this way the sheet gave Rs 2.285 L against Rs 2.351 L posted.)
function applySheetDfs(db, businessId, base, refRows, ym) {
  const snaps = require('../../sourceSync/sheetMap').asRecords(db, businessId);
  const dict = dfs.buildSlabDictionary(snaps.map((x) => x.d));
  if (dict.size === 0) return null;
  const refDfs = new Map();
  for (const r of refRows) if (/DFS PRIORITIES/i.test(r.product)) refDfs.set(r.code, (refDfs.get(r.code) || 0) + (Number(r.commission) || 0));
  let before = 0;
  let after = 0;
  let adjusted = 0;
  for (const { ref, d } of snaps) {
    const b = base.get(ref);
    const inr = dfs.achievedInr(d, ym, dict);
    if (!b || inr === null) continue;
    const was = refDfs.get(ref) || 0;
    b.stable = Math.max(0, b.stable - was + inr);
    before += was;
    after += inr;
    adjusted += 1;
  }
  return adjusted ? { adjusted, before_inr: Math.round(before), after_inr: Math.round(after) } : null;
}

const dfsFromDrivers = (v2) => v2.rows.filter((r) => r.level === 'business').pop().parts.dfs;

function lastDataDate(business, ym) {
  let last = null;
  for (const d of business.keys()) if (d.startsWith(ym) && (!last || d > last)) last = d;
  return last;
}

// Predict the newest posted month from the one before it with the same model, so the
// reader sees how trustworthy the method is (and it sets the +/- band shown).
function backtest(src, postedLabels, dayFactor = () => 1) {
  if (postedLabels.length < 2) return null;
  const target = postedLabels[0];
  const ref = postedLabels[1];
  const ym = ymOfLabel(target);
  const complete = model.completeMonths(src.business);
  const profileYm = complete.find((m) => m < ym) || null;
  if (!profileYm || !complete.includes(ym) || !complete.includes(ymOfLabel(ref))) return null;
  const base = buildBase(src, ref, profileYm);
  const weights = model.weekdayWeights(src.business, profileYm);
  const rows = model.estimateMonth({ ym, lastDate: model.datesOf(ym).slice(-1)[0], cspBase: base, txns: src.txns, weights, profileDays: model.daysInMonth(profileYm), dayFactor });
  const predicted = rows.filter((r) => r.level === 'business' && r.date === model.datesOf(ym).slice(-1)[0])[0];
  const actual = model.sum((src.posted.get(target) || []).map((r) => Number(r.commission) || 0));
  if (!predicted || !actual) return null;
  return { month: target, from: ref, predicted_inr: Math.round(predicted.projected_inr), actual_inr: Math.round(actual), error_pct: Number((((predicted.projected_inr - actual) / actual) * 100).toFixed(2)) };
}

function runCommissionForecast(db, { businessId, trigger = 'scheduled', nowMs = Date.now(), source = () => mappedSource(db, businessId), dayFactor: dayFactorIn = null }) {
  const runId = crypto.randomUUID();
  db.prepare('INSERT INTO forecast_run (id, business_id, trigger, started_at, status) VALUES (?, ?, ?, ?, ?)').run(runId, businessId, trigger, nowMs, 'running');
  const { sourceDb, sourceMeta } = source();
  const fail = (error) => {
    db.prepare("UPDATE forecast_run SET status = 'failed', finished_at = ?, error = ? WHERE id = ?").run(Date.now(), error, runId);
    return { run_id: runId, status: 'failed', error };
  };
  if (!sourceDb) return fail((sourceMeta && sourceMeta.error) || 'source database unavailable');

  try {
    const src = loadSource(sourceDb);
    const postedLabels = [...src.posted.keys()].sort((a, b) => scoring.parseMonth(b) - scoring.parseMonth(a));
    if (postedLabels.length === 0) return fail('no posted commission in the source');
    const latestPosted = postedLabels[0];
    const currentYm = ymOfLabel(istParts(nowMs).monthLabel);
    const complete = model.completeMonths(src.business);
    const dayFactor = dayFactorIn || calendarContext.dayFactor(db, businessId); // 2nd/4th Saturdays and listed holidays count as the quiet days they are
    const bt = backtest(src, postedLabels, dayFactor);
    const bandPct = bt ? Math.min(10, Math.max(4, Math.abs(bt.error_pct) * 2)) : DEFAULT_BAND_PCT;

    // every month after the latest posted one, up to the current month
    const targets = [];
    for (let i = idxOfYm(ymOfLabel(latestPosted)) + 1; i <= idxOfYm(currentYm); i += 1) targets.push(ymOfIdx(i));

    const summary = [];
    db.exec('BEGIN');
    try {
      for (const ym of targets) {
        const last = lastDataDate(src.business, ym);
        const profileYm = complete.find((m) => m < ym);
        if (!last || !profileYm) continue;
        const base = buildBase(src, latestPosted, profileYm);
        const dfsNote = ym < currentYm ? applySheetDfs(db, businessId, base, src.posted.get(latestPosted) || [], ym) : null;
        const weights = model.weekdayWeights(src.business, profileYm);
        const v1Rows = model.estimateMonth({ ym, lastDate: last, cspBase: base, txns: src.txns, weights, profileDays: model.daysInMonth(profileYm), dayFactor });
        const v1Inr = (v1Rows.filter((r) => r.date === last && r.level === 'business')[0] || {}).projected_inr || null;
        // version 2 (the driver model); version 1 stays when there is too little history for it
        let v2 = driverRun.run({ src, ym, last, labelOf: labelOfYm, dayFactor, v1Inr });
        if (v2 && dfsNote) v2 = driverRun.run({ src, ym, last, labelOf: labelOfYm, dayFactor, v1Inr, dfsDelta: dfsNote.after_inr - dfsFromDrivers(v2) });
        const rows = v2 ? v2.rows : v1Rows;
        const label = labelOfYm(ym);
        db.prepare('DELETE FROM forecast_daily WHERE business_id = ? AND month = ?').run(businessId, label);
        const ins = db.prepare(
          'INSERT INTO forecast_daily (business_id, month, as_of, level, node_key, cum_txns, accrued_inr, projected_txns, projected_inr, computed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        );
        for (const r of rows) ins.run(businessId, label, r.date, r.level, r.key, r.cum_txns, r.accrued_inr, r.projected_txns, r.projected_inr, nowMs);

        // A month that has ended: freeze today's best estimate once, so it can be judged later.
        if (ym < currentYm) {
          const finalRows = rows.filter((r) => r.date === last);
          const upsert = db.prepare(
            `INSERT INTO forecast_month (business_id, month, level, node_key, estimate_inr, estimated_at, model) VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (business_id, month, level, node_key) DO UPDATE SET
               estimate_inr = CASE WHEN forecast_month.estimate_inr IS NULL OR (excluded.model = 'v2' AND forecast_month.model <> 'v2' AND forecast_month.actual_inr IS NULL) THEN excluded.estimate_inr ELSE forecast_month.estimate_inr END,
               estimated_at = CASE WHEN forecast_month.estimate_inr IS NULL OR (excluded.model = 'v2' AND forecast_month.model <> 'v2' AND forecast_month.actual_inr IS NULL) THEN excluded.estimated_at ELSE forecast_month.estimated_at END,
               model = CASE WHEN forecast_month.estimate_inr IS NULL OR (excluded.model = 'v2' AND forecast_month.model <> 'v2' AND forecast_month.actual_inr IS NULL) THEN excluded.model ELSE forecast_month.model END`
          );
          for (const r of finalRows) upsert.run(businessId, label, r.level, r.key, r.projected_inr, nowMs, v2 ? 'v2' : 'v1');
        }
        summary.push({ month: label, as_of: last, dfs_from_sheet: dfsNote, projected_inr: Math.round((rows.filter((r) => r.date === last && r.level === 'business')[0] || {}).projected_inr || 0), model: v2 ? 'v2' : 'v1', drivers: v2 ? v2.drivers : null, scenarios: v2 ? v2.scenarios : null, low_inr: v2 ? v2.low_inr : null, high_inr: v2 ? v2.high_inr : null });
      }

      // The real commission has arrived for a month we estimated: record how close we were.
      const pending = db.prepare('SELECT month, level, node_key, estimate_inr FROM forecast_month WHERE business_id = ? AND actual_inr IS NULL').all(businessId);
      const upd = db.prepare('UPDATE forecast_month SET actual_inr = ?, error_pct = ?, actual_at = ? WHERE business_id = ? AND month = ? AND level = ? AND node_key = ?');
      for (const p of pending) {
        const rows = src.posted.get(p.month);
        if (!rows) continue; // still not posted
        const actual = model.sum(rows.filter((r) => p.level === 'business' || (src.csps.get(r.code) || 'Unmapped') === p.node_key).map((r) => Number(r.commission) || 0));
        const err = p.estimate_inr && actual ? Number((((p.estimate_inr - actual) / actual) * 100).toFixed(2)) : null;
        upd.run(actual, err, nowMs, businessId, p.month, p.level, p.node_key);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    // What one more transaction is worth on average (activity-linked commission per transaction
    // in the latest posted month) — used to turn a rupee gap into "extra transactions a day".
    let varInr = 0;
    let varTxns = 0;
    const refBase = buildBase(src, latestPosted, complete[0] || ymOfLabel(latestPosted));
    for (const b of refBase.values()) {
      if (b.refTxns > 0) {
        varInr += b.variable;
        varTxns += b.refTxns;
      }
    }
    // For a month that has no data yet (the first days of a month): how much of the commission does not depend on activity, and how heavy each month is on the calendar
    // (the weekday profile of the last complete month times the quiet-day factor of every date), so a starting estimate can be worked out from the month before.
    let stableInr = 0;
    let variableInr = 0;
    for (const b of refBase.values()) { stableInr += b.stable; variableInr += b.variable; }
    const profile = complete[0];
    const monthWeights = {};
    if (profile) {
      const w = model.weekdayWeights(src.business, profile);
      const wd = (date) => new Date(`${date}T00:00:00Z`).getUTCDay();
      for (let i = idxOfYm(currentYm) - 1; i <= idxOfYm(currentYm) + 3; i += 1) {
        const ym = ymOfIdx(i);
        monthWeights[labelOfYm(ym)] = Number(model.datesOf(ym).reduce((a, d) => a + w[wd(d)] * dayFactor(d), 0).toFixed(3));
      }
    }
    const detail = { latest_posted: latestPosted, band_pct: bandPct, backtest: bt, months: summary, marginal_inr_per_txn: varTxns > 0 ? Number((varInr / varTxns).toFixed(2)) : null, stable_inr: Math.round(stableInr), variable_inr: Math.round(variableInr), month_weights: monthWeights };
    db.prepare("UPDATE forecast_run SET status = 'completed', finished_at = ?, detail = ? WHERE id = ?").run(Date.now(), JSON.stringify(detail), runId);
    return { run_id: runId, status: 'completed', ...detail };
  } catch (err) {
    return fail(err.message);
  } finally {
    try {
      sourceDb.close();
    } catch {
      /* already closed */
    }
  }
}

// Where each CSP is heading this month — computed on demand (never stored), with the SAME model and
// the same inputs as the daily run, so the Ask screen and the Command Center agree. Cached for a
// few minutes per data day because it walks every CSP.
const projectionCache = new Map();
function projectCsps(db, sourceDb, { businessId, nowMs = Date.now() }) {
  const src = loadSource(sourceDb);
  const postedLabels = [...src.posted.keys()].sort((a, b) => scoring.parseMonth(b) - scoring.parseMonth(a));
  if (postedLabels.length === 0) return null;
  const latestPosted = postedLabels[0];
  const currentYm = ymOfLabel(istParts(nowMs).monthLabel);
  const last = lastDataDate(src.business, currentYm);
  const complete = model.completeMonths(src.business);
  const profileYm = complete.find((m) => m < currentYm);
  if (!last || !profileYm) return null;
  const cacheKey = `${businessId}|${last}|${latestPosted}`;
  const hit = projectionCache.get(cacheKey);
  if (hit && nowMs - hit.at < 10 * 60_000) return hit.value;
  const base = buildBase(src, latestPosted, profileYm);
  const rows = model.estimateMonth({ ym: currentYm, lastDate: last, cspBase: base, txns: src.txns, weights: model.weekdayWeights(src.business, profileYm), profileDays: model.daysInMonth(profileYm), perCspAtLastDay: true, dayFactor: calendarContext.dayFactor(db, businessId) });
  const byCode = new Map();
  for (const r of rows) if (r.level === 'csp' && r.date === last) byCode.set(r.key, { accrued_inr: r.accrued_inr, projected_inr: r.projected_inr, cum_txns: r.cum_txns, projected_txns: r.projected_txns });
  const backtestResult = backtest(src, postedLabels, calendarContext.dayFactor(db, businessId));
  const value = { month: labelOfYm(currentYm), as_of: last, latest_posted: latestPosted, days_elapsed: Number(last.slice(8)), days_in_month: model.daysInMonth(currentYm), band_pct: backtestResult ? Math.min(10, Math.max(4, Math.abs(backtestResult.error_pct) * 2)) : DEFAULT_BAND_PCT, byCode };
  projectionCache.set(cacheKey, { at: nowMs, value });
  return value;
}

// ---- read model for the API / Command Center ----

// The closed month's post-mortem reads the rack database, so it is cached for a few minutes (the page asks every minute).
const pmCache = new Map();
function closedMonthPostMortem(db, businessId, month, source, nowMs) {
  if (!month) return null;
  const key = `${businessId}|${month}`;
  const hit = pmCache.get(key);
  if (hit && nowMs - hit.at < 10 * 60_000) return hit.value;
  let value = null;
  try {
    const { sourceDb } = source();
    if (sourceDb) value = postMortem(sourceDb, db, { businessId, month, targetInr: businessSettings.monthlyGoal(db, businessId) });
  } catch {
    value = null; // the rack database is unreachable: the page just shows the figures without the reasons
  }
  pmCache.set(key, { at: nowMs, value });
  return value;
}

function overview(db, { businessId, nowMs = Date.now(), source = () => mappedSource(db, businessId) }) {
  const run = db.prepare("SELECT * FROM forecast_run WHERE business_id = ? AND status = 'completed' ORDER BY started_at DESC LIMIT 1").get(businessId) || null;
  const detail = run && run.detail ? JSON.parse(run.detail) : null;
  const bandPct = detail ? detail.band_pct : DEFAULT_BAND_PCT;
  const currentYm = ymOfLabel(istParts(nowMs).monthLabel);
  const months = db.prepare('SELECT DISTINCT month FROM forecast_daily WHERE business_id = ?').all(businessId).map((r) => r.month)
    .sort((a, b) => scoring.parseMonth(a) - scoring.parseMonth(b));

  const out = months.map((label) => {
    const ym = ymOfLabel(label);
    const rows = db.prepare('SELECT as_of, level, node_key, cum_txns, accrued_inr, projected_inr FROM forecast_daily WHERE business_id = ? AND month = ? ORDER BY as_of').all(businessId, label);
    const biz = rows.filter((r) => r.level === 'business');
    let prev = 0;
    const series = biz.map((r) => {
      const dayInr = r.accrued_inr - prev;
      prev = r.accrued_inr;
      return { date: r.as_of, cum_txns: Math.round(r.cum_txns), accrued_inr: Math.round(r.accrued_inr), day_inr: Math.round(dayInr), projected_inr: Math.round(r.projected_inr) };
    });
    const last = series[series.length - 1];
    const lastDate = last ? last.date : null;
    const frozen = db.prepare("SELECT estimate_inr, actual_inr, error_pct FROM forecast_month WHERE business_id = ? AND month = ? AND level = 'business'").get(businessId, label) || null;
    const projected = last ? last.projected_inr : 0;
    const dd = detail && Array.isArray(detail.months) ? detail.months.find((x) => x.month === label) : null;
    const hasRange = dd && dd.low_inr && dd.high_inr;
    const overlay = db.prepare('SELECT adjust_pct, summary, events, created_at FROM forecast_overlay WHERE business_id = ? AND month = ?').get(businessId, label) || null;
    return {
      month: label,
      status: frozen && frozen.actual_inr !== null ? 'posted' : ym < currentYm ? 'awaiting_actual' : 'running',
      actual_inr: frozen && frozen.actual_inr !== null ? Math.round(frozen.actual_inr) : null,
      error_pct: frozen && frozen.error_pct !== null ? frozen.error_pct : null,
      as_of: lastDate,
      days_elapsed: series.length,
      days_in_month: model.daysInMonth(ym),
      accrued_inr: last ? last.accrued_inr : 0,
      projected_inr: projected,
      low_inr: hasRange ? Math.min(dd.low_inr, Math.round(projected)) : Math.round(projected * (1 - bandPct / 100)),
      high_inr: hasRange ? Math.max(dd.high_inr, Math.round(projected)) : Math.round(projected * (1 + bandPct / 100)),
      drivers: dd ? dd.drivers : null,
      scenarios: dd ? dd.scenarios : null,
      overlay: overlay ? { adjust_pct: overlay.adjust_pct, with_overlay_inr: Math.round(projected * (1 + overlay.adjust_pct / 100)), summary: overlay.summary, events: JSON.parse(overlay.events), created_at: overlay.created_at } : null,
      frozen_estimate_inr: frozen && frozen.estimate_inr ? Math.round(frozen.estimate_inr) : null,
      series,
      rms: rows.filter((r) => r.level === 'rm' && r.as_of === lastDate).map((r) => ({ rm: r.node_key, accrued_inr: Math.round(r.accrued_inr), projected_inr: Math.round(r.projected_inr), cum_txns: Math.round(r.cum_txns) })).sort((a, b) => b.projected_inr - a.projected_inr),
    };
  });

  const accuracy = db
    .prepare("SELECT month, estimate_inr, actual_inr, error_pct, actual_at FROM forecast_month WHERE business_id = ? AND level = 'business' AND actual_inr IS NOT NULL ORDER BY actual_at DESC")
    .all(businessId)
    .map((r) => ({ month: r.month, estimate_inr: r.estimate_inr === null ? null : Math.round(r.estimate_inr), actual_inr: Math.round(r.actual_inr), error_pct: r.error_pct }));

  return {
    business_target_inr: businessSettings.monthlyGoal(db, businessId),
    latest_posted_month: detail ? detail.latest_posted : null,
    postmortem: closedMonthPostMortem(db, businessId, detail ? detail.latest_posted : null, source, nowMs),
    band_pct: bandPct,
    backtest: detail ? detail.backtest : null,
    marginal_inr_per_txn: detail ? detail.marginal_inr_per_txn ?? null : null,
    last_run: run ? { finished_at: run.finished_at, trigger: run.trigger } : null,
    months: out,
    accuracy,
  };
}

module.exports = { runCommissionForecast, overview, backtest, projectCsps, BUSINESS_TARGET_INR };
