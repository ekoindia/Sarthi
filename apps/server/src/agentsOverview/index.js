'use strict';

// "Agents" overview — every agent TARA runs, in one list: what it is for, what it did today, when it last ran, and whether
// it needs attention. Read-only, one business at a time.   GET /api/v1/agents-overview?businessId=...
// Operator: any business. Business admin: their own. Everyone else: refused.

const BASE_PATH = '/api/v1/agents-overview';
const err = (status, code, message) => ({ status, body: { error: { code, message } } });
const DAY = 86400e3;

// IST midnight (as epoch ms) for the day containing `now`
const istDayStart = (now) => Math.floor((now + 5.5 * 3600e3) / DAY) * DAY - 5.5 * 3600e3;
const istDate = (now) => new Date(now + 5.5 * 3600e3).toISOString().slice(0, 10);

const inr = (n) => `₹${Math.round(n).toLocaleString('en-IN')}`;
const n = (db, sql, ...p) => db.prepare(sql).get(...p).n;
const lastRun = (db, table, businessId) =>
  db.prepare(`SELECT status, started_at, finished_at, error FROM ${table} WHERE business_id = ? ORDER BY started_at DESC LIMIT 1`).get(businessId) || null;

// the plain-language shape every card has
function card(key, name, purpose, group, link, { sent = 0, failed = 0, headline, run = null, extraProblem = null, quiet = false }) {
  const problem = extraProblem || (run && run.status === 'failed' ? `Its last run failed${run.error ? `: ${String(run.error).slice(0, 120)}` : ''}` : null) || (failed > 0 ? `${failed} did not go out today` : null);
  return {
    key, name, purpose, group, link,
    health: problem ? 'attention' : quiet ? 'quiet' : 'ok',
    problem,
    headline,
    today: { done: sent, failed },
    last_run_at: run ? run.finished_at || run.started_at : null,
  };
}

const sends = require('../sends');


// the tables of the "How the tables connect" picture that each agent works on (an agent that works on tables outside the picture lists none)
const TABLES_BY_AGENT = {
  planner: ['product_activity', 'goal', 'agent_plan', 'nudge'], sara: ['nudge', 'micro_entrepreneur'], eric: ['nudge', 'micro_entrepreneur'], eyes: ['nudge', 'micro_entrepreneur'],
  senders: ['nudge'], verifier: ['nudge', 'message_hold'], focus: ['micro_entrepreneur', 'goal', 'csp_focus_plan'],
  hierarchy: ['org_node', 'csp_org', 'context_item', 'agent_input'], insights: ['micro_entrepreneur', 'product_activity', 'agent_insight_run', 'agent_insight_knowledge'],
  rm_plan: ['micro_entrepreneur', 'rm_daily_plan'], area_watch: [], retention: ['agent_plan', 'context_item'],
  workspace: ['workspace_session', 'workspace_run', 'workspace_step', 'workspace_proposal', 'workspace_message'],
};

