'use strict';

// The hierarchy of one business, for the app.
//   GET /api/v1/org/tree?businessId=            every part (circle, RBO, branch, AO, RM, DC ...) with its agent, counts and contacts, and what did not map cleanly
//   GET /api/v1/org/harness?businessId=&area=   the same cut to one feature (login_day, rm_calls), for that feature's own screen
//   /api/v1/org/campaigns, /campaign, /campaign/preview, POST /campaign, /campaign/activate, /campaign/cancel   a time-boxed push for one circle, worked through AI calls and messages
//   GET /api/v1/org/telemetry?businessId=       what TARA is doing now: jobs, what went out, whether it worked, what is wrong
//   GET /api/v1/org/harness?businessId=         the harness in plain words: its layers in order, every store it writes with its live size and last write, and what is not saved yet
//   GET /api/v1/org/month-plan?businessId=      the business target split across CSPs by previous performance, what is done so far and what is left, with the forecast beside it
//   GET /api/v1/org/sbi?businessId=             what SBI told the BCs, the EASE 9.0 scorecard with what TARA can and cannot measure, and where the business stands
//   GET /api/v1/org/node?businessId=&id=        one part: its agent, its contacts, what is under it and the CSPs under it

const BASE_PATH = '/api/v1/org';
const httpErr = (status, code, message) => ({ status, body: { error: { code, message } } });
const ISSUE_WORDS = {
  rbo_unknown: 'RBO name not known (the branch master does not have this CSP)',
  dc_unassigned: 'No DC named yet',
  circle_name_conflict: 'Circle spelled differently in two sources',
  csp_not_in_sheet: 'Partner is not in the Calling Sheet',
  branch_missing: 'No branch code',
  ao_conflict: 'Branch has two AOs',
};

function resolveBusiness(ctx, query) {
  const a = ctx.actor;
  if (!a || !a.userId) return { err: httpErr(401, 'unauthorized', 'No or invalid session.') };
  let businessId;
  if (a.role === 'operator') businessId = query.businessId;
  else if (a.role === 'business_admin') businessId = a.businessId;
  else return { err: httpErr(403, 'forbidden', 'This is for operators and business admins.') };
  if (!businessId) return { err: httpErr(400, 'bad_request', 'Name a businessId.') };
  if (!ctx.db.prepare("SELECT 1 FROM business WHERE id = ? AND deleted_at IS NULL AND status <> 'archived'").get(businessId)) return { err: httpErr(404, 'not_found', 'No such business.') };
  return { businessId };
}

function tree(db, businessId) {
  const nodes = db.prepare(`SELECT n.id, n.level, n.key, n.name, n.parent_id, n.status, n.csp_count, n.active_count, a.name AS agent
                              FROM org_node n LEFT JOIN node_agent a ON a.node_id = n.id
                             WHERE n.business_id = ? AND n.status <> 'retired' ORDER BY n.level, n.name`).all(businessId);
  const contacts = new Map();
  for (const c of db.prepare('SELECT node_id, role, name, email, mobile FROM org_contact WHERE business_id = ?').all(businessId)) {
    if (!contacts.has(c.node_id)) contacts.set(c.node_id, []);
    contacts.get(c.node_id).push({ role: c.role, name: c.name, email: c.email, mobile: c.mobile });
  }
  const issues = db.prepare('SELECT kind, COUNT(*) AS n FROM org_issue WHERE business_id = ? GROUP BY kind ORDER BY n DESC').all(businessId)
    .map((r) => ({ kind: r.kind, count: r.n, words: ISSUE_WORDS[r.kind] || r.kind }));
  const levels = {};
  for (const n of nodes) levels[n.level] = (levels[n.level] || 0) + 1;
  return {
    totals: { parts: nodes.length, agents: nodes.filter((n) => n.agent).length, csps: db.prepare('SELECT COUNT(*) AS n FROM csp_org WHERE business_id = ?').get(businessId).n, levels },
    nodes: nodes.map((n) => ({ ...n, contacts: contacts.get(n.id) || [] })),
    issues,
  };
}

