'use strict';

// What the harness around TARA's agents is, in four plain questions, each answered with the real parts of TARA and live numbers:
//
//   see        What can TARA see?             the data and context it is given
//   may        What may TARA do?              the permissions and limits it works inside
//   stops      What stops a wrong action?     the checks that run before and around every action
//   remembers  What does TARA remember?       what it keeps, so anything can be looked back at and asked "why"
//
// The words are code; the numbers are read from the database when the page opens. Every item says whether it is live, partly there, or not there yet:
// a harness whose blind spots are hidden cannot be trusted. A test checks that every table named here exists.

const { config } = require('../agent/config');
const sbi = require('./sbi');

const PILLARS = [
  { key: 'see', title: 'What TARA can see', question: 'Which data and context does it get?', blurb: 'An agent can only be as right as what it is given. These are the sources it reads and the context handed down to it.' },
  { key: 'may', title: 'What TARA may do', question: 'Which permissions and limits does it work inside?', blurb: 'Rules written in code that the agents cannot reason around: who it may contact, how often, when, and what it may say.' },
  { key: 'stops', title: 'What stops a wrong action', question: 'Which checks run before and around every action?', blurb: 'The gates a message or plan must pass, and the watch that raises a hand when something is wrong.' },
  { key: 'remembers', title: 'What TARA remembers', question: 'What is kept, so anything can be looked back at?', blurb: 'Every decision, message and outcome is kept with its reason, so you can ask why it was done and whether it worked.' },
];

const num = (v) => (v === null || v === undefined ? '—' : Number(v).toLocaleString('en-IN'));