// ---- how many agents there are, and how the day flows through them ----
const LEVEL_ORDER = ['co', 'state', 'circle', 'district', 'rbo', 'branch', 'ao', 'rm', 'dc'];
const LEVEL_NAME = { co: 'SBI CO', state: 'State', circle: 'Circle (LHO)', district: 'District', rbo: 'RBO', branch: 'Branch', ao: 'AO', rm: 'RM', dc: 'DC' };
/** The count of agents: the named job agents, one agent per part of the hierarchy (each level below), and one per CSP. */
function fleet(db, businessId, cards) {
  const levels = db.prepare("SELECT level, COUNT(*) AS agents, SUM(CASE WHEN active_count > 0 THEN 1 ELSE 0 END) AS active, SUM(csp_count) AS csps FROM org_node WHERE business_id = ? AND status = 'active' GROUP BY level").all(businessId)
    .sort((a, b) => LEVEL_ORDER.indexOf(a.level) - LEVEL_ORDER.indexOf(b.level))
    .map((r) => ({ level: r.level, name: LEVEL_NAME[r.level] || r.level, agents: r.agents, active: r.active || 0 }));
  const csp = n(db, "SELECT COUNT(*) AS n FROM micro_entrepreneur WHERE business_id = ? AND status = 'active' AND deleted_at IS NULL", businessId);
  const hier = levels.reduce((a, l) => a + l.agents, 0);
  return { job_agents: cards.length, hierarchy_agents: hier, levels, csp_agents: csp, total: cards.length + hier + csp };
}
/** The day, step by step, with the number each step produced today and whether it is healthy. */
function flow(db, businessId, t0, st) {
  const last = (table) => lastRun(db, table, businessId);
  const sync = last('source_sync_run');
  const ev = last('agent_eval_run');
  const plans = n(db, 'SELECT COUNT(*) AS n FROM agent_plan WHERE business_id = ? AND created_at >= ?', businessId, t0);
  const focus = n(db, 'SELECT COUNT(*) AS n FROM csp_focus_plan WHERE business_id = ? AND created_at >= ?', businessId, t0);
  const held = n(db, 'SELECT COUNT(*) AS n FROM message_hold WHERE business_id = ? AND first_held_at >= ?', businessId, t0);
  const status = (run) => (!run ? 'quiet' : run.status === 'failed' ? 'attention' : 'ok');
  return [
    { key: 'data', label: 'Data in', value: sync ? (sync.status === 'failed' ? 'Last copy failed' : 'Copied from SBI') : 'Not run yet', detail: 'The SBI database and the Calling Sheet are copied in every day.', at: sync ? sync.finished_at || sync.started_at : null, health: status(sync) },
    { key: 'plan', label: 'Plan', value: `${plans.toLocaleString('en-IN')} plans made`, detail: 'The planner decides, for every goal, what to say and on which channel.', at: null, health: plans ? 'ok' : 'quiet' },
    { key: 'focus', label: 'Focus', value: `${focus.toLocaleString('en-IN')} partners given one product`, detail: 'The main agent picks the ONE product to push for each partner.', at: null, health: focus ? 'ok' : 'quiet' },
    { key: 'verify', label: 'Check', value: held ? `${held.toLocaleString('en-IN')} held back` : 'Nothing held back', detail: 'Every number in a message is re-read from the live data before it leaves.', at: null, health: held ? 'attention' : 'ok' },
    { key: 'send', label: 'Send', value: `${st.total.toLocaleString('en-IN')} sent${st.failed ? `, ${st.failed} failed` : ''}`, detail: 'WhatsApp and email go out through the senders, one message per partner per day.', at: null, health: st.failed ? 'attention' : st.total ? 'ok' : 'quiet' },
    { key: 'learn', label: 'Learn', value: ev ? (ev.status === 'failed' ? 'Last review failed' : 'Reviewed') : 'Not run yet', detail: 'Seven days after a message, did the goal go up? That decides what works.', at: ev ? ev.finished_at || ev.started_at : null, health: status(ev) },
  ];
}