function node(db, businessId, id) {
  const n = db.prepare(`SELECT n.id, n.level, n.key, n.name, n.parent_id, n.status, n.csp_count, n.active_count, a.name AS agent
                          FROM org_node n LEFT JOIN node_agent a ON a.node_id = n.id WHERE n.id = ? AND n.business_id = ?`).get(id, businessId);
  if (!n) return null;
  const col = { circle: 'circle_id', rbo: 'rbo_id', branch: 'branch_id', ao: 'ao_id', rm: 'rm_id', dc: 'dc_id', district: 'district_id', state: 'state_id' }[n.level];
  const csps = n.level === 'co'
    ? db.prepare('SELECT o.csp_code, m.full_name, m.status FROM csp_org o JOIN micro_entrepreneur m ON m.id = o.micro_entrepreneur_id WHERE o.business_id = ? ORDER BY m.full_name LIMIT 300').all(businessId)
    : col ? db.prepare(`SELECT o.csp_code, m.full_name, m.status FROM csp_org o JOIN micro_entrepreneur m ON m.id = o.micro_entrepreneur_id WHERE o.business_id = ? AND o.${col} = ? ORDER BY m.full_name LIMIT 300`).all(businessId, id) : [];
  const above = db.prepare(`SELECT x.id, x.level, x.name FROM org_path p JOIN org_node x ON x.id = p.ancestor_id WHERE p.node_id = ? AND p.depth > 0 ORDER BY p.depth DESC`).all(id);
  const below = db.prepare('SELECT id, level, name, csp_count FROM org_node WHERE parent_id = ? AND status <> ? ORDER BY name').all(id, 'retired');
  const contacts = db.prepare('SELECT role, name, email, mobile FROM org_contact WHERE node_id = ?').all(id);
  let campaigns = [];
  try { campaigns = require('./campaign').forNode(db, businessId, csps.map((c) => c.csp_code)); } catch { campaigns = []; }
  return { ...n, above, below, contacts, csps: csps.map((c) => ({ code: c.csp_code, name: c.full_name, active: c.status === 'active' })), csps_shown_limit: 300, campaigns };
}

