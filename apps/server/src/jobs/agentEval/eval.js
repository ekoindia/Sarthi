'use strict';

// Agent effectiveness evals, rolled up through the mapping LHO > RBO > Branch > RM > CSP.
//
// For every message that went to a CSP (a nudge handed to the sender, or a Feed-agent message):
//   - it MATURES 7 days after it was sent; only matured messages are judged
//   - it WORKED if the goal it was about went up in those 7 days (a growth record, not just any record: see loadProgress);
//     a message with no goal (a Feed-agent message) is judged on any of the CSP's goals going up
// BASELINE: for the goals that were messaged, the chance of that goal going up in a 7-day window with no
// message about it before it, measured over the 28 days before the maturity cut-off. The agents message goals
// that are behind, so messaged goals are only ever compared with themselves. lift = message rate - baseline rate, in points.
// Counts (not rates) are stored per node, so any parent is the exact sum of its children.

const crypto = require('node:crypto');
const { TEMPLATES } = require('../agentFeed/chat');

const DAY = 86400000;
const WINDOW_DAYS = 7;
const BASELINE_DAYS = 28;
const NO_RM = 'No RM assigned';

const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const dayIndex = (ms) => Math.floor(ms / DAY);

function templateOf(shape) {
  const t = TEMPLATES[shape];
  return t ? t.template : shape || 'Standard message';
}

function loadCsps(db, businessId) {
  return db
    .prepare(
      `SELECT m.id, m.external_ref AS code, m.full_name AS name, COALESCE(NULLIF(trim(m.rm_name), ''), '${NO_RM}') AS rm,
              b.lho, b.rbo, b.branch_code, b.branch_name
         FROM micro_entrepreneur m LEFT JOIN csp_branch b ON b.external_ref = m.external_ref
        WHERE m.business_id = ? AND m.deleted_at IS NULL AND m.status = 'active'`
    )
    .all(businessId);
}

// { sent:[{at, template}], failed:n } per CSP id
function loadMessages(db, businessId, sinceMs) {
  const per = new Map();
  const slot = (id) => { if (!per.has(id)) per.set(id, { sent: [], failed: 0 }); return per.get(id); };
  const nudges = db
    .prepare(
      `SELECT micro_entrepreneur_id AS me, goal_id AS goal, status, export_shape AS shape, COALESCE(sent_at, updated_at) AS at
         FROM nudge WHERE business_id = ? AND COALESCE(sent_at, updated_at) >= ?`
    )
    .all(businessId, sinceMs);
  for (const n of nudges) {
    if (n.status === 'included_in_export' || n.status === 'sent') slot(n.me).sent.push({ at: n.at, goal: n.goal, template: templateOf(n.shape) });
    else if (String(n.status).includes('fail')) slot(n.me).failed += 1;
  }
  const feeds = db
    .prepare(
      `SELECT t.micro_entrepreneur_id AS me, t.handed_off_at AS at FROM agent_feed_target t JOIN agent_feed f ON f.id = t.feed_id
        WHERE f.business_id = ? AND t.status = 'handed_off' AND t.handed_off_at >= ?`
    )
    .all(businessId, sinceMs);
  for (const f of feeds) slot(f.me).sent.push({ at: f.at, goal: null, template: TEMPLATES.feed.template });
  return per;
}

// "Progress" = the CSP's numbers actually went up. The daily data sync writes a running-total (absolute)
// record for every goal every day, so merely having a record means nothing (97% of days have one). An absolute
// record counts only when its total is higher than the same goal's previous record; a delta counts when positive.
function loadProgress(db, businessId, sinceMs) {
  const per = new Map();
  const rows = db
    .prepare(
      `SELECT me, goal, at FROM (
         SELECT pe.micro_entrepreneur_id AS me, pe.goal_id AS goal, pe.recorded_at AS at, pe.value AS value, pe.value_kind AS kind,
                LAG(pe.value) OVER (PARTITION BY pe.goal_id ORDER BY pe.occurred_on, pe.recorded_at) AS prev
           FROM progress_event pe
          WHERE pe.business_id = ? AND pe.superseded_at IS NULL AND pe.deleted_at IS NULL AND pe.recorded_at >= ?
       ) WHERE at >= ? AND ((kind = 'delta' AND value > 0) OR (kind = 'absolute' AND prev IS NOT NULL AND value > prev))
       ORDER BY at`
    )
    .all(businessId, sinceMs - 3 * DAY, sinceMs);
  for (const r of rows) {
    if (!per.has(r.me)) per.set(r.me, new Map());
    const goals = per.get(r.me);
    if (!goals.has(r.goal)) goals.set(r.goal, []);
    goals.get(r.goal).push(r.at);
  }
  return per;
}

