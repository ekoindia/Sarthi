'use strict';

// "Today" — the one screen that answers: how are we doing this month, what is waiting for me, and what should I do first.
// GET /api/v1/today?businessId=...  Operator names a business; a business admin always gets their own. Read-only, one business only.

const BASE_PATH = '/api/v1/today';
const businessSettings = require('../businessSettings/store');
const sends = require('../sends');
const TARGET_INR = businessSettings.DEFAULT_MONTHLY_GOAL_INR; // the default goal; each business can set its own

const err = (status, code, message) => ({ status, body: { error: { code, message } } });
const istDate = (ms) => new Date(ms + 5.5 * 3600e3).toISOString().slice(0, 10);
const inr = (n) => `₹${Math.round(n).toLocaleString('en-IN')}`;
const lakh = (n) => (n >= 1e7 ? `₹${(n / 1e7).toFixed(2)} crore` : `₹${(n / 1e5).toFixed(1)} lakh`);

function monthBlock(db, businessId, nowMs, TARGET_INR) {
  const today = istDate(nowMs);
  const [y, m] = today.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const dayOfMonth = Number(today.slice(8));
  // forecast_daily.month is a label like "Oct 2026"; the latest business-level row of the newest month is the current picture
  const row = db
    .prepare("SELECT month, as_of, accrued_inr, projected_inr FROM forecast_daily WHERE business_id = ? AND level = 'business' ORDER BY as_of DESC LIMIT 1")
    .get(businessId);
  if (!row || String(row.as_of).slice(0, 7) !== today.slice(0, 7)) {
    return { available: false, label: row ? row.month : null, target_inr: TARGET_INR, days_in_month: daysInMonth, day_of_month: dayOfMonth };
  }
  const accrued = Math.round(row.accrued_inr);
  const projected = Math.round(row.projected_inr);
  const gap = Math.max(0, TARGET_INR - projected);
  const paceNeeded = TARGET_INR * (dayOfMonth / daysInMonth); // where straight-line pace to the target would be today
  const status = projected >= TARGET_INR ? 'on_track' : projected >= TARGET_INR * 0.9 ? 'close' : 'behind';
  return {
    available: true, label: row.month, as_of: row.as_of, target_inr: TARGET_INR, accrued_inr: accrued, projected_inr: projected,
    gap_inr: gap, pct_of_target: Math.round((projected / TARGET_INR) * 100), pct_accrued: Math.round((accrued / TARGET_INR) * 100),
    days_in_month: daysInMonth, day_of_month: dayOfMonth, ahead_of_straight_line_inr: Math.round(accrued - paceNeeded), status,
    // plain-words source for every number on the card, shown under "How is this worked out?"
    how: [
      `Earned so far: commission accrued up to ${row.as_of} (the latest daily update).`,
      'Heading for: the commission earned so far plus the days still to come, at the pace the forecast model expects (it learns from past months).',
      `The goal is fixed at ${lakh(TARGET_INR)} a month. Still to find = goal minus what we are heading for.`,
      'These are estimates until the month closes; the real figure replaces them when the posted commission arrives.',
    ],
    headline:
      status === 'on_track' ? `On track: heading for ${lakh(projected)} against the ${lakh(TARGET_INR)} goal.`
        : `Heading for ${lakh(projected)} against the ${lakh(TARGET_INR)} goal — ${lakh(gap)} short at this pace.`,
  };
}

