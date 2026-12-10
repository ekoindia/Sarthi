'use strict';

// Bridges the Agent Plans track's decisions to this app's own real messaging
// adapters (adapters.js#resolveMessageSender — the same seam the Jobs engine
// already sends real SMTP/WhatsApp through). agent/engine.js only DECIDES a
// Nudge (channel/priority/message) and requires a human "Acknowledge" before
// anything happens; this module is the next step after that click — it never
// picks a Nudge whose AgentPlan isn't acknowledged (human-in-the-loop stays
// intact), and it never re-sends one already attempted (status != 'planned').
//
// WhatsApp: per explicit user request 2026-09-23, WhatsApp sending no
// longer happens through this internal sender at all — the user's own
// external WhatsApp platform now owns that, fed by agent/whatsappExport.js's
// .xlsx hand-off (which claims a planned WhatsApp Nudge as
// 'included_in_export' the same way this module's own claim() would have
// claimed it as 'sent'). Before this change, this module and the export
// were racing for the same 'planned' rows on every hourly tick — the
// internal sender usually won (no Meta template had ever been registered
// for goinfinito, so it just burned every WhatsApp Nudge to 'send_failed'
// before the export ever saw it, real production nudges included). Keeping
// WhatsApp out of SENDABLE_CHANNELS below is what actually stops that race:
// a WhatsApp Nudge now simply stays 'planned' until whatsappExport.js
// claims it. buildWhatsAppContent/whatsappTemplate.js are kept (not
// deleted) as dead code for now, in case the goinfinito path is ever
// reinstated — nothing else references them once this line changes.
//
// Email: per explicit user request (same externalization pattern), email
// sending ALSO no longer happens through this internal sender — a Gmail-
// sending external platform now owns that, fed by agent/emailExport.js's
// .xlsx hand-off, exactly mirroring WhatsApp's move above. channelSettings/
// smtp.js's real SMTP send path and the email branch of adapters.js's
// REAL_SENDERS are kept (not deleted) as dead code for the same reason
// goinfinito/whatsappTemplate.js were — SENDABLE_CHANNELS below is now
// empty, so this module's own send loop never fires for any channel; it's
// kept running (rather than removed outright) only for its other real
// responsibility, nothing currently exercises it until a future channel is
// added back here.
const { resolveMessageSender } = require('../../adapters');
const { buildEmailContentForNudge } = require('./emailTemplate');
const focusDigest = require('../focusDigest/runner');
const ruralCommission = require('../ruralCommission/runner');
const inactivityControl = require('../inactivityControl/runner');

const SENDABLE_CHANNELS = new Set([]);

function loadEmailContext(db, nudge) {
  const goal = db.prepare('SELECT * FROM goal WHERE id = ?').get(nudge.goal_id);
  const me = db.prepare('SELECT * FROM micro_entrepreneur WHERE id = ?').get(nudge.micro_entrepreneur_id);
  const product = goal ? db.prepare('SELECT * FROM product_activity WHERE id = ?').get(goal.product_activity_id) : null;
  const focusPlan = db
    .prepare('SELECT * FROM csp_focus_plan WHERE micro_entrepreneur_id = ? AND superseded_by IS NULL')
    .get(nudge.micro_entrepreneur_id);
  return { goal, me, product, focusPlan };
}

function listSendableNudges(db, businessId) {
  // An empty SENDABLE_CHANNELS (every channel now externalized) would
  // otherwise build the invalid SQL `channel IN ()` — short-circuit instead
  // of ever running that query. Real case today: both 'whatsapp' and
  // 'email' are externalized, so this always returns [] until a future
  // channel is added back to SENDABLE_CHANNELS.
  if (SENDABLE_CHANNELS.size === 0) return [];
  return db
    .prepare(
      `SELECT n.* FROM nudge n
       JOIN agent_plan p ON p.id = n.agent_plan_id
       WHERE n.business_id = ?
         AND n.status = 'planned'
         AND n.channel IN (${[...SENDABLE_CHANNELS].map(() => '?').join(',')})
         AND p.superseded_by IS NULL
         AND p.acknowledged_at IS NOT NULL`
    )
    .all(businessId, ...SENDABLE_CHANNELS);
}

function getRecipientAddress(db, channel, microEntrepreneurId) {
  const me = db.prepare('SELECT email, phone_e164 FROM micro_entrepreneur WHERE id = ?').get(microEntrepreneurId);
  if (!me) return null;
  return channel === 'email' ? me.email : me.phone_e164;
}

