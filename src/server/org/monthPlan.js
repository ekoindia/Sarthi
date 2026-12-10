'use strict';

// The Monthly Plan agent. It owns one question: how does the business reach its monthly commission target (Rs 1 crore), and what does each CSP have to do?
//
//   Split     each CSP's share of the target is in proportion to its previous performance: the larger of its baseline and its latest posted month. All shares
//             add up to exactly the target. A CSP that earned more before is asked for more; one that earned nothing is not given a share it cannot carry.
//   Convert   a share in rupees becomes transactions at the CSP's own commission per transaction (the business average when it has no history).
//   Real data what the CSP has done so far this month is read from the dashboard database's own monthly report (src_month_actual), which is copied daily; the
//             growth scores are used only when that report has no row for the CSP. Done so far is subtracted, and what is left is spread over the working days left.
//   Day one   the plan for a month exists from the first run on its first day, because it needs only the previous months and the calendar.
//   Saved     one row per CSP per month in csp_month_plan, rewritten at each refresh, so the RM plan, the CSP's own agent and the CSP-facing message all read
//             the same numbers instead of each working them out again.
//
// The arithmetic is the RM plan's (jobs/rmPlan/planner.js); a test holds the two equal, so they cannot drift apart.

const scoring = require('../jobs/growthScoring/scoring');
const calendar = require('../jobs/rmPlan/calendar');
const planner = require('../jobs/rmPlan/planner');
const businessSettings = require('../businessSettings/store');

const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const sbiLabel = (isoDate) => `${MONTH_ABBR[Number(isoDate.slice(5, 7)) - 1]}-${isoDate.slice(2, 4)}`;
const newest = (rows) => [...rows].sort((a, b) => scoring.parseMonth(b.month) - scoring.parseMonth(a.month))[0] || null;
const inr = (n) => `₹${Math.round(n).toLocaleString('en-IN')}`;

function groupScores(db, businessId, metric) {
  const m = new Map();
  for (const r of db.prepare("SELECT * FROM growth_score WHERE business_id = ? AND metric = ? AND level = 'csp'").all(businessId, metric)) {
    if (!m.has(r.node_key)) m.set(r.node_key, []);
    m.get(r.node_key).push(r);
  }
  return m;
}

/** The plan for the month `nowMs` falls in (the next working month when today is a rest day at the very end), worked out from the data as it is now. */
function compute(db, businessId, { nowMs = Date.now() } = {}) {
  const date = planner.istDate(nowMs);
  const holidays = planner.loadHolidays(db, businessId);
  const working = calendar.dayStatus(date, holidays).working;
  const effectiveDate = working ? date : calendar.nextWorkingDay(date, holidays) || date;
  const left = Math.max(1, calendar.workingDaysLeft(effectiveDate, holidays));
  const share = calendar.dayShare(effectiveDate, holidays); // same rhythm-shaped share the RM plan uses
  const inMonth = calendar.workingDaysOfMonth(effectiveDate, holidays).length;
  const month = effectiveDate.slice(0, 7);

  const comm = groupScores(db, businessId, 'commission');
  const act = groupScores(db, businessId, 'activity');
  if (comm.size === 0 && act.size === 0) return { error: 'growth scores not available yet' };

  const mes = db.prepare("SELECT external_ref, full_name, rm_name FROM micro_entrepreneur WHERE business_id = ? AND deleted_at IS NULL AND status = 'active' AND rm_name IS NOT NULL AND trim(rm_name) != ''").all(businessId);
  const latestComm = (ref) => newest(comm.get(ref) || []);
  // the open month's row is this month's only when it is: on the first day of a month it is still last month's
  const curLabel = sbiLabel(effectiveDate);
  const isCur = (a) => Boolean(a && a.provisional && a.month === curLabel);
  const latestAct = (ref) => { const rows = act.get(ref) || []; return rows.find((r) => r.provisional && r.month === curLabel) || newest(rows); };

  // previous performance: the larger of the baseline and the latest posted month
  const usual = new Map();
  let usualTotal = 0;
  for (const me of mes) {
    const c = latestComm(me.external_ref);
    const base = c ? Math.max(c.baseline, c.revenue) : 0;
    usual.set(me.external_ref, base);
    usualTotal += base;
  }
  // the business's average commission per transaction, for CSPs with no history of their own
  let commTotal = 0;
  let actPrevTotal = 0;
  for (const [ref, rows] of comm) {
    const c = newest(rows);
    const a = (act.get(ref) || []).find((r) => r.month === (c && c.month));
    if (c && a) { commTotal += c.revenue; actPrevTotal += a.revenue; }
  }
  const avgRps = actPrevTotal > 0 ? commTotal / actPrevTotal : 0;
  const goal = businessSettings.monthlyGoal(db, businessId);
  const k = usualTotal > 0 ? goal / usualTotal : 0;

  // what each CSP has done so far this month, from the dashboard database's monthly report
  const dash = new Map();
  try {
    for (const r of db.prepare('SELECT code, txn_count FROM src_month_actual WHERE business_id = ? AND month = ?').all(businessId, sbiLabel(effectiveDate))) dash.set(r.code, r.txn_count);
  } catch { /* the report has not been copied yet */ }

  const rows = mes.map((me) => {
    const ref = me.external_ref;
    const c = latestComm(ref);
    const a = latestAct(ref);
    const aPrev = c ? (act.get(ref) || []).find((r) => r.month === c.month) : null;
    const rps = c && aPrev && aPrev.revenue > 0 && c.revenue > 0 ? c.revenue / aPrev.revenue : avgRps;
    const shareInr = (usual.get(ref) || 0) * k;
    const targetTxns = rps > 0 ? shareInr / rps : 0;
    let mtd = 0;
    let source = 'none';
    if (dash.has(ref)) { mtd = Number(dash.get(ref)) || 0; source = 'dashboard'; }
    else if (isCur(a)) { mtd = Math.round(a.revenue); source = 'growth_score'; }
    const perDay = Math.max(0, Math.ceil((targetTxns - mtd) * share));
    return {
      csp_code: ref, name: me.full_name, rm_name: me.rm_name.trim(), usual_inr: usual.get(ref) || 0, share_inr: shareInr, rps, target_txns: targetTxns,
      mtd_txns: mtd, mtd_source: source, days_left: left, per_day_txns: perDay,
      basis: { baseline: c ? c.baseline : null, latest_revenue: c ? c.revenue : null, latest_month: c ? c.month : null, avg_rps_used: !(c && aPrev && aPrev.revenue > 0 && c.revenue > 0) },
    };
  });
  return { month, date, goal_inr: goal, usual_total: usualTotal, working_days_in_month: inMonth, days_left: left, rows };
}

