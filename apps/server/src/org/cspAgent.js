'use strict';

// What one CSP's own agent is doing, in one place: the plan it made, why, what went out under which logic, what the RM and DC were told,
// and everything it knows (the agents above it, information fed to it, the sheet, growth). Read-only: it only gathers what is already
// written by the agents that run on their own every day.

const { agentsAbove } = require('../sourceSync/orgMap');
const { traceFeed } = require('./feedHops');
const { activeFor, chainFor, heldReason } = require('./instructions');
const { listFor: productAgents } = require('./productAgents');

// the logic behind an automatic message, from what was written when it was made
const LOGIC_OF_SHAPE = { sara_digest: 'sara', eyes_inactive: 'eyes', commission: 'eric', feed: 'feed' };
const LOGIC_WORDS = { sara: 'SARA', eyes: 'E.Y.E.S', eric: 'Eric', feed: 'Fed message', planner: 'Product reminder' };
const logicOf = (n) => n.logic || LOGIC_OF_SHAPE[n.export_shape] || 'planner';

const REASON_WORDS = { slab_unlock: 'it is the product that unlocks the next DFS slab', furthest_behind: 'it is the product furthest behind its target' };
const json = (s, fallback = null) => { try { return s ? JSON.parse(s) : fallback; } catch { return fallback; } };

// E.Y.E.S, Eric and SARA are not part of the chain of agents. Each one runs on its own rule and acts on the CSP directly; nothing comes
// down to it from the agents above. What it did to this CSP is recorded one message at a time. A hold given by the operator stops
// E.Y.E.S and SARA, but never Eric: his month-window reminder is not held.
const LOGIC_AGENTS = [
  { logic: 'eyes', name: 'E.Y.E.S', does: 'Notices a CSP who has stopped transacting and reaches out at set steps.', held: true },
  { logic: 'eric', name: 'Eric', does: 'Watches the rural commission window (login days and transactions) at month start and end.', held: false },
  { logic: 'sara', name: 'SARA', does: 'Sends the weekly digest on the focus product and its scheme status.', held: true },
];

function logicAgents(db, businessId, cspCode, nowMs) {
  const rows = db.prepare(`SELECT logic, status, channel, because, created_at FROM csp_focus_output
                            WHERE business_id = ? AND csp_code = ? AND logic IN ('eyes', 'eric', 'sara') ORDER BY created_at DESC`).all(businessId, cspCode);
  const held = heldReason(db, businessId, cspCode, nowMs);
  return LOGIC_AGENTS.map((a) => {
    const mine = rows.filter((r) => r.logic === a.logic);
    const last = mine[0] || null;
    return {
      logic: a.logic, name: a.name, does: a.does, route: 'Straight to the CSP. Not told by the agents above.', never_held: !a.held,
      messages: mine.length, sent: mine.filter((r) => r.status === 'sent').length, not_sent: mine.filter((r) => ['blocked', 'failed', 'dropped'].includes(r.status)).length,
      last: last ? { at: last.created_at, status: last.status, channel: last.channel, because: last.because } : null,
      held_now: a.held ? held : null,
    };
  });
}

