'use strict';

// What the operator tells an agent, and what the agents then do about it.
// An instruction is saved once (context_item, kind 'instruction') at a part of the hierarchy or at one CSP; every CSP under it reads it.
//   info  : plain information, kept as context for the focus agent
//   hold  : do not send ordinary reminders until a date (Eric's month-window reminder is never held)
//   focus : push this product for these CSPs until a date
// Nothing here parses free text: the operator picks the kind, the product and the date.

const crypto = require('node:crypto');
const { agentsAbove, cspsUnder } = require('../sourceSync/orgMap');

const KINDS = ['info', 'hold', 'focus'];
const MAX_TEXT = 1000;
const DAY_MS = 24 * 3600 * 1000;
const IST_MS = 5.5 * 3600e3;
const json = (s, fallback = null) => { try { return s ? JSON.parse(s) : fallback; } catch { return fallback; } };

/** End of the given calendar day (YYYY-MM-DD, India time) in ms, or null if the date is not valid. */
function endOfDay(dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || ''))) return null;
  const t = Date.parse(`${dateStr}T00:00:00Z`);
  if (Number.isNaN(t)) return null;
  return t - IST_MS + DAY_MS - 1;
}

function give(db, { businessId, nodeId = null, cspCode = null, kind, text, product = null, until = null, actor = null, nowMs = Date.now() }) {
  if (!KINDS.includes(kind)) return { error: 'Choose what kind of instruction this is.' };
  const body = String(text || '').trim();
  if (!body) return { error: 'Write what the agent should know or do.' };
  if (body.length > MAX_TEXT) return { error: `Too long (${body.length}/${MAX_TEXT}).` };
  if (!!nodeId === !!cspCode) return { error: 'Pick one part of the hierarchy, or one CSP.' };
  let validUntil = nowMs + 30 * DAY_MS;
  if (until) {
    validUntil = endOfDay(until);
    if (validUntil === null) return { error: 'The date must look like 2026-10-31.' };
    if (validUntil < nowMs) return { error: 'That date has already passed.' };
  } else if (kind === 'hold') return { error: 'Say until which date to hold.' };
  const prod = String(product || '').trim();
  if (kind === 'focus' && !prod) return { error: 'Say which product to focus on.' };
  let who = 0;
  if (nodeId) {
    const n = db.prepare("SELECT id, name, level FROM org_node WHERE id = ? AND business_id = ? AND status <> 'retired'").get(nodeId, businessId);
    if (!n) return { error: 'No such part of the hierarchy.' };
    who = n.level === 'co' ? db.prepare('SELECT COUNT(*) n FROM csp_org WHERE business_id = ?').get(businessId).n : cspsUnder(db, businessId, nodeId).length;
  } else {
    if (!db.prepare('SELECT 1 FROM micro_entrepreneur WHERE business_id = ? AND external_ref = ? AND deleted_at IS NULL').get(businessId, cspCode)) return { error: 'No such CSP.' };
    who = 1;
  }
  const id = crypto.randomUUID();
  db.prepare(`INSERT INTO context_item (id, business_id, scope_node_id, csp_code, source_agent, kind, payload, priority, valid_from, valid_until, created_by, created_at)
              VALUES (?, ?, ?, ?, 'operator', 'instruction', ?, 'operator_verbatim', ?, ?, ?, ?)`)
    .run(id, businessId, nodeId, cspCode, JSON.stringify({ text: body, directive: kind, product: kind === 'focus' ? prod : null, until: until || null }), nowMs, validUntil, actor || 'operator', nowMs);
  if (nodeId) passDown(db, { businessId, contextId: id, nodeId, nowMs });
  // then down to the product agents under each CSP it reaches (a focus instruction reaches only the product it names)
  const level = nodeId ? db.prepare('SELECT level FROM org_node WHERE id = ?').get(nodeId).level : null;
  require('./productAgents').passDown(db, { businessId, cspCodes: nodeId ? (level === 'co' ? null : cspsUnder(db, businessId, nodeId)) : [cspCode], nowMs });
  return { id, reaches: who };
}