function waiting(db, businessId, today) {
  const proposals = db
    .prepare("SELECT COUNT(*) AS n FROM workspace_proposal p JOIN workspace_session s ON s.id = p.session_id WHERE s.business_id = ? AND p.status = 'pending'")
    .get(businessId).n;
  const findings = db.prepare('SELECT severity, title FROM ops_finding WHERE business_id = ? AND resolved_at IS NULL ORDER BY first_seen_at DESC').all(businessId);
  const loginDay = db
    .prepare("SELECT COUNT(*) AS n FROM campaign_call c JOIN campaign_day d ON d.id = c.day_id WHERE c.business_id = ? AND d.call_status <> 'cancelled' AND c.status IN ('planned','claimed')")
    .get(businessId).n;
  const rmOpen = db.prepare("SELECT COUNT(*) AS n FROM rm_daily_plan WHERE business_id = ? AND plan_date = ? AND status = 'open'").get(businessId, today).n;
  const nudgeRows = db
    .prepare("SELECT status, COUNT(*) AS n FROM nudge WHERE business_id = ? AND substr(datetime(created_at / 1000, 'unixepoch', '+5 hours', '+30 minutes'), 1, 10) = ? GROUP BY status")
    .all(businessId, today);
  const nudges = Object.fromEntries(nudgeRows.map((r) => [r.status, r.n]));
  return { proposals, findings, login_day_calls: loginDay, rm_calls_open: rmOpen, nudges_today: nudges };
}

function topActions(db, businessId, w, month, partner = 'CSP', nowMs = Date.now()) {
  const actions = [];
  const lim = require('../usage').build(db, businessId, nowMs).limit; // the month asked about, not the real clock
  if (lim.state === 'over' || lim.state === 'near') {
    actions.push({ key: 'usage-limit', severity: lim.state === 'over' ? 'problem' : 'decision', title: lim.state === 'over' ? `You have passed this month's limit: ${lim.used_this_month.toLocaleString('en-IN')} sent, limit ${lim.monthly.toLocaleString('en-IN')}` : `${lim.pct}% of this month's limit is used (${lim.used_this_month.toLocaleString('en-IN')} of ${lim.monthly.toLocaleString('en-IN')})`, detail: 'Sending carries on; this is a warning. Raise the limit or slow down under Settings > Goal and names.', link: '/settings' });
  }
  if (w.proposals > 0) actions.push({ key: 'approve', severity: 'decision', title: `${w.proposals} proposal${w.proposals === 1 ? '' : 's'} waiting for your approval`, detail: 'The assistant prepared these in the Workspace; nothing happens until you approve.', link: '/workspace' });
  const high = w.findings.filter((f) => f.severity === 'crit' || f.severity === 'warn');
  if (high.length) actions.push({ key: 'health', severity: 'problem', title: `${high.length} system problem${high.length === 1 ? '' : 's'} need attention`, detail: high.slice(0, 2).map((f) => f.title).join(' · '), link: '/dashboard' });
  const opp = db.prepare('SELECT title, realistic_inr, csp_count, how FROM opportunity WHERE business_id = ? AND as_of = (SELECT MAX(as_of) FROM opportunity WHERE business_id = ?) ORDER BY realistic_inr DESC LIMIT 1').get(businessId, businessId);
  if (opp && month.available && month.gap_inr > 0) actions.push({ key: 'opportunity', severity: 'growth', title: `Biggest lever: ${opp.title}`, detail: `Realistically worth ${inr(opp.realistic_inr)} a month across ${opp.csp_count} ${partner}s. ${opp.how || ''}`.trim(), link: '/rm-plan' });
  if (w.rm_calls_open > 0) actions.push({ key: 'rm', severity: 'routine', title: `${w.rm_calls_open} RM call${w.rm_calls_open === 1 ? '' : 's'} still open today`, detail: 'From today\'s plan: who to call and what to say.', link: '/rm-plan' });
  if (w.login_day_calls > 0) actions.push({ key: 'login-day', severity: 'routine', title: `${w.login_day_calls} Login Day call${w.login_day_calls === 1 ? '' : 's'} not yet placed`, detail: 'They go out between 9 am and 7 pm.', link: '/login-day' });
  return actions.slice(0, 3);
}