// Atomically claims a Nudge for sending: only the process whose UPDATE
// actually flips a row's status away from 'planned' (checked via `changes`,
// not a separate SELECT-then-UPDATE — that gap is exactly what let this
// runner double-send earlier when a manual run and the always-on scheduler
// both read the same 'planned' row before either had committed its result)
// may proceed to call the real messaging adapter for it. Optimistically
// claims as 'sent' up front — corrected to 'send_failed' below if the actual
// send throws — rather than adding a transient 'sending' status, since the
// one property that matters is "no second writer can ever also claim this
// row," which a single atomic UPDATE already guarantees regardless of what
// value it claims with.
function claim(db, nudgeId, now) {
  if (require('../../org/instructions').holdNudge(db, nudgeId, now)) return false;
  const result = db.prepare("UPDATE nudge SET status = 'sent', sent_at = ?, updated_at = ? WHERE id = ? AND status = 'planned'").run(now, now, nudgeId);
  return result.changes === 1;
}

function markFailed(db, nudgeId, error, now) {
  db.prepare("UPDATE nudge SET status = 'send_failed', send_error = ?, updated_at = ? WHERE id = ?").run(error, now, nudgeId);
}

// SARA's real audit trail + learning-loop bookkeeping (jobs/focusDigest/
// runner.js), now driven by a real Nudge send instead of a standalone
// scheduler — see whatsappTemplate.js#buildFocusDigestContent's header for
// why. `meta` is the `focusDigestMeta` a scheme-focus WhatsApp send
// attached to its content; a no-op for every other Nudge.
function recordFocusDigestOutcome(db, businessId, meta, { ok, error, now }) {
  const dayKey = focusDigest.isoDayKey(new Date(now));
  const action = ok ? 'messaged' : 'send_failed';

  // Credit the PRIOR send's variant if real progress moved since then —
  // same signal the standalone loop used, evaluated here instead.
  const prior = focusDigest.findLastAction(db, meta.meId);
  if (prior && prior.action === 'messaged' && prior.variant_key && prior.progress_value_at_send != null) {
    if (meta.progressValueAtSend > prior.progress_value_at_send) {
      focusDigest.bumpStat(db, { businessId, variantKey: prior.variant_key, progressedDelta: 1, now });
    }
  }

  focusDigest.logAction(db, {
    businessId,
    meId: meta.meId,
    dayKey,
    focusProduct: meta.focusProduct,
    action,
    detail: ok ? null : error,
    variantKey: meta.variantKey,
    progressValueAtSend: meta.progressValueAtSend,
    now,
  });
  focusDigest.bumpStat(db, { businessId, variantKey: meta.variantKey, sentDelta: 1, deliveredDelta: ok ? 1 : 0, now });
}

// Eric's real audit trail (jobs/ruralCommission/runner.js), now driven by
// a real Nudge send instead of a standalone scheduler — see
// emailTemplate.js#buildRuralCommissionContent's header for why. `meta` is
// the `ruralCommissionMeta` a total-transactions email attached to its
// content; a no-op for every other Nudge.
function recordRuralCommissionOutcome(db, businessId, meta, { ok, error, now }) {
  ruralCommission.logAction(db, {
    businessId,
    meId: meta.meId,
    monthKey: meta.monthKey,
    phase: meta.phase,
    loginDays: meta.loginDays,
    loginTarget: meta.loginTarget,
    txnCount: meta.txnCount,
    txnTarget: meta.txnTarget,
    eligible: meta.eligible,
    action: ok ? 'messaged' : 'send_failed',
    detail: ok ? null : error,
    now,
  });
}

// E.Y.E.S's real audit trail (jobs/inactivityControl/runner.js), now driven
// by a real Nudge send instead of a direct send inside runInactivityControl
// — see emailTemplate.js#buildInactivityContent's header for why. `meta` is
// the `eyesMeta` an inactivity-checkpoint email attached to its content; a
// no-op for every other Nudge. Reuses inactivityControl's own real
// logAction() (same INSERT the standalone job used to run itself) rather
// than duplicating it — this is purely an audit write: csp_inactivity_state
// (the ladder pointer) stays owned exclusively by runInactivityControl,
// unchanged, which is also solely responsible for DC/RM escalation.
function recordEyesOutcome(db, businessId, meta, { ok, error, now }) {
  inactivityControl.logAction(db, {
    businessId,
    meId: meta.meId,
    checkpointDays: meta.checkpointDays,
    daysInactive: meta.daysInactive,
    action: ok ? 'messaged' : 'send_failed',
    detail: ok ? null : error,
    escalated: meta.escalated,
    now,
  });
}

