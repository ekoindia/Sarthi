'use strict';

// One place that says, in plain words, what the harness around the agents is and what it saves.
//
//   LAYERS  the pipeline from the data coming in to what is learned from what went out, in order: what each layer does, what it reads, what it saves, when it runs.
//   STORES  every table the harness writes, grouped by what it is for (context the agents hold, decisions and their reasons, what was sent, what people
//           told or changed, how well it worked): what it holds, who writes it, how it is kept (history is never overwritten, rolling is replaced in place,
//           rebuilt is rewritten at each sync), and its live size and last write, read from the database now so this page cannot go stale.
//   GAPS    what is not saved yet. Stated plainly: a harness whose blind spots are hidden cannot be trusted.
//
// The registry is code, the numbers are live. A test checks that every table and column named here exists, so a rename cannot leave this page wrong.

const CLASSES = {
  source: { name: 'Data coming in', note: 'Copies of what SBI and the Calling Sheet say. Nothing here is decided by an agent.' },
  context: { name: 'Context the agents hold', note: 'What each agent knows and where it came from. This is what the "why" on every message is built from.' },
  decision: { name: 'Decisions and their reasons', note: 'What the agents planned, and the reason given at the time.' },
  sent: { name: 'What went out', note: 'Every message, to whom, by which logic, and the facts behind it.' },
  human: { name: 'What people told or changed', note: 'Instructions, feedback and the outcomes RMs record. The highest-value signal for learning.' },
  quality: { name: 'How well it worked', note: 'Outcome checks, LLM runs and the system\'s own health checks.' },
};

