'use strict';

// The one path every logic block (E.Y.E.S, Eric, SARA) sends through, so each message is part of the CSP's own agent record:
//   1. the facts the logic found are saved as context for that CSP's focus agent (context_item),
//   2. what is going to be done is written down (csp_focus_output) with which logic sent it and why,
//   3. the message is sent by the SAME sender, in the SAME way, as before: nothing is held back or changed here,
//   4. the result (sent, failed, or not sent and why) is written against it.
// Writing the record can never stop a message: if the record fails, the message still goes.

const crypto = require('node:crypto');

const DAY_MS = 24 * 3600 * 1000;
const KIND = { eyes: 'inactivity', eric: 'rural_commission_gap', sara: 'scheme_status' };
const VALID_FOR_MS = { eyes: 7 * DAY_MS, eric: 10 * DAY_MS, sara: 2 * DAY_MS };
const BLOCK_REASON = { skipped_no_contact: 'no_contact', skipped_no_consent: 'no_consent', held: 'on hold' };

const newId = () => crypto.randomUUID();
const dayOf = (ms) => new Date(ms + 5.5 * 3600e3).toISOString().slice(0, 10);

function cspCodeOf(db, businessId, meId) {
  const r = db.prepare('SELECT external_ref FROM micro_entrepreneur WHERE id = ? AND business_id = ?').get(meId, businessId);
  return r ? r.external_ref : null;
}

