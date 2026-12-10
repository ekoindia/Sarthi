'use strict';

// Promises, and whether TARA kept them. An SLI is a measurement (did the data arrive by 10:30?), an SLO is the target for it (on 95% of days), and the error budget is how many
// misses the target allows. Everything is counted from what TARA recorded about its own runs (the same tables the Telemetry page reads); nothing here is typed in by hand
// except the promises themselves.
//
//   evaluate(db, businessId, nowMs)  ->  [{ key, name, promise, target_pct, good, total, pct, budget: { allowed, used, left }, status, days: [{ date, ok }] }]
//   status    met        every miss is inside the budget and more than a quarter of the budget is left
//             at_risk    the target is still met but the budget is nearly used up (a quarter or less left)
//             breached   more misses than the budget allows
//             no_data    nothing counted yet, so no verdict (never shown as 100%)
//
// A day counts only once its deadline has passed (India time), so a message due at 12:00 is not a miss at 09:00.

const IST_MS = 5.5 * 3600e3;
const DAY_MS = 86400e3;
const WINDOW_DAYS = 28; // four weeks: long enough that one bad day at a 95% target is a used-up budget, not an instant failure
const istDate = (ms) => new Date(ms + IST_MS).toISOString().slice(0, 10);
/** the moment HH:MM India time on `date` (YYYY-MM-DD), as epoch ms */
const at = (date, hhmm) => { const [h, m] = hhmm.split(':').map(Number); return Date.parse(`${date}T00:00:00Z`) + (h * 60 + m) * 60000 - IST_MS; };

// the daily jobs that must each complete once a day (table keeps the runs; a run counts for the India date it started on)
const DAILY_JOBS = [
  ['SBI daily copy', 'source_sync_run'], ['Sheet syncs', 'sheet_sync_run'], ['Growth scoring', 'growth_run'], ['RM plan', 'rm_plan_run'],
  ['Commission forecast', 'forecast_run'], ['Opportunity engine', 'opportunity_run'], ['Outcome check', 'agent_eval_run'],
];

function lastDays(nowMs, n) {
  const out = [];
  for (let i = n - 1; i >= 0; i -= 1) out.push(istDate(nowMs - i * DAY_MS));
  return out;
}

function verdict(good, total, target) {
  if (!total) return { pct: null, budget: { allowed: 0, used: 0, left: 0 }, status: 'no_data' };
  const pct = Math.round((good / total) * 1000) / 10;
  const allowed = Math.floor(total * (1 - target / 100) + 1e-9);
  const used = total - good;
  const left = allowed - used;
  const status = used > allowed ? 'breached' : allowed > 0 && left <= Math.ceil(allowed * 0.25) ? 'at_risk' : 'met';
  return { pct, budget: { allowed, used, left }, status };
}

function evaluate(db, businessId, nowMs = Date.now()) {
  const safe = (fn, fallback) => { try { return fn(); } catch { return fallback; } };
  const days = lastDays(nowMs, WINDOW_DAYS);
  const out = [];

  // a day-based promise: one yes/no per day, counted once its deadline (India time) has passed
  // `firstOf(table)` is the India date of the first run the system ever recorded for that job: days before it are not misses, the job did not exist yet
  // a promise about several jobs counts from the day the LAST of them first ran (before that it could not have been kept), and from nothing if one never ran
  const firstOf = (tables) => {
    const ts = tables.map((t) => safe(() => db.prepare(`SELECT MIN(started_at) AS t FROM ${t} WHERE business_id = ?`).get(businessId).t, null));
    return ts.every(Boolean) ? istDate(Math.max(...ts)) : null;
  };
  const dayPromise = (key, name, promise, target, deadline, isGood, tables) => {
    const first = firstOf(tables);
    const rows = days.map((date) => {
      if (first === null || date < first) return { date, ok: null }; // before the first recorded run, or nothing recorded at all
      if (nowMs < at(date, deadline)) return { date, ok: null }; // not due yet
      return { date, ok: Boolean(safe(() => isGood(date), false)) };
    });
    const counted = rows.filter((r) => r.ok !== null);
    out.push({ key, name, promise, target_pct: target, good: counted.filter((r) => r.ok).length, total: counted.length, ...verdict(counted.filter((r) => r.ok).length, counted.length, target), days: rows });
  };

  dayPromise('data', 'Data in', 'The SBI daily copy has finished by 10:30 am', 95, '10:30', (date) => {
    const r = db.prepare("SELECT MIN(finished_at) AS f FROM source_sync_run WHERE business_id = ? AND status = 'completed' AND started_at >= ? AND started_at < ?").get(businessId, at(date, '00:00'), at(date, '00:00') + DAY_MS);
    return r.f && r.f <= at(date, '10:30');
  }, ['source_sync_run']);

  dayPromise('whatsapp', 'WhatsApp out', 'Today\'s WhatsApp messages have been sent by 12:00 noon', 95, '12:00', (date) => {
    const r = db.prepare("SELECT MIN(COALESCE(finished_at, updated_at)) AS f, SUM(sent) AS sent FROM external_send_run WHERE business_id = ? AND channel = 'whatsapp' AND run_date = ? AND status = 'completed'").get(businessId, date);
    return r.f && r.sent > 0 && r.f <= at(date, '12:00');
  }, ['external_send_run']);

  dayPromise('jobs', 'Daily jobs on time', 'Every daily job (7 of them) completed that day', 95, '23:59', (date) => {
    const from = at(date, '00:00');
    return DAILY_JOBS.every(([, table]) => db.prepare(`SELECT 1 FROM ${table} WHERE business_id = ? AND status = 'completed' AND started_at >= ? AND started_at < ? LIMIT 1`).get(businessId, from, from + DAY_MS));
  }, DAILY_JOBS.map(([, table]) => table));

  // an event-based promise: of every message that was tried, 99% reached the sender's "sent" state
  const sent = safe(() => db.prepare("SELECT COALESCE(SUM(sent), 0) AS s, COALESCE(SUM(failed), 0) AS f FROM external_send_run WHERE business_id = ? AND run_date >= ? AND status = 'completed'").get(businessId, days[0]), { s: 0, f: 0 });
  const perDay = days.map((date) => {
    const r = safe(() => db.prepare("SELECT COALESCE(SUM(sent), 0) AS s, COALESCE(SUM(failed), 0) AS f FROM external_send_run WHERE business_id = ? AND run_date = ? AND status = 'completed'").get(businessId, date), { s: 0, f: 0 });
    return { date, ok: r.s + r.f === 0 ? null : r.f / (r.s + r.f) <= 0.01 };
  });
  out.push({ key: 'delivery', name: 'Messages delivered', promise: '99 of every 100 messages tried are sent (WhatsApp and email)', target_pct: 99, good: sent.s, total: sent.s + sent.f, ...verdict(sent.s, sent.s + sent.f, 99), days: perDay });

  return out;
}

module.exports = { evaluate, verdict, DAILY_JOBS, WINDOW_DAYS };