function build(db, businessId, now = Date.now()) {
  const business = db.prepare("SELECT id, name FROM business WHERE id = ? AND deleted_at IS NULL AND status <> 'archived'").get(businessId);
  if (!business) return null;
  const t0 = istDayStart(now);
  const today = istDate(now);
  const out = [];

  // ---- messaging agents (WhatsApp and email) ----
  const st = sends.today(db, businessId, now);
  out.push(card('planner', 'Daily planner', 'Decides, for each CSP, what to say and on which channel, then queues the message.', 'Messaging', '/messages', {
    sent: st.total, failed: st.failed, headline: `${st.total.toLocaleString('en-IN')} sent today (${st.whatsapp.toLocaleString('en-IN')} WhatsApp, ${st.email.toLocaleString('en-IN')} email)${st.waiting ? ` · ${st.waiting} still waiting` : ''}`, quiet: st.total + st.waiting === 0,
  }));

  const actionAgent = (key, name, purpose, link, table, label) => {
    const sent = n(db, `SELECT COUNT(*) AS n FROM ${table} WHERE business_id = ? AND action = 'messaged' AND created_at >= ?`, businessId, t0);
    const failed = n(db, `SELECT COUNT(*) AS n FROM ${table} WHERE business_id = ? AND action = 'send_failed' AND created_at >= ?`, businessId, t0);
    out.push(card(key, name, purpose, 'Messaging', link, { sent, failed, headline: `${sent} ${label} today`, quiet: sent + failed === 0 }));
  };
  actionAgent('sara', 'SARA — scheme focus', 'Tells each CSP which scheme to push this week.', '/sara-digest', 'csp_focus_digest_action', 'scheme messages sent');
  actionAgent('eric', 'Eric — rural commission', 'Reminds eligible rural CSPs about the monthly commission target.', '/messages', 'csp_rural_commission_action', 'commission reminders sent');
  actionAgent('eyes', 'E.Y.E.S — inactivity', 'Checks in with CSPs who have gone quiet, and escalates to their manager if they stay quiet.', '/messages', 'csp_inactivity_action', 'check-ins sent');

  const wa = db.prepare("SELECT status, claimed, sent, failed, finished_at, started_at FROM external_send_run WHERE business_id = ? AND run_date = ? AND channel = 'whatsapp' ORDER BY started_at DESC LIMIT 1").get(businessId, today);
  out.push(card('senders', 'WhatsApp and email senders', 'The separate senders that actually deliver the day\'s messages.', 'Messaging', '/messages', {
    sent: wa ? wa.sent : 0, failed: wa ? wa.failed : 0,
    headline: wa ? `WhatsApp: ${wa.sent} delivered of ${wa.claimed} today` : 'No WhatsApp send recorded yet today',
    run: wa ? { status: wa.status === 'aborted' ? 'failed' : 'completed', started_at: wa.started_at, finished_at: wa.finished_at, error: wa.status === 'aborted' ? 'the send was stopped part-way' : null } : null,
    quiet: !wa,
  }));

  // ---- calling ----
  const callsDone = n(db, "SELECT COUNT(*) AS n FROM campaign_call WHERE business_id = ? AND status = 'queued' AND handed_at >= ?", businessId, t0);
  const callsFailed = n(db, "SELECT COUNT(*) AS n FROM campaign_call WHERE business_id = ? AND status = 'failed' AND COALESCE(handed_at, claimed_at, planned_at) >= ?", businessId, t0);
  const callsWaiting = n(db, "SELECT COUNT(*) AS n FROM campaign_call c JOIN campaign_day d ON d.id = c.day_id WHERE c.business_id = ? AND c.status IN ('planned','claimed') AND d.call_status <> 'cancelled'", businessId);
  out.push(card('voice', 'Voice AI — Login Day calls', 'Phones a circle\'s CSPs on their login day and answers their questions.', 'Calling', '/login-day', {
    sent: callsDone, failed: callsFailed, headline: `${callsDone} calls handed over today · ${callsWaiting} waiting`, quiet: callsDone + callsFailed + callsWaiting === 0,
  }));

  // ---- planning and insight ----
  const rmRun = lastRun(db, 'rm_plan_run', businessId);
  const rmOpen = n(db, "SELECT COUNT(*) AS n FROM rm_daily_plan WHERE business_id = ? AND plan_date = ? AND status = 'open'", businessId, today);
  const rmAll = n(db, 'SELECT COUNT(*) AS n FROM rm_daily_plan WHERE business_id = ? AND plan_date = ?', businessId, today);
  out.push(card('rm_plan', 'RM daily plan', 'Works out who each relationship manager should call today, and what to say.', 'Planning', '/rm-plan', {
    sent: rmAll - rmOpen, headline: rmAll ? `${rmAll - rmOpen} of ${rmAll} planned calls done today` : 'No plan made for today yet', run: rmRun, quiet: rmAll === 0,
  }));
  const growthRun = lastRun(db, 'growth_run', businessId);
  out.push(card('growth', 'Growth scoring', 'Scores every CSP as growing or slipping, to decide who needs attention.', 'Planning', '/growth', {
    headline: growthRun ? `Last scored ${growthRun.finished_at ? new Date(growthRun.finished_at + 5.5 * 3600e3).toISOString().slice(0, 10) : 'now'}` : 'Has not run yet', run: growthRun, quiet: !growthRun,
  }));
  const forecastRun = lastRun(db, 'forecast_run', businessId);
  out.push(card('forecast', 'Commission forecast', 'Predicts the month\'s commission, day by day, against the goal.', 'Planning', '/dashboard?view=today', {
    headline: forecastRun ? `Last updated ${new Date((forecastRun.finished_at || forecastRun.started_at) + 5.5 * 3600e3).toISOString().slice(0, 10)}` : 'Has not run yet', run: forecastRun, quiet: !forecastRun,
  }));
  const oppRun = lastRun(db, 'opportunity_run', businessId);
  out.push(card('opportunities', 'Opportunity finder', 'Finds the biggest ways to earn more and puts a realistic value on each.', 'Planning', '/rm-plan', {
    headline: oppRun ? `Last updated ${new Date((oppRun.finished_at || oppRun.started_at) + 5.5 * 3600e3).toISOString().slice(0, 10)}` : 'Has not run yet', run: oppRun, quiet: !oppRun,
  }));

  // ---- health ----
  const crit = n(db, "SELECT COUNT(*) AS n FROM ops_finding WHERE business_id = ? AND resolved_at IS NULL AND severity IN ('crit','warn')", businessId);
  const wd = db.prepare('SELECT started_at, finished_at, checks_run, error FROM ops_watchdog_run ORDER BY started_at DESC LIMIT 1').get();
  out.push(card('watchdog', 'Ops watchdog', 'Checks every morning that the other agents and senders really ran.', 'Health', '/watchdog', {
    headline: crit ? `${crit} open problem${crit === 1 ? '' : 's'}` : wd ? `All ${wd.checks_run || ''} checks fine`.replace('  ', ' ') : 'Has not run yet',
    extraProblem: crit ? `${crit} open problem${crit === 1 ? '' : 's'} need attention` : null,
    run: wd ? { status: wd.error ? 'failed' : 'completed', started_at: wd.started_at, finished_at: wd.finished_at, error: wd.error } : null, quiet: !wd,
  }));

  // ---- the agents that work inside the planner's chain or the hierarchy and have no sender of their own ----
  const focusToday = n(db, 'SELECT COUNT(*) AS n FROM csp_focus_plan WHERE business_id = ? AND created_at >= ?', businessId, t0);
  out.push(card('focus', 'CSP focus (main agent)', 'Looks across all the goals of one partner and picks the ONE product to push; messages about the other goals are held back.', 'Planning', '/hierarchy', {
    sent: focusToday, headline: `${focusToday.toLocaleString('en-IN')} partners given one product today`, quiet: focusToday === 0,
  }));
  const heldToday = n(db, 'SELECT COUNT(*) AS n FROM message_hold WHERE business_id = ? AND first_held_at >= ?', businessId, t0);
  const heldNow = n(db, 'SELECT COUNT(*) AS n FROM message_hold WHERE business_id = ?', businessId);
  out.push(card('verifier', 'Message verifier', 'Re-reads every number in a message from the live data before it leaves. A wrong or stale message is held back with the reason.', 'Messaging', '/messages', {
    sent: 0, headline: heldToday ? `${heldToday} held back today` : heldNow ? `Nothing held back today (${heldNow} held in all)` : 'Checking every message; nothing has needed holding yet', quiet: false,
  }));
  const hierAgents = n(db, "SELECT COUNT(*) AS n FROM org_node WHERE business_id = ? AND status = 'active'", businessId);
  const liveInstr = n(db, "SELECT COUNT(*) AS n FROM context_item WHERE business_id = ? AND kind IN ('instruction', 'sbi_directive') AND (valid_until IS NULL OR valid_until > ?)", businessId, now);
  out.push(card('hierarchy', 'Hierarchy agents', 'One agent for every circle, district, RBO, branch, AO, RM and DC. An instruction given to one is passed down to every agent below it and used in the plans.', 'Hierarchy', '/hierarchy', {
    headline: `${hierAgents.toLocaleString('en-IN')} agents · ${liveInstr} instructions in force`, quiet: hierAgents === 0,
  }));
  const insToday = n(db, 'SELECT COUNT(*) AS n FROM agent_insight_run WHERE business_id = ? AND run_at >= ?', businessId, t0);
  const insFailed = n(db, "SELECT COUNT(*) AS n FROM agent_insight_run WHERE business_id = ? AND run_at >= ? AND status = 'failed'", businessId, t0);
  out.push(card('insights', 'Insights agent', 'Reviews the history of each partner, product by product, and says what to focus on. The one place where AI reasoning runs.', 'Planning', '/insights', {
    sent: insToday - insFailed, failed: insFailed, headline: `${insToday.toLocaleString('en-IN')} partners reviewed today`, quiet: insToday === 0,
  }));
  const wsWaiting = n(db, "SELECT COUNT(*) AS n FROM workspace_proposal p JOIN workspace_session s ON s.id = p.session_id WHERE s.business_id = ? AND p.status = 'pending'", businessId);
  const wsRuns = n(db, 'SELECT COUNT(*) AS n FROM workspace_run r JOIN workspace_session s ON s.id = r.session_id WHERE s.business_id = ? AND r.started_at >= ?', businessId, t0);
  out.push(card('workspace', 'Workspace agent', 'The chat of the owner. It answers from the data and prepares changes that only take effect after a person approves them.', 'People', '/workspace', {
    sent: wsRuns, headline: `${wsRuns} chats today${wsWaiting ? ` · ${wsWaiting} change${wsWaiting === 1 ? '' : 's'} waiting for approval` : ''}`, quiet: wsRuns === 0 && wsWaiting === 0,
  }));

  // ---- area watch: the weather where the CSPs are, and SBI strike or outage news ----
  const awRun = lastRun(db, 'area_watch_run', businessId);
  let aw = null;
  try { aw = require('../areaWatch').overview(db, businessId, now); } catch { /* not set up yet */ }
  const soon = aw && aw.available ? aw.alerts.filter((a) => a.starts_on <= istDate(now + 3 * DAY)) : [];
  const awRow = awRun ? db.prepare('SELECT status, error FROM area_watch_run WHERE business_id = ? ORDER BY started_at DESC LIMIT 1').get(businessId) : null;
  out.push(card('area_watch', 'Area watch', 'Every morning: the weather where the CSPs are (rain, heat, cold, wind) and SBI strike or outage news found by searching the web, each with its source.', 'Health', '/agents', {
    headline: !awRun ? 'Runs every day at 8:30 am; has not run yet'
      : aw && aw.available ? `${aw.totals.csps_with_weather_flag.toLocaleString('en-IN')} of ${aw.csps.toLocaleString('en-IN')} CSPs in a district with a weather flag today · ${aw.alerts.length} SBI alert${aw.alerts.length === 1 ? '' : 's'} current`
        : 'Ran, but has nothing to show yet',
    run: awRun ? { status: awRun.status === 'failed' ? 'failed' : 'completed', started_at: awRun.started_at, finished_at: awRun.finished_at, error: awRun.error } : null,
    extraProblem: soon.length ? `SBI ${soon[0].kind === 'sbi_outage' ? 'outage' : 'strike'} on ${soon[0].starts_on}: ${soon[0].summary}` : awRow && awRow.status === 'partial' ? `Part of the last run failed: ${awRow.error}` : null,
    quiet: !awRun,
  }));

  const ret = lastRun(db, 'retention_run', businessId);
  const retDay = ret ? new Date((ret.finished_at || ret.started_at) + 5.5 * 3600e3).toISOString().slice(0, 10) : null;
  const retDone = ret ? db.prepare('SELECT plans, snapshots, error FROM retention_run WHERE business_id = ? ORDER BY started_at DESC LIMIT 1').get(businessId) : null;
  out.push(card('retention', 'History tidy-up', 'Once a week, deletes old plan versions nothing uses and expired daily snapshots, so the database stays fast. Never touches instructions or the reason behind a sent message.', 'Health', '/agents', {
    headline: !ret ? 'Runs every Sunday at 3:30 am; has not run yet' : ret.status === 'skipped' ? `Stopped on ${retDay}: more than the safety limit` : `Last tidied ${retDay}: removed ${retDone.plans.toLocaleString('en-IN')} plan versions and ${retDone.snapshots.toLocaleString('en-IN')} snapshots`,
    run: ret ? { status: ret.status === 'failed' ? 'failed' : 'completed', started_at: ret.started_at, finished_at: ret.finished_at, error: ret.error } : null,
    extraProblem: ret && ret.status === 'skipped' ? (retDone.error || 'It stopped because it would have deleted more than the safety limit.') : null, quiet: !ret,
  }));

  for (const a of out) a.tables = TABLES_BY_AGENT[a.key] || [];
  const needs = out.filter((a) => a.health === 'attention').length;
  return {
    business: { id: business.id, name: business.name }, today, agents: out, fleet: fleet(db, businessId, out), flow: flow(db, businessId, t0, st),
    summary: { total: out.length, need_attention: needs, headline: needs ? `${needs} of ${out.length} agents need attention.` : `All ${out.length} agents are running normally.` },
  };
}

