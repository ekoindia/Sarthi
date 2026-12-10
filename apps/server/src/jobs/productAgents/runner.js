'use strict';

// Runs the product agents once for a business, lets the chief rank their decisions against each other, saves them, and measures the ones from a week ago.
//
// The chief is where the agents compete for the same scarce things:
//   - the RM call capacity (150 calls a day across the three RMs),
//   - one themed WhatsApp per CSP per day (so only the best WhatsApp decision goes ahead),
//   - one AI-call campaign at a time.
// A decision that loses is kept as 'deferred' with the reason, so the owner can see what was not done and why.
// Nothing here sends a message or places a call. A decision stays 'proposed' until the owner approves it.

const crypto = require('node:crypto');
const calendar = require('../rmPlan/calendar');
const businessSettings = require('../../businessSettings/store');
const agents = require('./agents');
const feed = require('../agentFeed/feed');

const istDate = (ms) => new Date(ms + 5.5 * 3600e3).toISOString().slice(0, 10);

function chief(decisions, { rmCapacity = agents.RM_CALL_CAPACITY } = {}) {
  const ranked = [...decisions].sort((a, b) => b.score - a.score);
  let rmLeft = rmCapacity;
  let waTaken = false;
  let aiTaken = false;
  for (const d of ranked) {
    d.status = 'proposed';
    if (d.kind === 'hold' || d.kind === 'escalate') continue;
    const n = d.audience_size || (d.audience ? d.audience.length : 0);
    if (d.kind === 'rm_calls') {
      if (rmLeft <= 0) { d.status = 'deferred'; d.reasoning.push('Deferred: the RMs\' call capacity for the day is already taken by higher-value decisions.'); continue; }
      const take = Math.min(n, rmLeft);
      if (take < n) { d.reasoning.push(`The chief trimmed this to the first ${take} CSPs: only ${rmLeft} RM calls were left in the day's capacity.`); d.audience = (d.audience || []).slice(0, take); d.audience_size = take; }
      rmLeft -= take;
    } else if (d.kind === 'whatsapp_push') {
      if (waTaken) { d.status = 'deferred'; d.reasoning.push('Deferred: a CSP gets one themed WhatsApp a day, and a higher-value one is already proposed.'); continue; }
      waTaken = true;
    } else if (d.kind === 'ai_calls') {
      if (aiTaken) { d.status = 'deferred'; d.reasoning.push('Deferred: only one AI-call campaign runs at a time, and a higher-value one is already proposed.'); continue; }
      aiTaken = true;
    }
  }
  return ranked;
}

