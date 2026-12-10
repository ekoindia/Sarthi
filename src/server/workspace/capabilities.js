'use strict';

// Everything the screens of TARA can show, as things the Workspace agent can look up, and the actions the screens can take, as changes it can propose. The agent was answering "I cannot"
// to things the app does every day (a campaign, a message to a circle's agent, today's nudges, why numbers fell) because it had no way to reach them. A lookup reads; a proposal
// changes nothing until a person approves it on screen, exactly as for every other change the Workspace makes.

const org = require('../org');
const campaign = require('../org/campaign');
const insightsView = require('../org/insightsView');
const impact = require('../org/impact');
const monthPace = require('../org/monthPace');
const telemetry = require('../org/telemetry');
const calendarContext = require('../org/calendarContext');
const series = require('../org/series');
const instructions = require('../org/instructions');

const IST_MS = 5.5 * 3600e3;
const istDate = (ms) => new Date(ms + IST_MS).toISOString().slice(0, 10);
const obj = (properties = {}, required = []) => ({ type: 'object', properties, required, additionalProperties: false });

const READ = [
  { name: 'campaigns', description: 'List this business\'s campaigns (a few days\' push on named schemes for one circle, by AI calls and messages): name, circle, days, daily targets, channels, status and how far each has got.', input_schema: obj() },
  { name: 'campaign_progress', description: 'How one campaign is doing: each scheme against its target, day by day, whether CSPs were reached, and the CSPs that are behind with the specific reasons. Give the id from campaigns, or leave it out for the active (else the latest) campaign.', input_schema: obj({ id: { type: 'string' } }) },
  { name: 'hierarchy_find', description: 'Find a part of the hierarchy (circle, RBO, branch, AO, RM, DC) or a CSP by name or code, to get its id for the other hierarchy tools. Delhi\'s circle agent is called "New Delhi".', input_schema: obj({ query: { type: 'string' } }, ['query']) },
  { name: 'hierarchy_node', description: 'One part of the hierarchy: its agent, how many CSPs are under it, the parts below it, its contacts, what it has been told (instructions, campaigns) and how its CSPs are doing against any campaign. Use an id from hierarchy_find.', input_schema: obj({ node_id: { type: 'string' } }, ['node_id']) },
  { name: 'csp_agent', description: 'Everything about one CSP: its focus today, goals, recent messages and why each was sent, RM calls, its month plan, any campaign (each day\'s target, what it did, the message line it carried, its AI call), and what the Insights agent found.', input_schema: obj({ code: { type: 'string' } }, ['code']) },
  { name: 'insights_summary', description: 'What the Insights agent found across all CSPs: each situation (stopped transacting, terminal down, far behind its branch, payment problem...) with a count, and, when scenario is given, the CSPs in it with the numbers it rests on.', input_schema: obj({ scenario: { type: 'string', description: 'a scenario key such as quiet_not_working, terminal_down, selling_stopped, peer_gap, payment_trouble' } }) },
  { name: 'impact_summary', description: 'Who is moving the numbers: TARA alone, TARA with an RM call, an RM alone, or neither, with a verdict and the reasons for each, and the estimate of what each is worth.', input_schema: obj() },
  { name: 'dashboard_summary', description: 'The main dashboard in words: this month against the same days of last month (transactions, security schemes, account opening), the verdict, and every reason behind it, plus the last days. Give a circle (for example Delhi) to see one circle.', input_schema: obj({ circle: { type: 'string' } }) },
  { name: 'nudges_overview', description: 'The messages TARA planned or sent for a day (default today), by channel and status, with a few examples of the text. Give a circle to look at one circle. Use it to answer "have today\'s messages been made yet".', input_schema: obj({ date: { type: 'string', description: 'YYYY-MM-DD' }, circle: { type: 'string' } }) },
  { name: 'telemetry_summary', description: 'Whether TARA is running: each daily job with when it last finished and whether it is late or failed, open alerts, and what went out recently.', input_schema: obj() },
  { name: 'calendar_info', description: 'The calendar TARA holds: what Sundays, 2nd and 4th Saturdays, public holidays and festivals have done to activity, and the quiet days coming up.', input_schema: obj() },
];

