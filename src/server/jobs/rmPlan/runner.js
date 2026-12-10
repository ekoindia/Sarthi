'use strict';

// Generates the RM daily plan for a date (default: today, IST) and exposes the
// reads the API / RM portal need. Runs after growth scoring (scheduler.js).

const crypto = require('node:crypto');
const { openSource } = require('../opsWatchdog/runner');
const sheetMap = require('../../sourceSync/sheetMap');
const cspCard = require('../../entities/rmPortal/cspCard');
const { mappedSource } = require('../../sourceSync/mapped');
const { productLedger } = require('../growthScoring/runner');
const businessSettings = require('../../businessSettings/store');
const planner = require('./planner');
const calendar = require('./calendar');
const scoringMonthKey = (label) => require('../growthScoring/scoring').parseMonth(label) || 0;

function runRmPlan(db, { businessId, planDate = null, trigger = 'scheduled', nowMs = Date.now(), source = () => mappedSource(db, businessId), callsPerRm } = {}) {
  const date = planDate || planner.istDate(nowMs);
  const runId = crypto.randomUUID();
  db.prepare('INSERT INTO rm_plan_run (id, business_id, plan_date, trigger, started_at, status) VALUES (?, ?, ?, ?, ?, ?)').run(runId, businessId, date, trigger, nowMs, 'running');
  const fail = (error) => {
    db.prepare("UPDATE rm_plan_run SET status = 'failed', finished_at = ?, error = ? WHERE id = ?").run(Date.now(), error, runId);
    return { run_id: runId, status: 'failed', error };
  };

  const { sourceDb } = source();
  try {
    const ledger = sourceDb ? (code, labels) => productLedger(sourceDb, code, labels) : null;
    const lookupMobile = sourceDb
      ? (code) => {
          try {
            const r = sourceDb.prepare('SELECT mobile FROM csp_master WHERE code = ?').get(code);
            return r ? r.mobile : null;
          } catch {
            return null;
          }
        }
      : null;
    const built = planner.buildRmPlans(db, { businessId, planDate: date, nowMs, productLedger: ledger, lookupMobile, callsPerRm, trigger });
    if (built.error) return fail(built.error);
    const { rms, calls } = planner.persistRmPlans(db, built, nowMs);
    db.prepare("UPDATE rm_plan_run SET status = 'completed', finished_at = ?, rms = ?, calls = ? WHERE id = ?").run(Date.now(), rms, calls, runId);
    return { run_id: runId, status: 'completed', plan_date: date, working_day: built.working, rest_reason: built.reason, rms, calls };
  } catch (err) {
    return fail(err.message);
  } finally {
    try {
      if (sourceDb) sourceDb.close();
    } catch {
      /* already closed */
    }
  }
}

const parse = (s) => {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};

function shapeCall(r, sheetCall, card) {
  return {
    card: card || null,
    sheet_call: sheetCall ? { status: sheetCall.status, call_type: sheetCall.call_type, count: sheetCall.call_count, owner: sheetCall.owner, remarks: sheetCall.remarks } : null,
    id: r.id, rank: r.rank, external_ref: r.external_ref, name: r.csp_name, phone: r.phone, priority: r.priority,
    daily_target_txns: r.daily_target_txns, daily_target_inr: Math.round(r.daily_target_inr), potential_inr: Math.round(r.recoverable_inr),
    reasons: parse(r.reasons) || [], talk_points: parse(r.talk_points) || [], opening_line: r.opening_line, status: r.status, note: r.note,
  };
}