/**
 * An instruction OVERRIDES what is already planned, now, not at tomorrow's plan. Called right after give() for the CSPs it reaches:
 *   hold  : every message already planned for them is withheld on the spot (the same check that guards each send);
 *   focus : their goals are re-planned at once, and the plan reads this instruction before the campaign or the planner's own choice.
 * Fire-and-forget and never throws: the instruction is already saved, so a failure here only means it takes effect at the next plan.
 */
async function applyNow(db, { businessId, nodeId = null, cspCode = null, kind, actor = null, id: instructionId = null }) {
  // every thing it does is written down as a step (what it ran, and what it found), like a tool log, and saved on the instruction itself
  const steps = [];
  const step = (title, detail = '', lines = []) => { steps.push({ title, detail, lines: lines.slice(0, 40), at: Date.now() }); };
  const note = (effect) => {
    if (!instructionId) return;
    try {
      const row = db.prepare('SELECT payload FROM context_item WHERE id = ?').get(instructionId);
      db.prepare('UPDATE context_item SET payload = ? WHERE id = ?').run(JSON.stringify({ ...json(row && row.payload, {}), effect: { ...effect, steps, at: Date.now() } }), instructionId);
    } catch { /* the instruction itself is already saved */ }
  };
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  try {
    let codes;
    if (nodeId) {
      const n = db.prepare('SELECT name, level FROM org_node WHERE id = ?').get(nodeId);
      codes = n && n.level === 'co' ? db.prepare('SELECT csp_code FROM csp_org WHERE business_id = ?').all(businessId).map((r) => r.csp_code) : cspsUnder(db, businessId, nodeId);
      step('Found the CSPs it reaches', `${plural(codes.length, 'CSP')} under ${n ? n.name : 'this part'}`);
    } else {
      codes = [cspCode];
      step('Found the CSP it reaches', `CSP ${cspCode}`);
    }
    const bd = await require('./breakdown').run(db, { instructionId, businessId, nodeId });
    step(bd.ai ? 'Broke it down for every agent below (AI)' : 'Broke it down for every agent below', bd.ai ? 'The AI wrote what each level does about it; every agent was told its own part' : 'Each agent was told its own part, in its own numbers (the AI is not connected, so the usual duty of each level was used)',
      [...bd.figures.map((f) => `${f.product}: ${f.per} per CSP, so an agent of N CSPs gets ${f.per} x N`), ...Object.entries(bd.levels || {}).map(([k, v]) => `${k}: ${v}`)]);
    if (kind !== 'hold' && kind !== 'focus') {
      step('Saved as background', 'Passed down to every agent below as context. It names nothing to do, so no plan or message was changed.');
      note({ state: 'done', words: 'Kept as background for the agents. It names nothing to do, so no plan or message changed.' });
      return { applied: 0 };
    }
    note({ state: 'working', words: kind === 'hold' ? 'Holding the messages already planned for these CSPs…' : 'Re-planning these CSPs around it…' });
    const { makeYielder } = require('../agent/yield');
    const pause = makeYielder();
    const people = [];
    for (const code of codes) {
      const m = db.prepare('SELECT id, full_name FROM micro_entrepreneur WHERE business_id = ? AND external_ref = ? AND deleted_at IS NULL').get(businessId, code);
      if (m) people.push({ id: m.id, name: m.full_name, code });
    }
    step('Matched them to CSP records', `${plural(people.length, 'CSP')} found${people.length < codes.length ? `, ${codes.length - people.length} have no record` : ''}`);
    let applied = 0;
    if (kind === 'hold') {
      const planned = [];
      for (const p of people) {
        for (const n of db.prepare("SELECT id, channel, substr(what, 1, 90) AS what FROM nudge WHERE micro_entrepreneur_id = ? AND status = 'planned'").all(p.id)) planned.push({ ...n, p });
        await pause();
      }
      step('Looked for messages already planned', `${plural(planned.length, 'planned message')} for these CSPs`);
      const held = [];
      for (const n of planned) if (holdNudge(db, n.id)) { applied += 1; held.push(`Held the ${n.channel} message to ${n.p.name} (${n.p.code}): "${n.what}"`); }
      step('Held them', `${plural(applied, 'message')} withheld; the reason shown on each is this instruction`, held);
      step('Will hold the rest', 'Any message planned later for these CSPs is checked against this instruction just before it is sent, until it ends or is withdrawn.');
      note({ state: 'done', applied, csps: people.length, words: `Held ${plural(applied, 'message')} already planned for ${plural(people.length, 'CSP')}. Messages planned later are held too, until the date.` });
      return { applied };
    }
    const { AgentEngine, SqliteAgentDataStore } = require('../agent');
    const settingsModule = require('../settings');
    const engine = new AgentEngine({ store: new SqliteAgentDataStore(db, businessId, actor || 'operator'), settings: { get: (key) => settingsModule.appSettings.get(db, key) }, secrets: settingsModule.secrets.createSecretStore() });
    const goals = [];
    for (const p of people) {
      for (const g of db.prepare("SELECT id FROM goal WHERE micro_entrepreneur_id = ? AND business_id = ? AND status = 'active' AND deleted_at IS NULL").all(p.id, businessId)) { engine.markDirty(g.id); goals.push({ id: g.id, p }); }
    }
    applied = goals.length;
    step('Marked their goals for a new plan', `${plural(applied, 'goal')} of ${plural(people.length, 'CSP')}`);
    note({ state: 'working', words: `Re-planning ${plural(applied, 'goal')}…` });
    await engine.drain(new Date().toISOString().slice(0, 10));
    const after = [];
    for (const p of people.slice(0, 40)) {
      const f = focusFor(db, businessId, p.code);
      after.push(`${p.name} (${p.code}): focus is now ${f ? f.product : 'unchanged'}`);
    }
    step('Re-planned them', `${plural(applied, 'goal')} planned again; the plan reads this instruction before the campaign or the planner's own choice`, after);
    note({ state: 'done', applied, csps: people.length, words: `Re-planned ${plural(applied, 'goal')} of ${plural(people.length, 'CSP')}; their plan now pushes this product first.` });
    return { applied };
  } catch (e) {
    if (process.env.DEBUG_HOLD) console.error(e);
    step('Could not finish', String(e && e.message).slice(0, 160));
    note({ state: 'failed', words: `It is saved, but could not be applied right now (${String(e && e.message).slice(0, 120)}); it takes effect at the next plan.` });
    return { applied: 0, error: String(e && e.message) };
  }
}