function loadGoals(db, businessId) {
  const per = new Map();
  for (const g of db.prepare("SELECT id, micro_entrepreneur_id AS me FROM goal WHERE business_id = ? AND status = 'active' AND deleted_at IS NULL").all(businessId)) {
    if (!per.has(g.me)) per.set(g.me, new Set());
    per.get(g.me).add(g.id);
  }
  return per;
}

const hasIn = (sortedAts, from, to) => (sortedAts || []).some((t) => t > from && t <= to);

// Per-CSP counts: messages judged, and baseline windows. `progress` is Map(goalId -> growth times).
function judgeCsp(msgs, progress, goalIds, nowMs) {
  const win = WINDOW_DAYS * DAY;
  const matureBefore = nowMs - win;
  const prog = progress || new Map();
  const grew = (goal, from, to) => (goal ? hasIn(prog.get(goal), from, to) : [...prog.values()].some((ats) => hasIn(ats, from, to)));
  const sent = msgs ? msgs.sent : [];
  const out = { sent: sent.length, failed: msgs ? msgs.failed : 0, matured: 0, acted: 0, base_windows: 0, base_acted: 0, byTemplate: new Map() };
  for (const m of sent) {
    const t = out.byTemplate.get(m.template) || { sent: 0, matured: 0, acted: 0 };
    t.sent += 1;
    if (m.at <= matureBefore) {
      out.matured += 1;
      t.matured += 1;
      if (grew(m.goal, m.at, m.at + win)) { out.acted += 1; t.acted += 1; }
    }
    out.byTemplate.set(m.template, t);
  }
  // baseline: for each of the CSP's goals and each day in the 28 days up to the maturity cut-off, a window
  // counts when no message about that goal (or no goal at all) was sent in the 7 days before it
  // Only goals that were actually messaged: the agents message the goals that are behind, so comparing them with
  // goals that grow by themselves (login days, transactions) would be unfair. A CSP with only goal-less (Feed)
  // messages is compared on all of its goals.
  const messaged = new Set(sent.map((m) => m.goal).filter(Boolean));
  const goals = messaged.size ? messaged : new Set([...(goalIds || []), ...prog.keys()]);
  const lastDay = dayIndex(matureBefore);
  for (const g of goals) {
    for (let d = lastDay - BASELINE_DAYS + 1; d <= lastDay; d += 1) {
      const start = d * DAY;
      if (sent.some((m) => (m.goal === g || !m.goal) && m.at >= start - win && m.at < start)) continue;
      out.base_windows += 1;
      if (grew(g, start, start + win)) out.base_acted += 1;
    }
  }
  return out;
}

const add = (a, b) => { for (const k of ['sent', 'failed', 'matured', 'acted', 'base_windows', 'base_acted']) a[k] += b[k]; };
const blank = () => ({ csps: 0, sent: 0, failed: 0, matured: 0, acted: 0, base_windows: 0, base_acted: 0 });

