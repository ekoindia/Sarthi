'use strict';

// "E.Y.E.S" — Inactivity Control, as described in the customer's own
// growth-inputs report: "Holds network inactivity below 2% of CSPs. Tracks
// inactive CSPs daily with memory checkpoints ... messages the CSP,
// intimates the link branch and RM, and escalates to higher authority if
// no change is observed." This is a faithful, real-data build of that
// description, not a stub:
//
// Checkpoint ladder and escalation timing, per explicit user request
// 2026-09-04 (drastically shortened from the report's original 3/7/15/
// 30/60/90 — DC/RM now hear about it far sooner than the original month-plus
// ladder): 3 days -> CSP-facing message only; 5 days -> also escalate to the
// District Coordinator; 7 days -> escalate to BOTH the DC and the RM.
//
// Called directly from jobs/agentSweep/runner.js right after each
// business's daily sweep — no separate scheduler of its own, per explicit
// user request 2026-08-27 ("fold everything in agent sweep only"). Its own
// real audit trail (csp_inactivity_action, csp_inactivity_escalation) is
// unchanged; only the trigger moved.
//
//   - "Days inactive" is real, but NOT simply goal.progress_updated_at —
//     found live 2026-08-27: Sheet Sync re-writes an absolute achievement
//     reading for EVERY CSP on every daily sync run regardless of whether
//     that CSP's real number changed (jobs/sheetSync/runner.js), which
//     bumps progress_updated_at for the whole roster every single day. On
//     the real dataset that made every one of 477 CSPs read "0 days
//     inactive" — a signal that would never have fired, ever, while
//     claiming to work. This instead walks the real progress_event ledger
//     and finds each CSP's most recent GENUINE change: a 'delta' event
//     with a nonzero value, or an 'absolute' reading that actually differs
//     from the immediately preceding one for that Goal (SQL window
//     function, one pass, no N+1). A sync that re-reports an unchanged
//     number is correctly invisible to this — real business inactivity,
//     not sync-noise, is what drives the checkpoint ladder.
//   - Checkpoints fire at most once per real inactivity episode: a CSP who
//     returns to activity (days_inactive < 3) has their checkpoint pointer
//     cleared, so the NEXT time they go quiet the ladder starts over,
//     rather than a stale high-water mark silently suppressing every
//     future message.
//   - "Messages the CSP" is a real send through the same messaging seam
//     Nudge Sender uses (adapters.js#resolveMessageSender) — email only for
//     now (no WhatsApp template has been registered for this message
//     shape); a CSP with no email on file or no email consent is recorded
//     as skipped, never silently dropped.
//   - "Intimates the link branch and RM" and "escalates to higher
//     authority" — real escalation contacts (DC/RM), fetched live off the
//     same real sheet this business's Sheet Sync already reads. 5-day
//     checkpoints escalate to the DC; 7-day checkpoints escalate to BOTH
//     the DC and the RM at once (not "DC first, then RM later" — the report's
//     original ladder had room for that gradual step-up, this compressed one
//     doesn't). Flagged `escalated=1` in the real audit log below either way,
//     which the dashboard surfaces as a real "needs a human" queue.

const { resolveMessageSender } = require('../../adapters');
const gateway = require('../../org/focusGateway');
const { fetch: fetchGoogleSheet } = require('../playbooks/dataSources/googleSheetSource');
const { createSecretStore } = require('../../settings/secrets');
const { makeYielder } = require('../../agent/yield');

const CHECKPOINTS = [3, 5, 7];
const DAY_MS = 24 * 60 * 60 * 1000;
const ESCALATION_THRESHOLD_DAYS = 5;

// Which real human(s) a given checkpoint escalates to — 5 days: DC only;
// 7 days: DC and RM together. Never fires below 5 (the CHECKPOINTS/
// ESCALATION_THRESHOLD_DAYS gate above already guarantees that).
function escalationTargetsFor(checkpointDays) {
  if (checkpointDays >= 7) return ['dc', 'rm'];
  if (checkpointDays >= 5) return ['dc'];
  return [];
}

let _secretStore = null;
function getSecretStore() {
  if (!_secretStore) _secretStore = createSecretStore();
  return _secretStore;
}