const LEVEL_WORDS = { co: 'SBI CO', circle: 'LHO', rbo: 'RBO', branch: 'Branch', ao: 'AO', rm: 'RM', dc: 'DC', district: 'District', state: 'State' };

/** Writes what each agent below the given part receives, from the agent above it, and how many CSPs it now reaches. Never throws. */
function passDown(db, { businessId, contextId, nodeId, nowMs }) {
  try {
    const rows = db.prepare(`SELECT x.id, x.level, x.name, x.parent_id, x.csp_count, p.depth, pn.name AS parent_name, pn.level AS parent_level
                               FROM org_path p JOIN org_node x ON x.id = p.node_id LEFT JOIN org_node pn ON pn.id = x.parent_id
                              WHERE p.ancestor_id = ? AND p.business_id = ? AND x.status <> 'retired' ORDER BY p.depth`).all(nodeId, businessId);
    const ci = db.prepare('SELECT payload FROM context_item WHERE id = ?').get(contextId);
    const ip = json(ci && ci.payload, {}) || {};
    // each agent is told ITS part of it (its own numbers and what an agent of its kind does), not a copy of one sentence; an upsert so a later AI breakdown rewrites it
    const put = db.prepare(`INSERT INTO agent_input (id, business_id, context_item_id, node_id, received_from_node_id, depth, csp_count, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                            ON CONFLICT (context_item_id, node_id) DO UPDATE SET note = excluded.note, csp_count = excluded.csp_count`);
    const breakdown = require('./breakdown');
    for (const r of rows) {
      const first = r.depth === 0;
      const note = breakdown.noteFor({ level: r.level, name: r.name, parentLevel: first ? null : r.parent_level, parentName: first ? null : r.parent_name, csps: r.csp_count, text: ip.text, kind: ip.directive || 'info', product: ip.product, until: ip.until, breakdown: ip.breakdown })
        + (first ? ` It is passed to every agent below, ${r.csp_count} CSPs in all.` : '');
      put.run(crypto.randomUUID(), businessId, contextId, r.id, first ? null : r.parent_id, r.depth, r.csp_count || 0, note, nowMs);
    }
  } catch { /* the instruction itself is already saved */ }
}