// kind: history = rows are added and never overwritten; rolling = replaced in place with the latest; rebuilt = rewritten at each sync; config = changes rarely
const STORES = [
  { cls: 'source', table: 'src_daily', name: 'SBI daily activity', holds: 'Per CSP per day: transactions and scheme enrolments, from SBI\'s daily report.', by: 'Source sync, daily at 09:50 IST', kind: 'rebuilt', biz: true, at: 'date', atKind: 'date', used: 'SBI\'s own definition of an inactive CSP' },
  { cls: 'source', table: 'src_month_actual', name: 'SBI monthly actuals', holds: 'Per CSP per month: PMJJBY, PMSBY, PMJDY, APY, passbook, M-ATM, transaction count and value.', by: 'Source sync, daily', kind: 'rebuilt', biz: true, at: null, used: 'The independent check on every scheme figure in a message' },
  { cls: 'source', table: 'src_month_target', name: 'SBI monthly targets', holds: 'Per CSP per month: the target for each scheme.', by: 'Source sync, daily', kind: 'rebuilt', biz: true, at: null, used: 'The target used when the Calling Sheet has none' },
  { cls: 'source', table: 'src_csp', name: 'SBI CSP master', holds: 'Name, RM, district, branch, circle and mobile of every CSP.', by: 'Source sync, daily', kind: 'rebuilt', biz: true, at: 'synced_at', atKind: 'ms', used: 'Placing each CSP in the hierarchy' },
  { cls: 'source', table: 'sheet_csp', name: 'Calling Sheet: CSPs', holds: 'Circle, RBO, branch, RM and terminal status as the Calling Sheet shows them.', by: 'Sheet snapshot, hourly', kind: 'rebuilt', biz: true, at: 'synced_at', atKind: 'ms', used: 'Hierarchy and RM assignment' },
  { cls: 'source', table: 'sheet_call_log', name: 'Calling Sheet: call log', holds: 'Every call the sheet records: date, status, owner, remarks.', by: 'Sheet snapshot, hourly', kind: 'rebuilt', biz: true, at: 'call_date', atKind: 'date', used: 'Last call, and who was reached' },
  { cls: 'source', table: 'progress_event', name: 'Goal progress events', holds: 'Every change to a goal\'s progress, with its source and date.', by: 'Sheet syncs, daily', kind: 'history', biz: true, at: 'recorded_at', atKind: 'ms', used: 'Progress, pace and every figure in a nudge' },
  { cls: 'source', table: 'goal', name: 'Goals', holds: 'Each CSP\'s target and current progress per product, with the pace.', by: 'Sheet syncs and the planner', kind: 'rolling', biz: true, at: 'updated_at', atKind: 'ms', used: 'What the agents plan against' },

  { cls: 'context', table: 'org_node', name: 'Hierarchy: the parts', holds: 'The SBI CO, LHOs, AOs, RBOs, branches, RMs and DCs, one agent each.', by: 'Hierarchy map, at each sheet snapshot', kind: 'rebuilt', biz: true, at: 'synced_at', atKind: 'ms', used: 'Who passes what to whom' },
  { cls: 'context', table: 'csp_org', name: 'Hierarchy: where each CSP sits', holds: 'For each CSP, its circle, RBO, branch, AO, RM and DC.', by: 'Hierarchy map', kind: 'rebuilt', biz: true, at: 'synced_at', atKind: 'ms', used: 'The agents above a CSP' },
  { cls: 'context', table: 'context_item', name: 'Context items', holds: 'One piece of information each: an instruction, a signal summed for an agent, a CSP\'s own reading, an SBI directive, or the facts behind one message.', by: 'Instructions, context refresh (hourly), SBI feed (6-hourly), message gateway', kind: 'history', biz: true, at: 'created_at', atKind: 'ms', used: 'Everything an agent knows', breakdown: { by: 'kind' }, note: 'The per-message items are never changed. The daily signal, roll-up and SBI items are replaced in place with the latest, so they show now, not history.' },
  { cls: 'context', table: 'agent_input', name: 'Hand-downs between agents', holds: 'Which agent received which context item, from which agent above, and how many CSPs it now reaches.', by: 'Pass-down on every instruction and feed', kind: 'history', biz: true, at: 'created_at', atKind: 'ms', used: '"How it reached this CSP"' },
  { cls: 'context', table: 'product_agent_input', name: 'What each product agent was told', holds: 'What the agent of one product under one CSP received from the CSP\'s agent.', by: 'Context refresh and every instruction', kind: 'history', biz: true, at: 'created_at', atKind: 'ms', used: 'The product agents\' view' },
  { cls: 'context', table: 'me_context_snapshot', name: 'CSP context snapshot', holds: 'A snapshot of a CSP\'s progress and achievements for the planner.', by: 'Scheduled context refresh', kind: 'rolling', biz: true, at: 'context_refreshed_at', atKind: 'ms', used: 'What the planner reads about a CSP' },

  { cls: 'decision', table: 'agent_plan', name: 'Plans', holds: 'Per goal: the plan, its rationale, the signals it was grounded on, the channel, who approved it.', by: 'Daily planner sweep', kind: 'history', biz: true, at: 'created_at', atKind: 'ms', used: 'The reason on every nudge' },
  { cls: 'decision', table: 'csp_focus_plan', name: 'Focus plans', holds: 'Per CSP: which product to push today, why, and everything it considered.', by: 'Focus planner, in the sweep', kind: 'history', biz: true, at: 'created_at', atKind: 'ms', used: 'The focus agent\'s choice' },
  { cls: 'decision', table: 'csp_product_agent', name: 'Product agents', holds: 'One per CSP per product: its plan and one-sentence insight.', by: 'Focus planner', kind: 'rolling', biz: true, at: 'updated_at', atKind: 'ms', used: 'What the focus agent weighs' },
  { cls: 'decision', table: 'csp_month_plan', name: 'Monthly plan per CSP', holds: 'The business\'s monthly target split across CSPs by previous performance: each CSP\'s share, its transactions, what it has done so far from the dashboard database, and what it needs a day.', by: 'Monthly Plan agent, after every SBI copy and sheet snapshot', kind: 'rolling', biz: true, at: 'generated_at', atKind: 'ms', used: 'The RM plan, the CSP\'s own agent, and the CSP message once it is switched on' },
  { cls: 'decision', table: 'campaign_day', name: 'Campaign days (and the AI-calling days among them)', holds: 'Each login day an operator planned: the circle, the login date, the call date, the schemes the AI talks about, and where it stands (waiting, calling, done, cancelled).', by: 'The Login Day screen, and the scheduler on the call day', kind: 'history', biz: false, scope: 'campaign_id IN (SELECT id FROM campaign WHERE business_id = ?)', at: 'computed_at', atKind: 'ms', used: 'The list of planned and past login days' },
  { cls: 'sent', table: 'campaign_call', name: 'Login Day calls', holds: 'One row per CSP phoned: our tracking id, how the hand-over to the voice platform went, a readable briefing of what the AI was given, and the raw result the voice platform reports afterwards.', by: 'The Login Day job, and the voice platform\'s callbacks', kind: 'history', biz: true, at: 'planned_at', atKind: 'ms', used: '"See each call" and "What the AI knows about this CSP"' },
  { cls: 'human', table: 'campaign_call_question', name: 'Questions asked during calls', holds: 'Every question put to TARA while a call was on, whether it could be answered from the CSP\'s own data, and the answer given.', by: 'The voice platform\'s lookups during a call', kind: 'history', biz: false, scope: 'call_row_id IN (SELECT id FROM campaign_call WHERE business_id = ?)', at: 'asked_at', atKind: 'ms', used: 'Checking what was said on a call' },
  { cls: 'decision', table: 'rm_day_target', name: 'RM daily targets', holds: 'Per RM per day: working days left, the month\'s target and what is done, the daily ask and how many calls were planned.', by: 'RM plan, daily', kind: 'rolling', biz: true, at: 'generated_at', atKind: 'ms', used: 'The target strip on the RM\'s Today screen' },
  { cls: 'quality', table: 'rm_plan_run', name: 'RM plan runs', holds: 'Each run of the RM plan: when, how many RMs and calls, and whether it finished.', by: 'RM plan, daily', kind: 'history', biz: true, at: 'started_at', atKind: 'ms', used: 'System health: was today\'s plan made' },
  { cls: 'decision', table: 'working_holiday', name: 'Declared holidays', holds: 'Holidays the business declared. Sundays and the fixed national holidays are built in and not stored.', by: 'An admin, on the RM calls page', kind: 'config', biz: true, at: 'created_at', atKind: 'ms', used: 'Working days left in the month' },
  { cls: 'decision', table: 'rm_daily_plan', name: 'RM call lists', holds: 'Each RM\'s calls for the day: who, in what order, why, what to say, and later the outcome.', by: 'RM plan, daily', kind: 'history', biz: true, at: 'generated_at', atKind: 'ms', used: 'The RM\'s worklist' },
  { cls: 'decision', table: 'rm_plan_decision', name: 'RM plan decisions', holds: 'For every CSP of every RM: called or left today, and why. Kept 30 days.', by: 'RM plan, daily', kind: 'rolling', biz: true, at: 'decided_at', atKind: 'ms', used: 'Why a CSP was or was not called' },
  { cls: 'decision', table: 'growth_score', name: 'Grow / degrow scores', holds: 'Revenue against its comparison for the business, circles, districts, RMs and CSPs.', by: 'Growth scoring, daily', kind: 'rolling', biz: true, at: 'computed_at', atKind: 'ms', used: 'Who is slipping' },
  { cls: 'decision', table: 'opportunity_csp', name: 'Revenue levers', holds: 'Per CSP: each lever (balance slab, DFS slab, PMJJBY ...) with its monthly value.', by: 'Opportunity engine, daily', kind: 'rebuilt', biz: true, at: null, used: 'The biggest lever per CSP' },

  { cls: 'sent', table: 'nudge', name: 'Messages', holds: 'Every message planned for a CSP: text, channel, status, the reason, the logic that made it.', by: 'Planner and the logic agents', kind: 'history', biz: true, at: 'created_at', atKind: 'ms', used: 'What was sent and when' },
  { cls: 'sent', table: 'csp_focus_output', name: 'Message records per CSP agent', holds: 'One row per message: audience, channel, logic, the reason in words, and the ids of the context it used.', by: 'Message gateway', kind: 'history', biz: true, at: 'created_at', atKind: 'ms', used: '"Which CSP got which message and why"' },
  { cls: 'sent', table: 'contact_log', name: 'Who was messaged on which day', holds: 'One row per CSP per channel per day.', by: 'Message gateway', kind: 'history', biz: true, at: 'created_at', atKind: 'ms', used: 'Never messaging the same person twice a day' },
  { cls: 'sent', table: 'csp_inactivity_action', name: 'E.Y.E.S actions', holds: 'Each inactivity checkpoint crossed and what was done.', by: 'E.Y.E.S, in the sweep', kind: 'history', biz: true, at: 'created_at', atKind: 'ms', used: 'The E.Y.E.S record per CSP' },
  { cls: 'sent', table: 'csp_rural_commission_action', name: 'Eric actions', holds: 'Month-start and month-end commission checks and what was done.', by: 'Eric', kind: 'history', biz: true, at: 'created_at', atKind: 'ms', used: 'The Eric record per CSP' },
  { cls: 'sent', table: 'csp_focus_digest_action', name: 'SARA actions', holds: 'The weekly scheme digest per CSP: which product, which wording, the progress at send.', by: 'SARA', kind: 'history', biz: true, at: 'created_at', atKind: 'ms', used: 'The SARA record per CSP' },

  { cls: 'human', table: 'agent_feedback', name: 'Feedback to the agent', holds: 'A directive about a goal: who gave it, from when to when.', by: 'The insights agent, and operators', kind: 'history', biz: true, at: 'created_at', atKind: 'ms', used: 'Adjusting a plan', breakdown: { by: 'created_by', top: 4 }, note: 'Almost all of it is written by the insights agent, not by people.' },
  { cls: 'human', table: 'agent_feed', name: 'Messages fed in by hand', holds: 'A message or context an operator fed to chosen CSPs or parts of the hierarchy.', by: 'The Feed agent page', kind: 'history', biz: true, at: 'created_at', atKind: 'ms', used: 'The Feed trace' },
  { cls: 'human', table: 'feed_hop', name: 'Feed trace', holds: 'Each step a fed message took down the hierarchy, per CSP.', by: 'The Feed agent', kind: 'history', biz: true, at: 'at', atKind: 'ms', used: 'The step-by-step trace' },

  { cls: 'quality', table: 'agent_eval_run', name: 'Effectiveness evals', holds: 'Each run that judges whether a message was followed by progress, against a baseline.', by: 'Eval job, scheduled', kind: 'history', biz: true, at: 'started_at', atKind: 'ms', used: 'Lift of a message over no message' },
  { cls: 'quality', table: 'agent_insight_run', name: 'LLM insight runs', holds: 'Each AI insight run per CSP: its status, the summary, the recommendations and the raw model output.', by: 'Insights agent, daily', kind: 'history', biz: true, at: 'created_at', atKind: 'ms', used: 'The only place a raw model output is kept', breakdown: { by: 'status' } },
  { cls: 'quality', table: 'ops_watchdog_run', name: 'Watchdog runs', holds: 'Each health check run and what it found.', by: 'Watchdog, every few minutes', kind: 'history', biz: false, at: 'started_at', atKind: 'ms', used: 'System health' },
  { cls: 'quality', table: 'csp_sheet_snapshot_run', name: 'Sheet snapshot runs', holds: 'Each hourly copy of the Calling Sheet and whether it completed.', by: 'Sheet snapshot, hourly', kind: 'history', biz: true, at: 'started_at', atKind: 'ms', used: 'Freshness of the sheet data' },
];

