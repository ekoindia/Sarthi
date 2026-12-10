'use strict';

// Telemetry: what TARA is actually doing, read from what it recorded about itself. The harness page says what exists; this says what is happening.
//
//   running   Is every job running, when did it last finish, and did it succeed?
//   did       What did it do: messages sent and failed per day, RM calls planned and worked, today's plan, Login Day calls.
//   worked    Did it work: what happened after we acted (the outcome check), what RMs recorded, what the voice platform reported.
//   right     Is it right: open alerts, what the last check held back, and what the source copies disagreed on.
//
// Everything is read from the database when the page opens. Where nothing is recorded (a job that keeps no run history, results that never arrive) it says
// so instead of showing zero as though it were a measurement.

const slo = require('./slo');
const { runbookFor } = require('./runbooks');

const IST_MS = 5.5 * 3600e3;
const DAY_MS = 86400e3;
const istDate = (ms) => new Date(ms + IST_MS).toISOString().slice(0, 10);
const OK = new Set(['completed', 'ok', 'success', 'done']);

// One row per job. `table` keeps its run history; hours is how late a run may be before it counts as late.
const JOBS = [
  { key: 'source', name: 'SBI daily copy', when: 'Daily 09:50 IST', table: 'source_sync_run', biz: true, hours: 30 },
  { key: 'snapshot', name: 'Calling Sheet copy', when: 'Every hour', table: 'csp_sheet_snapshot_run', biz: true, hours: 3 },
  { key: 'sheetsync', name: 'Sheet syncs (goals)', when: 'Daily about 10:10 IST', table: 'sheet_sync_run', biz: true, hours: 26 },
  { key: 'growth', name: 'Growth scoring', when: 'Daily', table: 'growth_run', biz: true, hours: 26 },
  { key: 'rmplan', name: 'RM plan', when: 'Daily about 11:40 IST', table: 'rm_plan_run', biz: true, hours: 26 },
  { key: 'forecast', name: 'Commission forecast', when: 'Daily', table: 'forecast_run', biz: true, hours: 26 },
  { key: 'opportunities', name: 'Opportunity engine', when: 'Daily', table: 'opportunity_run', biz: true, hours: 26 },
  { key: 'eval', name: 'Outcome check', when: 'Daily', table: 'agent_eval_run', biz: true, hours: 26 },
  { key: 'whatsapp', name: 'WhatsApp send', when: 'Daily', table: 'external_send_run', biz: true, hours: 26, where: "channel = 'whatsapp'", start: 'started_at' },
  { key: 'email', name: 'Email send', when: 'Daily', table: 'external_send_run', biz: true, hours: 26, where: "channel = 'email'", start: 'started_at' },
  { key: 'areawatch', name: 'Area watch (weather and SBI news)', when: 'Daily 08:30 IST', table: 'area_watch_run', biz: true, hours: 26 },
  { key: 'watchdog', name: 'Watchdog', when: 'Every 5 minutes', table: 'ops_watchdog_run', biz: false, hours: 0.25, status: null },
];

function jobState(db, businessId, nowMs, j) {
  const base = `${j.biz ? 'business_id = ? AND ' : ''}${j.where ? `${j.where} AND ` : ''}1 = 1`;
  const a = j.biz ? [businessId] : [];
  const start = j.start || 'started_at';
  const statusCol = j.status === null ? null : 'status';
  try {
    const last = db.prepare(`SELECT ${start} AS s, finished_at AS f${statusCol ? ', status' : ''}${j.table === 'ops_watchdog_run' ? ', error' : ''} FROM ${j.table} WHERE ${base} ORDER BY ${start} DESC LIMIT 1`).get(...a);
    if (!last) return { ...pub(j), state: 'no_history', note: 'No run recorded yet.' };
    const okWhere = statusCol ? `${base} AND status IN ('completed', 'ok', 'success', 'done')` : `${base} AND error IS NULL`;
    const lastOk = db.prepare(`SELECT MAX(finished_at) AS f FROM ${j.table} WHERE ${okWhere}`).get(...a).f;
    const since = nowMs - 7 * DAY_MS;
    const week = db.prepare(`SELECT COUNT(*) AS n${statusCol ? ", SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS bad" : ', SUM(CASE WHEN error IS NOT NULL THEN 1 ELSE 0 END) AS bad'} FROM ${j.table} WHERE ${base} AND ${start} > ?`).get(...a, since);
    const failedNow = statusCol ? last.status === 'failed' : Boolean(last.error);
    const running = statusCol ? last.status === 'running' && !last.f : !last.f;
    // how long a run usually takes: the middle (P50) and the slow end (P95) of the last 30 finished runs
    const durs = db.prepare(`SELECT finished_at - ${start} AS d FROM ${j.table} WHERE ${base} AND finished_at IS NOT NULL ORDER BY ${start} DESC LIMIT 30`).all(...a).map((r) => r.d).filter((d) => d >= 0).sort((x, y) => x - y);
    const pick = (q) => (durs.length ? durs[Math.min(durs.length - 1, Math.ceil(q * durs.length) - 1)] : null);
    const lateBy = lastOk ? (nowMs - lastOk) / 3600e3 - j.hours : null;
    let state = 'ok';
    if (failedNow) state = 'failed';
    else if (running && nowMs - last.s > 30 * 60e3) state = 'stuck';
    else if (lastOk === null || lateBy > 0) state = 'late';
    return {
      ...pub(j), state, last_started: last.s, last_finished: last.f || null, last_ok: lastOk || null, duration_ms: last.f ? last.f - last.s : null,
      runs_7d: week.n, failed_7d: week.bad || 0, p50_ms: pick(0.5), p95_ms: pick(0.95), timed_runs: durs.length, late_by_hours: lateBy !== null && lateBy > 0 ? Math.round(lateBy * 10) / 10 : null,
    };
  } catch (e) {
    return { ...pub(j), state: 'no_history', note: 'This job keeps no run history here.' };
  }
}
const pub = (j) => ({ key: j.key, name: j.name, when: j.when });