/** The agents on the way to one CSP that received each active instruction, top to bottom. */
function chainFor(db, businessId, cspCode, nowMs = Date.now()) {
  const above = agentsAbove(db, businessId, cspCode).map((a) => a.id);
  if (!above.length) return [];
  const rows = db.prepare(`SELECT i.context_item_id, i.depth, i.note, i.csp_count, n.level, n.name, c.payload, c.kind
                       FROM agent_input i JOIN org_node n ON n.id = i.node_id JOIN context_item c ON c.id = i.context_item_id
                      WHERE i.business_id = ? AND i.node_id IN (${above.map(() => '?').join(',')}) AND (c.valid_until IS NULL OR c.valid_until >= ?)
                      ORDER BY (c.kind = 'rollup'), CASE WHEN c.kind = 'rollup' THEN c.source_agent ELSE c.id END, i.depth`).all(businessId, ...above, nowMs);
  const row = (r) => ({ instruction_id: r.context_item_id, text: (json(r.payload, {}) || {}).text || '', level: r.level, agent: `${LEVEL_WORDS[r.level] || r.level}: ${r.name}`, depth: r.depth, reaches: r.csp_count, note: r.note });
  // an SBI topic passes through every agent above the CSP: shown as one line with the path it took, not one line per agent
  const sbiHops = new Map();
  for (const r of rows) if (r.kind === 'sbi_directive') { if (!sbiHops.has(r.context_item_id)) sbiHops.set(r.context_item_id, []); sbiHops.get(r.context_item_id).push(r); }
  const sbiRows = [...sbiHops.values()].map((hops) => {
    hops.sort((a, b) => a.depth - b.depth);
    const p = json(hops[0].payload, {}) || {};
    const label = (h) => (h.level === 'co' ? LEVEL_WORDS.co : `${LEVEL_WORDS[h.level] || h.level}: ${h.name}`);
    const field = hops.filter((h) => h.level === 'rm' || h.level === 'dc');
    const bank = hops.filter((h) => h.level !== 'rm' && h.level !== 'dc');
    // the RM and DC agents are a separate chain that receives the topic straight from the top
    const path = bank.map(label).join(' > ') + (field.length ? `; and ${LEVEL_WORDS.co} > ${field.map(label).join(' > ')}` : '');
    return { instruction_id: hops[0].context_item_id, text: p.text || '', level: 'sbi', agent: `SBI (${p.topic || 'directive'}): ${path}`, depth: hops[hops.length - 1].depth, reaches: hops[0].csp_count, note: 'Given at the top and passed down every agent above this CSP.' };
  });
  const plain = rows.filter((r) => r.kind !== 'rollup' && r.kind !== 'sbi_directive').map(row);
  // the last agent on the way down is the CSP's own: it is told its own part, in its own numbers
  const last = new Map();
  for (const r of rows) if (r.kind === 'instruction' && (!last.has(r.context_item_id) || last.get(r.context_item_id).depth < r.depth)) last.set(r.context_item_id, r);
  const csp = require('./breakdown');
  for (const r of last.values()) {
    const p = json(r.payload, {}) || {};
    plain.push({ ...row(r), agent: `CSP: ${cspCode}`, depth: r.depth + 1, reaches: 1, note: csp.noteFor({ level: 'csp', csps: 1, parentLevel: r.level, parentName: r.name, text: p.text, kind: p.directive || 'info', product: p.product, until: p.until, breakdown: p.breakdown }) });
  }
  return [...plain, ...sbiRows, ...rows.filter((r) => r.kind === 'rollup').map(row)];
}

function withdraw(db, { businessId, id, nowMs = Date.now() }) {
  const r = db.prepare("UPDATE context_item SET valid_until = ? WHERE id = ? AND business_id = ? AND kind = 'instruction' AND (valid_until IS NULL OR valid_until > ?)").run(nowMs - 1, id, businessId, nowMs);
  return r.changes === 1 ? { ok: true } : { error: 'No active instruction like that.' };
}

const shape = (c) => {
  const p = json(c.payload, {}) || {};
  return { id: c.id, kind: p.directive || 'info', text: p.text || '', product: p.product || null, until: p.until || null, effect: p.effect || null, at: c.created_at, expires: c.valid_until, by: c.created_by, from: c.from_part ? `${c.from_part} (${c.from_level})` : 'this CSP' };
};