function cspAgentView(db, { businessId, cspCode, nowMs = Date.now() }) {
  const me = db.prepare('SELECT id, external_ref, full_name, phone_e164, status, rm_name FROM micro_entrepreneur WHERE business_id = ? AND external_ref = ? AND deleted_at IS NULL').get(businessId, cspCode);
  if (!me) return null;

  const goals = db.prepare(`SELECT id, title, target_value, progress_value, progress_pct, pace_status, unit, period FROM goal
                             WHERE business_id = ? AND micro_entrepreneur_id = ? AND status = 'active' AND deleted_at IS NULL ORDER BY priority DESC, title`).all(businessId, me.id);
  const goalName = new Map(goals.map((g) => [g.id, g.title]));

  const fp = db.prepare(`SELECT id, version, status, planned_for, focus_goal_id, focus_reason, rationale, considered, last_planned_at FROM csp_focus_plan
                          WHERE business_id = ? AND micro_entrepreneur_id = ? AND superseded_by IS NULL ORDER BY version DESC LIMIT 1`).get(businessId, me.id);
  const focus = fp ? {
    status: fp.status, version: fp.version, planned_for: fp.planned_for, last_planned_at: fp.last_planned_at,
    product: fp.focus_goal_id ? (goalName.get(fp.focus_goal_id) || fp.focus_goal_id) : null,
    why: REASON_WORDS[fp.focus_reason] || fp.focus_reason || null, reason_code: fp.focus_reason || null, rationale: fp.rationale || null, considered: json(fp.considered, []),
  } : null;

  const messages = db.prepare(`SELECT n.id, n.channel, n.what, n.why, n.cta, n.status, n.priority, n.scheduled_for, n.send_window, n.sent_at, n.withheld_reason, n.export_shape, n.export_meta,
                                      n.cited_signal, n.logic, n.because, n.created_at, n.created_by, p.rationale, p.recommended_channel, p.grounded_in, p.is_generic_fallback, p.acknowledged_by
                                 FROM nudge n LEFT JOIN agent_plan p ON p.id = n.agent_plan_id
                                WHERE n.business_id = ? AND n.micro_entrepreneur_id = ? ORDER BY n.created_at DESC LIMIT 12`).all(businessId, me.id)
    .map((n) => {
      const meta = json(n.export_meta, {}) || {};
      const window = json(n.send_window, null);
      const signals = (json(n.grounded_in, []) || []).map((g) => g && g.label).filter(Boolean);
      return {
        id: n.id, at: n.created_at, channel: n.channel, text: n.what, status: n.status, logic: logicOf(n), logic_words: LOGIC_WORDS[logicOf(n)],
        because: n.because || n.why || null, held: n.withheld_reason === 'operator_suppressed' && n.because ? n.because : (n.withheld_reason || null), sent_at: n.sent_at,
        // on what basis it was made and sent: the plan behind it, the facts it was grounded in, the numbers, who approved it and when it may go
        basis: {
          plan: n.rationale || null,
          signals,
          ask: n.cta || null,
          numbers: meta.progressValue !== undefined ? { progress: meta.progressValue, target: meta.targetValue, product: meta.productName || null, days_left: meta.daysLeft ?? null, deadline: meta.deadline || null } : null,
          priority: n.priority || null,
          channel_chosen: n.recommended_channel || n.channel,
          send_between: window ? `${window.earliest} to ${window.latest}` : null,
          scheduled_for: n.scheduled_for || null,
          approved_by: n.acknowledged_by || null,
          generic_fallback: Boolean(n.is_generic_fallback),
          made_by: n.created_by || null,
        },
      };
    });

  // what the logic blocks wrote for this CSP's agent (E.Y.E.S, Eric, SARA): what each one did, to whom, and the facts it used
  const outputs = db.prepare(`SELECT o.id, o.audience, o.channel, o.recipient, o.status, o.logic, o.because, o.created_at, c.payload
                                FROM csp_focus_output o LEFT JOIN context_item c ON c.id = json_extract(o.context_item_ids, '$[0]')
                               WHERE o.business_id = ? AND o.csp_code = ? ORDER BY o.created_at DESC LIMIT 12`).all(businessId, cspCode)
    .map((o) => ({ id: o.id, at: o.created_at, logic: o.logic, logic_words: LOGIC_WORDS[o.logic] || o.logic, audience: o.audience, channel: o.channel, recipient: o.recipient, status: o.status, because: o.because, facts: json(o.payload, {}) }));

  const rm = db.prepare(`SELECT plan_date, rm_name, priority, reasons, talk_points, status, note, rank FROM rm_daily_plan
                          WHERE business_id = ? AND external_ref = ? ORDER BY plan_date DESC LIMIT 5`).all(businessId, cspCode)
    .map((r) => ({ date: r.plan_date, rm: r.rm_name, priority: r.priority, rank: r.rank, why: json(r.reasons, []), what_to_say: json(r.talk_points, []), outcome: r.status, note: r.note }));

  const logicRecords = [
    ...db.prepare('SELECT created_at AS at, checkpoint_days, days_inactive, action, detail, escalated FROM csp_inactivity_action WHERE business_id = ? AND micro_entrepreneur_id = ? ORDER BY created_at DESC LIMIT 3').all(businessId, me.id)
      .map((r) => ({ logic: 'eyes', at: r.at, what: `${r.days_inactive} days with no transaction (step ${r.checkpoint_days}): ${r.action}`, detail: r.detail })),
    ...db.prepare('SELECT created_at AS at, phase, login_days, login_target, txn_count, txn_target, action, detail FROM csp_rural_commission_action WHERE business_id = ? AND micro_entrepreneur_id = ? ORDER BY created_at DESC LIMIT 2').all(businessId, me.id)
      .map((r) => ({ logic: 'eric', at: r.at, what: `${r.phase === 'month_start' ? 'Month start' : 'Month end'}: ${r.login_days}/${r.login_target} login days, ${r.txn_count}/${r.txn_target} transactions: ${r.action}`, detail: r.detail })),
    ...db.prepare('SELECT created_at AS at, focus_product, action, detail FROM csp_focus_digest_action WHERE business_id = ? AND micro_entrepreneur_id = ? ORDER BY created_at DESC LIMIT 3').all(businessId, me.id)
      .map((r) => ({ logic: 'sara', at: r.at, what: `Scheme status for ${r.focus_product}: ${r.action}`, detail: r.detail })),
  ].sort((a, b) => b.at - a.at).map((r) => ({ ...r, logic_words: LOGIC_WORDS[r.logic] }));

  const above = agentsAbove(db, businessId, cspCode);
  const ids = above.map((a) => a.id);
  const context = db.prepare(`SELECT c.id, c.source_agent, c.kind, c.payload, c.priority, c.created_at, n.name AS from_part, n.level AS from_level
                                FROM context_item c LEFT JOIN org_node n ON n.id = c.scope_node_id
                               WHERE c.business_id = ? AND (c.csp_code = ? ${ids.length ? `OR c.scope_node_id IN (${ids.map(() => '?').join(',')})` : ''})
                                 AND (c.valid_until IS NULL OR c.valid_until >= ?) ORDER BY (c.priority = 'operator_verbatim') DESC, c.created_at DESC LIMIT 60`).all(businessId, cspCode, ...ids, nowMs)
    .map((c) => ({ id: c.id, source: c.source_agent, kind: c.kind, priority: c.priority, at: c.created_at, from: c.from_part ? `${c.from_part} (${c.from_level})` : 'this CSP', payload: json(c.payload, {}) }));

  const sheetCalls = db.prepare('SELECT call_date, status, call_type, owner, remarks FROM sheet_call_log WHERE business_id = ? AND code = ? ORDER BY call_date DESC LIMIT 3').all(businessId, cspCode);
  const growth = db.prepare(`SELECT metric, month, status, growth_pct, revenue, comparator FROM growth_score WHERE business_id = ? AND level = 'csp' AND node_key = ? ORDER BY month DESC, computed_at DESC LIMIT 2`).all(businessId, cspCode);
  const opp = db.prepare('SELECT lever_key, monthly_inr FROM opportunity_csp WHERE business_id = ? AND external_ref = ? AND as_of = (SELECT MAX(as_of) FROM opportunity_csp WHERE business_id = ?) ORDER BY monthly_inr DESC LIMIT 4').all(businessId, cspCode, businessId);
  const instructions = activeFor(db, businessId, cspCode, nowMs);
  const fed = traceFeed(db, { businessId, cspCode, limit: 5 }).journeys;

  // the plan in one plain sentence
  const bits = [];
  if (focus && focus.product) bits.push(`Focus on ${focus.product}${focus.why ? ` because ${focus.why}` : ''}.`);
  else bits.push('No single focus product chosen yet.');
  const told = instructions.filter((i) => i.kind !== 'info');
  if (told.length) bits.push(`Following your instruction: ${told[0].text}`);
  const next = messages.find((m) => ['planned', 'included_in_export', 'scheduled'].includes(m.status));
  if (next) bits.push(`Next message: by ${next.channel} (${next.logic_words}${next.because ? `: ${next.because}` : ''}).`);
  const rmToday = rm.find((r) => r.outcome === 'open');
  if (rmToday) bits.push(`${rmToday.rm} is to call (${rmToday.priority}${rmToday.why[0] ? `: ${rmToday.why[0]}` : ''}).`);

  // every plan made for this CSP: one per product (the current version, with why), and the messages those plans have lined up
  const today = new Date(nowMs + 5.5 * 3600e3).toISOString().slice(0, 10);
  const plans = db.prepare(`SELECT p.id, p.goal_id, p.version, p.status, p.planned_for, p.rationale, p.recommended_channel, p.nudge_count_in_window, p.withheld_reason, p.last_planned_at, p.grounded_in, p.is_generic_fallback, p.acknowledged_at
                              FROM agent_plan p WHERE p.business_id = ? AND p.micro_entrepreneur_id = ? AND p.superseded_by IS NULL ORDER BY p.last_planned_at DESC`).all(businessId, me.id)
    .map((p) => ({
      product: goalName.get(p.goal_id) || null, version: p.version, status: p.status, planned_for: p.planned_for, made_at: p.last_planned_at,
      why: p.rationale || null, channel: p.recommended_channel || null, messages_in_window: p.nudge_count_in_window, withheld: p.withheld_reason || null,
      facts: (json(p.grounded_in, []) || []).map((g) => g && g.label).filter(Boolean).slice(0, 5), generic: Boolean(p.is_generic_fallback), approved: Boolean(p.acknowledged_at),
      is_focus: Boolean(fp && fp.focus_goal_id === p.goal_id),
    })).filter((p) => p.product);
  const lined_up = db.prepare(`SELECT n.channel, n.status, n.scheduled_for, n.send_window, substr(n.what, 1, 240) AS text, n.logic, n.because, n.withheld_reason
                                 FROM nudge n WHERE n.business_id = ? AND n.micro_entrepreneur_id = ? AND n.scheduled_for >= ? ORDER BY n.scheduled_for, n.channel LIMIT 12`).all(businessId, me.id, today)
    .map((n) => { const w = json(n.send_window, null); return { channel: n.channel, status: n.status, day: n.scheduled_for, between: w ? `${w.earliest} to ${w.latest}` : null, text: n.text, logic: LOGIC_WORDS[logicOf(n)] || n.logic, because: n.because || null, held: n.withheld_reason || null }; });
  const calls = db.prepare(`SELECT plan_date, rm_name, priority, reasons, talk_points, status FROM rm_daily_plan WHERE business_id = ? AND external_ref = ? AND plan_date >= ? ORDER BY plan_date LIMIT 3`).all(businessId, cspCode, today)
    .map((r) => ({ day: r.plan_date, rm: r.rm_name, priority: r.priority, why: json(r.reasons, []), say: json(r.talk_points, []), status: r.status }));

  return {
    csp: { code: me.external_ref, name: me.full_name, status: me.status, rm: me.rm_name },
    plans_made: { today, plans, lined_up, rm_calls: calls },
    summary: bits.join(' '),
    focus, goals, messages, outputs, rm, logic_records: logicRecords,
    agents_above: above.map((a) => ({ level: a.level, name: a.name, agent: a.agent })),
    context, sheet_calls: sheetCalls, growth, opportunities: opp, fed, instructions, chain: chainFor(db, businessId, cspCode, nowMs), month_plan: require('./monthPlan').forCsp(db, businessId, cspCode), insights: (() => { try { return require('./insightsView').forCsp(db, businessId, cspCode); } catch { return []; } })(), campaign: (() => { try { return require('./campaign').forCsp(db, businessId, cspCode, { nowMs }); } catch { return []; } })(), product_agents: productAgents(db, businessId, cspCode, nowMs), logic_agents: logicAgents(db, businessId, cspCode, nowMs),
  };
}

module.exports = { cspAgentView, logicOf, LOGIC_WORDS };