// The District Coordinator and the RM of every CSP, from TARA's own hierarchy (csp_org says which DC and RM a CSP sits under, org_contact holds their name, mobile and email,
// both refreshed by the daily source sync). The old way read a Google Sheet by column titles ("CSP Code", "Email ID DC" ...); the sheet's columns have since changed, so it
// found nobody and every escalation was skipped. Returns a Map keyed by the CSP code -> { dcName, dcEmail, dcMobile, rmName, rmEmail, rmMobile }, and never throws.
async function fetchEscalationContacts(db, businessId) {
  const map = new Map();
  let rows = [];
  try {
    rows = db.prepare(
      `SELECT o.csp_code AS code,
              d.name AS dc_name, d.email AS dc_email, d.mobile AS dc_mobile,
              r.name AS rm_name, r.email AS rm_email, r.mobile AS rm_mobile
         FROM csp_org o
         LEFT JOIN org_contact d ON d.node_id = o.dc_id AND d.role = 'dc'
         LEFT JOIN org_contact r ON r.node_id = o.rm_id AND r.role = 'rm'
        WHERE o.business_id = ?`
    ).all(businessId);
  } catch { rows = []; }
  const clean = (v) => (v == null || String(v).trim() === '' ? null : String(v).trim());
  for (const r of rows) {
    map.set(String(r.code).trim(), {
      dcName: clean(r.dc_name), dcEmail: clean(r.dc_email), dcMobile: clean(r.dc_mobile),
      rmName: clean(r.rm_name), rmEmail: clean(r.rm_email), rmMobile: clean(r.rm_mobile),
    });
  }
  return map;
}

/** a mobile number as the WhatsApp sender needs it: digits only, with the country code 91 */
function toWhatsAppNumber(raw) {
  const d = String(raw || '').replace(/\D/g, '');
  if (d.length === 10) return `91${d}`;
  if (d.length === 12 && d.startsWith('91')) return d;
  if (d.length === 11 && d.startsWith('0')) return `91${d.slice(1)}`;
  return null;
}

function logEscalation(db, { businessId, meId, checkpointDays, escalatedTo, contactName, contactEmail, action, detail, now }) {
  const crypto = require('node:crypto');
  db.prepare(
    `INSERT INTO csp_inactivity_escalation (
      id, business_id, micro_entrepreneur_id, checkpoint_days, escalated_to, contact_name, contact_email, action, detail, created_at, created_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'system:eyes-agent')`
  ).run(crypto.randomUUID(), businessId, meId, checkpointDays, escalatedTo, contactName || null, contactEmail || null, action, detail || null, now);
}