/** Active instructions that apply to one CSP: given at it, or at any part above it. */
function activeFor(db, businessId, cspCode, nowMs = Date.now()) {
  const ids = agentsAbove(db, businessId, cspCode).map((a) => a.id);
  return db.prepare(`SELECT c.id, c.payload, c.created_at, c.valid_until, c.created_by, n.name AS from_part, n.level AS from_level
                       FROM context_item c LEFT JOIN org_node n ON n.id = c.scope_node_id
                      WHERE c.business_id = ? AND c.kind = 'instruction' AND c.valid_from <= ? AND (c.valid_until IS NULL OR c.valid_until >= ?)
                        AND (c.csp_code = ? ${ids.length ? `OR c.scope_node_id IN (${ids.map(() => '?').join(',')})` : ''}) ORDER BY c.created_at DESC`)
    .all(businessId, nowMs, nowMs, cspCode, ...ids).map(shape);
}

/** Active instructions given at one part or one CSP (what the operator sees on that screen). */
function listAt(db, { businessId, nodeId = null, cspCode = null, nowMs = Date.now() }) {
  const rows = db.prepare(`SELECT c.id, c.payload, c.created_at, c.valid_until, c.created_by, n.name AS from_part, n.level AS from_level
                             FROM context_item c LEFT JOIN org_node n ON n.id = c.scope_node_id
                            WHERE c.business_id = ? AND c.kind = 'instruction' AND (c.valid_until IS NULL OR c.valid_until >= ?)
                              AND ${nodeId ? 'c.scope_node_id = ?' : 'c.csp_code = ?'} ORDER BY c.created_at DESC`).all(businessId, nowMs, nodeId || cspCode);
  return rows.map(shape);
}

/** If a hold applies to this CSP, the words to put on the withheld message; otherwise null. */
function heldReason(db, businessId, cspCode, nowMs = Date.now()) {
  const h = activeFor(db, businessId, cspCode, nowMs).find((i) => i.kind === 'hold');
  return h ? `Held by instruction until ${h.until || 'it is withdrawn'}: ${h.text}`.slice(0, 300) : null;
}

/** The product the operator wants this CSP to focus on, or null. */
function focusFor(db, businessId, cspCode, nowMs = Date.now()) {
  const f = activeFor(db, businessId, cspCode, nowMs).find((i) => i.kind === 'focus' && i.product);
  return f ? { product: f.product, text: f.text } : null;
}

/** Called just before a planned nudge is claimed. If a hold applies the nudge is marked withheld and true is returned. Never throws. */
function holdNudge(db, nudgeId, nowMs = Date.now()) {
  try {
    const n = db.prepare(`SELECT n.business_id, n.logic, n.export_shape, m.external_ref FROM nudge n JOIN micro_entrepreneur m ON m.id = n.micro_entrepreneur_id WHERE n.id = ? AND n.status = 'planned'`).get(nudgeId);
    if (!n || n.logic === 'eric' || n.export_shape === 'commission') return false;
    const why = heldReason(db, n.business_id, n.external_ref, nowMs);
    if (!why) return false;
    const done = db.prepare("UPDATE nudge SET status = 'withheld', withheld_reason = 'operator_suppressed', because = ?, updated_at = ? WHERE id = ? AND status = 'planned'").run(why, nowMs, nudgeId).changes === 1;
    if (done) {
      const me = db.prepare('SELECT micro_entrepreneur_id AS id, channel FROM nudge WHERE id = ?').get(nudgeId);
      require('./focusGateway').blocked(db, { businessId: n.business_id, meId: me.id, logic: n.logic || 'planner', audience: 'csp', channel: me.channel === 'email' ? 'email' : me.channel === 'sms' ? 'sms' : me.channel === 'whatsapp' ? 'whatsapp' : 'ai_call', because: why, action: 'held', now: nowMs });
    }
    return done;
  } catch (e) { if (process.env.DEBUG_HOLD) console.error(e); return false; }
}

module.exports = { chainFor, passDown, KINDS, give, applyNow, withdraw, activeFor, listAt, heldReason, focusFor, holdNudge, endOfDay };