// The RM's own view of a day: target + the calls to make. Nothing is invented —
// when no plan was generated for that date, `generated` is false.
function planForRm(db, { businessId, rmName, date }) {
  const holidays = planner.loadHolidays(db, businessId);
  const status = calendar.dayStatus(date, holidays);
  const target = db.prepare('SELECT * FROM rm_day_target WHERE business_id = ? AND plan_date = ? AND rm_name = ?').get(businessId, date, rmName) || null;
  const rows = db
    .prepare('SELECT * FROM rm_daily_plan WHERE business_id = ? AND plan_date = ? AND rm_name = ? ORDER BY rank')
    .all(businessId, date, rmName);
  // Who has already been called today, according to the Calling Sheet (refreshed every hour)
  const sheetCalls = sheetMap.callsOn(db, businessId, date);
  const cards = cspCard.cardsFor(db, businessId, rows.map((r) => r.external_ref), { date });
  const calls = rows.map((r) => shapeCall(r, sheetCalls.get(r.external_ref), cards.get(r.external_ref)));
  return {
    date,
    is_working_day: status.working,
    rest_reason: status.reason,
    next_working_day: status.working ? null : calendar.nextWorkingDay(date, holidays),
    generated: Boolean(target),
    target: target && {
      monthly_target_inr: Math.round(target.monthly_target_inr),
      monthly_target_txns: Math.round(target.monthly_target_txns),
      mtd_txns: Math.round(target.mtd_txns),
      est_mtd_inr: Math.round(target.est_mtd_inr),
      daily_target_txns: Math.round(target.daily_target_txns),
      daily_target_inr: Math.round(target.daily_target_inr),
      working_days_in_month: target.working_days_in_month,
      working_days_left: target.working_days_left,
      csp_count: target.csp_count,
      potential_inr: Math.round(target.potential_inr),
    },
    summary: { total: calls.length, done: calls.filter((c) => c.status !== 'open').length, called_in_sheet: calls.filter((c) => c.sheet_call).length },
    calls,
  };
}

const OUTCOMES = ['done', 'unreachable', 'promised', 'open'];

// The RM records what happened on a call. Scoped to their own rm_name.
function recordOutcome(db, { businessId, rmName, id, status, note, nowMs = Date.now() }) {
  if (!OUTCOMES.includes(status)) return { error: 'status must be done, unreachable, promised or open' };
  const row = db.prepare('SELECT id FROM rm_daily_plan WHERE id = ? AND business_id = ? AND rm_name = ?').get(id, businessId, rmName);
  if (!row) return { error: 'not found' };
  db.prepare('UPDATE rm_daily_plan SET status = ?, note = ?, outcome_at = ? WHERE id = ?').run(status, note ? String(note).slice(0, 500) : null, status === 'open' ? null : nowMs, id);
  return { ok: true };
}

