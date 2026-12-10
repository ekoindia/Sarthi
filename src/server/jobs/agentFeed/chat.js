'use strict';

// Agent conversations. A CSP sits inside a hierarchy of agents:
//   LHO agent -> RBO agent -> Branch agent -> RM agent -> the CSP's own agents
// and the CSP's own agents are:
//   - one Goal Planner per product the CSP has an active goal for ("PMJDY Agent", ...), key 'planner:<product>'
//   - ONE CSP Focus Agent (picks which product to push now), key 'focus'
//   - ONE Nudge Sender, key 'sender'
//   - ONE Insights Agent, key 'insights'
// Own agents keep a thread per (CSP, agent), so a note to the PMJDY agent is a PMJDY note for that CSP only.
// The upper agents are shared: one thread per LHO / RBO / branch / RM (keys 'lho:<name>', 'rbo:<name>',
// 'branch:<code>', 'rm:<name>'), stored under the placeholder CSP id '-'. A note there covers every CSP
// under that level. Stored only; agent replies join the same thread (role 'agent') once an AI key is connected.

const crypto = require('node:crypto');

const MAX = 1200;
const SHARED = '-';
const SINGLE = { focus: 'CSP Focus Agent', sender: 'Nudge Sender', insights: 'Insights Agent' };
const LEVELS = [
  { key: 'lho', level: 'LHO', label: 'LHO Agent' },
  { key: 'rbo', level: 'RBO', label: 'RBO Agent' },
  { key: 'branch', level: 'Branch', label: 'Branch Agent' },
  { key: 'rm', level: 'RM', label: 'RM Agent' },
];

function csp(db, businessId, meId) {
  return db
    .prepare("SELECT id, external_ref, full_name, phone_e164, COALESCE(NULLIF(trim(rm_name), ''), 'No RM assigned') AS rm FROM micro_entrepreneur WHERE id = ? AND business_id = ? AND deleted_at IS NULL")
    .get(meId, businessId);
}

function geoOf(db, me) {
  return db.prepare('SELECT branch_code, branch_name, district, state, rbo, lho, lho_source FROM csp_branch WHERE external_ref = ?').get(me.external_ref) || {};
}

// The value each upper level has for this CSP (null = not mapped).
function levelValues(me, geo) {
  return {
    lho: geo.lho || null,
    rbo: geo.rbo || null,
    branch: geo.branch_code ? String(geo.branch_code) : null,
    rm: me.rm && me.rm !== 'No RM assigned' ? me.rm : null,
  };
}

function covers(db, businessId, level, value) {
  const base = "FROM micro_entrepreneur m LEFT JOIN csp_branch b ON b.external_ref = m.external_ref WHERE m.business_id = ? AND m.deleted_at IS NULL AND m.status = 'active' AND ";
  const where = { lho: 'b.lho = ?', rbo: 'b.rbo = ?', branch: 'CAST(b.branch_code AS TEXT) = ?', rm: 'trim(m.rm_name) = ?' }[level];
  return db.prepare(`SELECT COUNT(*) AS n ${base}${where}`).get(businessId, value).n;
}

function productGoals(db, meId) {
  return db
    .prepare(
      `SELECT g.id, g.progress_value AS progress, g.target_value AS target, g.current_period_end AS period_end,
              pa.external_ref AS ref, pa.name
         FROM goal g JOIN product_activity pa ON pa.id = g.product_activity_id
        WHERE g.micro_entrepreneur_id = ? AND g.status = 'active' AND g.deleted_at IS NULL ORDER BY pa.name`
    )
    .all(meId);
}

// Which thread a key addresses for this CSP: { owner, key } or null when the key is not one of this CSP's agents.
function resolve(db, me, agentKey) {
  const key = String(agentKey || '');
  if (SINGLE[key]) return { owner: me.id, key };
  const planner = /^planner:(.+)$/.exec(key);
  if (planner) return productGoals(db, me.id).some((g) => g.ref === planner[1]) ? { owner: me.id, key } : null;
  const up = /^(lho|rbo|branch|rm):(.+)$/.exec(key);
  if (up) {
    const mine = levelValues(me, geoOf(db, me))[up[1]];
    return mine && mine === up[2] ? { owner: SHARED, key } : null;
  }
  return null;
}