function build(db, businessId, nowMs, stores) {
  const rows = new Map(stores.map((s) => [s.table, s.rows]));
  const safe = (fn) => { try { return fn(); } catch { return null; } };
  const one = (sql, ...a) => safe(() => db.prepare(sql).get(...a));
  const count = (sql, ...a) => { const r = one(sql, ...a); return r ? Object.values(r)[0] : null; };
  // a store's row count when the registry has it, else a plain count of the table
  const R = (t) => (rows.has(t) && rows.get(t) !== null && rows.get(t) !== undefined ? rows.get(t) : count(`SELECT COUNT(*) FROM ${t}`));
  const live = (label, value) => ({ label, value: typeof value === 'string' ? value : num(value) });
  const G = config.guardrails;
  const inactive = sbi.RULES.inactive;

  // ---- see ----
  const newestDay = one('SELECT MAX(date) AS d FROM src_daily WHERE business_id = ?', businessId);
  const sbiItems = count("SELECT COUNT(*) FROM context_item WHERE kind = 'sbi_directive' AND business_id = ?", businessId);
  const calItems = count("SELECT COUNT(*) FROM context_item WHERE kind = 'calendar' AND business_id = ?", businessId);
  const calAgents = count("SELECT COUNT(DISTINCT i.node_id) FROM agent_input i JOIN context_item c ON c.id = i.context_item_id WHERE c.kind = 'calendar' AND c.business_id = ?", businessId);
  const instrs = count("SELECT COUNT(*) FROM context_item WHERE kind = 'instruction' AND business_id = ? AND (valid_until IS NULL OR valid_until > ?)", businessId, nowMs);
  const loginResults = count('SELECT COUNT(*) FROM campaign_call WHERE business_id = ? AND result IS NOT NULL', businessId);
  const rmOutcomes = count("SELECT COUNT(*) FROM rm_daily_plan WHERE business_id = ? AND status <> 'open'", businessId);

  const see = [
    { key: 'daily', name: 'SBI daily report (the dashboard database)', status: 'live', what: 'Transactions and every scheme enrolment per CSP per day. This is the truth for what CSPs have achieved; every number in a message is checked against it.', where: 'Copied in daily at 09:50 IST', live: [live('rows', R('src_daily')), live('newest day', newestDay && newestDay.d ? newestDay.d : null)] },
    { key: 'official', name: "SBI's official scheme report", status: 'live', what: 'The official PMJJBY, PMSBY and APY counts. Where it differs from the daily numbers, the official one wins and the difference is reported.', where: 'Copied in daily', live: [live('rows', R('src_scheme_snapshot'))] },
    { key: 'commission', name: 'Posted commission and payments', status: 'live', what: 'What SBI actually paid, by product and by CSP, and where a payment failed or was not attempted. SBI posts it a month late, so the running month is projected.', where: 'Copied in daily', live: [live('product rows', R('src_bc_product')), live('payment rows', R('src_bc_payment'))] },
    { key: 'directory', name: 'CSP directory and monthly targets', status: 'live', what: 'Who every CSP is, which RM, branch and circle, and the target SBI set for each scheme.', where: 'Copied in daily', live: [live('CSPs', R('src_csp')), live('target rows', R('src_month_target'))] },
    { key: 'sheet', name: 'The Calling Sheet', status: 'live', what: 'Who the RMs, DCs and AOs are, each CSP\'s terminal status, last login and the calls already made. It is the list of real RMs.', where: 'Copied in every hour', live: [live('CSPs', R('sheet_csp')), live('call log rows', R('sheet_call_log'))] },
    { key: 'sbi_docs', name: 'SBI documents', status: 'live', what: 'The BC review minutes of 29 Sep and the EASE 9.0 grading notice. They are handed to the top agent and passed down, and they change the RM plan and the scheme weights.', where: 'Fed at the top agent, passed down', live: [live('topics held', sbiItems)] },
    { key: 'calendar', name: 'Calendar: holidays and bank closings', status: 'live', what: 'Sundays, 2nd and 4th Saturdays, public holidays and festivals, with what each has actually done to activity. The commission projection counts a quiet day as quiet.', where: 'Fed at the top agent, passed down', live: [live('items', calItems), live('agents holding it', calAgents)] },
    { key: 'instructions', name: 'What the operator tells an agent', status: 'live', what: 'An instruction given at any part of the hierarchy reaches every CSP below it, with who said it and when.', where: 'Hierarchy page', live: [live('active now', instrs)] },
    { key: 'hierarchy', name: 'The hierarchy and its readings', status: 'live', what: 'SBI CO to circle to RBO to branch, and the RM to DC chain, each with an agent that holds what is relevant to its own CSPs, plus a roll-up of how they are doing.', where: 'Rebuilt at every sheet snapshot', live: [live('parts', R('org_node')), live('hand-downs', R('agent_input'))] },
    { key: 'readings', name: 'Growth, forecast and opportunity readings', status: 'live', what: 'Who is growing or slipping against their own usual month, the commission projection day by day, and what every revenue lever is worth.', where: 'Daily', live: [live('growth rows', R('growth_score')), live('forecast rows', R('forecast_daily'))] },
    { key: 'outcomes', name: 'What happened after we acted', status: 'partial', what: 'The result an RM records on a call, and whether a message was sent. What a CSP said on a Login Day call is not coming back yet.', where: 'RM portal, sender', live: [live('RM outcomes recorded', rmOutcomes), live('Login Day results received', loginResults)] },
    { key: 'blind', name: 'What TARA cannot see', status: 'not_yet', what: 'The cause of a quiet day (a bank strike, an outage, a reporting gap), state festivals, why a CSP stopped, and what a CSP says back. A fall shows as a dip day or a lost seller, never with its cause.', where: 'No source yet', live: [] },
  ];

  // ---- may ----
  const optIn = one("SELECT SUM(whatsapp_opt_in) AS wa, SUM(email_opt_in) AS em, SUM(sms_opt_in) AS sms, SUM(call_opt_in) AS call, COUNT(*) AS n FROM micro_entrepreneur WHERE business_id = ? AND deleted_at IS NULL AND status = 'active'", businessId) || {};
  // what a CSP really receives in a week, measured from what was sent, beside the cap on plans
  const sentRow = one("SELECT COUNT(*) AS n, COUNT(DISTINCT micro_entrepreneur_id) AS c FROM nudge WHERE business_id = ? AND status = 'included_in_export' AND scheduled_for >= ?", businessId, new Date(nowMs - 7 * 86400e3 + 5.5 * 3600e3).toISOString().slice(0, 10));
  const sentPerCsp7 = sentRow && sentRow.c ? Math.round((sentRow.n / sentRow.c) * 10) / 10 : null;
  const may = [
    { key: 'consent', name: 'Only people who agreed are contacted', status: 'live', what: 'A CSP is contacted on a channel only if they opted in to it, and only if the business allows that channel. No channel left means no message, not a different channel.', where: 'Plan gate', live: [live('WhatsApp', optIn.wa), live('Email', optIn.em), live('SMS', optIn.sms), live('Call', optIn.call), live('active CSPs', optIn.n)] },
    { key: 'frequency', name: `A cap of ${G.platformFrequencyCap} planned messages per CSP in ${G.frequencyWindowDays} days, and what is really sent`, status: sentPerCsp7 !== null && sentPerCsp7 > G.platformFrequencyCap ? 'partial' : 'live', what: `The plan gate holds a CSP at ${G.platformFrequencyCap} planned messages in ${G.frequencyWindowDays} days across all its goals. The daily scheme message on WhatsApp and the daily email are sent on top of the plan, so what a CSP actually receives is higher than the cap${sentPerCsp7 !== null ? `: about ${sentPerCsp7} a week on average` : ''}.`, where: 'Plan gate, then the daily sends', live: [live('cap on plans', `${G.platformFrequencyCap} / ${G.frequencyWindowDays} days`), live('actually sent, per CSP a week', sentPerCsp7 === null ? '—' : String(sentPerCsp7))] },
    { key: 'quiet', name: `Messages go out ${G.sendDayWindow.start} to ${G.sendDayWindow.end} only`, status: 'live', what: `Quiet hours ${G.quietHoursDefault.start} to ${G.quietHoursDefault.end}, or the CSP's own. A model's suggested send time is only a hint: it is clamped into the allowed window.`, where: 'Plan gate and send window', live: [live('quiet hours', `${G.quietHoursDefault.start} to ${G.quietHoursDefault.end}`)] },
    { key: 'templates', name: 'WhatsApp goes only through approved templates', status: 'live', what: 'The daily scheme digest goes out through one approved Hindi template, tested live.', where: 'Sender', live: [] },
    { key: 'real', name: 'A message may say only real numbers', status: 'live', what: 'Achieved counts come from the dashboard database, the target is SBI\'s own, and the stretch target the agent paces itself with is never shown to a CSP.', where: 'Message composer and last check', live: [] },
    { key: 'rm_rules', name: "SBI's inactivity rule and the RM call rules", status: 'live', what: `A CSP with no transaction for over ${inactive.after_days} days is inactive (SBI's definition); at most ${Math.round(inactive.max_pct)}% inactive is SBI's limit; no more than 40% of an RM's day goes to inactive CSPs. After a real conversation a CSP is left alone for 3 days, a promise is followed up after 2, and a CSP not reachable on 3 days running is paused.`, where: 'RM plan', live: [live('SBI limit', `${inactive.max_pct}% inactive`)] },
    { key: 'voice', name: 'The voice AI may look up only the CSP it is calling', status: 'live', what: 'Each call carries a key valid for 12 hours that answers about that one CSP and nothing else. A readable briefing of what the AI was given is saved with the call.', where: 'Login Day', live: [live('calls briefed', R('campaign_call'))] },
    { key: 'roles', name: 'Who can do what', status: 'live', what: 'Operator, business admin, RM and guest roles. An RM account can use the RM portal only. Sign-in, the API, heavy pages and the workspace chat each have their own rate limit.', where: 'Every request', live: [live('sign-ins', '10 a minute'), live('API', '300 a minute')] },
    { key: 'models', name: 'Which AI models are used, and for what', status: 'live', what: 'A planner model, a default model and a small validator model. Most of the daily work is deterministic and uses no model at all.', where: 'Agent config', live: [live('planner', config.models.planner), live('validator', config.models.validator)] },
  ];

  // ---- stops ----
  const parked = safe(() => db.prepare("SELECT withheld_reason AS r, COUNT(*) AS n FROM nudge WHERE business_id = ? AND status = 'withheld' AND created_at > ? GROUP BY withheld_reason ORDER BY n DESC LIMIT 3").all(businessId, nowMs - 7 * 86400e3)) || [];
  const holds = one('SELECT COUNT(*) AS n, COALESCE(SUM(attempts), 0) AS a FROM message_hold WHERE business_id = ?', businessId) || { n: null, a: null };
  const finds = safe(() => db.prepare('SELECT severity, COUNT(*) AS n FROM ops_finding WHERE resolved_at IS NULL GROUP BY severity').all()) || [];
  const findOf = (s) => (finds.find((f) => f.severity === s) || { n: 0 }).n;
  const lastRun = one('SELECT finished_at, checks_run FROM ops_watchdog_run ORDER BY started_at DESC LIMIT 1');
  const stops = [
    { key: 'plan_gate', name: 'The plan gate: seven checks before a plan exists', status: 'live', what: 'In order, the first that fails stops it: the goal is not active; the target is already met; the frequency cap is reached; no consented channel; the operator suppressed this CSP; quiet hours cover the whole day; the CSP\'s context is too thin (when the business turns that on). It runs before any model is called, so a stopped plan costs nothing.', where: 'Planner, before the model', live: parked.length ? parked.map((p) => live(String(p.r || 'unspecified').replace(/_/g, ' '), p.n)) : [live('held in the last 7 days', 0)] },
    { key: 'validator', name: 'The model\'s draft is checked against the rules', status: 'live', what: 'Whatever a model proposes is validated in code, and the send window is clamped, so a model can suggest but never decide.', where: 'Planner, after the model', live: [] },
    { key: 'last_gate', name: 'The last check on every message', status: 'live', what: 'Just before sending, the message is read back and its numbers compared with the live data: scheme counts against SBI and the dashboard database, the real target, the monthly target line, "short of" and "target hit" arithmetic, and whether the CSP\'s data has stopped updating (over 72 hours). A message that disagrees is held, not sent, and retried on the next export.', where: 'Export, before sending', live: [live('messages held', holds.n), live('attempts', holds.a)] },
    { key: 'no_double', name: 'No message is sent twice or lost', status: 'live', what: 'Each planned output has a unique id; every claimed message must end as sent or failed, and the watchdog raises a hand if any are unaccounted for.', where: 'Sender and watchdog', live: [] },
    { key: 'watchdog', name: 'The watchdog: checks every five minutes', status: 'live', what: 'Sheet and SBI copies fresh, the day\'s plan and sends made and finished, backups taken and intact, forecasts and growth current, agents holding the context they should, SBI\'s inactive limit, and a daily audit that messages sent match the data.', where: 'Agents, System health', live: [live('critical open', findOf('crit')), live('warnings open', findOf('warn')), live('last run', lastRun && lastRun.finished_at ? `${Math.max(0, Math.round((nowMs - lastRun.finished_at) / 60000))} min ago` : 'never')] },
    { key: 'backups', name: 'Backups every six hours, checked', status: 'live', what: 'Each backup is integrity-checked and compared in size with the live database; a failed, stale or short backup is a critical alert.', where: 'Server, watched by the watchdog', live: [] },
    { key: 'responsive', name: 'A long job cannot freeze the app', status: 'live', what: 'Long jobs hand time back to the web server every fraction of a second, after a 12-minute sweep once made the whole app stop answering.', where: 'Daily sweep and syncs', live: [] },
    { key: 'review', name: 'Plans to review', status: 'partial', what: 'Plans can be reviewed and acknowledged by a person. An approval step for calls is not wired yet, and messages are not held for approval before sending.', where: 'Agents, Plans to review', live: [live('plans', R('agent_plan'))] },
  ];

  // ---- remembers ----
  const CLASS_TITLES = { source: 'Data coming in', context: 'Context the agents hold', decision: 'Decisions and their reasons', sent: 'What went out', human: 'What people told or changed', quality: 'How well it worked' };
  const CLASS_WHAT = {
    source: 'Copies of what SBI and the Calling Sheet say. Nothing here is decided by an agent.',
    context: 'What each agent knows and where it came from. The "why" on every message is built from this.',
    decision: 'What the agents planned and the reason given at the time, kept as history rather than overwritten.',
    sent: 'Every message, to whom, by which logic and with which facts behind it.',
    human: 'Instructions, feedback and the outcomes RMs record: the highest-value signal for learning.',
    quality: 'Outcome checks, model runs and the system\'s own health checks.',
  };
  const remembers = Object.keys(CLASS_TITLES).map((cls) => {
    const mine = stores.filter((s) => s.cls === cls && s.present !== false);
    const total = mine.reduce((a, s) => a + (s.rows || 0), 0);
    const empty = mine.filter((s) => !s.rows).length;
    return {
      key: `mem_${cls}`, name: CLASS_TITLES[cls], status: empty === mine.length && mine.length ? 'not_yet' : empty ? 'partial' : 'live', what: CLASS_WHAT[cls], where: 'Tables listed below',
      live: [live('stores', mine.length), live('rows', total), ...(empty ? [live('empty stores', empty)] : [])],
    };
  });
  remembers.push({ key: 'mem_gaps', name: 'What it cannot yet remember', status: 'not_yet', what: 'What a CSP said or agreed to on a call, which facts a message used and what it said back, and whether an RM call or a Login Day call changed anything. These are listed under "Not saved yet" below.', where: 'See the gaps list', live: [] });

  const tally = (items) => ({ live: items.filter((i) => i.status === 'live').length, partial: items.filter((i) => i.status === 'partial').length, not_yet: items.filter((i) => i.status === 'not_yet').length });
  const byKey = { see, may, stops, remembers };
  return PILLARS.map((p) => ({ ...p, items: byKey[p.key], tally: tally(byKey[p.key]) }));
}

module.exports = { build, PILLARS };