// ---- "what it did and why": the latest few actions of one agent, each with the reason it was taken ----
const RECENT = 5;
const jsonList = (t) => { try { const v = JSON.parse(t); return Array.isArray(v) ? v.join('; ') : String(t); } catch { return String(t || ''); } };

const RECENT_BY_AGENT = {
  planner: (db, b) => db.prepare(
    `SELECT n.what AS title, n.why AS why, n.channel, n.status, COALESCE(n.sent_at, n.updated_at) AS at, me.full_name AS who
       FROM nudge n LEFT JOIN micro_entrepreneur me ON me.id = n.micro_entrepreneur_id
      WHERE n.business_id = ? AND n.status IN ('sent','send_failed','planned','included_in_export') ORDER BY n.updated_at DESC LIMIT ${RECENT}`).all(b)
    .map((r) => ({ at: r.at, who: r.who, title: `${r.status === 'send_failed' ? 'Could not send' : r.status === 'sent' ? 'Sent' : 'Planned'} on ${r.channel}: ${String(r.title).split('\n')[0].slice(0, 120)}`, why: r.why })),
  sara: (db, b) => db.prepare(
    `SELECT a.focus_product, a.action, a.detail, a.created_at AS at, me.full_name AS who
       FROM csp_focus_digest_action a LEFT JOIN micro_entrepreneur me ON me.id = a.micro_entrepreneur_id
      WHERE a.business_id = ? ORDER BY a.created_at DESC LIMIT ${RECENT}`).all(b)
    .map((r) => ({ at: r.at, who: r.who, title: `${r.action === 'messaged' ? 'Told them to focus on' : 'Could not tell them to focus on'} ${r.focus_product}`, why: r.action === 'messaged' ? `${r.focus_product} is the scheme with the most room for them this week.` : r.detail })),
  eric: (db, b) => db.prepare(
    `SELECT a.phase, a.login_days, a.login_target, a.txn_count, a.txn_target, a.eligible, a.action, a.detail, a.created_at AS at, me.full_name AS who
       FROM csp_rural_commission_action a LEFT JOIN micro_entrepreneur me ON me.id = a.micro_entrepreneur_id
      WHERE a.business_id = ? ORDER BY a.created_at DESC LIMIT ${RECENT}`).all(b)
    .map((r) => ({ at: r.at, who: r.who, title: `${r.phase === 'month_start' ? 'Month-start' : 'Month-end'} commission reminder ${r.action === 'messaged' ? 'sent' : 'not sent'}`, why: `Login days ${r.login_days} of ${r.login_target}, transactions ${r.txn_count} of ${r.txn_target}${r.eligible ? ' — target met' : ''}.${r.action !== 'messaged' && r.detail ? ` ${r.detail}` : ''}` })),
  eyes: (db, b) => db.prepare(
    `SELECT a.checkpoint_days, a.days_inactive, a.action, a.detail, a.created_at AS at, me.full_name AS who
       FROM csp_inactivity_action a LEFT JOIN micro_entrepreneur me ON me.id = a.micro_entrepreneur_id
      WHERE a.business_id = ? ORDER BY a.created_at DESC LIMIT ${RECENT}`).all(b)
    .map((r) => ({ at: r.at, who: r.who, title: `${r.checkpoint_days}-day check-in ${r.action === 'messaged' ? 'sent' : 'not sent'}`, why: `No transactions for ${r.days_inactive} days, which crossed the ${r.checkpoint_days}-day mark.${r.action !== 'messaged' && r.detail ? ` ${r.detail}` : ''}` })),
  voice: (db, b) => db.prepare(
    `SELECT c.name AS who, c.status, c.detail, cp.circle, c.scheme_name, COALESCE(c.handed_at, c.claimed_at, c.planned_at) AS at
       FROM campaign_call c JOIN campaign_day d ON d.id = c.day_id JOIN campaign cp ON cp.id = d.campaign_id WHERE c.business_id = ? ORDER BY at DESC LIMIT ${RECENT}`).all(b)
    .map((r) => ({ at: r.at, who: r.who, title: r.status === 'queued' ? 'Call handed to the voice AI' : r.status === 'failed' ? 'Call failed' : r.status === 'skipped' ? 'Call skipped' : 'Call waiting to be placed', why: `Their ${r.circle} circle has its login day, so they are told about ${r.scheme_name}.${r.status === 'failed' && r.detail ? ` ${r.detail}` : ''}` })),
  rm_plan: (db, b) => db.prepare(
    `SELECT rm_name, csp_name AS who, priority, reasons, status, generated_at AS at FROM rm_daily_plan WHERE business_id = ? ORDER BY plan_date DESC, rank ASC LIMIT ${RECENT}`).all(b)
    .map((r) => ({ at: r.at, who: r.who, title: `${r.rm_name} should call (${r.status})`, why: jsonList(r.reasons) })),
  opportunities: (db, b) => db.prepare(
    `SELECT title, realistic_inr, csp_count, how, realistic_note, computed_at AS at FROM opportunity WHERE business_id = ? AND as_of = (SELECT MAX(as_of) FROM opportunity WHERE business_id = ?) ORDER BY realistic_inr DESC LIMIT ${RECENT}`).all(b, b)
    .map((r) => ({ at: r.at, who: null, title: `${r.title}: about ${inr(r.realistic_inr)} a month across ${r.csp_count} partners`, why: [r.how, r.realistic_note].filter(Boolean).join(' ') })),
  watchdog: (db, b) => db.prepare(
    `SELECT title, detail, severity, last_seen_at AS at FROM ops_finding WHERE business_id = ? AND resolved_at IS NULL ORDER BY last_seen_at DESC LIMIT ${RECENT}`).all(b)
    .map((r) => ({ at: r.at, who: null, title: r.title, why: r.detail || (r.severity === 'crit' ? 'This is critical.' : 'This needs a look.') })),
  // the agents that have no card of their own on the overview, shown on the "How they connect" page
  focus: (db, b) => db.prepare(
    `SELECT f.focus_reason, f.rationale, f.last_planned_at AS at, me.full_name AS who, g.title AS goal
       FROM csp_focus_plan f LEFT JOIN micro_entrepreneur me ON me.id = f.micro_entrepreneur_id LEFT JOIN goal g ON g.id = f.focus_goal_id
      WHERE f.business_id = ? AND f.superseded_by IS NULL ORDER BY f.last_planned_at DESC LIMIT ${RECENT}`).all(b)
    .map((r) => ({ at: r.at, who: r.who, title: `Chose one product to push: ${r.goal || 'none'}`, why: r.focus_reason || r.rationale })),
  verifier: (db, b) => db.prepare(
    `SELECT h.shape, h.problems, h.attempts, h.last_held_at AS at, me.full_name AS who
       FROM message_hold h LEFT JOIN micro_entrepreneur me ON me.id = h.micro_entrepreneur_id WHERE h.business_id = ? ORDER BY h.last_held_at DESC LIMIT ${RECENT}`).all(b)
    .map((r) => ({ at: r.at, who: r.who, title: `Held a message (${r.shape || 'check failed'}), tried ${r.attempts} time${r.attempts === 1 ? '' : 's'}`, why: jsonList(r.problems) })),
  hierarchy: (db, b) => db.prepare(
    `SELECT c.kind, c.payload, c.created_by, c.created_at AS at, n.name AS node,
            (SELECT COUNT(*) FROM agent_input i WHERE i.context_item_id = c.id) AS agents
       FROM context_item c LEFT JOIN org_node n ON n.id = c.scope_node_id
      WHERE c.business_id = ? AND c.kind IN ('instruction', 'sbi_directive') ORDER BY c.created_at DESC LIMIT ${RECENT}`).all(b)
    .map((r) => { let p = {}; try { p = JSON.parse(r.payload) || {}; } catch { /* plain text */ } return { at: r.at, who: r.created_by && r.created_by.includes('@') ? r.created_by : null, title: String(p.text || p.topic || r.kind).slice(0, 140), why: `Given at ${r.node || 'the top'}; it reached ${r.agents} agent${r.agents === 1 ? '' : 's'} below.` }; }),
  insights: (db, b) => db.prepare(
    `SELECT k.assessment, k.severity, k.recommendation_instruction AS rec, k.created_at AS at, me.full_name AS who, pa.name AS product
       FROM agent_insight_knowledge k LEFT JOIN micro_entrepreneur me ON me.id = k.micro_entrepreneur_id LEFT JOIN product_activity pa ON pa.id = k.product_activity_id
      WHERE k.business_id = ? ORDER BY k.created_at DESC LIMIT ${RECENT}`).all(b)
    .map((r) => ({ at: r.at, who: r.who, title: `${r.product || 'Product'}: ${String(r.assessment || '').slice(0, 120)}`, why: r.rec || null })),
  area_watch: (db, b) => {
    const a = db.prepare('SELECT kind, area, status, starts_on, ends_on, summary, source_url, created_at AS at FROM area_alert WHERE business_id = ? ORDER BY created_at DESC LIMIT 5').all(b)
      .map((r) => ({ at: r.at, who: r.area, title: `${r.kind === 'sbi_outage' ? 'SBI outage' : r.kind === 'sbi_strike' ? 'SBI strike' : 'SBI disruption'} (${r.status}) from ${r.starts_on}${r.ends_on ? ` to ${r.ends_on}` : ''}: ${r.summary}`, why: `Found by searching the web. Source: ${r.source_url}` }));
    if (a.length) return a;
    return db.prepare('SELECT status, places, weather_rows, alerts, error, COALESCE(finished_at, started_at) AS at FROM area_watch_run WHERE business_id = ? ORDER BY started_at DESC LIMIT 5').all(b)
      .map((r) => ({ at: r.at, who: null, title: `${r.status === 'completed' ? 'Checked' : r.status === 'partial' ? 'Checked in part' : r.status === 'failed' ? 'Failed' : 'Running'}: ${r.places} districts, ${r.weather_rows} weather readings, ${r.alerts} new SBI alert${r.alerts === 1 ? '' : 's'}`, why: r.error || 'No SBI strike or outage was found for the next two weeks.' }));
  },
  retention: (db, b) => db.prepare('SELECT status, plans, snapshots, error, trigger, COALESCE(finished_at, started_at) AS at FROM retention_run WHERE business_id = ? ORDER BY started_at DESC LIMIT 5').all(b)
    .map((r) => ({ at: r.at, who: null, title: r.status === 'completed' ? `Removed ${r.plans.toLocaleString('en-IN')} plan versions and ${r.snapshots.toLocaleString('en-IN')} snapshots` : r.status === 'skipped' ? 'Stopped before deleting anything' : r.status === 'failed' ? 'Failed' : 'Running', why: r.error || `A ${r.trigger} run: superseded plan versions over 30 days old that nothing uses, and daily snapshots expired over 14 days.` })),
  workspace: (db, b) => db.prepare(
    `SELECT p.action, p.summary, p.status, p.created_at AS at FROM workspace_proposal p JOIN workspace_session s ON s.id = p.session_id WHERE s.business_id = ? ORDER BY p.created_at DESC LIMIT ${RECENT}`).all(b)
    .map((r) => ({ at: r.at, who: null, title: String(r.summary || r.action).slice(0, 140), why: `A change the Workspace prepared; it is ${r.status === 'pending' ? 'waiting for a person to approve it' : r.status}.` })),
};