function lastDays(nowMs, n) {
  const out = [];
  for (let i = n - 1; i >= 0; i--) out.push(istDate(nowMs - i * DAY_MS));
  return out;
}

function compute(db, businessId, nowMs = Date.now()) {
  const safe = (fn, fallback = null) => { try { return fn(); } catch { return fallback; } };
  const days = lastDays(nowMs, 14);
  const from = days[0];

  // ---- running ----
  const jobs = JOBS.map((j) => jobState(db, businessId, nowMs, j));

  // ---- did ----
  const sendRows = safe(() => db.prepare('SELECT run_date, channel, claimed, sent, failed FROM external_send_run WHERE business_id = ? AND run_date >= ? ORDER BY run_date').all(businessId, from), []);
  const sends = ['whatsapp', 'email'].map((ch) => ({
    channel: ch,
    series: days.map((d) => { const r = sendRows.filter((x) => x.channel === ch && x.run_date === d).reduce((a, x) => ({ claimed: a.claimed + (x.claimed || 0), sent: a.sent + (x.sent || 0), failed: a.failed + (x.failed || 0) }), { claimed: 0, sent: 0, failed: 0 }); return { date: d, ...r }; }),
  }));
  const rmRows = safe(() => db.prepare("SELECT plan_date AS d, COUNT(*) AS planned, SUM(CASE WHEN status <> 'open' THEN 1 ELSE 0 END) AS worked FROM rm_daily_plan WHERE business_id = ? AND plan_date >= ? GROUP BY plan_date").all(businessId, from), []);
  const rmSeries = days.map((d) => { const r = rmRows.find((x) => x.d === d); return { date: d, planned: r ? r.planned : 0, worked: r ? r.worked || 0 : 0 }; });
  const today = istDate(nowMs);
  const todayNudges = safe(() => db.prepare('SELECT status, COUNT(*) AS n FROM nudge WHERE business_id = ? AND scheduled_for = ? GROUP BY status').all(businessId, today), []);
  const loginCalls = safe(() => db.prepare('SELECT status, COUNT(*) AS n FROM campaign_call WHERE business_id = ? GROUP BY status').all(businessId), []);

  // ---- worked ----
  const ev = safe(() => db.prepare("SELECT as_of, csps, sent, failed, matured, acted, base_windows, base_acted FROM agent_eval_node WHERE business_id = ? AND level = 'business' ORDER BY as_of DESC LIMIT 1").get(businessId));
  const rate = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);
  const outcome = ev ? {
    as_of: ev.as_of, messages_sent: ev.sent, messages_failed: ev.failed, matured: ev.matured, acted: ev.acted, acted_pct: rate(ev.acted, ev.matured),
    base_windows: ev.base_windows, base_acted: ev.base_acted, base_pct: rate(ev.base_acted, ev.base_windows),
    lift_points: rate(ev.acted, ev.matured) !== null && rate(ev.base_acted, ev.base_windows) !== null ? Math.round((rate(ev.acted, ev.matured) - rate(ev.base_acted, ev.base_windows)) * 10) / 10 : null,
  } : null;
  const rmOutcomes = safe(() => db.prepare("SELECT status, COUNT(*) AS n FROM rm_daily_plan WHERE business_id = ? AND plan_date >= ? AND status <> 'open' GROUP BY status").all(businessId, from), []);
  const voice = {
    handed_over: safe(() => db.prepare("SELECT COUNT(*) AS n FROM campaign_call WHERE business_id = ? AND status IN ('queued', 'failed')").get(businessId).n, null),
    results: safe(() => db.prepare('SELECT COUNT(*) AS n FROM campaign_call WHERE business_id = ? AND result IS NOT NULL').get(businessId).n, null),
    questions: safe(() => db.prepare('SELECT COUNT(*) AS n FROM campaign_call_question WHERE call_row_id IN (SELECT id FROM campaign_call WHERE business_id = ?)').get(businessId).n, null),
  };

  // ---- right ----
  const open = safe(() => db.prepare('SELECT check_key, severity, title, first_seen_at, last_seen_at FROM ops_finding WHERE resolved_at IS NULL ORDER BY CASE severity WHEN \'crit\' THEN 0 WHEN \'warn\' THEN 1 ELSE 2 END, first_seen_at').all(), []);
  const resolved7 = safe(() => db.prepare('SELECT COUNT(*) AS n FROM ops_finding WHERE resolved_at > ?').get(nowMs - 7 * DAY_MS).n, null);
  const solved = safe(() => db.prepare('SELECT check_key, severity, title, detail, first_seen_at, resolved_at, resolution, fix_note FROM ops_finding WHERE resolved_at IS NOT NULL ORDER BY resolved_at DESC LIMIT 15').all(), []).map((f) => {
    const times = safe(() => db.prepare('SELECT COUNT(*) AS n FROM ops_finding WHERE check_key = ?').get(f.check_key).n, 1);
    return { ...f, times_seen: times, ...runbookFor(f.check_key) };
  });
  const held = safe(() => db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(attempts), 0) AS attempts FROM message_hold WHERE business_id = ?').get(businessId), { n: null, attempts: null });
  const syncIssues = safe(() => db.prepare('SELECT kind, COUNT(*) AS n FROM source_sync_issue WHERE run_id = (SELECT id FROM source_sync_run WHERE business_id = ? ORDER BY started_at DESC LIMIT 1) GROUP BY kind ORDER BY n DESC').all(businessId), []);

  // ---- told: what was written to the shared agents, who decided what it meant, and how the instruction was applied ----
  const told = safe(() => db.prepare('SELECT * FROM agent_chat_decision WHERE business_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 12').all(businessId), []).map((d) => {
    const ins = d.instruction_id ? safe(() => db.prepare("SELECT payload, valid_until FROM context_item WHERE id = ? AND kind = 'instruction'").get(d.instruction_id)) : null;
    const p = ins ? safe(() => JSON.parse(ins.payload), {}) || {} : {};
    const eff = p.effect || null;
    const status = !ins ? null : ins.valid_until > nowMs ? 'active' : 'ended or withdrawn';
    return {
      at: d.created_at, agent: d.node_name, message: d.message, decided_by: d.source, action: d.action, product: d.product, until: d.until_date, reason: d.reason, latency_ms: d.latency_ms, error: d.error,
      passed_down: p.text || null, instruction_status: status, state: eff ? eff.state : null, applied: eff && eff.applied !== undefined ? eff.applied : null, csps: eff && eff.csps !== undefined ? eff.csps : null,
      outcome: eff ? eff.words : null, steps: eff && Array.isArray(eff.steps) ? eff.steps.slice(0, 12).map((s) => ({ title: s.title, detail: s.detail })) : [],
    };
  });

  const okJobs = jobs.filter((j) => j.state === 'ok').length;
  const latestWa = [...sends[0].series].reverse().find((r) => r.claimed > 0) || null;
  return {
    as_of: nowMs, today,
    headline: {
      jobs_ok: okJobs, jobs_total: jobs.length, jobs_with_problem: jobs.filter((j) => ['failed', 'late', 'stuck'].includes(j.state)).length,
      critical: open.filter((f) => f.severity === 'crit').length, warnings: open.filter((f) => f.severity !== 'crit').length,
      last_send: latestWa ? { date: latestWa.date, sent: latestWa.sent, failed: latestWa.failed } : null,
      held: held.n,
    },
    running: { jobs },
    did: { days, sends, rm: rmSeries, today_nudges: todayNudges, login_calls: loginCalls },
    worked: { outcome, rm_outcomes: rmOutcomes, voice },
    slos: safe(() => slo.evaluate(db, businessId, nowMs), []),
    told,
    right: { open: open.map((f) => ({ ...f, ...runbookFor(f.check_key) })), resolved_7d: resolved7, solved, held, sync_issues: syncIssues },
  };
}

module.exports = { compute, JOBS };