function route(ctx, method, rest, query, body = {}) {
  const b = resolveBusiness(ctx, query);
  if (b.err) return b.err;
  const ins = require('./instructions');
  if (method === 'GET' && rest === '/instructions') return { status: 200, body: { instructions: ins.listAt(ctx.db, { businessId: b.businessId, nodeId: query.nodeId || null, cspCode: query.code || null }) } };
  if (method === 'POST' && rest === '/instruct') {
    const r = ins.give(ctx.db, { businessId: b.businessId, nodeId: body.nodeId || null, cspCode: body.cspCode || null, kind: body.kind, text: body.text, product: body.product, until: body.until, actor: ctx.actor.userId });
    if (!r.error) ins.applyNow(ctx.db, { id: r.id, businessId: b.businessId, nodeId: body.nodeId || null, cspCode: body.cspCode || null, kind: body.kind, actor: ctx.actor.userId });
    return r.error ? httpErr(400, 'bad_request', r.error) : { status: 200, body: r };
  }
  if (method === 'POST' && rest === '/instruct/withdraw') {
    const r = ins.withdraw(ctx.db, { businessId: b.businessId, id: body.id });
    return r.error ? httpErr(404, 'not_found', r.error) : { status: 200, body: r };
  }
  // counting the big tables takes a second or more: read while letting the server in between, and kept five minutes (org/harness.js)
  if (method === 'GET' && rest === '/harness' && query.area) {
    const a = require('./harness').describeArea(ctx.db, b.businessId, String(query.area));
    return a ? { status: 200, body: a } : httpErr(404, 'not_found', 'No such area.');
  }
  if (method === 'GET' && rest === '/harness') return require('./harness').describeShared(ctx.db, b.businessId).then((body) => ({ status: 200, body }));
  if (method === 'GET' && rest === '/month-plan') return { status: 200, body: { summary: require('./monthPlan').summary(ctx.db, b.businessId) } };
  // ---- campaigns: a few days' push on named schemes for one circle, through AI calls and messages, followed daily ----
  if (rest === '/campaigns' || rest.startsWith('/campaign')) {
    const camp = require('./campaign');
    const activity = require('../activity');
    const operatorOnly = () => (ctx.actor.role === 'operator' ? null : httpErr(403, 'forbidden', 'Campaigns are started by an operator.'));
    const own = (id) => { const c = id ? camp.get(ctx.db, id) : null; return c && ctx.db.prepare('SELECT 1 FROM campaign WHERE id = ? AND business_id = ?').get(id, b.businessId) ? c : null; };
    if (method === 'GET' && rest === '/campaign/circles') return { status: 200, body: { circles: require('../loginDay/store').listCircles(ctx.db, b.businessId) } };
    if (method === 'GET' && rest === '/campaigns') return { status: 200, body: { campaigns: camp.list(ctx.db, b.businessId) } };
    if (method === 'GET' && rest === '/campaign/preview') { const r = camp.preview(ctx.db, b.businessId, String(query.circle || '')); return r.error ? httpErr(422, 'validation_error', r.error) : { status: 200, body: r }; }
    if (method === 'GET' && rest === '/campaign') {
      if (!own(query.id)) return httpErr(404, 'not_found', 'No such campaign.');
      return { status: 200, body: camp.progress(ctx.db, query.id) };
    }
    if (method === 'POST' && rest === '/campaign') {
      const deny = operatorOnly(); if (deny) return deny;
      const r = camp.create(ctx.db, { businessId: b.businessId, body, actor: ctx.actor.userId });
      if (r.error) return httpErr(422, 'validation_error', r.error);
      activity.record(ctx.db, ctx.actor, { businessId: b.businessId, action: 'campaign.create', summary: `Prepared the campaign "${r.campaign.name}" for ${r.campaign.circle} (${r.campaign.dates.length} days, not started)` });
      return { status: 201, body: r };
    }
    if (method === 'POST' && (rest === '/campaign/activate' || rest === '/campaign/cancel')) {
      const deny = operatorOnly(); if (deny) return deny;
      if (!own(body.id)) return httpErr(404, 'not_found', 'No such campaign.');
      const act = rest === '/campaign/activate';
      const r = act ? camp.activate(ctx.db, { id: body.id, actor: ctx.actor.userId }) : camp.cancel(ctx.db, { id: body.id });
      if (r.error) return httpErr(r.status || 422, r.status === 409 ? 'conflict' : 'validation_error', r.error);
      activity.record(ctx.db, ctx.actor, { businessId: b.businessId, action: act ? 'campaign.start' : 'campaign.cancel', summary: `${act ? 'Started' : 'Cancelled'} the campaign "${r.campaign.name}" for ${r.campaign.circle}` });
      return { status: 200, body: r };
    }
  }
  if (method === 'GET' && rest === '/insights') return require('./insightsView').overview(ctx.db, b.businessId, { scenario: query.scenario || null }).then((body) => ({ status: 200, body }));
  if (method === 'GET' && rest === '/series') return { status: 200, body: require('./series').daily(ctx.db, b.businessId, { circle: query.circle || null }) };
  if (method === 'GET' && rest === '/impact') return { status: 200, body: require('./impact').overview(ctx.db, b.businessId) };
  if (method === 'GET' && rest === '/telemetry') return { status: 200, body: require('./telemetry').compute(ctx.db, b.businessId) };
  if (method === 'GET' && rest === '/calendar') return { status: 200, body: require('./calendarContext').overview(ctx.db, b.businessId) };
  if (method === 'GET' && rest === '/sbi') return { status: 200, body: require('./sbi').scorecard(ctx.db, b.businessId) };
  if (method === 'GET' && rest === '/tree') return { status: 200, body: tree(ctx.db, b.businessId) };
  if (method === 'GET' && rest === '/node') {
    const r = node(ctx.db, b.businessId, query.id);
    return r ? { status: 200, body: r } : httpErr(404, 'not_found', 'No such part of the hierarchy in this business.');
  }
  if (method === 'GET' && rest === '/csp') {
    const r = require('./cspAgent').cspAgentView(ctx.db, { businessId: b.businessId, cspCode: query.code });
    return r ? { status: 200, body: r } : httpErr(404, 'not_found', 'No such CSP in this business.');
  }
  return httpErr(404, 'not_found', 'No such route.');
}

function createHandler(db) {
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://internal');
    if (url.pathname !== BASE_PATH && !url.pathname.startsWith(`${BASE_PATH}/`)) return false;
    let body = {};
    if (req.method === 'POST') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { body = {}; }
    }
    const r = await route({ db, actor: req.auth }, req.method, url.pathname.slice(BASE_PATH.length), Object.fromEntries(url.searchParams), body);
    res.writeHead(r.status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(r.body));
    return true;
  };
}

module.exports = { BASE_PATH, route, createHandler, tree, node };