function computeEval(db, { businessId, nowMs = Date.now() }) {
  const csps = loadCsps(db, businessId);
  const since = nowMs - (WINDOW_DAYS + BASELINE_DAYS + 2) * DAY;
  const msgs = loadMessages(db, businessId, since);
  const progress = loadProgress(db, businessId, since);
  const goals = loadGoals(db, businessId);
  const nodes = new Map();
  const versions = new Map();
  const node = (level, key, name, parent) => {
    const id = `${level}\u0000${key}`;
    if (!nodes.has(id)) nodes.set(id, { level, node_key: key, node_name: name, parent_key: parent, ...blank() });
    return nodes.get(id);
  };
  let messageCount = 0;
  for (const c of csps) {
    const j = judgeCsp(msgs.get(c.id), progress.get(c.id), goals.get(c.id), nowMs);
    messageCount += j.sent;
    const lho = c.lho || 'unmapped';
    const rbo = c.rbo || 'unverified';
    const branch = c.branch_code ? String(c.branch_code) : 'unmapped';
    const chain = [
      node('business', 'all', 'All CSPs', null),
      node('lho', lho, c.lho || 'LHO not mapped', 'all'),
      node('rbo', `${lho}|${rbo}`, c.rbo || 'RBO not verified', lho),
      node('branch', `${lho}|${rbo}|${branch}`, c.branch_name || 'Branch not mapped', `${lho}|${rbo}`),
      node('rm', c.rm, c.rm, 'all'),
      node('csp', c.code, c.name, `${lho}|${rbo}|${branch}`),
    ];
    for (const n of chain) { n.csps += 1; add(n, j); }
    for (const [tpl, t] of j.byTemplate) {
      const v = versions.get(tpl) || { template: tpl, sent: 0, failed: 0, matured: 0, acted: 0 };
      v.sent += t.sent; v.matured += t.matured; v.acted += t.acted;
      versions.set(tpl, v);
    }
  }
  return { nodes: [...nodes.values()], versions: [...versions.values()], csps: csps.length, messages: messageCount };
}