function buildEscalationEmail(me, daysInactive, checkpointDays, escalatedTo, contactName) {
  const roleLabel = escalatedTo === 'dc' ? 'डिस्ट्रिक्ट कोऑर्डिनेटर' : 'रिलेशनशिप मैनेजर';
  const greeting = contactName ? `${contactName} जी` : `${roleLabel} जी`;
  const subject = `${me.full_name} (${me.external_ref}) — ${daysInactive} दिन से inactive, कृपया संपर्क करें`;
  const bodyLine = `${greeting},\n\n${me.full_name} जी (CSP Code: ${me.external_ref}) का outlet पिछले ${daysInactive} दिनों से inactive है — अब तक कोई transaction नहीं हुआ। कृपया उनसे संपर्क करके स्थिति समझें और ज़रूरी सहायता प्रदान करें।`;
  const text = `${subject}\n\n${bodyLine}`;
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#1a1613;line-height:1.6;padding:16px">
    <p style="margin:0 0 10px">${subject}</p>
    <p style="margin:0;white-space:pre-line">${bodyLine}</p>
  </div>`;
  return { subject, text, html };
}

// One real escalation attempt for a single CSP, to a single target (`dc` or
// `rm`) already decided by escalationTargetsFor() — a 7-day checkpoint calls
// this twice, once per target, so DC and RM each get their own real,
// independently-tracked send/skip/fail outcome. A missing contact (blank
// cell in the real sheet) is recorded as skipped, never silently dropped or
// guessed at.
async function escalate(db, { businessId, me, daysInactive, checkpointDays, escalatedTo, contacts, now }) {
  const contact = contacts.get(me.external_ref);
  const mobileRaw = escalatedTo === 'dc' ? contact && contact.dcMobile : contact && contact.rmMobile;
  const email = escalatedTo === 'dc' ? contact && contact.dcEmail : contact && contact.rmEmail;
  const name = escalatedTo === 'dc' ? contact && contact.dcName : contact && contact.rmName;
  const mobile = toWhatsAppNumber(mobileRaw);
  const who = escalatedTo === 'dc' ? 'District Coordinator' : 'RM';

  let action;
  let detail = null;
  const eyesBase = { businessId, meId: me.me_id, logic: 'eyes', audience: escalatedTo, channel: 'whatsapp', recipient: mobile || null, now, mustNotify: [escalatedTo],
    because: `${daysInactive} days with no transaction (step ${checkpointDays}): the ${who}${name ? ` (${name})` : ''} is told`,
    facts: { days_inactive: daysInactive, checkpoint_days: checkpointDays, told: escalatedTo, told_name: name || null } };
  if (!mobile) {
    // Not guessed and not faked: with no usable mobile number the alert cannot go out on WhatsApp, and it is written down as not sent, with the reason.
    action = 'skipped_no_contact';
    detail = mobileRaw ? `the ${who}'s mobile number "${mobileRaw}" is not a valid Indian mobile number` : `no mobile number on file for the ${who}${name ? ` (${name})` : ''}${email ? ' (an email is on file, but alerts go by WhatsApp)' : ''}`;
    gateway.blocked(db, { ...eyesBase, channel: 'whatsapp', action });
  } else {
    // Handed to the rack WhatsApp sender, exactly as a nudge is: a row it claims on its next run and sends with the approved template.
    try {
      const day = new Date(now + 5.5 * 3600e3).toISOString().slice(0, 10);
      const ins = db.prepare(
        `INSERT OR IGNORE INTO staff_alert (id, business_id, csp_code, csp_name, audience, contact_name, mobile, days_inactive, checkpoint_days, day, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?)`
      ).run(require('node:crypto').randomUUID(), businessId, me.external_ref, me.full_name, escalatedTo, name || null, mobile, daysInactive, checkpointDays, day, now);
      if (ins.changes === 1) gateway.record(db, { ...eyesBase, status: 'queued' });
      action = 'messaged';
      detail = ins.changes === 1 ? `WhatsApp to ${name || who} (${mobile}) handed to the sender` : 'already queued today';
    } catch (err) {
      action = 'send_failed';
      detail = err.message;
    }
  }

  logEscalation(db, { businessId, meId: me.me_id, checkpointDays, escalatedTo, contactName: name, contactEmail: email, action, detail, now });
  return action;
}

function daysBetween(fromMs, toMs) {
  return Math.floor((toMs - fromMs) / DAY_MS);
}

// Real date of ONE CSP's most recent GENUINE progress_event change — same
// window-function logic as listActiveCspsWithLastActivity below, scoped to
// a single meId so checkNewCheckpoint() (used from planner.js's preview and
// nudgeSender's real-send content builder, once PER GOAL BEING PLANNED) never
// has to scan the whole business's roster just to check one CSP.
function lastRealActivityOn(db, meId) {
  const row = db
    .prepare(
      `WITH ordered AS (
         SELECT pe.occurred_on, pe.value, pe.value_kind,
                LAG(pe.value) OVER (PARTITION BY pe.goal_id ORDER BY pe.recorded_at) AS prev_value
         FROM progress_event pe
         JOIN goal g ON g.id = pe.goal_id AND g.status = 'active' AND g.deleted_at IS NULL
         WHERE pe.superseded_at IS NULL AND pe.deleted_at IS NULL AND pe.micro_entrepreneur_id = ?
       )
       SELECT MAX(occurred_on) AS last_real_activity_on
       FROM ordered
       WHERE (value_kind = 'delta' AND value != 0)
          OR (value_kind = 'absolute' AND (prev_value IS NULL OR value != prev_value))`
    )
    .get(meId);
  return row ? row.last_real_activity_on : null;
}

// Read-only version of the checkpoint-crossing check inside
// runInactivityControl's own loop below — callable from planner.js's Plan
// preview and nudgeSender's real-send content builder without mutating
// anything (csp_inactivity_state stays owned exclusively by
// runInactivityControl itself). Returns null when this ME isn't inactive
// enough yet, or has already been checkpointed at this tier or higher.
function checkNewCheckpoint(db, meId, now) {
  const lastActivityOn = lastRealActivityOn(db, meId);
  if (!lastActivityOn) return null;
  const daysInactive = daysBetween(Date.parse(`${lastActivityOn}T00:00:00Z`), now);
  if (daysInactive < CHECKPOINTS[0]) return null;
  const state = getState(db, meId);
  const checkpointDays = highestNewCheckpoint(daysInactive, state ? state.last_checkpoint_days : null);
  if (checkpointDays == null) return null;
  return { daysInactive, checkpointDays };
}