const LAYERS = [
  { n: 1, name: 'Data in', what: 'Copies what SBI and the Calling Sheet say into TARA, so every agent works from the same numbers.', reads: 'SBI\'s database and daily report, the Calling Sheet, the product syncs', saves: 'src_* tables, sheet_* tables, goals and progress events', runs: 'SBI copy daily 09:50 IST; sheet copy hourly; goal syncs daily', stores: ['src_daily', 'src_month_actual', 'sheet_csp', 'progress_event'] },
  { n: 2, name: 'Hierarchy of agents', what: 'An agent at every part of the bank and of Eko\'s field team (SBI CO, LHO, AO, RBO, branch, RM, DC), each CSP placed under all the agents above it.', reads: 'The sheet and the SBI CSP master', saves: 'The parts, and where each CSP sits', runs: 'At every sheet snapshot', stores: ['org_node', 'csp_org'] },
  { n: 3, name: 'Context flow', what: 'Information enters at the top, or at a part, and is passed down agent by agent, narrower at each step, until it reaches the CSP\'s own agent and then its product agents. Each hand-down is recorded.', reads: 'Operator instructions, the day\'s signals (last call, RM outcome, growth, biggest lever), SBI\'s directives', saves: 'Context items and who received what from whom', runs: 'Hourly refresh; SBI feed every 6 hours; instantly on an instruction', stores: ['context_item', 'agent_input', 'product_agent_input'] },
  { n: 4, name: 'Planning agents', what: 'The planner plans every goal; the focus planner picks one product per CSP; the product agents each hold a plan and an insight; the RM plan lists who to call and what to say.', reads: 'Goals, context, SBI\'s directives and scorecard weights, RM outcomes', saves: 'Plans with their rationale, focus choices, product-agent insights, RM call lists with a reason for every CSP', runs: 'Daily sweep; RM plan daily', stores: ['agent_plan', 'csp_focus_plan', 'csp_product_agent', 'rm_daily_plan', 'rm_plan_decision'] },
  { n: 5, name: 'Logic agents (direct lane)', what: 'E.Y.E.S, Eric and SARA act on a CSP directly and are not in the chain. Each message is recorded against its CSP with the logic and the reason.', reads: 'Activity, commission and scheme figures', saves: 'A record per action and per message', runs: 'In the daily sweep', stores: ['csp_inactivity_action', 'csp_rural_commission_action', 'csp_focus_digest_action'] },
  { n: 6, name: 'Gateway and last gate', what: 'Every message passes the gateway, which records it with its reason and the context it used. The last gate checks every figure in it again, against the live goals and against SBI\'s own report, and holds it back if they disagree.', reads: 'The message, the goals, SBI\'s monthly actuals', saves: 'The message record, who was messaged today, the reason a message was held', runs: 'At every send and export', stores: ['csp_focus_output', 'contact_log', 'nudge'] },
  { n: 7, name: 'Learning and checking', what: 'Messages are judged a week later: did progress go up, against what would have happened anyway. The insights agent reads each CSP and writes directives back. The watchdog checks the whole system every few minutes.', reads: 'Messages, progress, the system\'s own state', saves: 'Eval runs, insight runs with raw output, feedback, watchdog findings', runs: 'Eval and insights scheduled; watchdog every few minutes', stores: ['agent_eval_run', 'agent_insight_run', 'agent_feedback', 'ops_watchdog_run'] },
];