// ---- the tables the agents work on, with how much is in each (the "How they connect" picture shows these on the boxes) ----
// [scope, ts, mode]: scope = how the table is tied to one business; ts = the column that says when a row was made (mode 'added', the default) or last re-written by its daily
// sync (mode 'refreshed': the rows are the same ones, so "today" means refreshed, never new)
const AGENT_TABLES = {
  product_activity: ['business_id', 'created_at'], goal: ['business_id', 'created_at'], agent_plan: ['business_id', 'created_at'], nudge: ['business_id', 'created_at'],
  message_hold: ['business_id', 'first_held_at'], agent_insight_run: ['business_id', 'run_at'], agent_insight_knowledge: ['business_id', 'created_at'],
  business: [null, 'created_at'], micro_entrepreneur: ['business_id', 'created_at'], csp_focus_plan: ['business_id', 'created_at'],
  workspace_session: ['business_id', 'created_at'], workspace_message: ['SESSION', 'created_at'],
  rm_daily_plan: ['business_id', 'generated_at'], csp_org: ['business_id', 'synced_at', 'refreshed'], org_node: ['business_id', 'synced_at', 'refreshed'], agent_input: ['business_id', 'created_at'],
  workspace_run: ['SESSION', 'started_at'], workspace_proposal: ['SESSION', 'created_at'], context_item: ['business_id', 'created_at'], workspace_step: ['RUN', 'started_at'],
};
// how much history could be pruned (a dry run, nothing is deleted here); it reads every plan version, so the answer is kept for ten minutes
const prunableCache = new Map();
function prunable(db, businessId, now = Date.now()) {
  const hit = prunableCache.get(businessId);
  if (hit && now - hit.at < 600e3) return hit.body;
  const r = require('../retention').run(db, { businessId, nowMs: now, dryRun: true });
  const body = { plans: r.plans, snapshots: r.snapshots, rules: r.rules, as_of: now };
  prunableCache.set(businessId, { at: now, body });
  return body;
}
function tables(db, businessId, now = Date.now()) {
  const t0 = istDayStart(now);
  const out = {};
  for (const [t, [scope, ts, mode = 'added']] of Object.entries(AGENT_TABLES)) {
    const where = scope === null ? 'id = ?'
      : scope === 'SESSION' ? 'session_id IN (SELECT id FROM workspace_session WHERE business_id = ?)'
        : scope === 'RUN' ? 'run_id IN (SELECT r.id FROM workspace_run r JOIN workspace_session s ON s.id = r.session_id WHERE s.business_id = ?)'
          : `${scope} = ?`;
    const r = db.prepare(`SELECT COUNT(*) AS total, SUM(CASE WHEN ${ts} >= ? THEN 1 ELSE 0 END) AS today, MAX(${ts}) AS last_at FROM ${t} WHERE ${where}`).get(t0, businessId);
    out[t] = { total: r.total || 0, today: r.today || 0, last_at: r.last_at || null, mode };
  }
  return out;
}