function record(db, o) {
  const code = cspCodeOf(db, o.businessId, o.meId);
  if (!code) return null;
  const plan = db.prepare('SELECT id FROM csp_focus_plan WHERE business_id = ? AND micro_entrepreneur_id = ? AND superseded_by IS NULL ORDER BY version DESC LIMIT 1').get(o.businessId, o.meId);
  const now = o.now || Date.now();
  const ctxId = newId();
  db.prepare(`INSERT INTO context_item (id, business_id, csp_code, source_agent, kind, payload, priority, must_notify, valid_from, valid_until, created_by, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(ctxId, o.businessId, code, o.logic, KIND[o.logic] || o.logic, JSON.stringify({ because: o.because, ...(o.facts || {}) }),
      o.mustNotify && o.mustNotify.length ? 'must_notify' : 'normal', o.mustNotify && o.mustNotify.length ? JSON.stringify(o.mustNotify) : null,
      now, now + (VALID_FOR_MS[o.logic] || DAY_MS), `logic:${o.logic}`, now);
  const outId = newId();
  db.prepare(`INSERT INTO csp_focus_output (id, business_id, plan_id, csp_code, audience, channel, recipient, status, logic, because, context_item_ids, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(outId, o.businessId, plan ? plan.id : null, code, o.audience || 'csp', o.channel, o.recipient || null, o.status || 'planned', o.logic, o.because, JSON.stringify([ctxId]), now);
  return { code, outId, ctxId };
}

/** Sends one message for a logic block, through the CSP's agent record. Returns exactly what send() returns; throws exactly what send() throws. */
async function route(db, o) {
  let rec = null;
  try { rec = record(db, o); } catch { rec = null; }   // a record is never allowed to stop the message
  let result;
  try {
    result = await o.send();
  } catch (err) {
    try { if (rec) db.prepare("UPDATE csp_focus_output SET status = 'failed' WHERE id = ?").run(rec.outId); } catch { /* record only */ }
    throw err;
  }
  try {
    if (rec) {
      const ok = Boolean(result && result.ok);
      db.prepare('UPDATE csp_focus_output SET status = ? WHERE id = ?').run(ok ? 'sent' : 'failed', rec.outId);
      if (ok && o.recipient) db.prepare('INSERT INTO contact_log (business_id, recipient, channel, day, output_id, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(o.businessId, o.recipient, o.channel, dayOf(o.now || Date.now()), rec.outId, o.now || Date.now());
    }
  } catch { /* record only */ }
  return result;
}

/** A message that was not sent (no contact, no consent): written against the CSP's agent with the reason, so it is visible, not silent. */
function blocked(db, o) {
  try {
    const rec = record(db, { ...o, status: 'blocked' });
    if (rec) db.prepare('UPDATE csp_focus_output SET because = ? WHERE id = ?').run(`${o.because} (not sent: ${BLOCK_REASON[o.action] || o.action})`, rec.outId);
  } catch { /* record only */ }
}

// ---- the planner's ordinary nudges ----------------------------------------------------------------------------------------
// A nudge leaves TARA in one of two ways: handed to the rack sender (WhatsApp and email exports) or sent by TARA itself (nudgeSender).
// Either way it is written against the CSP's own agent: the facts it was built on become context, the output says which logic sent it and why.

const LOGIC_OF_SHAPE = { sara_digest: 'sara', eyes_inactive: 'eyes', commission: 'eric', feed: 'feed' };

/** Writes (once per nudge) the context and the output for a nudge. Returns the output id, or null. Never throws. */
function recordNudge(db, nudgeId, { status = 'queued', now = Date.now(), logic: hint = null } = {}) {
  try {
    const n = db.prepare(`SELECT n.*, p.rationale, p.grounded_in, m.external_ref, m.phone_e164, m.email FROM nudge n
                            LEFT JOIN agent_plan p ON p.id = n.agent_plan_id JOIN micro_entrepreneur m ON m.id = n.micro_entrepreneur_id WHERE n.id = ?`).get(nudgeId);
    if (!n) return null;
    const existing = db.prepare('SELECT id FROM csp_focus_output WHERE nudge_id = ?').get(nudgeId);
    if (existing) { if (status) db.prepare('UPDATE csp_focus_output SET status = ? WHERE id = ?').run(status, existing.id); return existing.id; }
    const logic = hint || n.logic || LOGIC_OF_SHAPE[n.export_shape] || 'planner';
    const because = n.because || n.why || n.rationale || 'Planned by the agent';
    let signals = [];
    try { signals = (JSON.parse(n.grounded_in || '[]') || []).map((g) => g && g.label).filter(Boolean); } catch { signals = []; }
    let meta = {};
    try { meta = JSON.parse(n.export_meta || '{}') || {}; } catch { meta = {}; }
    const plan = db.prepare('SELECT id FROM csp_focus_plan WHERE business_id = ? AND micro_entrepreneur_id = ? AND superseded_by IS NULL ORDER BY version DESC LIMIT 1').get(n.business_id, n.micro_entrepreneur_id);
    const ctxId = newId();
    db.prepare(`INSERT INTO context_item (id, business_id, csp_code, source_agent, kind, payload, priority, valid_from, valid_until, created_by, created_at)
                VALUES (?, ?, ?, ?, ?, ?, 'normal', ?, ?, ?, ?)`)
      .run(ctxId, n.business_id, n.external_ref, logic, logic === 'planner' ? 'goal_progress' : (KIND[logic] || logic),
        JSON.stringify({ because, message: n.what, ask: n.cta || null, signals, plan: n.rationale || null, progress: meta.progressValue ?? null, target: meta.targetValue ?? null, product: meta.productName || null, days_left: meta.daysLeft ?? null }),
        now, now + 3 * DAY_MS, `nudge:${nudgeId}`, now);
    const outId = newId();
    db.prepare(`INSERT INTO csp_focus_output (id, business_id, plan_id, csp_code, audience, channel, recipient, status, nudge_id, logic, because, context_item_ids, created_at)
                VALUES (?, ?, ?, ?, 'csp', ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(outId, n.business_id, plan ? plan.id : null, n.external_ref, n.channel === 'email' ? 'email' : n.channel === 'whatsapp' ? 'whatsapp' : n.channel === 'sms' ? 'sms' : 'ai_call',
        n.channel === 'email' ? n.email : n.phone_e164, status, nudgeId, logic, because, JSON.stringify([ctxId]), now);
    db.prepare('UPDATE nudge SET logic = COALESCE(logic, ?), because = COALESCE(because, ?) WHERE id = ?').run(logic, because, nudgeId);
    return outId;
  } catch { return null; }
}

/** TARA's own send of a nudge, through the CSP's agent record. Returns what send() returns; throws what send() throws. */
async function routeNudge(db, nudgeId, { now = Date.now(), logic = null, send }) {
  const outId = recordNudge(db, nudgeId, { status: 'planned', now, logic });
  let result;
  try {
    result = await send();
  } catch (err) {
    try { if (outId) db.prepare("UPDATE csp_focus_output SET status = 'failed' WHERE id = ?").run(outId); } catch { /* record only */ }
    throw err;
  }
  try {
    if (outId) {
      const ok = Boolean(result && result.ok);
      db.prepare('UPDATE csp_focus_output SET status = ? WHERE id = ?').run(ok ? 'sent' : 'failed', outId);
      const o = db.prepare('SELECT business_id, channel, recipient FROM csp_focus_output WHERE id = ?').get(outId);
      if (ok && o && o.recipient) db.prepare('INSERT INTO contact_log (business_id, recipient, channel, day, output_id, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(o.business_id, o.recipient, o.channel, dayOf(now), outId, now);
    }
  } catch { /* record only */ }
  return result;
}

module.exports = { route, blocked, record, recordNudge, routeNudge, KIND };