// What is not saved yet. Each says why it matters.
const GAPS = [
  { key: 'llm_call', title: 'No log of the model call itself', detail: 'The prompt, the model and its version, the tokens in and out and the time taken are not stored for planner calls. Only the insights agent keeps a raw output. Without it, context-window efficiency and what each chunk of context contributed cannot be measured.' },
  { key: 'human_edit', title: 'No record of a human editing a message', detail: 'There is no screen where a message is edited before it goes out, so the final text and the edit distance from what the agent wrote are never captured. Correction delta and the implicit acceptance rate cannot be measured until there is.' },
  { key: 'human_feedback', title: 'Almost no human feedback', detail: 'Of the feedback rows, nearly all are written by the insights agent. People\'s corrections, the highest-value signal, are close to zero.' },
  { key: 'status', title: 'One status for two different things', detail: 'A message superseded by a newer plan and a message that failed to send both read "send failed", so the completion rate cannot be read honestly.' },
  { key: 'rolling', title: 'Daily signals show now, not history', detail: 'The signal, roll-up and SBI context items are replaced in place each run, so what an agent knew last week for those is not kept. The facts behind each message are kept and never changed.' },
  { key: 'golden', title: 'No fixed test set for plans and messages', detail: 'Outcome evals exist, but there is no set of real scenarios (such as the cases that went wrong) run before every deploy to catch a regression in wording or numbers.' },
];

const { makeYielder } = require('../agent/yield');


// ---- documents fed in from outside, and what each one changes in a plan ----
// Each effect names where a plan changes and reads, from the database now, how many plans carry it. "Not applied yet" is stated, not hidden:
// a plan built before a feed does not change until the next one is built.
const EFFECTS = [
  { key: 'rm_inactive', sources: ['review-2026-09-29'], where: 'RM daily plan', change: 'CSPs with no transaction for over 7 days (SBI\'s definition, from its daily report) are called first, up to 40% of an RM\'s day, with the SBI rule written as the reason.' },
  { key: 'rm_nominee', sources: ['review-2026-09-29'], where: 'RM daily plan', change: 'While the nominee campaign runs (to 31 Oct), every call carries a talking point about it, with the days left.' },
  { key: 'rm_marks', sources: ['ease9-2026-10-15'], where: 'RM daily plan', change: 'The schemes a CSP is behind on are listed by scorecard marks (APY 11, PMJJBY 9, PMSBY 9, PMJDY 5), with the marks shown.' },
  { key: 'focus', sources: ['ease9-2026-10-15', 'review-2026-09-29'], where: 'Focus product per CSP', change: 'Among schemes at the same pace, the pick is weighted by scorecard marks and Eko\'s standing: APY counts in full, PMJDY (already green) for half.' },
  { key: 'watchdog', sources: ['review-2026-09-29'], where: 'System health', change: 'Warns when more than 5% of CSPs have had no transaction for 30 days.' },
  { key: 'context', sources: ['review-2026-09-29', 'ease9-2026-10-15'], where: 'What every agent knows', change: 'All topics are carried down the hierarchy as context, including visits, M-ATM, passbook printers and the scorecard. No plan acts on those yet: TARA has no data on them.' },
];

