'use strict';

// How a fed message travels down the hierarchy, step by step, for every single CSP.
//
//   operator fed it  ->  the agent of the part it was fed to received it  ->  each agent below passes it down  ->  the CSP's focus agent
//   gets it  ->  it is sent (or blocked, with the reason)  ->  the CSP replies
//
// Each step is one row in feed_hop. Nothing here changes what is sent; it only writes down what happened so the operator can see it.

const CHAINS = [
  ['co', 'circle_id', 'rbo_id', 'branch_id'],   // bank chain
  ['circle_id', 'ao_id'],                       // admin-office chain
  ['rm_id', 'dc_id'],                           // Eko field chain
];
const COLUMN_OF_LEVEL = { circle: 'circle_id', rbo: 'rbo_id', branch: 'branch_id', ao: 'ao_id', rm: 'rm_id', dc: 'dc_id' };

function agentOf(db, nodeId) {
  return db.prepare('SELECT n.id, n.level, n.name, a.name AS agent FROM org_node n LEFT JOIN node_agent a ON a.node_id = n.id WHERE n.id = ?').get(nodeId) || null;
}

/** The parts between the part the message was fed to and the CSP, in order (the fed-to part first). */
function pathDown(db, businessId, scopeNodeId, cspCode) {
  const row = db.prepare('SELECT * FROM csp_org WHERE business_id = ? AND csp_code = ?').get(businessId, cspCode);
  if (!row) return [];
  const scope = db.prepare('SELECT id, level FROM org_node WHERE id = ? AND business_id = ?').get(scopeNodeId, businessId);
  if (!scope) return [];
  if (scope.level === 'co') return [scope.id, ...['circle_id', 'rbo_id', 'branch_id'].map((c) => row[c]).filter(Boolean)];
  const col = COLUMN_OF_LEVEL[scope.level];
  if (!col || row[col] !== scope.id) return []; // the CSP must really sit under this part
  for (const chain of CHAINS) {
    const i = chain.indexOf(col);
    if (i === -1) continue;
    return [scope.id, ...chain.slice(i + 1).map((c) => row[c]).filter(Boolean)];
  }
  return [scope.id];
}

function hop(db, h) {
  db.prepare('INSERT INTO feed_hop (business_id, feed_id, csp_code, step, event, level, node_id, agent_name, detail, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(h.businessId, h.feedId, h.cspCode, h.step, h.event, h.level, h.nodeId || null, h.agentName || null, h.detail || null, h.at);
}

/**
 * Writes the journey of a new feed for every CSP it reaches.
 *   targets: [{ code, name }]   scopeNodeIds: parts of the hierarchy it was fed to   rms: RM names it was fed to (the field chain)
 * A CSP picked directly (no part of the hierarchy) goes operator -> its own focus agent.
 */
function recordFeedHops(db, { businessId, feedId, targets, scopeNodeIds = [], rms = [], operator = null, nowMs = Date.now() }) {
  const rmNodes = new Map(db.prepare("SELECT key, id FROM org_node WHERE business_id = ? AND level = 'rm' AND status <> 'retired'").all(businessId).map((r) => [r.key, r.id]));
  const scopes = [...scopeNodeIds, ...rms.map((r) => rmNodes.get(r)).filter(Boolean)];
  let written = 0;
  for (const t of targets) {
    let step = 0;
    const base = { businessId, feedId, cspCode: t.code, at: nowMs };
    hop(db, { ...base, step, event: 'fed', level: 'operator', detail: operator ? `Fed by ${operator}` : 'Fed by the operator' }); step += 1;
    // the first scope that covers this CSP
    let chain = [];
    for (const s of scopes) { chain = pathDown(db, businessId, s, t.code); if (chain.length) break; }
    chain.forEach((nodeId, i) => {
      const n = agentOf(db, nodeId);
      if (!n) return;
      hop(db, { ...base, step, event: i === 0 ? 'received' : 'passed_down', level: n.level, nodeId, agentName: n.agent || n.name, detail: i === 0 ? `Received by the ${n.agent || n.name}` : `Passed down to the ${n.agent || n.name}` });
      step += 1; written += 1;
    });
    hop(db, { ...base, step, event: 'reached_focus_agent', level: 'csp', agentName: `Focus agent of ${t.name || t.code}`, detail: 'Reached the CSP\'s own focus agent' });
    written += 1;
  }
  return written;
}

/** One later step for one CSP (sent / blocked / replied), numbered after the steps already there. */
function recordHop(db, { businessId, feedId, cspCode, event, detail, nowMs = Date.now() }) {
  const last = db.prepare('SELECT MAX(step) AS s FROM feed_hop WHERE feed_id = ? AND csp_code = ?').get(feedId, cspCode).s;
  if (last === null || last === undefined) return false;   // this CSP never had a journey for this feed
  hop(db, { businessId, feedId, cspCode, step: last + 1, event, level: 'csp', agentName: null, detail, at: nowMs });
  return true;
}

/** The journey, for one feed (every CSP it reached) or for one CSP (every feed that reached it). */
function traceFeed(db, { businessId, feedId = null, cspCode = null, limit = 500 }) {
  const rows = db.prepare(`SELECT h.feed_id, h.csp_code, h.step, h.event, h.level, h.node_id, h.agent_name, h.detail, h.at, f.message, f.created_by
                             FROM feed_hop h JOIN agent_feed f ON f.id = h.feed_id
                            WHERE h.business_id = ? ${feedId ? 'AND h.feed_id = ?' : ''} ${cspCode ? 'AND h.csp_code = ?' : ''}
                            ORDER BY h.at, h.feed_id, h.csp_code, h.step LIMIT ?`).all(businessId, ...(feedId ? [feedId] : []), ...(cspCode ? [cspCode] : []), limit * 10);
  const names = new Map(db.prepare('SELECT external_ref, full_name FROM micro_entrepreneur WHERE business_id = ?').all(businessId).map((r) => [r.external_ref, r.full_name]));
  const journeys = new Map();
  for (const r of rows) {
    const key = `${r.feed_id}|${r.csp_code}`;
    if (!journeys.has(key)) journeys.set(key, { feed_id: r.feed_id, message: r.message, fed_by: r.created_by, csp_code: r.csp_code, csp_name: names.get(r.csp_code) || r.csp_code, hops: [], state: 'in_progress' });
    const j = journeys.get(key);
    j.hops.push({ step: r.step, event: r.event, level: r.level, agent: r.agent_name, detail: r.detail, at: r.at });
    if (r.event === 'sent') j.state = 'sent';
    else if (r.event === 'blocked') j.state = 'blocked';
    else if (r.event === 'replied') j.state = 'replied';
    else if (r.event === 'reached_focus_agent' && j.state === 'in_progress') j.state = 'with_focus_agent';
  }
  const list = [...journeys.values()].slice(0, limit);
  const summary = {};
  for (const j of list) summary[j.state] = (summary[j.state] || 0) + 1;
  return { journeys: list, summary, total: list.length };
}

module.exports = { recordFeedHops, recordHop, traceFeed, pathDown };