READ.push({ name: 'data_status', description: 'Has the data of the day arrived? Shows the latest day TARA holds, the latest day the rack (the bank reports) holds, when TARA last synced, and whether TARA is behind. Use when someone says the numbers of today or yesterday are missing, or the dashboard looks old.', input_schema: obj({}) });
READ.push({ name: 'database_health', description: 'How sound the database of TARA is: tables without a primary key, columns that should be foreign keys but are not, and rows pointing at records that do not exist. Use when asked about the database, or about data that looks broken or inconsistent.', input_schema: obj({}) });
READ.push({ name: 'diagnose', description: 'Look for what is wrong right now in this business (or one circle): messages marked failed that never reached the CSP, lined-up messages whose plan was replaced, CSPs with no goal, instructions with no end date, campaigns whose AI calls were cancelled. Each finding says which repair fits (see propose_fix). Use this first whenever the person says something is broken, missing or odd.', input_schema: obj({ circle: { type: 'string', description: 'e.g. Delhi; leave out for the whole business' } }) });

READ.push({ name: 'catchment', description: "Growing the area each CSP serves: other banks' and companies' CSPs near ours (from the verified field list), each CSP's surroundings (CSPs within 5 and 20 km), camps planned and held near those points and what they brought, and weak CSPs with a nearby point but no camp yet. Use it whenever someone asks how to grow a CSP, an RM's area, a district or the business, or about competitors near our CSPs.", input_schema: obj({ csp_code: { type: 'string' }, rm: { type: 'string', description: "an RM name, for that RM's CSPs only" } }) });
READ.push(...require('./analytics').DEFS);

const PROPOSE = [
  { name: 'propose_fix', description: 'Ask the operator to approve a repair. fix is one of: refresh_analytics (recompute growth, opportunities, commission forecast, impact and the month plan from the latest data), record_rm_outcome (csp_code, date, status done/unreachable/promised/open, note: write down the result of an RM call), add_holiday / remove_holiday (date, name: a rest day for RM plans and the projection), cancel_login_day (id: stop AI calls for one day), run_source_sync (copy the latest data of the rack into TARA now: use when data_status says TARA is behind the rack), requeue_failed_messages (put failed-but-never-sent messages of today and yesterday back in the queue, optionally for one circle), replan (plan the goals of the business or one circle again now), withdraw_instruction (take back an instruction, give its id from hierarchy_node or diagnose). Use after diagnose shows the problem. Nothing happens until they approve.', input_schema: obj({ fix: { type: 'string', enum: ['run_source_sync', 'refresh_analytics', 'requeue_failed_messages', 'replan', 'withdraw_instruction', 'record_rm_outcome', 'add_holiday', 'remove_holiday', 'cancel_login_day'] }, circle: { type: 'string' }, id: { type: 'string', description: 'instruction id, or login day id' }, csp_code: { type: 'string' }, date: { type: 'string' }, status: { type: 'string', enum: ['done', 'unreachable', 'promised', 'open'] }, note: { type: 'string' }, name: { type: 'string' }, reason: { type: 'string' } }, ['fix', 'reason']) },
  { name: 'propose_campaign', description: 'Ask the operator to approve a campaign: for every CSP of one circle, a daily target per scheme for a few working days, worked through AI calls and/or WhatsApp messages, tracked every day. Nothing is scheduled or sent until they approve. channels is a list of "whatsapp" and/or "ai_call" (both unless they say otherwise).', input_schema: obj({ circle: { type: 'string', description: 'for example Delhi' }, start_date: { type: 'string', description: 'first campaign day, YYYY-MM-DD' }, days: { type: 'integer' }, apy_per_day: { type: 'integer' }, pmjjby_per_day: { type: 'integer' }, pmsby_per_day: { type: 'integer' }, channels: { type: 'array', items: { type: 'string', enum: ['whatsapp', 'ai_call'] } }, name: { type: 'string' } }, ['circle', 'start_date', 'days']) },
  { name: 'propose_campaign_cancel', description: 'Ask the operator to approve cancelling a campaign. Calls already handed to the voice platform cannot be recalled.', input_schema: obj({ id: { type: 'string' } }, ['id']) },
  { name: 'propose_instruction', description: 'Ask the person to approve telling an agent something: it is held by that part of the hierarchy (or one CSP) and passed down to every agent below it. Use node_id from hierarchy_find, or csp_code. kind: info (plain information), focus (push a product), hold (no ordinary reminders until a date).', input_schema: obj({ node_id: { type: 'string' }, csp_code: { type: 'string' }, kind: { type: 'string', enum: ['info', 'focus', 'hold'] }, text: { type: 'string' }, product: { type: 'string', description: 'for kind focus: apy, pmjjby, pmsby, pmjdy...' }, until: { type: 'string', description: 'YYYY-MM-DD; required for hold' } }, ['kind', 'text']) },
];