function describeKnowledge(db, businessId, nowMs) {
  const sbi = require('./sbi');
  const n = (sql, ...a) => { try { return db.prepare(sql).get(...a).n; } catch { return 0; } };
  const items = db.prepare("SELECT id, payload, created_at FROM context_item WHERE kind = 'sbi_directive' AND business_id = ?").all(businessId);
  const parsed = items.map((i) => { try { return { ...JSON.parse(i.payload), created_at: i.created_at }; } catch { return { created_at: i.created_at }; } });
  const fedAt = items.length ? Math.max(...items.map((i) => i.created_at)) : null;
  const handDowns = n("SELECT COUNT(*) AS n FROM agent_input i JOIN context_item c ON c.id = i.context_item_id WHERE c.kind = 'sbi_directive' AND c.business_id = ?", businessId);
  const productInputs = n("SELECT COUNT(*) AS n FROM product_agent_input i JOIN context_item c ON c.id = i.context_item_id WHERE c.kind = 'sbi_directive' AND c.business_id = ?", businessId);

  let plan = { date: null, calls: 0, inactive: 0, nominee: 0, marks: 0, built_at: null };
  try {
    const d = db.prepare('SELECT MAX(plan_date) AS d, MAX(generated_at) AS g FROM rm_daily_plan WHERE business_id = ?').get(businessId);
    if (d && d.d) {
      plan = {
        date: d.d, built_at: d.g,
        calls: n('SELECT COUNT(*) AS n FROM rm_daily_plan WHERE business_id = ? AND plan_date = ?', businessId, d.d),
        inactive: n("SELECT COUNT(*) AS n FROM rm_daily_plan WHERE business_id = ? AND plan_date = ? AND reasons LIKE '%SBI rule%'", businessId, d.d),
        nominee: n("SELECT COUNT(*) AS n FROM rm_daily_plan WHERE business_id = ? AND plan_date = ? AND talk_points LIKE '%SBI campaign%'", businessId, d.d),
        marks: n("SELECT COUNT(*) AS n FROM rm_daily_plan WHERE business_id = ? AND plan_date = ? AND talk_points LIKE '%SBI scorecard marks%'", businessId, d.d),
      };
    }
  } catch { /* the RM plan tables may not exist yet */ }
  const focusTotal = n('SELECT COUNT(*) AS n FROM csp_focus_plan WHERE business_id = ? AND superseded_by IS NULL', businessId);
  const focusSbi = n("SELECT COUNT(*) AS n FROM csp_focus_plan WHERE business_id = ? AND superseded_by IS NULL AND rationale LIKE '%SBI''s BC scorecard%'", businessId);
  const inactive = parsed.find((p) => p.topic === 'inactive');
  const live = inactive && inactive.live;

  const beforeFeed = plan.built_at && fedAt && plan.built_at < fedAt;
  const planNote = (count, noun) => (plan.date
    ? `${count} of ${plan.calls} calls on the ${plan.date} plan ${noun}${count === 0 && beforeFeed ? '. That plan was built before the feed, so this starts with the next plan.' : ''}`
    : 'No RM plan yet.');
  const liveBy = {
    rm_inactive: { count: plan.inactive, text: planNote(plan.inactive, 'carry the SBI inactivity reason') },
    rm_nominee: { count: plan.nominee, text: planNote(plan.nominee, 'carry the nominee campaign') },
    rm_marks: { count: plan.marks, text: planNote(plan.marks, 'list gaps by scorecard marks') },
    focus: { count: focusSbi, text: `${focusSbi} of ${focusTotal} current focus plans were chosen with the weighting${focusSbi === 0 ? '. The focus plans are rebuilt by the daily planner sweep (10:40 IST), so this starts with the next one.' : ''}` },
    watchdog: { count: live && live.pct30 > (inactive.max_pct || 5) ? 1 : 0, text: live ? `${live.over30} of ${live.total} CSPs (${live.pct30}%) have had no transaction for over 30 days against SBI's limit of ${inactive.max_pct}%: ${live.pct30 > inactive.max_pct ? 'over the limit, so the warning is on' : 'within the limit'}` : 'No reading yet.' },
    context: { count: handDowns, text: `${handDowns.toLocaleString('en-IN')} hand-downs to agents and ${productInputs.toLocaleString('en-IN')} to product agents` },
  };

  return Object.values(sbi.SOURCES).map((src) => {
    const mine = parsed.filter((p) => p.source_id === src.id);
    return {
      id: src.id, title: src.title, kind: src.kind, issued: src.issued, from: src.from, says: src.says,
      topics: mine.map((p) => ({ topic: p.topic, because: p.because })),
      fed: { fed: mine.length > 0, topics: mine.length, last_fed_at: mine.length ? Math.max(...mine.map((p) => p.created_at)) : null },
      effects: EFFECTS.filter((e) => e.sources.includes(src.id)).map((e) => ({ key: e.key, where: e.where, change: e.change, live: liveBy[e.key] })),
    };
  });
}