// One row per active CSP with at least one active Goal, and the real date
// of their most recent GENUINE progress_event change — not merely the most
// recent sync touch (see header note above). `last_real_activity_on` is a
// DATE string ('YYYY-MM-DD') since progress_event.occurred_on is a date,
// not a timestamp; null when this CSP has no progress_event history yet
// (nothing to judge inactivity against).
function listActiveCspsWithLastActivity(db, businessId) {
  return db
    .prepare(
      `WITH ordered AS (
         SELECT pe.micro_entrepreneur_id AS me_id, pe.occurred_on, pe.value, pe.value_kind,
                LAG(pe.value) OVER (PARTITION BY pe.goal_id ORDER BY pe.recorded_at) AS prev_value
         FROM progress_event pe
         JOIN goal g ON g.id = pe.goal_id AND g.status = 'active' AND g.deleted_at IS NULL
         WHERE pe.superseded_at IS NULL AND pe.deleted_at IS NULL AND pe.business_id = ?
       ),
       real_activity AS (
         SELECT me_id, MAX(occurred_on) AS last_real_activity_on
         FROM ordered
         WHERE (value_kind = 'delta' AND value != 0)
            OR (value_kind = 'absolute' AND (prev_value IS NULL OR value != prev_value))
         GROUP BY me_id
       )
       SELECT me.id AS me_id, me.full_name, me.email, me.email_opt_in, me.tier, me.external_ref,
              ra.last_real_activity_on
       FROM micro_entrepreneur me
       JOIN goal g ON g.micro_entrepreneur_id = me.id AND g.status = 'active' AND g.deleted_at IS NULL
       LEFT JOIN real_activity ra ON ra.me_id = me.id
       WHERE me.business_id = ? AND me.status = 'active' AND me.deleted_at IS NULL
       GROUP BY me.id`
    )
    .all(businessId, businessId);
}

function getState(db, meId) {
  return db.prepare('SELECT * FROM csp_inactivity_state WHERE micro_entrepreneur_id = ?').get(meId);
}

function upsertState(db, { meId, businessId, checkpointDays, now }) {
  db.prepare(
    `INSERT INTO csp_inactivity_state (micro_entrepreneur_id, business_id, last_checkpoint_days, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(micro_entrepreneur_id) DO UPDATE SET last_checkpoint_days = excluded.last_checkpoint_days, updated_at = excluded.updated_at`
  ).run(meId, businessId, checkpointDays, now);
}

function logAction(db, { businessId, meId, checkpointDays, daysInactive, action, detail, escalated, now }) {
  const crypto = require('node:crypto');
  db.prepare(
    `INSERT INTO csp_inactivity_action (
      id, business_id, micro_entrepreneur_id, checkpoint_days, days_inactive, action, detail, escalated, created_at, created_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'system:eyes-agent')`
  ).run(crypto.randomUUID(), businessId, meId, checkpointDays, daysInactive, action, detail || null, escalated ? 1 : 0, now);
}

// Highest checkpoint tier a CSP has newly crossed since their last recorded
// checkpoint (or since the start of this inactivity episode, if none yet).
function highestNewCheckpoint(daysInactive, lastCheckpointDays) {
  let highest = null;
  for (const c of CHECKPOINTS) {
    if (daysInactive >= c && (lastCheckpointDays == null || c > lastCheckpointDays)) highest = c;
  }
  return highest;
}