// The last 7 days (today and the six before it, India time): what went out, what was decided, what was earned.
function weekBlock(db, businessId, nowMs, today, span = 7) {
  const DAY = 86400e3;
  const t0 = Math.floor((nowMs + 5.5 * 3600e3) / DAY) * DAY - 5.5 * 3600e3; // IST midnight today
  const from = t0 - (span - 1) * DAY;
  const days = [];
  for (let i = span - 1; i >= 0; i -= 1) days.push({ date: istDate(t0 - i * DAY + 12 * 3600e3), messages: 0, whatsapp: 0, email: 0 });
  const perDay = sends.sentByDay(db, businessId, days[0].date, days[span - 1].date);
  for (const d of days) {
    const p = perDay[d.date];
    d.whatsapp = p ? p.whatsapp : 0;
    d.email = p ? p.email : 0;
    d.messages = d.whatsapp + d.email;
  }
  const calls = db.prepare("SELECT COUNT(*) AS n FROM campaign_call WHERE business_id = ? AND status = 'queued' AND handed_at >= ?").get(businessId, from).n;
  const decided = db.prepare("SELECT COUNT(*) AS n FROM activity_log WHERE business_id = ? AND action LIKE 'proposal.%' AND created_at >= ?").get(businessId, from).n;
  const optOuts = db.prepare("SELECT COUNT(*) AS n FROM activity_log WHERE business_id = ? AND action = 'consent.opted_out' AND created_at >= ?").get(businessId, from).n;
  // commission earned this week = accrued now minus accrued on the last update on or before the day 7 days ago (same month only)
  let earned = null;
  const latest = db.prepare("SELECT as_of, accrued_inr, month FROM forecast_daily WHERE business_id = ? AND level = 'business' ORDER BY as_of DESC LIMIT 1").get(businessId);
  if (latest) {
    const weekAgo = istDate(t0 - span * DAY + 12 * 3600e3);
    const base = db.prepare("SELECT accrued_inr FROM forecast_daily WHERE business_id = ? AND level = 'business' AND month = ? AND as_of <= ? ORDER BY as_of DESC LIMIT 1").get(businessId, latest.month, weekAgo);
    if (base && latest.as_of > weekAgo) earned = Math.max(0, Math.round(latest.accrued_inr - base.accrued_inr));
  }
  return { span, from: days[0].date, to: today, messages_total: days.reduce((s, d) => s + d.messages, 0), messages_by_day: days, calls_handed_over: calls, decisions_made: decided, opt_outs: optOuts, commission_earned_inr: earned };
}

function build(db, businessId, nowMs = Date.now(), span = 7) {
  const business = db.prepare("SELECT id, name FROM business WHERE id = ? AND deleted_at IS NULL AND status <> 'archived'").get(businessId);
  if (!business) return null;
  const today = istDate(nowMs);
  const month = monthBlock(db, businessId, nowMs, businessSettings.monthlyGoal(db, businessId));
  const partner = businessSettings.get(db, businessId).partner_label;
  const w = waiting(db, businessId, today);
  const feed = db.prepare('SELECT message, created_at FROM agent_feed WHERE business_id = ? ORDER BY created_at DESC LIMIT 3').all(businessId);
  return { business: { id: business.id, name: business.name }, today, month, waiting: w, actions: topActions(db, businessId, w, month, partner, nowMs), recent_agent_notes: feed, week: weekBlock(db, businessId, nowMs, today, span), sent_today: sends.today(db, businessId, nowMs), briefing: require('./briefing').build(db, businessId, nowMs) };
}

function route(ctx, query) {
  const a = ctx.actor;
  if (!a || !a.userId) return err(401, 'unauthorized', 'No or invalid session.');
  let businessId;
  if (a.role === 'operator') businessId = query.businessId;
  else if (a.role === 'business_admin') businessId = a.businessId; // never trust a client-supplied business for a scoped role
  else return err(403, 'forbidden', 'This screen is for operators and business admins.');
  if (!businessId) return err(400, 'bad_request', 'Name a businessId.');
  const span = [7, 14, 30].includes(Number(query.days)) ? Number(query.days) : 7;
  const data = build(ctx.db, businessId, ctx.now, span);
  return data ? { status: 200, body: data } : err(404, 'not_found', 'No such business.');
}

function createHandler(db) {
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://internal');
    if (url.pathname !== BASE_PATH) return false;
    if (req.method !== 'GET') return res.writeHead(405).end(), true;
    const r = route({ db, actor: req.auth, now: Date.now() }, Object.fromEntries(url.searchParams));
    res.writeHead(r.status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(r.body));
    return true;
  };
}

module.exports = { createHandler, route, build, BASE_PATH, TARGET_INR };