/** Works the plan out and saves it, replacing the month's rows. Returns the totals. Never throws on missing data: it says why nothing was saved. */
function refresh(db, businessId, { nowMs = Date.now() } = {}) {
  const plan = compute(db, businessId, { nowMs });
  if (plan.error) return { saved: 0, skipped: plan.error };
  db.exec('SAVEPOINT month_plan');
  try {
    db.prepare('DELETE FROM csp_month_plan WHERE business_id = ? AND month = ?').run(businessId, plan.month);
    const ins = db.prepare(`INSERT INTO csp_month_plan (business_id, month, csp_code, rm_name, usual_inr, share_inr, rps, target_txns, mtd_txns, mtd_source, days_left, per_day_txns, basis, generated_at)
                            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const r of plan.rows) ins.run(businessId, plan.month, r.csp_code, r.rm_name, r.usual_inr, r.share_inr, r.rps, r.target_txns, r.mtd_txns, r.mtd_source, r.days_left, r.per_day_txns, JSON.stringify(r.basis), nowMs);
    db.exec('RELEASE month_plan');
  } catch (e) {
    db.exec('ROLLBACK TO month_plan; RELEASE month_plan');
    throw e;
  }
  return { saved: plan.rows.length, month: plan.month, goal_inr: plan.goal_inr };
}

/** The saved plan for one CSP, with the explanation in plain words, or null. */
function forCsp(db, businessId, cspCode) {
  const r = db.prepare('SELECT * FROM csp_month_plan WHERE business_id = ? AND csp_code = ? ORDER BY month DESC LIMIT 1').get(businessId, cspCode);
  if (!r) return null;
  const goal = businessSettings.monthlyGoal(db, businessId);
  const pct = r.target_txns > 0 ? Math.round((r.mtd_txns / r.target_txns) * 100) : null;
  const done = r.mtd_source === 'dashboard' ? `The dashboard database shows ${r.mtd_txns} done so far this month` : r.mtd_source === 'growth_score' ? `${r.mtd_txns} done so far this month (from the growth scores, the dashboard report has no row for this CSP yet)` : 'Nothing done so far this month';
  return {
    month: r.month, usual_inr: Math.round(r.usual_inr), share_inr: Math.round(r.share_inr), target_txns: Math.round(r.target_txns), mtd_txns: r.mtd_txns, mtd_source: r.mtd_source,
    days_left: r.days_left, per_day_txns: r.per_day_txns, pct_done: pct, rps: Math.round(r.rps * 100) / 100, generated_at: r.generated_at,
    words: `Usual earnings about ${inr(r.usual_inr)} a month (the larger of the baseline and the latest posted month). Its share of this month's ${inr(goal)} target is ${inr(r.share_inr)}, which is about ${Math.round(r.target_txns)} transactions at its own ${inr(r.rps)} per transaction. ${done}${pct === null ? '' : ` (${pct}% of its share)`}. To get there it needs about ${r.per_day_txns} a day for the ${r.days_left} working days left.`,
  };
}

/** The business in one view: the target, what the shares add up to, what is done, what is left, and the forecast beside it. */
function summary(db, businessId, { nowMs = Date.now() } = {}) {
  const month = (db.prepare('SELECT MAX(month) AS m FROM csp_month_plan WHERE business_id = ?').get(businessId) || {}).m;
  if (!month) return null;
  const t = db.prepare(`SELECT COUNT(*) AS csps, SUM(share_inr) AS share, SUM(target_txns) AS target_txns, SUM(mtd_txns) AS mtd, SUM(per_day_txns) AS per_day, MAX(days_left) AS days_left, MAX(generated_at) AS at
                          FROM csp_month_plan WHERE business_id = ? AND month = ?`).get(businessId, month);
  const goal = businessSettings.monthlyGoal(db, businessId);
  // the picture against the target: what the running month is projected to earn (counted day by day by the Commission Forecast agent) and what the last
  // month actually earned once SBI posted it
  let forecast = null;
  try {
    const label = `${MONTH_ABBR[Number(month.slice(5, 7)) - 1]}-${month.slice(2, 4)}`;
    const d = db.prepare("SELECT as_of, accrued_inr, projected_inr FROM forecast_daily WHERE business_id = ? AND month = ? AND level = 'business' ORDER BY as_of DESC LIMIT 1").get(businessId, label);
    const f = d ? null : db.prepare("SELECT estimate_inr FROM forecast_month WHERE business_id = ? AND level = 'business' AND month = ?").get(businessId, label);
    const last = db.prepare("SELECT month, estimate_inr, actual_inr FROM forecast_month WHERE business_id = ? AND level = 'business' AND actual_inr IS NOT NULL ORDER BY actual_at DESC LIMIT 1").get(businessId);
    const projected = d ? d.projected_inr : f ? f.estimate_inr : null;
    if (projected || last) {
      forecast = {
        projected_inr: projected ? Math.round(projected) : null, accrued_inr: d ? Math.round(d.accrued_inr) : null, as_of: d ? d.as_of : null,
        gap_inr: projected ? Math.round(goal - projected) : null,
        last_actual: last ? { month: last.month, actual_inr: Math.round(last.actual_inr), estimate_inr: last.estimate_inr ? Math.round(last.estimate_inr) : null, to_target_pct: Math.round(((goal / last.actual_inr) - 1) * 1000) / 10 } : null,
      };
    }
  } catch { /* no forecast yet */ }
  const byRm = db.prepare(`SELECT rm_name AS rm, COUNT(*) AS csps, SUM(share_inr) AS share, SUM(target_txns) AS target_txns, SUM(mtd_txns) AS mtd, SUM(per_day_txns) AS per_day
                             FROM csp_month_plan WHERE business_id = ? AND month = ? GROUP BY rm_name ORDER BY share DESC`).all(businessId, month);
  return {
    month, goal_inr: goal, share_inr: Math.round(t.share || 0), csps: t.csps, target_txns: Math.round(t.target_txns || 0), mtd_txns: t.mtd || 0, per_day_txns: t.per_day || 0,
    days_left: t.days_left, generated_at: t.at, forecast,
    by_rm: byRm.map((r) => ({ rm: r.rm, csps: r.csps, share_inr: Math.round(r.share), target_txns: Math.round(r.target_txns), mtd_txns: r.mtd, per_day_txns: r.per_day })),
  };
}

// The one line a CSP is told in the daily scheme message, from the saved plan: its transaction target for the month, what it has done so far (the dashboard
// database's figure) and what it needs a day. Every path that builds the message calls this, so the text is the same wherever it is built and the last gate can
// check it against the plan. Null when the operator has switched it off, when there is no plan for this month, or when the CSP has no share to carry.
const LINE_OPEN = /Is mahine ka aapka transaction target (\d+) hai, ab tak (\d+) hue\. Roz lagbhag (\d+) transaction karein\./;
const LINE_DONE = /Is mahine ka aapka transaction target (\d+) tha, aapne (\d+) kar liye hain\. Shukriya!/;

function lineFor(db, meId, { nowMs = Date.now() } = {}) {
  const me = db.prepare('SELECT business_id, external_ref FROM micro_entrepreneur WHERE id = ?').get(meId);
  if (!me) return null;
  if (businessSettings.get(db, me.business_id).month_plan_in_digest === false) return null;
  const month = planner.istDate(nowMs).slice(0, 7);
  const r = db.prepare('SELECT target_txns, mtd_txns, per_day_txns FROM csp_month_plan WHERE business_id = ? AND csp_code = ? AND month = ?').get(me.business_id, me.external_ref, month);
  if (!r) return null;
  const target = Math.round(r.target_txns);
  if (target < 1) return null;
  if (r.mtd_txns >= target) return `Is mahine ka aapka transaction target ${target} tha, aapne ${r.mtd_txns} kar liye hain. Shukriya!`;
  return `Is mahine ka aapka transaction target ${target} hai, ab tak ${r.mtd_txns} hue. Roz lagbhag ${r.per_day_txns} transaction karein.`;
}

module.exports = { compute, refresh, forCsp, summary, lineFor, LINE_OPEN, LINE_DONE };