function agentsFor(db, businessId, meId) {
  const me = csp(db, businessId, meId);
  if (!me) return null;
  const geo = geoOf(db, me);
  const vals = levelValues(me, geo);
  const counts = (owner) =>
    Object.fromEntries(db.prepare('SELECT agent_key, COUNT(*) AS n FROM agent_chat WHERE micro_entrepreneur_id = ? GROUP BY agent_key').all(owner).map((r) => [r.agent_key, r.n]));
  const msgs = counts(meId);
  const sharedMsgs = counts(SHARED);
  const goals = productGoals(db, meId);

  const upper = LEVELS.map((l) => {
    const value = vals[l.key];
    const key = value ? `${l.key}:${value}` : null;
    const name = l.key === 'branch' ? geo.branch_name || value : value;
    return {
      key,
      level: l.level,
      label: l.label,
      name: name || null,
      covers: value ? covers(db, businessId, l.key, value) : 0,
      messages: key ? sharedMsgs[key] || 0 : 0,
      note: l.key === 'lho' && String(geo.lho_source || '').startsWith('inferred') ? 'inferred from the branch state' : l.key === 'rbo' && !value ? 'not verified for this CSP' : null,
    };
  });

  const products = goals.map((g) => {
    const key = `planner:${g.ref}`;
    return { key, kind: 'product', label: `${g.name} Agent`, table: 'agent_plan', headline: `${Number(g.progress) || 0} / ${Number(g.target) || 0}`, detail: 'this month', messages: msgs[key] || 0 };
  });
  const focus = db.prepare('SELECT focus_goal_id, created_at FROM csp_focus_plan WHERE micro_entrepreneur_id = ? AND superseded_by IS NULL ORDER BY created_at DESC LIMIT 1').get(meId);
  const focusGoal = focus && goals.find((g) => g.id === focus.focus_goal_id);
  const nudge = db.prepare('SELECT status, created_at FROM nudge WHERE micro_entrepreneur_id = ? ORDER BY created_at DESC LIMIT 1').get(meId);
  const insight = db.prepare('SELECT status, created_at FROM agent_insight_run WHERE micro_entrepreneur_id = ? ORDER BY created_at DESC LIMIT 1').get(meId);
  const day = (ms) => new Date(ms).toISOString().slice(0, 10);
  const one = (key, table, headline, detail) => ({ key, kind: key, label: SINGLE[key], table, headline, detail, messages: msgs[key] || 0 });
  const agents = [
    ...products,
    one('focus', 'csp_focus_plan', focusGoal ? `Pushing ${focusGoal.name}` : focus ? 'Focus set' : 'Not set', focus ? `since ${day(focus.created_at)}` : 'no plan yet'),
    one('sender', 'nudge', nudge ? nudge.status.replace(/_/g, ' ') : 'No message yet', nudge ? `last ${day(nudge.created_at)}` : ''),
    one('insights', 'agent_insight_run', insight ? insight.status.replace(/_/g, ' ') : 'Not run yet', insight ? `last ${day(insight.created_at)}` : ''),
  ];
  return {
    csp: {
      id: me.id, code: me.external_ref, name: me.full_name, rm: me.rm, has_phone: Boolean(me.phone_e164),
      branch: geo.branch_name || null, branch_code: geo.branch_code || null, district: geo.district || null, state: geo.state || null,
      rbo: geo.rbo || null, lho: geo.lho || null, lho_inferred: String(geo.lho_source || '').startsWith('inferred'),
    },
    upper,
    agents,
  };
}

function thread(db, businessId, meId, agentKey) {
  const me = csp(db, businessId, meId);
  const t = me && resolve(db, me, agentKey);
  if (!t) return null;
  return db.prepare('SELECT id, role, body, created_by, created_at FROM agent_chat WHERE micro_entrepreneur_id = ? AND agent_key = ? ORDER BY created_at, rowid').all(t.owner, t.key);
}

