'use strict';

// What a business has planned and done, in three lists the person picks between: the day's plan and the messages that went out (or are
// lined up), the RM calls, and the AI calls. Read straight from the same tables the rest of TARA writes; nothing is made up here.
// Each row carries what a click should open: the reason, the words, and who/when.

const json = (s, fallback = null) => { try { return s ? JSON.parse(s) : fallback; } catch { return fallback; } };
const istDay = (ms) => new Date(ms + 5.5 * 3600e3).toISOString().slice(0, 10);
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

const KINDS = ['plan', 'rm_calls', 'ai_calls'];

function planAndMessages(db, businessId, from, to) {
  // one line per day: how many plans were made and how many messages in each state, then the messages themselves
  const days = db.prepare(`SELECT n.scheduled_for AS day, n.channel, n.status, COUNT(*) AS n FROM nudge n WHERE n.business_id = ? AND n.scheduled_for BETWEEN ? AND ? GROUP BY 1, 2, 3 ORDER BY 1 DESC`).all(businessId, from, to);
  const byDay = new Map();
  for (const r of days) {
    if (!byDay.has(r.day)) byDay.set(r.day, { day: r.day, total: 0, by: {} });
    const d = byDay.get(r.day);
    d.total += r.n;
    const k = `${r.channel}:${r.status}`;
    d.by[k] = (d.by[k] || 0) + r.n;
  }
  const plans = db.prepare(`SELECT p.planned_for AS day, p.status, COUNT(*) AS n FROM agent_plan p WHERE p.business_id = ? AND p.superseded_by IS NULL AND p.planned_for BETWEEN ? AND ? GROUP BY 1, 2`).all(businessId, from, to);
  const planByDay = {};
  for (const p of plans) { planByDay[p.day] = planByDay[p.day] || {}; planByDay[p.day][p.status] = p.n; }
  const items = [...byDay.values()].map((d) => ({
    day: d.day, messages: d.total, states: Object.entries(d.by).map(([k, n]) => { const [channel, status] = k.split(':'); return { channel, status, n }; }),
    plans: planByDay[d.day] || {},
  }));
  return { kind: 'plan', from, to, days: items };
}

function messagesOn(db, businessId, day, { limit = 80 } = {}) {
  return db.prepare(`SELECT n.id, n.channel, n.status, n.scheduled_for AS day, n.sent_at, n.logic, substr(n.what, 1, 400) AS text, n.because, n.why, n.withheld_reason, n.send_error,
                            m.full_name AS csp, m.external_ref AS code, p.rationale AS plan, p.version AS plan_version
                       FROM nudge n JOIN micro_entrepreneur m ON m.id = n.micro_entrepreneur_id LEFT JOIN agent_plan p ON p.id = n.agent_plan_id
                      WHERE n.business_id = ? AND n.scheduled_for = ? ORDER BY CASE n.status WHEN 'sent' THEN 0 WHEN 'included_in_export' THEN 1 WHEN 'planned' THEN 2 ELSE 3 END, n.created_at DESC LIMIT ?`)
    .all(businessId, day, limit)
    .map((r) => ({ id: r.id, csp: r.csp, code: r.code, channel: r.channel, status: r.status, day: r.day, sent_at: r.sent_at, logic: r.logic, text: r.text, because: r.because || r.why || null, held: r.withheld_reason || null, error: r.send_error || null, plan: r.plan || null, plan_version: r.plan_version || null }));
}