function recent(db, businessId, agentKey) {
  const fn = RECENT_BY_AGENT[agentKey];
  if (!fn) return { items: [], note: "This agent's activity is shown on its own page." };
  return { items: fn(db, businessId).map((r) => ({ at: r.at || null, who: r.who || null, title: r.title, why: r.why || null })), note: null };
}

function route(ctx, query) {
  const a = ctx.actor;
  if (!a || !a.userId) return err(401, 'unauthorized', 'No or invalid session.');
  let businessId;
  if (a.role === 'operator') businessId = query.businessId;
  else if (a.role === 'business_admin') businessId = a.businessId; // never trust a client-supplied business for a scoped role
  else return err(403, 'forbidden', 'The agents overview is for operators and business admins.');
  if (!businessId) return err(400, 'bad_request', 'Name a businessId.');
  if (ctx.sub === 'prunable') {
    if (!ctx.db.prepare("SELECT 1 FROM business WHERE id = ? AND deleted_at IS NULL AND status <> 'archived'").get(businessId)) return err(404, 'not_found', 'No such business.');
    return { status: 200, body: prunable(ctx.db, businessId, ctx.now) };
  }
  if (ctx.sub === 'tables') {
    if (!ctx.db.prepare("SELECT 1 FROM business WHERE id = ? AND deleted_at IS NULL AND status <> 'archived'").get(businessId)) return err(404, 'not_found', 'No such business.');
    return { status: 200, body: { as_of: ctx.now, tables: tables(ctx.db, businessId, ctx.now) } };
  }
  if (ctx.sub === 'recent') {
    if (!ctx.db.prepare("SELECT 1 FROM business WHERE id = ? AND deleted_at IS NULL AND status <> 'archived'").get(businessId)) return err(404, 'not_found', 'No such business.');
    return { status: 200, body: recent(ctx.db, businessId, String(query.agent || '')) };
  }
  const data = build(ctx.db, businessId, ctx.now);
  return data ? { status: 200, body: data } : err(404, 'not_found', 'No such business.');
}

// every address this feature answers; app.js asks matches() before handing a request over, so a new sub-path can never be added here and forgotten there
const PATHS = [BASE_PATH, `${BASE_PATH}/recent`, `${BASE_PATH}/tables`, `${BASE_PATH}/prunable`];
const matches = (pathname) => PATHS.includes(pathname);

function createHandler(db) {
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://internal');
    if (!matches(url.pathname)) return false;
    if (req.method !== 'GET') return res.writeHead(405).end(), true;
    const r = route({ db, actor: req.auth, now: Date.now(), sub: url.pathname === BASE_PATH ? null : url.pathname.endsWith('/tables') ? 'tables' : url.pathname.endsWith('/prunable') ? 'prunable' : 'recent' }, Object.fromEntries(url.searchParams));
    res.writeHead(r.status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(r.body));
    return true;
  };
}

module.exports = { BASE_PATH, PATHS, matches, build, recent, tables, prunable, route, createHandler, istDayStart };