// Admin overview for a day: every RM's target and progress.
function overview(db, { businessId, date }) {
  const holidays = planner.loadHolidays(db, businessId);
  const status = calendar.dayStatus(date, holidays);
  const rms = db
    .prepare(
      `SELECT t.*,
         (SELECT COUNT(*) FROM rm_daily_plan p WHERE p.business_id = t.business_id AND p.plan_date = t.plan_date AND p.rm_name = t.rm_name AND p.status != 'open') AS done,
         (SELECT COUNT(*) FROM rm_daily_plan p WHERE p.business_id = t.business_id AND p.plan_date = t.plan_date AND p.rm_name = t.rm_name AND p.status = 'done') AS spoke,
         (SELECT COUNT(*) FROM rm_daily_plan p WHERE p.business_id = t.business_id AND p.plan_date = t.plan_date AND p.rm_name = t.rm_name AND p.status = 'promised') AS will_do,
         (SELECT COUNT(*) FROM rm_daily_plan p WHERE p.business_id = t.business_id AND p.plan_date = t.plan_date AND p.rm_name = t.rm_name AND p.status = 'unreachable') AS unreachable
         FROM rm_day_target t WHERE t.business_id = ? AND t.plan_date = ? ORDER BY t.rm_name`
    )
    .all(businessId, date)
    .map((t) => ({
      rm_name: t.rm_name, csp_count: t.csp_count, calls_planned: t.calls_planned, calls_done: t.done, spoke: t.spoke, will_do: t.will_do, unreachable: t.unreachable, potential_inr: Math.round(t.potential_inr),
      monthly_target_inr: Math.round(t.monthly_target_inr), daily_target_txns: Math.round(t.daily_target_txns), daily_target_inr: Math.round(t.daily_target_inr),
      mtd_txns: Math.round(t.mtd_txns), working_days_left: t.working_days_left, decisions: parse(t.decisions),
    }));
  const last = db.prepare('SELECT * FROM rm_plan_run WHERE business_id = ? ORDER BY started_at DESC LIMIT 1').get(businessId) || null;
  // Where the business stands against its Rs 1 crore: the newest month SBI has
  // posted commission for (it posts in arrears), and the gap that remains.
  const months = db.prepare("SELECT month, revenue FROM growth_score WHERE business_id = ? AND metric = 'commission' AND level = 'business'").all(businessId);
  const latest = months.sort((a, b) => scoringMonthKey(b.month) - scoringMonthKey(a.month))[0] || null;
  // The month that is running RIGHT NOW (the forecast's newest picture, if it is from this month): what has been earned so far and where
  // it is heading. This is the number to steer by; the posted month above is only the last finished one.
  const runRow = db.prepare("SELECT month, as_of, accrued_inr, projected_inr FROM forecast_daily WHERE business_id = ? AND level = 'business' ORDER BY as_of DESC LIMIT 1").get(businessId);
  const goal = businessSettings.monthlyGoal(db, businessId);
  const running = runRow && String(runRow.as_of).slice(0, 7) === String(date).slice(0, 7)
    ? { month: runRow.month, as_of: runRow.as_of, accrued_inr: Math.round(runRow.accrued_inr), projected_inr: Math.round(runRow.projected_inr), gap_inr: Math.max(0, Math.round(goal - runRow.projected_inr)) }
    : null;
  const callsPotential = rms.reduce((s, r) => s + r.potential_inr, 0);
  const sumKind = (kind) =>
    db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(recoverable_inr), 0) AS inr FROM rm_plan_decision WHERE business_id = ? AND plan_date = ? AND kind = ?').get(businessId, date, kind);
  const queue = sumKind('over_capacity');
  const react = sumKind('reactivation');
  return {
    date, is_working_day: status.working, rest_reason: status.reason, last_run: last, rms,
    target: {
      business_target_inr: businessSettings.monthlyGoal(db, businessId),
      running,
      latest_month: latest ? latest.month : null,
      latest_inr: latest ? Math.round(latest.revenue) : null,
      gap_inr: latest ? Math.max(0, Math.round(businessSettings.monthlyGoal(db, businessId) - latest.revenue)) : null,
      calls_planned: rms.reduce((s, r) => s + r.calls_planned, 0),
      calls_potential_inr: callsPotential,
      queue_count: queue.n,
      queue_potential_inr: Math.round(queue.inr),
      reactivation_count: react.n,
      reactivation_potential_inr: Math.round(react.inr),
      promised_followups: rms.reduce((s, r) => s + r.will_do, 0),
    },
    holidays: [...holidays].map(([d, name]) => ({ date: d, name })).sort((a, b) => a.date.localeCompare(b.date)),
    fixed_holidays: calendar.FIXED_HOLIDAYS,
  };
}

function addHoliday(db, { businessId, date, name, actor }) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) || Number.isNaN(Date.parse(date))) return { error: 'date must be YYYY-MM-DD' };
  if (!name || !String(name).trim()) return { error: 'name is required' };
  db.prepare('INSERT OR REPLACE INTO working_holiday (business_id, date, name, created_at, created_by) VALUES (?, ?, ?, ?, ?)').run(businessId, date, String(name).trim().slice(0, 80), Date.now(), actor || 'unknown');
  return { ok: true };
}

function removeHoliday(db, { businessId, date }) {
  db.prepare('DELETE FROM working_holiday WHERE business_id = ? AND date = ?').run(businessId, date);
  return { ok: true };
}

module.exports = { runRmPlan, planForRm, recordOutcome, overview, addHoliday, removeHoliday };