// runNudgeSender(db, businessId, opts?) -> { attempted, sent, failed, details: [...] }
// `opts.sender` overrides the resolved MessageSender — test-only seam so the
// exact { subject, html } this module builds can be asserted without a live
// SMTP server (this codebase deliberately never mocks nodemailer itself —
// see __tests__/adapters.test.js's header note).
async function runNudgeSender(db, businessId, opts = {}) {
  const now = opts.now || Date.now();
  const sender = opts.sender || resolveMessageSender(db, { businessId });
  const nudges = listSendableNudges(db, businessId);
  const details = [];
  let attempted = 0;
  let sent = 0;
  let failed = 0;

  for (const nudge of nudges) {
    if (!claim(db, nudge.id, now)) {
      // Lost the race to another concurrent run (manual + scheduler, or two
      // overlapping ticks) — it already claimed this nudge; do not send.
      continue;
    }
    attempted += 1;

    const to = getRecipientAddress(db, nudge.channel, nudge.micro_entrepreneur_id);
    if (!to) {
      markFailed(db, nudge.id, `no ${nudge.channel === 'email' ? 'email' : 'phone'} on file for this partner`, now);
      failed += 1;
      details.push({ nudge_id: nudge.id, status: 'send_failed', error: 'no contact address on file' });
      continue;
    }

    let sendInput;
    let focusDigestMeta = null;
    let ruralCommissionMeta = null;
    let eyesMeta = null;
    if (nudge.channel === 'email') {
      const { goal, me, product, focusPlan } = loadEmailContext(db, nudge);
      if (!goal || !me) {
        markFailed(db, nudge.id, 'goal or partner record missing at send time', now);
        failed += 1;
        details.push({ nudge_id: nudge.id, status: 'send_failed', error: 'goal or partner record missing' });
        continue;
      }
      const email = buildEmailContentForNudge(db, businessId, { me, goal, product, nudge, focusPlan }, new Date(now));
      ruralCommissionMeta = email.ruralCommissionMeta || null;
      eyesMeta = email.eyesMeta || null;
      sendInput = { channel: nudge.channel, to, template: email.text, subject: email.subject, html: email.html };
    } else {
      // Unreachable for 'whatsapp' now (SENDABLE_CHANNELS above excludes
      // it — see this file's header) — kept only for 'sms'/'call', which
      // were never wired to a real provider and have always fallen through
      // to this same freeform nudge.what/cta body.
      const body = nudge.cta ? `${nudge.what}\n\n${nudge.cta}` : nudge.what;
      sendInput = { channel: nudge.channel, to, template: body };
    }

    try {
      const result = await require('../../org/focusGateway').routeNudge(db, nudge.id, { now, logic: eyesMeta ? 'eyes' : ruralCommissionMeta ? 'eric' : focusDigestMeta ? 'sara' : null, send: () => sender.send(sendInput) });
      if (!result || !result.ok) throw new Error('sender reported failure');
      sent += 1;
      details.push({ nudge_id: nudge.id, status: 'sent' });
      if (focusDigestMeta) recordFocusDigestOutcome(db, businessId, focusDigestMeta, { ok: true, now });
      if (ruralCommissionMeta) recordRuralCommissionOutcome(db, businessId, ruralCommissionMeta, { ok: true, now });
      if (eyesMeta) recordEyesOutcome(db, businessId, eyesMeta, { ok: true, now });
    } catch (err) {
      markFailed(db, nudge.id, err.message, now);
      failed += 1;
      details.push({ nudge_id: nudge.id, status: 'send_failed', error: err.message });
      if (focusDigestMeta) recordFocusDigestOutcome(db, businessId, focusDigestMeta, { ok: false, error: err.message, now });
      if (ruralCommissionMeta) recordRuralCommissionOutcome(db, businessId, ruralCommissionMeta, { ok: false, error: err.message, now });
      if (eyesMeta) recordEyesOutcome(db, businessId, eyesMeta, { ok: false, error: err.message, now });
    }
  }

  return { attempted, sent, failed, details };
}

module.exports = { runNudgeSender, SENDABLE_CHANNELS, recordFocusDigestOutcome, recordRuralCommissionOutcome, recordEyesOutcome };