function runProductAgents(db, { businessId, nowMs = Date.now() }) {
  const today = istDate(nowMs);
  const holidays = new Map(db.prepare('SELECT date, name FROM working_holiday WHERE business_id = ?').all(businessId).map((r) => [r.date, r.name]));
  const ctx = { today, holidays, rmCapacity: agents.RM_CALL_CAPACITY, goalInr: businessSettings.monthlyGoal(db, businessId) };

  const raw = [];
  for (const s of agents.SCHEMES) {
    try { const d = agents.schemeAgent(db, businessId, s, ctx); if (d) raw.push(d); } catch (e) { console.error('[productAgents]', s.key, e.message); } // eslint-disable-line no-console
  }
  for (const fn of [() => agents.leverAgent(db, businessId, ctx), () => agents.paceAgent(db, businessId, ctx)]) {
    try { const d = fn(); if (d) raw.push(d); } catch (e) { console.error('[productAgents]', e.message); } // eslint-disable-line no-console
  }
  for (const d of raw) d.audience_size = d.audience_size || (d.audience ? d.audience.length : 0);
  const decided = chief(raw, { rmCapacity: ctx.rmCapacity });

  // One decision per agent per day: running again the same day replaces a decision still 'proposed' or 'deferred', but never one the owner has already acted on.
  const sel = db.prepare('SELECT id, status FROM agent_decision WHERE business_id = ? AND agent_key = ? AND day = ?');
  const ins = db.prepare(
    `INSERT INTO agent_decision (id, business_id, agent_key, day, kind, title, audience_size, expected_units, score, reasoning, action, status, baseline, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const del = db.prepare('DELETE FROM agent_decision WHERE id = ?');
  let saved = 0;
  db.exec('BEGIN');
  try {
    for (const d of decided) {
      const prev = sel.get(businessId, d.agent_key, today);
      if (prev && !['proposed', 'deferred'].includes(prev.status)) continue;
      if (prev) del.run(prev.id);
      const baseline = d.audience && d.audience.length ? JSON.stringify(Object.fromEntries(d.audience.map((a) => [a.ref, a.remaining]))) : null;
      ins.run(crypto.randomUUID(), businessId, d.agent_key, today, d.kind, d.title, d.audience_size, d.expected_units, d.score, JSON.stringify(d.reasoning), JSON.stringify(d.action), d.status, baseline, nowMs);
      saved += 1;
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  const measured = measureOld(db, { businessId, nowMs });
  return { day: today, decisions: saved, measured };
}

// What happened to the CSPs a decision reached? Seven days after it was carried out, count how many more sales they made, and keep it:
// the agents use it next time to replace their starting assumptions.
function measureOld(db, { businessId, nowMs = Date.now() }) {
  const cutoff = istDate(nowMs - 7 * 86400e3);
  const rows = db.prepare("SELECT id, agent_key, baseline FROM agent_decision WHERE business_id = ? AND status = 'executed' AND day <= ? AND baseline IS NOT NULL").all(businessId, cutoff);
  let n = 0;
  for (const r of rows) {
    const ref = r.agent_key.startsWith('scheme_') ? r.agent_key.slice(7) : null;
    if (!ref) continue;
    const base = JSON.parse(r.baseline);
    const q = db.prepare(
      `SELECT me.external_ref AS ref, g.target_value - g.progress_value AS remaining
         FROM goal g JOIN product_activity pa ON pa.id = g.product_activity_id JOIN micro_entrepreneur me ON me.id = g.micro_entrepreneur_id
        WHERE g.business_id = ? AND g.status = 'active' AND g.deleted_at IS NULL AND pa.external_ref = ?`
    ).all(businessId, ref);
    const now = new Map(q.map((x) => [x.ref, Math.max(0, x.remaining)]));
    let added = 0;
    for (const [code, was] of Object.entries(base)) if (now.has(code)) added += Math.max(0, was - now.get(code));
    db.prepare("UPDATE agent_decision SET status = 'measured', outcome = ? WHERE id = ?").run(JSON.stringify({ units_added: added, measured_on: istDate(nowMs) }), r.id);
    n += 1;
  }
  return n;
}

// The owner's answer to a proposal. Approving does not send anything by itself: it marks the decision as cleared, and carrying it out is a separate step.
function decide(db, { businessId, id, action, nowMs = Date.now() }) {
  const row = db.prepare('SELECT id, status FROM agent_decision WHERE id = ? AND business_id = ?').get(id, businessId);
  if (!row) return { status: 404, body: { error: { code: 'not_found', message: 'No such decision.' } } };
  if (!['proposed', 'deferred'].includes(row.status)) return { status: 409, body: { error: { code: 'already_decided', message: `This decision is already ${row.status}.` } } };
  const next = action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : null;
  if (!next) return { status: 422, body: { error: { code: 'validation_error', message: "action must be 'approve' or 'reject'." } } };
  db.prepare('UPDATE agent_decision SET status = ?, decided_at = ? WHERE id = ?').run(next, nowMs, id);
  const done = next === 'approved' ? execute(db, { businessId, id, nowMs }) : null;
  return { status: 200, body: { id, status: done ? done.status : next, ...(done ? { executed: done.what } : {}) } };
}

// Carries out what the owner approved, using the queues TARA already has, and says plainly what it did.
//   whatsapp_push -> the owner-fed message queue (shape 'feed'): the exact text on the approval card goes to the audience through the existing WhatsApp hand-off.
//   rm_calls      -> the RM plan: from its next build the named CSPs are on the RMs' lists with the agent's reason (see directives.js). Today's list is not rebuilt, so RMs' marks are never lost.
//   ai_calls      -> stays 'approved': there is no AI-call campaign set up to put them in, and it will say so rather than pretend.
//   hold / escalate -> acknowledged.
function execute(db, { businessId, id, nowMs }) {
  const d = db.prepare('SELECT * FROM agent_decision WHERE id = ?').get(id);
  const action = JSON.parse(d.action);
  const base = d.baseline ? JSON.parse(d.baseline) : {};
  const refs = Object.keys(base);
  const mark = (status, what) => {
    action.executed = { what, at: nowMs };
    db.prepare('UPDATE agent_decision SET status = ?, action = ? WHERE id = ?').run(status, JSON.stringify(action), id);
    return { status, what };
  };
  if (d.kind === 'whatsapp_push' && action.message && refs.length) {
    const ids = db.prepare(`SELECT id FROM micro_entrepreneur WHERE business_id = ? AND deleted_at IS NULL AND status = 'active' AND external_ref IN (${refs.map(() => '?').join(',')})`).all(businessId, ...refs).map((r) => r.id);
    const r = feed.createFeed(db, { businessId, message: action.message, meIds: ids, actor: `agent:${d.agent_key}`, nowMs });
    if (r.error) return mark('approved', `could not queue the message: ${r.error}`);
    return mark('executed', `queued the message for ${ids.length} CSPs in the WhatsApp feed; it goes out with the next WhatsApp send`);
  }
  if (d.kind === 'rm_calls' && refs.length) return mark('executed', `${refs.length} CSPs will be on the RMs' call lists from the next plan build, each with the reason`);
  if (d.kind === 'ai_calls') return mark('approved', 'waiting: no AI-call campaign is set up to put these CSPs in');
  if (d.kind === 'hold' || d.kind === 'escalate') return mark('executed', 'acknowledged');
  return mark('approved', 'nothing to carry out yet');
}

function listDecisions(db, businessId, day) {
  const d = day || db.prepare('SELECT MAX(day) AS d FROM agent_decision WHERE business_id = ?').get(businessId).d;
  if (!d) return { day: null, decisions: [] };
  const rows = db.prepare('SELECT id, agent_key, day, kind, title, audience_size, expected_units, score, reasoning, action, status, outcome, created_at FROM agent_decision WHERE business_id = ? AND day = ? ORDER BY score DESC').all(businessId, d);
  return { day: d, decisions: rows.map((r) => ({ ...r, reasoning: JSON.parse(r.reasoning), action: JSON.parse(r.action), outcome: r.outcome ? JSON.parse(r.outcome) : null })) };
}

module.exports = { runProductAgents, chief, measureOld, decide, execute, listDecisions, calendar };