function runAgentEval(db, { businessId, trigger = 'scheduled', nowMs = Date.now() }) {
  const id = crypto.randomUUID();
  const asOf = isoDay(nowMs);
  db.prepare("INSERT INTO agent_eval_run (id, business_id, as_of, trigger, status, started_at) VALUES (?, ?, ?, ?, 'running', ?)").run(id, businessId, asOf, trigger, nowMs);
  try {
    const r = computeEval(db, { businessId, nowMs });
    db.exec('BEGIN');
    try {
      db.prepare('DELETE FROM agent_eval_node WHERE business_id = ? AND as_of = ?').run(businessId, asOf);
      db.prepare('DELETE FROM agent_eval_version WHERE business_id = ? AND as_of = ?').run(businessId, asOf);
      const ins = db.prepare('INSERT INTO agent_eval_node (business_id, as_of, level, node_key, node_name, parent_key, csps, sent, failed, matured, acted, base_windows, base_acted) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
      for (const n of r.nodes) ins.run(businessId, asOf, n.level, n.node_key, n.node_name, n.parent_key, n.csps, n.sent, n.failed, n.matured, n.acted, n.base_windows, n.base_acted);
      const insV = db.prepare('INSERT INTO agent_eval_version (business_id, as_of, template, sent, failed, matured, acted) VALUES (?, ?, ?, ?, ?, ?, ?)');
      for (const v of r.versions) insV.run(businessId, asOf, v.template, v.sent, v.failed, v.matured, v.acted);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
    const done = Date.now();
    db.prepare("UPDATE agent_eval_run SET status = 'completed', finished_at = ?, duration_ms = ?, csps = ?, messages = ? WHERE id = ?").run(done, done - nowMs, r.csps, r.messages, id);
    return { run_id: id, status: 'completed', as_of: asOf, csps: r.csps, messages: r.messages, nodes: r.nodes.length };
  } catch (err) {
    db.prepare("UPDATE agent_eval_run SET status = 'failed', finished_at = ?, error = ? WHERE id = ?").run(Date.now(), String(err.message || err), id);
    return { run_id: id, status: 'failed', error: String(err.message || err) };
  }
}

// ---- reading -----------------------------------------------------------------------------------

const pct = (n, d) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);
function shape(n) {
  const rate = pct(n.acted, n.matured);
  const base = pct(n.base_acted, n.base_windows);
  return {
    level: n.level, key: n.node_key, name: n.node_name, parent: n.parent_key, csps: n.csps,
    sent: n.sent, failed: n.failed, matured: n.matured, acted: n.acted,
    acted_rate: rate, baseline_rate: base, lift: rate !== null && base !== null ? Math.round((rate - base) * 10) / 10 : null,
  };
}

function latestAsOf(db, businessId) {
  const r = db.prepare('SELECT MAX(as_of) AS d FROM agent_eval_node WHERE business_id = ?').get(businessId);
  return r && r.d;
}

// Which agent sends each message version.
const AGENT_OF = {
  'SARA weekly focus digest': 'SARA · scheme digest',
  tara_target_gap_v1: 'Nudge Sender · target gap',
  tara_commission_v1: 'Eric · rural commission',
  'E.Y.E.S inactivity message': 'E.Y.E.S · inactivity check-in',
  tara_slab_push_v1: 'Nudge Sender · slab push',
  tara_feed_v1: 'Feed agent',
};
const agentOf = (template) => AGENT_OF[template] || 'Nudge Sender · standard message';

// The nodes of one level, newest snapshot. `parent` = the children of one node in the tree; `rm` = the CSPs of one RM.
function overview(db, { businessId, level = 'lho', parent = null, rm = null }) {
  const asOf = latestAsOf(db, businessId);
  if (!asOf) return { as_of: null, nodes: [], business: null, versions: [], runs: runs(db, businessId), last_run: lastRun(db, businessId) };
  let rows;
  if (rm !== null && level === 'csp') {
    rows = db
      .prepare(
        `SELECT n.* FROM agent_eval_node n JOIN micro_entrepreneur m ON m.external_ref = n.node_key AND m.business_id = n.business_id
          WHERE n.business_id = ? AND n.as_of = ? AND n.level = 'csp' AND trim(m.rm_name) = ? ORDER BY n.sent DESC`
      )
      .all(businessId, asOf, rm);
  } else {
    rows = db
      .prepare(`SELECT * FROM agent_eval_node WHERE business_id = ? AND as_of = ? AND level = ? ${parent === null ? '' : 'AND parent_key = ?'} ORDER BY csps DESC, sent DESC`)
      .all(...[businessId, asOf, level].concat(parent === null ? [] : [parent]));
  }
  const business = db.prepare("SELECT * FROM agent_eval_node WHERE business_id = ? AND as_of = ? AND level = 'business'").get(businessId, asOf);
  const versions = db.prepare('SELECT * FROM agent_eval_version WHERE business_id = ? AND as_of = ? ORDER BY sent DESC').all(businessId, asOf)
    .map((v) => ({ ...v, agent: agentOf(v.template), acted_rate: pct(v.acted, v.matured) }));
  return { as_of: asOf, nodes: rows.map(shape), business: business ? shape(business) : null, versions, runs: runs(db, businessId), last_run: lastRun(db, businessId) };
}

// One node: its latest numbers and its history (the trend).
function nodeDetail(db, { businessId, level, key }) {
  const rows = db.prepare('SELECT * FROM agent_eval_node WHERE business_id = ? AND level = ? AND node_key = ? ORDER BY as_of DESC LIMIT 30').all(businessId, level, key);
  if (!rows.length) return null;
  return { ...shape(rows[0]), as_of: rows[0].as_of, history: rows.map((r) => ({ as_of: r.as_of, ...shape(r) })).reverse() };
}

function lastRun(db, businessId) {
  return db.prepare('SELECT id, as_of, trigger, status, started_at, finished_at, duration_ms, csps, messages, error FROM agent_eval_run WHERE business_id = ? ORDER BY started_at DESC LIMIT 1').get(businessId) || null;
}

// ---- one CSP, agent by agent ---------------------------------------------------------------------
// Each agent is judged on ITS OWN work, with the same 7-day rule and a baseline for the goals it touched:
//   product agent (planner:<product>)  the messages about that product's goal, judged on that goal going up
//   CSP Focus Agent (focus)            its picks, judged on the picked goal going up
//   Nudge Sender (sender)              every message sent to the CSP
//   Insights Agent (insights)          its applied runs, judged on any of the CSP's goals going up
function eventOutcomes(sent, prog, nowMs) {
  const win = WINDOW_DAYS * DAY;
  const grew = (goal, from, to) => (goal ? hasIn(prog.get(goal), from, to) : [...prog.values()].some((ats) => hasIn(ats, from, to)));
  return sent
    .map((m) => ({ at: m.at, label: m.label || null, goal: m.goal || null, status: m.at > nowMs - win ? 'pending' : grew(m.goal, m.at, m.at + win) ? 'worked' : 'no' }))
    .sort((a, b) => b.at - a.at);
}

function agentEffectForCsp(db, { businessId, meId, nowMs = Date.now() }) {
  const me = db.prepare('SELECT id FROM micro_entrepreneur WHERE id = ? AND business_id = ? AND deleted_at IS NULL').get(meId, businessId);
  if (!me) return null;
  const since = nowMs - (WINDOW_DAYS + BASELINE_DAYS + 2) * DAY;
  const msgs = loadMessages(db, businessId, since).get(meId) || { sent: [], failed: 0 };
  const progress = loadProgressFor(db, businessId, meId, since);
  const goals = db
    .prepare("SELECT g.id, pa.external_ref AS ref, pa.name FROM goal g JOIN product_activity pa ON pa.id = g.product_activity_id WHERE g.micro_entrepreneur_id = ? AND g.status = 'active' AND g.deleted_at IS NULL")
    .all(meId);
  const goalIds = goals.map((g) => g.id);
  const nameOf = new Map(goals.map((g) => [g.id, g.name]));
  const picks = db
    .prepare('SELECT focus_goal_id AS goal, created_at AS at FROM csp_focus_plan WHERE micro_entrepreneur_id = ? AND focus_goal_id IS NOT NULL AND created_at >= ?')
    .all(meId, since)
    .map((r) => ({ at: r.at, goal: r.goal, label: nameOf.get(r.goal) || null }));
  const insights = db
    .prepare("SELECT created_at AS at FROM agent_insight_run WHERE micro_entrepreneur_id = ? AND status = 'applied' AND created_at >= ?")
    .all(meId, since)
    .map((r) => ({ at: r.at, goal: null, label: 'insight applied' }));

  const judge = (sent, failed, what) => {
    const j = judgeCsp({ sent, failed }, progress, goalIds, nowMs);
    const rate = pct(j.acted, j.matured);
    const base = pct(j.base_acted, j.base_windows);
    return {
      what,
      sent: j.sent, failed: j.failed, matured: j.matured, acted: j.acted, acted_rate: rate, baseline_rate: base,
      lift: rate !== null && base !== null ? Math.round((rate - base) * 10) / 10 : null,
      events: eventOutcomes(sent, progress, nowMs).slice(0, 12),
    };
  };
  const agents = {};
  for (const g of goals) {
    agents[`planner:${g.ref}`] = judge(msgs.sent.filter((m) => m.goal === g.id).map((m) => ({ ...m, label: m.template })), 0, `Looks at the messages about ${g.name}: did the ${g.name} number go up within a week of each one?`);
  }
  agents.focus = judge(picks, 0, 'Looks at the products it chose to push: did that number go up within a week of each choice?');
  agents.sender = judge(msgs.sent.map((m) => ({ ...m, label: m.template })), msgs.failed, 'Looks at every message sent to this CSP: did the number it was about go up within a week?');
  agents.insights = judge(insights, 0, 'Looks at each time it gave advice: did any of this CSP numbers go up within a week?');
  return { agents };
}

// one CSP's growth times per goal (same rule as loadProgress)
function loadProgressFor(db, businessId, meId, sinceMs) {
  const per = new Map();
  const rows = db
    .prepare(
      `SELECT goal, at FROM (
         SELECT pe.goal_id AS goal, pe.recorded_at AS at, pe.value AS value, pe.value_kind AS kind,
                LAG(pe.value) OVER (PARTITION BY pe.goal_id ORDER BY pe.occurred_on, pe.recorded_at) AS prev
           FROM progress_event pe
          WHERE pe.business_id = ? AND pe.micro_entrepreneur_id = ? AND pe.superseded_at IS NULL AND pe.deleted_at IS NULL AND pe.recorded_at >= ?
       ) WHERE at >= ? AND ((kind = 'delta' AND value > 0) OR (kind = 'absolute' AND prev IS NOT NULL AND value > prev))
       ORDER BY at`
    )
    .all(businessId, meId, sinceMs - 3 * DAY, sinceMs);
  for (const r of rows) {
    if (!per.has(r.goal)) per.set(r.goal, []);
    per.get(r.goal).push(r.at);
  }
  return per;
}

function runs(db, businessId, limit = 10) {
  return db.prepare('SELECT id, as_of, trigger, status, started_at, finished_at, duration_ms, csps, messages, error FROM agent_eval_run WHERE business_id = ? ORDER BY started_at DESC LIMIT ?').all(businessId, limit);
}

module.exports = { agentEffectForCsp, runAgentEval, computeEval, overview, nodeDetail, judgeCsp, WINDOW_DAYS, BASELINE_DAYS };