function rmCalls(db, businessId, from, to) {
  const rows = db.prepare(`SELECT plan_date, rm_name, external_ref AS code, priority, rank, reasons, talk_points, status, note FROM rm_daily_plan WHERE business_id = ? AND plan_date BETWEEN ? AND ? ORDER BY plan_date DESC, rm_name, rank LIMIT 400`).all(businessId, from, to);
  const names = new Map(db.prepare('SELECT external_ref, full_name FROM micro_entrepreneur WHERE business_id = ?').all(businessId).map((r) => [r.external_ref, r.full_name]));
  const days = new Map();
  for (const r of rows) {
    if (!days.has(r.plan_date)) days.set(r.plan_date, { day: r.plan_date, calls: 0, done: 0, rms: new Set(), items: [] });
    const d = days.get(r.plan_date);
    d.calls += 1; if (r.status && r.status !== 'open') d.done += 1; d.rms.add(r.rm_name);
    d.items.push({ rm: r.rm_name, code: r.code, csp: names.get(r.code) || r.code, priority: r.priority, rank: r.rank, why: json(r.reasons, []), say: json(r.talk_points, []), outcome: r.status, note: r.note || null });
  }
  return { kind: 'rm_calls', from, to, days: [...days.values()].map((d) => ({ day: d.day, calls: d.calls, outcomes_recorded: d.done, rms: d.rms.size, items: d.items.slice(0, 60) })) };
}

function aiCalls(db, businessId, from, to) {
  const days = db.prepare(`SELECT d.id, cp.circle, d.login_date, d.date AS call_date, d.call_text AS scheme_text, d.call_status AS status, d.call_created_by AS created_by FROM campaign_day d JOIN campaign cp ON cp.id = d.campaign_id WHERE cp.business_id = ? AND d.call_status IS NOT NULL AND d.date BETWEEN ? AND ? ORDER BY d.date DESC`).all(businessId, from, to);
  const out = days.map((d) => {
    const counts = db.prepare('SELECT status, COUNT(*) AS n FROM campaign_call WHERE day_id = ? GROUP BY status').all(d.id);
    const results = db.prepare('SELECT COUNT(*) AS n FROM campaign_call WHERE day_id = ? AND result IS NOT NULL').get(d.id).n;
    const sample = db.prepare('SELECT name, csp_code AS code, branch_name, scheme_name, status, detail, handed_at, result FROM campaign_call WHERE day_id = ? ORDER BY status, name LIMIT 40').all(d.id)
      .map((c) => ({ csp: c.name, code: c.code, branch: c.branch_name, scheme: c.scheme_name, status: c.status, detail: c.detail || null, handed_at: c.handed_at, result: c.result ? json(c.result, c.result) : null }));
    return { id: d.id, kind: 'login_day', day: d.call_date, circle: d.circle, login_date: d.login_date, says: d.scheme_text, status: d.status, by: d.created_by, counts: Object.fromEntries(counts.map((c) => [c.status, c.n])), results_back: results, calls: sample };
  });
  // campaign call days (the AI calls a campaign asked for) are the same login-day rows, so they are listed above; add the campaign they belong to
  const camp = db.prepare('SELECT d.id AS login_day_id, c.name FROM campaign_day d JOIN campaign c ON c.id = d.campaign_id WHERE c.business_id = ? AND d.call_status IS NOT NULL').all(businessId);
  const byLd = new Map(camp.map((c) => [c.login_day_id, c.name]));
  for (const o of out) o.campaign = byLd.get(o.id) || null;
  return { kind: 'ai_calls', from, to, days: out };
}

function activity(db, { businessId, kind = 'plan', days = 7, nowMs = Date.now(), day = null }) {
  if (!KINDS.includes(kind)) return { error: 'Choose plan, rm_calls or ai_calls.' };
  const today = istDay(nowMs);
  const span = Math.min(30, Math.max(1, Number(days) || 7));
  // the plan reaches a few days ahead (lined-up messages, call days already scheduled), so the window runs a week forward
  const from = addDays(today, -span + 1);
  const to = addDays(today, 7);
  if (kind === 'plan') { const r = planAndMessages(db, businessId, from, to); r.today = today; if (day) r.messages = messagesOn(db, businessId, day); return r; }
  const r = kind === 'rm_calls' ? rmCalls(db, businessId, from, to) : aiCalls(db, businessId, from, to);
  r.today = today;
  return r;
}

module.exports = { activity, messagesOn, KINDS };