// ---- who gets what you give ----
// Every kind of thing a person can hand to TARA has one agent that owns it, what that agent does with it, and where the result shows. `built: false` is stated
// where nothing owns the input yet. Live counts say whether the route is in use.
const OWNERS = [
  { key: 'target', give: 'The business\'s monthly target (Rs per month)', goes_to: 'Monthly Plan agent', does: 'Splits it across CSPs in proportion to their previous performance, turns each share into transactions at the CSP\'s own commission per transaction, subtracts what the dashboard database shows done so far, and spreads the rest over the working days left. It exists from day one of a month.', then: 'The RM call lists and talking points, the CSP\'s own agent', see: 'The CSP\'s agent card: "This month\'s plan"', how_to_give: 'Settings: monthly commission goal', built: true },
  { key: 'data', give: 'The daily numbers (SBI\'s dashboard database, the Calling Sheet)', goes_to: 'Data agent', does: 'Copies them daily and hourly, brings every scheme goal in line with the dashboard database (what a CSP achieved is what the database says), and places each CSP under all the agents above it.', then: 'Every other agent reads goals and progress from here', see: 'Harness: Data in', how_to_give: 'Automatic, no action needed', built: true },
  { key: 'document', give: 'A notice, circular or minutes from SBI', goes_to: 'Knowledge agent', does: 'Saves what it says as topics at the top agent and passes each one down the hierarchy; scheme topics also reach the product agents. Plans change only through the rules listed on this page.', then: 'RM call lists, the focus product, system health warnings', see: 'Harness: Documents fed in', how_to_give: 'Send it to the team: a new document is turned into topics in code, there is no upload box yet', built: true },
  { key: 'instruction', give: 'An instruction: hold messages, focus on a product, or plain information, for a part of the bank or one CSP', goes_to: 'Instruction desk', does: 'Saves it once at that part, passes it to every agent below it, and reaches every CSP under it. A hold stops reminders until its date; a focus instruction wins over the automatic pick.', then: 'The planner, the message gateway, the product agents', see: 'Hierarchy: Tell the agent', how_to_give: 'Hierarchy page: pick the part or CSP, the kind, the product and the date', built: true },
  { key: 'feed', give: 'A message to send, or context, to chosen CSPs', goes_to: 'Feed agent', does: 'Delivers a message exactly as written, or keeps it as context only, and records every step it takes down the hierarchy for each CSP.', then: 'The message gateway and the last gate', see: 'Feed agent page', how_to_give: 'Feed agent page', built: true },
  { key: 'rm_outcome', give: 'What an RM learned on a call: spoke, will do, not reachable', goes_to: 'RM plan agent', does: 'Leaves a CSP alone for a few days after a real conversation, follows up a promise, and tries again when not reachable.', then: 'The next RM call lists', see: 'RM calls', how_to_give: 'The RM records it on the call list', built: true },
  { key: 'correction', give: 'A correction to a message before it goes out', goes_to: 'Nobody yet', does: 'There is no screen to edit, approve or deny a message, so a human correction is never captured and never taught back.', then: '-', see: 'Harness: What is not saved yet', how_to_give: 'Not possible yet', built: false },
];

function describeOwners(db, businessId, nowMs) {
  const n = (sql, ...a) => { try { return db.prepare(sql).get(...a).n; } catch { return 0; } };
  const live = {};
  const plan = (() => { try { return db.prepare('SELECT MAX(month) AS m, COUNT(*) AS c, SUM(share_inr) AS s FROM csp_month_plan WHERE business_id = ? AND month = (SELECT MAX(month) FROM csp_month_plan WHERE business_id = ?)').get(businessId, businessId); } catch { return null; } })();
  live.target = plan && plan.c ? `${plan.c} CSPs planned for ${plan.m}, shares adding up to Rs ${Math.round(plan.s).toLocaleString('en-IN')}` : 'No monthly plan saved yet';
  const lastCopy = (() => { try { return db.prepare("SELECT MAX(started_at) AS t FROM source_sync_run WHERE business_id = ? AND status = 'completed'").get(businessId).t; } catch { return null; } })();
  live.data = lastCopy ? `Last SBI copy ${Math.max(0, Math.round((nowMs - lastCopy) / 3600000))} h ago` : 'No SBI copy yet';
  live.document = `${n("SELECT COUNT(*) AS n FROM context_item WHERE kind = 'sbi_directive' AND business_id = ?", businessId)} topics from 2 documents`;
  live.instruction = `${n("SELECT COUNT(*) AS n FROM context_item WHERE kind = 'instruction' AND business_id = ? AND (valid_until IS NULL OR valid_until >= ?)", businessId, nowMs)} active, ${n("SELECT COUNT(*) AS n FROM context_item WHERE kind = 'instruction' AND business_id = ?", businessId)} given in all`;
  live.feed = `${n('SELECT COUNT(*) AS n FROM agent_feed WHERE business_id = ?', businessId)} fed so far`;
  live.rm_outcome = `${n("SELECT COUNT(*) AS n FROM rm_daily_plan WHERE business_id = ? AND status != 'open'", businessId)} outcomes recorded`;
  live.correction = 'No route';
  return OWNERS.map((o) => ({ ...o, live: live[o.key] }));
}