const NAMES = new Set([...READ, ...PROPOSE].map((t) => t.name));
const defs = (actor) => [...READ, ...(actor.role === 'operator' || actor.role === 'business_admin' ? PROPOSE.filter((t) => t.name === 'propose_instruction') : []), ...(actor.role === 'operator' ? PROPOSE.filter((t) => t.name !== 'propose_instruction') : [])];
const has = (name) => NAMES.has(name);

const clip = (v, n = 220) => (typeof v === 'string' && v.length > n ? `${v.slice(0, n)}…` : v);
const readCtx = (ctx, b) => ({ ctx: { db: ctx.db, actor: { userId: ctx.actor.userId, role: 'operator' } }, query: { businessId: b.id } });

function proposalCount(db, runId) { return db.prepare('SELECT COUNT(*) AS n FROM workspace_proposal WHERE run_id = ?').get(runId).n; }

// Returns { result, step } (or a promise of it), like every other tool.
function execute(ctx, name, input, { business, addProposal, maxProposals }) {
  const { db } = ctx;
  const b = business;
  const step = (kind, title, detail) => ({ kind, title, detail: detail ? String(detail).slice(0, 600) : undefined });
  switch (name) {
    case 'campaigns': {
      const list = campaign.list(db, b.id).map((c) => {
        let headline = null;
        if (c.status !== 'cancelled') { try { headline = campaign.progress(db, c.id).headline; } catch { headline = null; } }
        return { id: c.id, name: c.name, circle: c.circle, status: c.status, days: c.dates, targets_per_csp_per_day: c.targets, channels: c.channels, headline };
      });
      return { result: list, step: step('lookup', `Looked at the campaigns of ${b.name}`, `${list.length} campaign${list.length === 1 ? '' : 's'}`) };
    }
    case 'campaign_progress': {
      const row = input.id
        ? db.prepare('SELECT id FROM campaign WHERE id = ? AND business_id = ?').get(String(input.id), b.id)
        : db.prepare("SELECT id FROM campaign WHERE business_id = ? AND status != 'cancelled' ORDER BY (status = 'active') DESC, created_at DESC LIMIT 1").get(b.id);
      if (!row) throw new Error('There is no such campaign in this business.');
      const p = campaign.progress(db, row.id);
      const result = { name: p.campaign.name, circle: p.campaign.circle, status: p.campaign.status, headline: p.headline, day: `${Math.min(p.day_no, p.total_days)} of ${p.total_days}`, numbers_to: p.as_of, csps: p.csps,
        schemes: Object.fromEntries(Object.entries(p.totals).map(([k, t]) => [t.label, { per_day_each: t.per_day, counted: t.credited, target: t.target, pct: t.pct }])),
        days: p.days.map((d) => ({ date: d.date, counted: d.data_ready, met_every_target: d.met_all, messaged: d.messaged, ai_called: d.called })), reach: p.reach, behind_count: p.behind_count,
        behind: p.behind.slice(0, 15).map((x) => ({ code: x.code, name: x.name, short_by: x.gap, why: x.reasons })) };
      return { result, step: step('lookup', `Looked at how "${p.campaign.name}" is doing`, p.headline) };
    }
    case 'hierarchy_find': {
      const q = `%${String(input.query || '').trim()}%`;
      if (q.length < 3) throw new Error('Give at least two letters to look for.');
      const parts = db.prepare("SELECT id, level, name, csp_count FROM org_node WHERE business_id = ? AND name LIKE ? AND status <> 'retired' ORDER BY csp_count DESC LIMIT 15").all(b.id, q);
      const csps = db.prepare('SELECT external_ref AS code, full_name AS name, status FROM micro_entrepreneur WHERE business_id = ? AND deleted_at IS NULL AND (external_ref LIKE ? OR full_name LIKE ?) LIMIT 15').all(b.id, q, q);
      return { result: { parts, csps }, step: step('lookup', `Looked for "${input.query}" in the hierarchy`, `${parts.length} part(s), ${csps.length} CSP(s)`) };
    }
    case 'hierarchy_node': {
      const r = readCtx(ctx, b);
      const n = org.route(r.ctx, 'GET', '/node', { ...r.query, id: input.node_id });
      if (n.status !== 200) throw new Error('There is no such part of the hierarchy in this business.');
      const t = org.route(r.ctx, 'GET', '/instructions', { ...r.query, nodeId: input.node_id }).body;
      const d = n.body;
      const result = { name: d.name, level: d.level, agent: d.agent, csps: d.csp_count, active_csps: d.active_count, above: d.above.map((x) => `${x.level}: ${x.name}`), below: d.below.map((x) => `${x.level}: ${x.name} (${x.csp_count})`).slice(0, 25), contacts: d.contacts,
        told_here: (t.instructions || []).map((i) => ({ kind: i.kind, text: clip(i.text, 300), until: i.until })),
        campaigns: (d.campaigns || []).map((c) => ({ name: c.campaign.name, status: c.campaign.status, csps_under_this_part: c.scope_csps, headline: c.headline })) };
      return { result, step: step('lookup', `Looked at ${d.name} in the hierarchy`, `${d.csp_count} CSPs`) };
    }
    case 'csp_agent': {
      const r = readCtx(ctx, b);
      const v = org.route(r.ctx, 'GET', '/csp', { ...r.query, code: input.code });
      if (v.status !== 200) throw new Error('There is no such CSP in this business.');
      const d = v.body;
      const result = { csp: d.csp, summary: d.summary, focus: d.focus && { product: d.focus.product, why: d.focus.why }, goals: d.goals, month_plan: d.month_plan && d.month_plan.words,
        recent_messages: (d.messages || []).slice(0, 5).map((m) => ({ at: m.at, channel: m.channel, status: m.status, text: clip(m.text, 200), because: m.because })),
        rm_calls: (d.rm || []).slice(0, 5), campaign: (d.campaign || []).map((c) => ({ name: c.campaign.name, days_on_target: c.days_met, gap: c.gap, why: c.reasons, days: c.days.map((x) => ({ date: x.date, did: x.done, met: x.met, messages: x.message.sent, call: x.call && x.call.status })) })),
        insights: d.insights, instructions: (d.instructions || []).map((i) => ({ kind: i.kind, text: clip(i.text, 200) })) };
      return { result, step: step('lookup', `Looked at ${d.csp.name}`, d.summary) };
    }
    case 'insights_summary':
      return insightsView.overview(db, b.id, { scenario: input.scenario || null }).then((o) => ({
        result: { preview_not_yet_applied: o.preview, csps_reviewed: o.csps_reviewed, summary: o.summary, scenarios: o.scenarios.filter((s) => s.count > 0).map((s) => ({ key: s.key, title: s.title, what_it_asks: s.effect_words, count: s.count, means: s.means })),
          examples: (o.examples || []).slice(0, 15) },
        step: step('lookup', 'Looked at what the Insights agent found', `${o.csps_reviewed} CSPs reviewed`),
      }));
    case 'impact_summary': {
      const o = impact.overview(db, b.id);
      if (!o.available) throw new Error(o.reason || 'Nothing to judge yet.');
      return { result: { as_of: o.as_of, summary: o.summary, lanes: o.lanes.map((l) => ({ group: l.name, csps: l.csps, verdict: l.verdict, confidence: l.confidence, headline: l.headline, reasons: l.reasons.map((x) => `${x.title}: ${x.text}`) })), assumptions: o.assumptions },
        step: step('lookup', 'Looked at who is moving the numbers', o.summary.sentence) };
    }
    case 'dashboard_summary': {
      const p = monthPace.compute(db, b.id, { circle: input.circle || null });
      if (!p.available) throw new Error(p.reason || 'No daily numbers yet.');
      const s = series.daily(db, b.id, { circle: input.circle || null });
      return { result: { circle: p.circle || 'all circles', verdict: p.verdict, numbers_to: p.as_of, days_counted: p.days, transactions: p.txns, security_schemes: p.security, value_moved: p.gtv, per_working_day: p.per_working_day, products: p.products, reasons: p.reasons.map((x) => `${x.title}: ${x.detail}`), last_7_days: (s.days || []).slice(-7) },
        step: step('lookup', `Looked at the dashboard${input.circle ? ` for ${input.circle}` : ''}`, `${p.verdict}: transactions ${p.txns.change_pct}%`) };
    }
    case 'nudges_overview': {
      const date = /^\d{4}-\d{2}-\d{2}$/.test(String(input.date || '')) ? input.date : istDate(Date.now());
      const join = `JOIN micro_entrepreneur m ON m.id = n.micro_entrepreneur_id${input.circle ? ' JOIN csp_branch b ON b.external_ref = m.external_ref AND b.lho = ?' : ''}`;
      const args = [...(input.circle ? [input.circle] : []), b.id, date];
      const counts = db.prepare(`SELECT n.channel AS channel, n.status AS status, COUNT(*) AS n FROM nudge n ${join} WHERE n.business_id = ? AND n.scheduled_for = ? GROUP BY n.channel, n.status`).all(...args);
      const samples = db.prepare(`SELECT n.channel AS channel, n.status AS status, substr(n.what, 1, 200) AS text FROM nudge n ${join} WHERE n.business_id = ? AND n.scheduled_for = ? LIMIT 5`).all(...args);
      return { result: { date, circle: input.circle || 'all circles', counts, examples: samples, note: counts.length ? undefined : 'No message has been planned for that day yet. The daily plan is made at about 10:40 IST.' },
        step: step('lookup', `Looked at the messages for ${date}${input.circle ? ` in ${input.circle}` : ''}`, counts.map((c) => `${c.channel} ${c.status}: ${c.n}`).join('\n') || 'none yet') };
    }
    case 'telemetry_summary': {
      const t = telemetry.compute(db, b.id);
      return { result: { headline: t.headline, jobs: t.running.jobs.map((j) => ({ job: j.name, state: j.state, last_finished: j.last_finished, late_by_hours: j.late_by_hours })), open_alerts: t.right.open.map((f) => ({ severity: f.severity, title: f.title })), held_messages: t.right.held },
        step: step('lookup', 'Looked at whether TARA is running', `${t.headline.jobs_ok} of ${t.headline.jobs_total} jobs on time`) };
    }
    case 'calendar_info': {
      const o = calendarContext.overview(db, b.id);
      return { result: { usual_weekday_transactions: o.usual_weekday_txns, kinds: o.kinds, holidays: o.holidays.map((h) => ({ date: h.date, name: h.name, effect: h.ratio, sure_of_date: h.certain })), quiet_days_ahead: o.ahead, not_listed: o.not_listed }, step: step('lookup', 'Looked at the calendar TARA holds', `${o.ahead.length} quiet days ahead`) };
    }
    case 'propose_campaign': {
      if (proposalCount(db, ctx.runId) >= maxProposals) throw new Error(`At most ${maxProposals} changes can be proposed at a time.`);
      const targets = { apy: Number(input.apy_per_day || 0), pmjjby: Number(input.pmjjby_per_day || 0), pmsby: Number(input.pmsby_per_day || 0) };
      const v = campaign.validate(db, { businessId: b.id, circle: input.circle, startDate: input.start_date, days: input.days, targets, channels: input.channels, name: input.name });
      if (v.error) throw new Error(v.error);
      const prev = campaign.preview(db, b.id, v.value.circle);
      const targetText = campaign.SCHEMES.filter(([k]) => targets[k] > 0).map(([k, l]) => `${l} ${targets[k]}`).join(', ');
      const via = v.value.channels.map((c) => (c === 'ai_call' ? `an AI call (${prev.callable} CSPs can be phoned)` : `a WhatsApp message (${prev.whatsapp_opted_in} opted in)`)).join(' and ');
      const summary = `Start the campaign "${v.value.name}" for ${v.value.circle}: every CSP (${prev.csps}), every day, ${targetText}; ${v.value.dates.length} working days from ${v.value.dates[0]} to ${v.value.dates[v.value.dates.length - 1]}; worked through ${via}. Progress is tracked every day.`;
      const id = addProposal({ action: 'start_campaign', args: { business_id: b.id, circle: v.value.circle, start_date: input.start_date, days: v.value.days, targets, channels: v.value.channels, name: v.value.name }, summary });
      return { result: { proposal_id: id, status: 'waiting for the operator to approve; nothing is scheduled or sent before that', csps: prev.csps }, step: step('proposal', `Asked you to approve the campaign for ${v.value.circle}`, summary) };
    }
    case 'propose_campaign_cancel': {
      if (proposalCount(db, ctx.runId) >= maxProposals) throw new Error(`At most ${maxProposals} changes can be proposed at a time.`);
      const c = db.prepare('SELECT id, name, status, circle FROM campaign WHERE id = ? AND business_id = ?').get(String(input.id || ''), b.id);
      if (!c) throw new Error('There is no such campaign in this business.');
      if (c.status === 'cancelled' || c.status === 'done') throw new Error(`This campaign is already ${c.status}.`);
      const summary = `Cancel the campaign "${c.name}" for ${c.circle}. Calls already handed to the voice platform cannot be recalled.`;
      const id = addProposal({ action: 'cancel_campaign', args: { business_id: b.id, id: c.id }, summary });
      return { result: { proposal_id: id, status: 'waiting for the operator to approve' }, step: step('proposal', `Asked you to approve cancelling "${c.name}"`, summary) };
    }
    case 'catchment': {
      const out = require('../catchment').summary(db, b.id, { csp: input.csp_code, rm: input.rm }, ctx.nowMs || Date.now());
      return { result: out, step: step('lookup', 'Looked at catchment and camps', out.ready ? `${out.nearby_points} nearby points, ${out.camps.planned} camps planned, ${out.camps.done} held` : out.note) };
    }
    case 'data_status': {
      const d = require('./fixes').dataStatus(db, { businessId: b.id });
      return { result: d, step: step('lookup', 'Checked whether the data of the day has arrived', d.words) };
    }
    case 'database_health': {
      const h = require('./fixes').databaseHealth(db);
      return { result: h, step: step('lookup', 'Checked the database structure', `${h.tables} tables; ${h.tables_without_primary_key.length} without a primary key; ${h.declared_foreign_keys}/${h.id_columns} id columns are foreign keys; ${h.rows_pointing_at_nothing} rows point at nothing`) };
    }
    case 'diagnose': {
      const d = require('./fixes').diagnose(db, { businessId: b.id, circle: input.circle || null });
      return { result: d, step: step('lookup', `Looked for problems${input.circle ? ` in ${input.circle}` : ''}`, d.healthy ? 'Nothing wrong found' : d.findings.map((f) => `- ${f.what}`).join(String.fromCharCode(10))) };
    }
    case 'propose_fix': {
      if (proposalCount(db, ctx.runId) >= maxProposals) throw new Error(`At most ${maxProposals} changes can be proposed at a time.`);
      const fixes = require('./fixes');
      if (!fixes.FIXES.includes(input.fix)) throw new Error(`fix must be one of ${fixes.FIXES.join(', ')}.`);
      if (input.fix === 'withdraw_instruction' && !db.prepare("SELECT 1 FROM context_item WHERE id = ? AND business_id = ? AND kind = 'instruction'").get(String(input.id || ''), b.id)) throw new Error('There is no such instruction in this business.');
      if (input.fix === 'withdraw_instruction' || input.fix === 'cancel_login_day') { /* id checked when applied */ }
      if (input.fix === 'cancel_login_day' && !db.prepare('SELECT 1 FROM campaign_day d JOIN campaign cp ON cp.id = d.campaign_id WHERE d.id = ? AND cp.business_id = ? AND d.call_status IS NOT NULL').get(String(input.id || ''), b.id)) throw new Error('There is no such AI-calling day in this business.');
      if (input.fix === 'record_rm_outcome' && !(input.csp_code && input.status)) throw new Error('Give the CSP code and the status.');
      if ((input.fix === 'add_holiday') && !(input.date && input.name)) throw new Error('Give the date and a name for the holiday.');
      const what = { refresh_analytics: 'Recompute the numbers from the latest data', record_rm_outcome: 'Record the result of an RM call', add_holiday: 'Mark a holiday', remove_holiday: 'Remove a holiday', cancel_login_day: 'Cancel the AI calls of one day', run_source_sync: 'Copy the latest data of the rack into TARA now', requeue_failed_messages: 'Put the failed-but-never-sent messages back in the queue', replan: 'Plan the goals again now', withdraw_instruction: 'Take back an instruction' }[input.fix];
      const summary = `${what}${input.circle ? ` for ${input.circle}` : ''}${input.csp_code ? ` (${input.csp_code})` : ''}${input.date ? ` on ${input.date}` : ''}${input.status ? `: ${input.status}` : ''}. Why: ${clip(String(input.reason || ''), 200)}`;
      const id = addProposal({ action: 'run_fix', args: { business_id: b.id, fix: input.fix, circle: input.circle || null, id: input.id || null, csp_code: input.csp_code || null, date: input.date || null, status: input.status || null, note: input.note || null, name: input.name || null }, summary });
      return { result: { proposal_id: id, status: 'waiting for the operator to approve' }, step: step('proposal', `Asked you to approve a repair: ${what}`, summary) };
    }
    case 'propose_instruction': {
      if (proposalCount(db, ctx.runId) >= maxProposals) throw new Error(`At most ${maxProposals} changes can be proposed at a time.`);
      if (!!input.node_id === !!input.csp_code) throw new Error('Name one part of the hierarchy (node_id) or one CSP (csp_code).');
      const text = String(input.text || '').trim();
      if (!text) throw new Error('Say what the agent should know or do.');
      let target; let reach;
      if (input.node_id) {
        const n = db.prepare("SELECT id, name, level, csp_count FROM org_node WHERE id = ? AND business_id = ? AND status <> 'retired'").get(String(input.node_id), b.id);
        if (!n) throw new Error('There is no such part of the hierarchy in this business.');
        target = `the ${n.name} agent (${n.level})`; reach = n.csp_count;
      } else {
        const m = db.prepare('SELECT full_name FROM micro_entrepreneur WHERE business_id = ? AND external_ref = ? AND deleted_at IS NULL').get(b.id, String(input.csp_code));
        if (!m) throw new Error('There is no such CSP in this business.');
        target = `${m.full_name}'s own agent`; reach = 1;
      }
      if (!instructions.KINDS.includes(input.kind)) throw new Error('kind must be info, focus or hold.');
      if (input.kind === 'focus' && !String(input.product || '').trim()) throw new Error('Say which product to focus on.');
      if (input.kind === 'hold' && !input.until) throw new Error('Say until which date to hold.');
      const summary = `Tell ${target} (reaches ${reach} CSP${reach === 1 ? '' : 's'}, passed down every agent below it): ${input.kind}${input.product ? ` ${input.product}` : ''}${input.until ? ` until ${input.until}` : ''}: "${clip(text, 300)}"`;
      const id = addProposal({ action: 'give_instruction', args: { business_id: b.id, node_id: input.node_id || null, csp_code: input.csp_code || null, kind: input.kind, text, product: input.product || null, until: input.until || null }, summary });
      return { result: { proposal_id: id, status: 'waiting for the person to approve' }, step: step('proposal', `Asked you to approve telling ${target}`, summary) };
    }
    default: {
      const a = require('./analytics').execute(ctx, name, input, { business: b });
      if (a) return a;
      throw new Error(`Unknown tool ${name}`);
    }
  }
}

module.exports = { defs, has, execute, READ, PROPOSE };