function buildInactivityEmail(me, daysInactive, checkpointDays) {
  const firmer = checkpointDays >= 30;
  const subject = firmer
    ? `${me.full_name} जी, ${daysInactive} दिन से कोई transaction नहीं हुआ है`
    : `${me.full_name} जी, आपका outlet ${daysInactive} दिन से inactive है`;
  const bodyLine = firmer
    ? `आपके outlet पर पिछले ${daysInactive} दिनों में कोई activity नहीं आई है — इससे आपकी कमाई और आपके outlet की स्थिति दोनों पर असर पड़ रहा है। कृपया आज ही कम से कम एक transaction करें, या हमें कॉल करके बताएं कि क्या दिक्कत आ रही है।`
    : `आपके outlet पर पिछले ${daysInactive} दिनों से कोई transaction दर्ज नहीं हुआ है। बस एक छोटी शुरुआत — आज कोई भी transaction करें और अपने ग्राहकों को याद दिलाएं कि आप उनकी सेवा में हैं।`;
  const text = `${subject}\n\n${bodyLine}`;
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#1a1613;line-height:1.6;padding:16px">
    <p style="margin:0 0 10px">${subject}</p>
    <p style="margin:0">${bodyLine}</p>
  </div>`;
  return { subject, text, html };
}

// The CSP-facing checkpoint email itself is no longer sent from here — per
// explicit user request 2026-09-07 (the same real move SARA/Eric already
// went through 2026-08-27), it's sent through the real agent_plan/nudge
// pipeline instead: planner.js's buildPlanPreviewOverride() shows the real
// content in the Plan a human would review, nudgeSender's emailTemplate.js
// #buildInactivityContent re-derives it at real send time using
// checkNewCheckpoint() above, and nudgeSender's own recordEyesOutcome()
// writes the real csp_inactivity_action row once the send actually
// succeeds or fails — never here anymore. What DOES stay here, synchronous
// and unchanged: advancing csp_inactivity_state.last_checkpoint_days (the
// ladder-tracking pointer the Plan preview and the real send both read),
// and DC/RM escalation — which genuinely cannot go through agent_plan (no
// Goal, no micro_entrepreneur_id recipient) and stays exactly as it was.
async function runInactivityControl(db, businessId, { now = Date.now(), sender, escalationContacts } = {}) {
  const csps = listActiveCspsWithLastActivity(db, businessId);
  const messageSender = sender || resolveMessageSender(db, { businessId });
  // Fetched at most once per real run, and only if this run actually hits a
  // real escalation — most runs never do, so most runs never touch the
  // Google Sheets API at all. `escalationContacts` is a test-only override
  // (a plain Map) so tests never need a live sheet.
  let contactsPromise = escalationContacts ? Promise.resolve(escalationContacts) : null;
  const getContacts = () => {
    if (!contactsPromise) contactsPromise = fetchEscalationContacts(db, businessId);
    return contactsPromise;
  };

  let checked = 0;
  let escalated = 0;
  let rearmed = 0;

  const pause = makeYielder(); // lets the web server in between CSPs; see agent/yield.js
  for (const me of csps) {
    await pause();
    if (!me.last_real_activity_on) continue; // no real progress_event history yet — nothing to measure
    checked += 1;
    const lastActivityMs = Date.parse(`${me.last_real_activity_on}T00:00:00Z`);
    const daysInactive = daysBetween(lastActivityMs, now);
    const state = getState(db, me.me_id);
    const lastCheckpoint = state ? state.last_checkpoint_days : null;

    if (daysInactive < CHECKPOINTS[0]) {
      // Real activity resumed — clear the pointer so the next quiet
      // episode starts its own checkpoint ladder instead of being
      // silently suppressed by a stale high-water mark.
      if (lastCheckpoint != null) {
        upsertState(db, { meId: me.me_id, businessId, checkpointDays: null, now });
        rearmed += 1;
      }
      continue;
    }

    const newCheckpoint = highestNewCheckpoint(daysInactive, lastCheckpoint);
    if (newCheckpoint == null) continue; // already checkpointed at this tier or higher

    const isEscalation = newCheckpoint >= ESCALATION_THRESHOLD_DAYS;
    if (isEscalation) {
      escalated += 1;
      const contacts = await getContacts();
      // 7-day checkpoint: BOTH dc and rm, one real independent send each —
      // never a single email addressed to both.
      for (const target of escalationTargetsFor(newCheckpoint)) {
        await escalate(db, { businessId, me, daysInactive, checkpointDays: newCheckpoint, escalatedTo: target, contacts, now });
      }
    }
    upsertState(db, { meId: me.me_id, businessId, checkpointDays: newCheckpoint, now });
  }

  return { checked, escalated, rearmed };
}

module.exports = {
  runInactivityControl,
  listActiveCspsWithLastActivity,
  checkNewCheckpoint,
  highestNewCheckpoint,
  escalationTargetsFor,
  fetchEscalationContacts,
  escalate,
  toWhatsAppNumber,
  logAction,
  buildInactivityEmail,
  buildEscalationEmail,
  CHECKPOINTS,
  ESCALATION_THRESHOLD_DAYS,
};