// ---- the harness of one feature, for the feature's own screen ----
// The same facts as the whole-system page, cut to one area, so the screen a person works on says what is built behind it and what it saves.
const AREAS = {
  login_day: {
    title: 'Login Day calls',
    intro: 'The voice AI phones every CSP of a circle on its call day about its login day. This is what is built behind this screen and what it keeps.',
    layers: [
      { n: 1, name: 'Plan a login day', what: 'An operator picks a circle, the login date, the call date and the schemes the AI should talk about.', reads: 'The Calling Sheet: the circle\'s CSPs and which have a usable phone number', saves: 'One login day, moving from waiting to calling to done, or cancelled', runs: 'When it is scheduled, or at once with "Prepare the list and call now"', stores: ['campaign_day'] },
      { n: 2, name: 'Prepare the call list', what: 'On the call day every CSP of the circle with a usable number gets one call row with our own tracking id. A CSP without a number is listed as not called, with the reason.', reads: 'The circle\'s CSPs', saves: 'One row per CSP, planned', runs: 'On the call day', stores: ['campaign_call'] },
      { n: 3, name: 'Brief the AI', what: 'Before each call a plain-text picture of that CSP is written from live data: earnings, this month\'s transactions, scheme progress, logins, terminal status. A person can read exactly what the AI was given. The call also gets a lookup key, valid 12 hours, that lets the voice platform ask TARA about that one CSP and nothing else.', reads: 'The CSP\'s own data', saves: 'The briefing on the call row, and the lookup key with its expiry', runs: 'Just before the call', stores: ['campaign_call'] },
      { n: 4, name: 'Hand over the call', what: 'The call goes to the voice platform, which phones the CSP. The row records whether the hand-over worked: handed over, failed (with the reason) or skipped.', reads: 'The call row', saves: 'The hand-over status, the platform\'s batch id and the time', runs: 'On the call day, in batches', stores: ['campaign_call'] },
      { n: 5, name: 'During and after the call', what: 'Whatever the AI asks TARA during the call is answered from the CSP\'s own data, and the question and answer are saved. What the voice platform reports afterwards is kept exactly as received.', reads: 'The CSP\'s data, through the lookup key', saves: 'Each question with whether it could be answered, and the raw result', runs: 'While the call is on, and when the platform reports back', stores: ['campaign_call_question', 'campaign_call'] },
    ],
    gaps: [
      { key: 'outcome', title: 'What the CSP said or agreed to is not saved as an outcome', detail: 'We keep the hand-over status, the briefing, the questions asked and the raw result the voice platform sends. That raw result is not read into fields, so "agreed to log in" or "not interested" cannot be counted.' },
      { key: 'effect', title: 'No check on whether a call changed anything', detail: 'The outcome check judges messages (did progress go up a week later, against what would have happened anyway). Calls are not part of it, so we cannot say whether a login day call worked.' },
      { key: 'used', title: 'We keep what the AI was given, not what it said', detail: 'The briefing and the questions asked of TARA are saved. Which facts the AI used, and what it said back to the CSP, are on the voice platform, not here.' },
    ],
  },
  rm_calls: {
    title: 'RM calls',
    intro: 'Each working day every RM gets a list of whom to call, what to say and a daily target, and what the RM records shapes the next list. This is what is built behind this screen and what it keeps.',
    layers: [
      { n: 1, name: 'Split the monthly target', what: 'The business target (Rs 1 crore) is split across CSPs in proportion to their previous performance, turned into transactions, and reduced by what the dashboard database shows done so far. It exists from day one of a month.', reads: 'Growth scores, the dashboard database\'s monthly report, the calendar', saves: 'One row per CSP per month: its share, transactions, done so far and what it needs a day', runs: 'After every SBI copy and hourly sheet snapshot', stores: ['csp_month_plan'] },
      { n: 2, name: 'Choose whom to call', what: 'Each RM\'s CSPs are ranked by the money at stake, and CSPs with no transaction for over 7 days (SBI\'s rule) come first, up to 40% of the day. CSPs handled in the last days are rotated out. Every CSP gets a decision and a reason: called, or left today and why.', reads: 'The month plan, growth scores, the Calling Sheet\'s call log, what RMs recorded, SBI\'s directives', saves: 'The call list with reasons, talking points and an opening line; a decision for every CSP; the RM\'s daily target', runs: 'Daily, after growth scoring', stores: ['rm_daily_plan', 'rm_plan_decision', 'rm_day_target', 'rm_plan_run'] },
      { n: 3, name: 'The call and what the RM records', what: 'The RM calls and marks the result: spoke, will do, or not reachable, with a note. Sundays and holidays carry no target.', reads: 'The RM\'s own list', saves: 'The outcome and note on that CSP\'s row', runs: 'When the RM marks it', stores: ['rm_daily_plan', 'working_holiday'] },
      { n: 4, name: 'The next list adapts', what: 'After a real conversation a CSP is left alone for 3 days; a promise is followed up after 2; "not reachable" is tried again, and paused for 3 days after three failures.', reads: 'The outcomes of the last 14 days', saves: 'The reason for each skipped CSP', runs: 'Daily', stores: ['rm_plan_decision'] },
    ],
    gaps: [
      { key: 'said', title: 'What was said on the call is a note, not a record', detail: 'The RM\'s result and note are saved. There is no recording or structured summary of what the CSP promised, so promises cannot be counted or checked later.' },
      { key: 'effect', title: 'No check on whether a call led to more transactions', detail: 'The outcome check judges messages only. Whether a CSP transacted more after an RM call is not measured, so RM calls cannot yet be compared with doing nothing.' },
      { key: 'edit', title: 'No record of the RM changing the list', detail: 'There is no way for an RM to reorder or remove a suggested call, so a human correction of the plan is never captured.' },
    ],
  },
};