function post(db, { businessId, meId, agentKey, message, actor = null, nowMs = Date.now() }) {
  const me = csp(db, businessId, meId);
  if (!me) return { error: 'Unknown CSP.' };
  const t = resolve(db, me, agentKey);
  if (!t) return { error: 'Unknown agent for this CSP.' };
  const body = String(message || '').trim();
  if (!body) return { error: 'Write something first.' };
  if (body.length > MAX) return { error: `Too long (${body.length}/${MAX}).` };
  const id = crypto.randomUUID();
  db.prepare('INSERT INTO agent_chat (id, business_id, micro_entrepreneur_id, agent_key, role, body, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id, businessId, t.owner, t.key, 'operator', body, actor, nowMs);
  return { id };
}

// The agent's own line in the thread (role 'agent'), written by jobs/agentFeed/reply.js.
function addAgentMessage(db, { businessId, meId, agentKey, body, nowMs = Date.now() }) {
  const me = csp(db, businessId, meId);
  const t = me && resolve(db, me, agentKey);
  if (!t) return null;
  const id = crypto.randomUUID();
  db.prepare('INSERT INTO agent_chat (id, business_id, micro_entrepreneur_id, agent_key, role, body, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id, businessId, t.owner, t.key, 'agent', String(body).slice(0, 4000), 'rules', nowMs);
  return { id };
}

// ---- messages that went (or are going) to this CSP --------------------------------------------------
// What each message shape is sent as: the WhatsApp template name carries the version (..._v1).
const TEMPLATES = {
  sara_digest: { template: 'SARA weekly focus digest', version: 'template 1790740' },
  target_gap_short: { template: 'tara_target_gap_v1', version: 'v1' },
  monthly_progress: { template: 'tara_target_gap_v1', version: 'v1' },
  commission: { template: 'tara_commission_v1', version: 'v1' },
  rural_commission: { template: 'tara_commission_v1', version: 'v1' },
  eyes_inactivity: { template: 'E.Y.E.S inactivity message', version: 'v1' },
  slab_push: { template: 'tara_slab_push_v1', version: 'v1' },
  feed: { template: 'tara_feed_v1', version: 'v1' },
};
const SENT = /^(included_in_export|sent)$/;

function messagesFor(db, businessId, meId, limit = 60) {
  const me = csp(db, businessId, meId);
  if (!me) return null;
  const nudges = db
    .prepare(
      `SELECT id, channel, what, cta, status, withheld_reason, scheduled_for, export_shape, created_at
         FROM nudge WHERE micro_entrepreneur_id = ? ORDER BY created_at DESC LIMIT ?`
    )
    .all(meId, limit)
    .map((n) => {
      const t = TEMPLATES[n.export_shape] || null;
      return {
        id: n.id,
        kind: 'nudge',
        channel: n.channel,
        shape: n.export_shape || null,
        template: t ? t.template : n.export_shape ? n.export_shape : 'Standard message',
        version: t ? t.version : null,
        status: n.status,
        sent: SENT.test(n.status),
        withheld_reason: n.withheld_reason || null,
        date: n.scheduled_for,
        at: n.created_at,
        text: n.cta ? `${n.what}\n\n${n.cta}` : n.what,
      };
    });
  const feeds = db
    .prepare(
      `SELECT t.feed_id AS id, t.status, t.handed_off_at, f.message, f.created_at
         FROM agent_feed_target t JOIN agent_feed f ON f.id = t.feed_id WHERE t.micro_entrepreneur_id = ? ORDER BY f.created_at DESC LIMIT ?`
    )
    .all(meId, limit)
    .map((f) => ({
      id: f.id, kind: 'feed', channel: 'whatsapp', shape: 'feed', template: TEMPLATES.feed.template, version: TEMPLATES.feed.version,
      status: f.status, sent: f.status === 'handed_off', withheld_reason: f.status === 'no_phone' ? 'no_phone' : null,
      date: new Date(f.handed_off_at || f.created_at).toISOString().slice(0, 10), at: f.handed_off_at || f.created_at, text: f.message,
    }));
  const items = [...nudges, ...feeds].sort((a, b) => b.at - a.at).slice(0, limit);
  return { total: items.length, sent: items.filter((i) => i.sent).length, items };
}

module.exports = { agentsFor, thread, post, addAgentMessage, messagesFor, TEMPLATES, MAX };