function describeArea(db, businessId, key, nowMs = Date.now()) {
  const area = AREAS[key];
  if (!area) return null;
  const byTable = new Map(STORES.map((s) => [s.table, s]));
  const tables = [...new Set(area.layers.flatMap((l) => l.stores))];
  const stores = tables.map((t) => describeStore(db, businessId, byTable.get(t), nowMs));
  const live = new Map(stores.map((s) => [s.table, s]));
  return {
    key, title: area.title, intro: area.intro, as_of: nowMs, classes: CLASSES,
    layers: area.layers.map((l) => ({ ...l, stores: l.stores.map((t) => ({ table: t, name: byTable.get(t).name, rows: live.get(t).rows })) })),
    stores, gaps: area.gaps,
  };
}

const MS_DAY = 24 * 3600e3;
const hasTable = (db, t) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t));
const columnsOf = (db, t) => new Set(db.prepare(`SELECT name FROM pragma_table_info('${t}')`).all().map((c) => c.name));

function describeStore(db, businessId, s, nowMs) {
  const base = { ...s, rows: null, last_at: null, added_24h: null, breakdown: null, present: false };
  if (!hasTable(db, s.table)) return base;
  const cols = columnsOf(db, s.table);
  const where = s.scope ? `WHERE ${s.scope}` : s.biz && cols.has('business_id') ? 'WHERE business_id = ?' : '';
  const args = where ? [businessId] : [];
  try {
    base.present = true;
    // one scan of the table for the size, the last write and what was added in the last day (the big tables have 200,000 rows)
    if (s.at && cols.has(s.at)) {
      const ms = s.atKind === 'ms';
      const r = db.prepare(`SELECT COUNT(*) AS n, MAX(${s.at}) AS t${ms ? `, SUM(CASE WHEN ${s.at} >= ? THEN 1 ELSE 0 END) AS d` : ''} FROM ${s.table} ${where}`).get(...(ms ? [nowMs - MS_DAY] : []), ...args);
      base.rows = r.n;
      base.last_at = r.t === null ? null : ms ? Number(r.t) : String(r.t);
      if (ms) base.added_24h = r.d || 0;
    } else {
      base.rows = db.prepare(`SELECT COUNT(*) AS n FROM ${s.table} ${where}`).get(...args).n;
    }
    if (s.breakdown && cols.has(s.breakdown.by)) {
      base.breakdown = db.prepare(`SELECT ${s.breakdown.by} AS k, COUNT(*) AS n FROM ${s.table} ${where} GROUP BY ${s.breakdown.by} ORDER BY n DESC LIMIT ${s.breakdown.top || 8}`).all(...args).map((r) => ({ key: r.k === null ? '(none)' : String(r.k), rows: r.n }));
    }
  } catch (e) {
    base.error = e.message;
  }
  return base;
}

/** The whole page: layers in order, every store with its live size, what is not saved yet. Read-only. */
function describe(db, businessId, nowMs = Date.now()) {
  const stores = STORES.map((st) => describeStore(db, businessId, st, nowMs));
  return assemble(stores, nowMs, describeKnowledge(db, businessId, nowMs), describeOwners(db, businessId, nowMs), require('./harnessPillars').build(db, businessId, nowMs, stores));
}

const assemble = (stores, nowMs, knowledge = [], owners = [], pillars = []) => {
  const byTable = new Map(stores.map((s) => [s.table, s]));
  return {
    as_of: nowMs,
    pillars,
    classes: CLASSES,
    knowledge,
    owners,
    layers: LAYERS.map((l) => ({ ...l, stores: l.stores.map((t) => ({ table: t, name: (byTable.get(t) || {}).name || t, rows: (byTable.get(t) || {}).rows ?? null })) })),
    stores,
    gaps: GAPS,
    totals: { stores: stores.length, rows: stores.reduce((n, s) => n + (s.rows || 0), 0), history_stores: stores.filter((s) => s.kind === 'history').length },
  };
};

/**
 * The same page, read while letting the web server in between stores: counting the biggest tables takes a second or more, and a request that
 * holds the process for that long stalls every other page. The answer is kept for five minutes, and a second request while one is being read waits for it.
 */
const CACHE_MS = 5 * 60_000;
const cache = new Map();
async function describeShared(db, businessId, nowMs = Date.now()) {
  const hit = cache.get(businessId);
  if (hit && (hit.pending || nowMs - hit.at < CACHE_MS)) return hit.pending || hit.body;
  const pending = (async () => {
    const pause = makeYielder({ sliceMs: 40, pauseMs: 10 });
    const stores = [];
    for (const s of STORES) {
      stores.push(describeStore(db, businessId, s, nowMs));
      await pause();
    }
    return assemble(stores, nowMs, describeKnowledge(db, businessId, nowMs), describeOwners(db, businessId, nowMs), require('./harnessPillars').build(db, businessId, nowMs, stores));
  })();
  cache.set(businessId, { at: nowMs, pending });
  try {
    const body = await pending;
    cache.set(businessId, { at: nowMs, body });
    return body;
  } catch (e) {
    cache.delete(businessId);
    throw e;
  }
}

module.exports = { describe, describeShared, describeKnowledge, describeOwners, describeArea, AREAS, OWNERS, STORES, LAYERS, GAPS, CLASSES, EFFECTS };
