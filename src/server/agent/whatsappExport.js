'use strict';

const consent = require('../consent/store');

// Per explicit user request 2026-09-23: WhatsApp sending itself now happens
// through the user's own external WhatsApp API/platform, not TARA's own
// goinfinito/Meta-template send path (whatsappTemplate.js). This module is
// the hand-off point — it turns today's real, acknowledged, WhatsApp-channel
// Nudges into a real name/phone/message row set, ready for an operator to
// download as .xlsx and feed into that external platform.
//
// Reuses buildEmailContentForNudge's own `text` (the same plain-Hindi
// wording the email channel of THIS SAME Nudge would carry — including the
// SARA/Eric/E.Y.E.S special shapes, since that function already picks those
// before falling through to the ordinary 5-shape system) as the WhatsApp
// message body. This keeps every channel of the same Nudge saying the same
// thing about the same real numbers, rather than a second, parallel wording
// path drifting out of sync.
//
// A Nudge is claimed atomically (`included_in_export` — a status value this
// schema already reserved for exactly this) the same way nudgeSender/
// runner.js#claim() claims one for a real send: once claimed, it can never
// also be picked up and sent a second time by the internal nudgeSender, and
// a second concurrent export run can never double-claim it either.

const { claimFeedRows } = require('../jobs/agentFeed/feed');
const { verifyContent } = require('./messageVerifier');
const ExcelJS = require('exceljs');
const { buildEmailContentForNudge } = require('../jobs/nudgeSender/emailTemplate');
const focusDigest = require('../jobs/focusDigest/runner');
const { VARIANTS_BY_KEY, pickVariant } = require('../jobs/focusDigest/variants');
const {
  recordFocusDigestOutcome,
  recordRuralCommissionOutcome,
  recordEyesOutcome,
} = require('../jobs/nudgeSender/runner');

// SARA's real scheme-focus digest (jobs/focusDigest/runner.js) is the one
// piece of WhatsApp-specific content that never lived in emailTemplate.js —
// it was only ever built for the Meta-template wire format, in
// whatsappTemplate.js#buildFocusDigestContent. Since that whole module is
// now dead (nudgeSender/runner.js no longer sends WhatsApp at all — see its
// header), this rebuilds the SAME real content as plain, literal text
// instead of a "<template_id>~name~summary" string, using the exact same
// real data (dfsEntries/focusEntry/variant) and the exact same real dedup
// check (a CSP already actioned today via another path is not re-exported).
// Returns null (not this shape) when the ordinary fallthrough applies —
// never a guess.
function buildSaraExportContent(db, businessId, { me, goal, focusPlan }, now) {
  if (!focusPlan || focusPlan.focus_goal_id !== goal.id) return null;
  // live numbers, not the copy saved in the plan (see freshenConsidered)
  const considered = focusDigest.freshenConsidered(db, JSON.parse(focusPlan.considered || '[]'));
  const schemeFocus = focusDigest.extractSchemeFocus(considered, focusPlan.focus_goal_id);
  if (!schemeFocus) return null;

  const dayKey = focusDigest.isoDayKey(new Date(now));
  if (focusDigest.alreadyActioned(db, { meId: me.id, dayKey })) return null;

  const { dfsEntries, focusEntry } = schemeFocus;
  const stats = focusDigest.loadVariantStats(db, businessId);
  const variantKey = pickVariant(stats);
  const variant = VARIANTS_BY_KEY[variantKey];
  const name = (me && me.full_name) || 'Partner';
  const summary = focusDigest.buildSchemeSummary(dfsEntries, focusEntry, variant, require('../org/summaryLines').forMessage(db, me.id, { nowMs: now }));

  return {
    text: `Namaste ${name} ji,\n\n${summary}`,
    shape: 'sara_digest',
    focusDigestMeta: {
      meId: me.id,
      focusProduct: focusEntry.product,
      variantKey,
      progressValueAtSend: focusEntry.progress_value,
    },
  };
}

function listExportableWhatsAppNudges(db, businessId, dateStr) {
  return db
    .prepare(
      `SELECT n.* FROM nudge n
       JOIN agent_plan p ON p.id = n.agent_plan_id
       WHERE n.business_id = ?
         AND n.status = 'planned'
         AND n.channel = 'whatsapp'
         AND n.scheduled_for = ?
         AND p.superseded_by IS NULL
         AND p.acknowledged_at IS NOT NULL`
    )
    .all(businessId, dateStr);
}

function loadContext(db, nudge) {
  const goal = db.prepare('SELECT * FROM goal WHERE id = ?').get(nudge.goal_id);
  const me = db.prepare('SELECT * FROM micro_entrepreneur WHERE id = ?').get(nudge.micro_entrepreneur_id);
  const product = goal ? db.prepare('SELECT * FROM product_activity WHERE id = ?').get(goal.product_activity_id) : null;
  const focusPlan = db
    .prepare('SELECT * FROM csp_focus_plan WHERE micro_entrepreneur_id = ? AND superseded_by IS NULL')
    .get(nudge.micro_entrepreneur_id);
  return { goal, me, product, focusPlan };
}

// Mirrors nudgeSender/runner.js#claim exactly — an atomic UPDATE whose
// affected-row-count is the only source of truth for "did I win the claim,"
// never a separate SELECT-then-UPDATE.
// `exportMeta` ({ shape, meta }), when given, is persisted onto the Nudge row
// (export_shape/export_meta — migrations/0047_nudge_export_meta.sql) in the
// SAME update as the status claim, so a later safe re-read
// (listAlreadyExportedRows) can recover the real structured numbers a
// message was built from without ever recomposing content.
function claimForExport(db, nudgeId, now, exportMeta) {
  if (require('../org/instructions').holdNudge(db, nudgeId, now)) return false;
  if (exportMeta) {
    const result = db
      .prepare(
        "UPDATE nudge SET status = 'included_in_export', updated_at = ?, export_shape = ?, export_meta = ? WHERE id = ? AND status = 'planned'"
      )
      .run(now, exportMeta.shape || null, exportMeta.meta ? JSON.stringify(exportMeta.meta) : null, nudgeId);
    if (result.changes === 1) require('../org/focusGateway').recordNudge(db, nudgeId, { status: 'queued', now });
    return result.changes === 1;
  }
  const result = db
    .prepare("UPDATE nudge SET status = 'included_in_export', updated_at = ? WHERE id = ? AND status = 'planned'")
    .run(now, nudgeId);
  if (result.changes === 1) require('../org/focusGateway').recordNudge(db, nudgeId, { status: 'queued', now });
  return result.changes === 1;
}

// Real incident 2026-09-24/25: a whatsapp-specific requeueStaleFailedWhatsAppNudges
// used to live here, with its own /whatsapp-requeue-failed route — removed
// along with the WABS auto-send integration it was built for (per explicit
// user request, WhatsApp sending happens only through that platform
// directly now). It was also always redundant with
// jobs/supervisor/runner.js's retryFailedNudges, which already
// auto-requeues any PRE_DISPATCH:-tagged failure — WhatsApp included — on
// its own regular tick, no channel-specific route needed.

// buildWhatsAppExportRows(db, businessId, dateStr, now?) -> { rows, skipped }
// `rows`: [{ nudge_id, name, phone, message }], one per real partner with a
// real phone number on file. `skipped`: nudges left untouched (still
// 'planned', not exported) because a real partner/goal record was missing
// or this partner has no phone on file — same "missing_contact"-style
// omission the Plan view already applies elsewhere; never a guessed or
// blank row in the sheet.
function holdMessage(db, { businessId, nudge, meId, shape, problems, now }) {
  db.prepare(
    `INSERT INTO message_hold (nudge_id, business_id, micro_entrepreneur_id, shape, problems, attempts, first_held_at, last_held_at)
     VALUES (?, ?, ?, ?, ?, 1, ?, ?)
     ON CONFLICT(nudge_id) DO UPDATE SET problems = excluded.problems, attempts = attempts + 1, last_held_at = excluded.last_held_at`
  ).run(nudge.id, businessId, meId, shape, problems.join('; '), now, now);
}


// Messages to the DC and the RM (E.Y.E.S escalation): queued by jobs/inactivityControl, claimed here exactly once, sent by the rack WhatsApp sender as shape 'eyes_escalation'.
function claimStaffAlertRows(db, businessId, now = Date.now()) {
  const pending = db.prepare("SELECT * FROM staff_alert WHERE business_id = ? AND status = 'queued' ORDER BY created_at").all(businessId);
  const claim = db.prepare("UPDATE staff_alert SET status = 'handed_off', handed_off_at = ? WHERE id = ? AND status = 'queued'");
  const rows = [];
  for (const a of pending) {
    if (consent.isBlocked(db, businessId, 'whatsapp', a.mobile)) { db.prepare("UPDATE staff_alert SET status = 'failed' WHERE id = ?").run(a.id); continue; }
    if (claim.run(now, a.id).changes !== 1) continue;
    rows.push(staffAlertRow(a));
  }
  return rows;
}

function staffAlertRow(a) {
  return {
    nudge_id: null, name: a.contact_name || (a.audience === 'dc' ? 'District Coordinator' : 'RM'), phone: a.mobile, shape: 'eyes_escalation',
    message: `${a.csp_name} (${a.csp_code}) का outlet ${a.days_inactive} दिन से inactive है।`,
    meta: { cspName: a.csp_name, cspCode: a.csp_code, audience: a.audience, daysInactive: a.days_inactive, checkpointDays: a.checkpoint_days },
  };
}

// Read-only: the alerts handed off today (a batch claimed but never sent is recovered, as it is for nudges).
function listAlreadyHandedOffStaffAlerts(db, businessId, dateStr) {
  return db.prepare("SELECT * FROM staff_alert WHERE business_id = ? AND status = 'handed_off' AND day = ?").all(businessId, dateStr).map(staffAlertRow);
}

function buildWhatsAppExportRows(db, businessId, dateStr, now = Date.now()) {
  const nudges = listExportableWhatsAppNudges(db, businessId, dateStr);
  const rows = [];
  const skipped = [];

  for (const nudge of nudges) {
    const { goal, me, product, focusPlan } = loadContext(db, nudge);
    if (!goal || !me) {
      skipped.push({ nudge_id: nudge.id, reason: 'goal or partner record missing' });
      continue;
    }
    if (!me.phone_e164) {
      skipped.push({ nudge_id: nudge.id, reason: 'no phone on file for this partner' });
      continue;
    }
    if (consent.isBlocked(db, businessId, 'whatsapp', me.phone_e164)) {
      skipped.push({ nudge_id: nudge.id, reason: 'on the do-not-contact list' });
      continue;
    }

    // SARA's real scheme-focus digest outranks the ordinary shape system,
    // same priority order buildEmailContentForNudge already uses for
    // E.Y.E.S/Eric (checked inside it) — SARA is simply the one shape that
    // function itself doesn't know about (it was WhatsApp-only).
    const sara = buildSaraExportContent(db, businessId, { me, goal, focusPlan }, now);
    const content = sara || buildEmailContentForNudge(db, businessId, { me, goal, product, nudge, focusPlan }, new Date(now));

    // The last gate: check every figure in the message against the database once more, independently of the code
    // that wrote it. A message that disagrees with the live goals, or rests on data that has stopped updating, is not
    // sent: the nudge stays planned, the reason is recorded, and it is retried on the next export.
    const check = verifyContent(db, { me, goal, content, now });
    if (!check.ok) {
      holdMessage(db, { businessId, nudge, meId: me.id, shape: (sara && sara.shape) || content.shape || null, problems: check.problems, now });
      skipped.push({ nudge_id: nudge.id, reason: `held: ${check.problems.join('; ')}` });
      continue;
    }

    // One real structured-meta object per Nudge, regardless of which shape
    // produced it — persisted onto the row (claimForExport) so a later safe
    // re-read never has to guess a message's real numbers from its prose.
    const shape = (sara && sara.shape) || content.shape || null;
    const meta = (sara && sara.focusDigestMeta) || content.eyesMeta || content.ruralCommissionMeta || content.slabPushMeta || content.targetGapMeta || null;

    // Learning loop: a fixed slice of CSPs is held out of the routine monthly-progress message for the week, so its real effect can be measured (agent/holdout.js)
    if (require('./holdout').apply(db, { businessId, nudge, shape, now })) {
      skipped.push({ nudge_id: nudge.id, reason: 'hold-out group this week (measuring what the message changes)' });
      continue;
    }
    if (!claimForExport(db, nudge.id, now, { shape, meta })) {
      // Lost the race — the internal sender or a concurrent export already
      // claimed this row between listExportableWhatsAppNudges and here.
      continue;
    }

    // Same real audit trail / learning-loop bookkeeping a successful
    // internal send used to trigger (nudgeSender/runner.js) — an exported
    // row IS the real hand-off now, so it's recorded as a real 'messaged'
    // outcome, not left silently unaudited.
    if (sara) recordFocusDigestOutcome(db, businessId, sara.focusDigestMeta, { ok: true, now });
    if (content.ruralCommissionMeta) recordRuralCommissionOutcome(db, businessId, content.ruralCommissionMeta, { ok: true, now });
    if (content.eyesMeta) recordEyesOutcome(db, businessId, content.eyesMeta, { ok: true, now });

    rows.push({ nudge_id: nudge.id, name: me.full_name, phone: me.phone_e164, message: content.text, shape, meta });
  }

  // Operator-fed messages (jobs/agentFeed): each queued target goes out once, as shape 'feed'.
  rows.push(...claimFeedRows(db, businessId, now));
  rows.push(...claimStaffAlertRows(db, businessId, now));
  // Camp invites: the day before a camp near another bank's CSP, the CSP gets the place and what to offer (catchment)
  rows.push(...require('../catchment').claimCampInviteRows(db, businessId, dateStr, now, { isBlocked: (phone) => consent.isBlocked(db, businessId, 'whatsapp', phone) }));

  return { rows, skipped };
}

// Read-only re-list of Nudges already claimed by a PRIOR export call this
// same date (status = 'included_in_export') — never claims/mutates
// anything, so it can be called any number of times without risk. Exists
// for the one real gap the claim-on-export design has: if the actual file
// never reached the operator (a dropped connection, a verification call
// that consumed rows without saving the response — this happened for real
// 2026-09-23), the message content would otherwise be unrecoverable, since
// it's composed fresh at export time rather than stored on the Nudge row.
// Uses the Nudge's own persisted `what`/`cta` (the exact real text already
// shown in the Plan Review Queue for this Nudge) rather than recomposing
// through buildEmailContentForNudge/buildSaraExportContent — recomposing
// would re-run SARA's day-level dedup and silently get a DIFFERENT (non-
// SARA) message on a second look, which a redelivery of the same real send
// must never do.
function listAlreadyExportedRows(db, businessId, dateStr) {
  const nudges = db
    .prepare(
      `SELECT * FROM nudge
       WHERE business_id = ? AND channel = 'whatsapp' AND scheduled_for = ? AND status = 'included_in_export'`
    )
    .all(businessId, dateStr);
  const rows = [];
  for (const nudge of nudges) {
    const me = db.prepare('SELECT full_name, phone_e164 FROM micro_entrepreneur WHERE id = ?').get(nudge.micro_entrepreneur_id);
    if (!me || !me.phone_e164) continue;
    const message = nudge.cta ? `${nudge.what}\n\n${nudge.cta}` : nudge.what;
    // Real structured numbers persisted at the original export (migrations/
    // 0047_nudge_export_meta.sql) — absent only for a Nudge exported before
    // this migration shipped, in which case the row still has `message` and
    // degrades gracefully rather than erroring.
    let meta = null;
    if (nudge.export_meta) {
      try {
        meta = JSON.parse(nudge.export_meta);
      } catch {
        meta = null;
      }
    }
    rows.push({ nudge_id: nudge.id, name: me.full_name, phone: me.phone_e164, message, shape: nudge.export_shape || null, meta });
  }
  rows.push(...listAlreadyHandedOffStaffAlerts(db, businessId, dateStr));
  rows.push(...require('../catchment').listCampInvitesClaimed(db, businessId, dateStr));
  return rows;
}

// Columns beyond Name/Phone Number/Message carry the REAL structured numbers
// a message was built from (see migrations/0047_nudge_export_meta.sql's
// header for why) — a union of every shape's real fields, blank wherever a
// given shape doesn't have that field. A consumer should read these columns
// directly instead of ever parsing them back out of the Message column's
// prose.
const META_COLUMNS = [
  { header: 'Shape', key: 'shape', width: 16 },
  { header: 'Product', key: 'productName', width: 20 },
  { header: 'Gap', key: 'gap', width: 10 },
  { header: 'Progress Value', key: 'progressValue', width: 14 },
  { header: 'Target Value', key: 'targetValue', width: 14 },
  { header: 'Period', key: 'period', width: 12 },
  { header: 'Days Left', key: 'daysLeft', width: 10 },
  { header: 'Days Inactive', key: 'daysInactive', width: 12 },
  { header: 'Checkpoint Days', key: 'checkpointDays', width: 14 },
  { header: 'Login Days Done', key: 'loginDays', width: 14 },
  { header: 'Login Days Target', key: 'loginTarget', width: 16 },
  { header: 'Txn Done', key: 'txnCount', width: 10 },
  { header: 'Txn Target', key: 'txnTarget', width: 10 },
  { header: 'Commission Eligible', key: 'eligible', width: 16 },
  { header: 'Slab', key: 'slab', width: 12 },
  { header: 'Slab Incentive', key: 'slabIncentive', width: 14 },
  { header: 'Slab Avg Balance Pct', key: 'slabAbmPct', width: 14 },
  { header: 'Slab Needs', key: 'slabNeeds', width: 24 },
  { header: 'CSP Name', key: 'cspName', width: 24 },
  { header: 'CSP Code', key: 'cspCode', width: 12 },
  { header: 'Audience', key: 'audience', width: 10 },
  // camp invites (catchment): the template's slots, ready to send
  { header: 'Camp Day', key: 'campDay', width: 18 },
  { header: 'Camp Place', key: 'campPlace', width: 30 },
  { header: 'Camp Bank', key: 'campBank', width: 22 },
  { header: 'Camp Push', key: 'campPush', width: 40 },
  { header: 'Camp RM', key: 'campRm', width: 12 },
];

function metaRow(row) {
  const out = { shape: row.shape || '' };
  const m = row.meta || {};
  for (const col of META_COLUMNS) {
    if (col.key === 'shape') continue;
    out[col.key] = col.key in m ? m[col.key] : '';
  }
  return out;
}

async function buildWhatsAppExportWorkbook(rows) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('WhatsApp Nudges');
  sheet.columns = [
    { header: 'Name', key: 'name', width: 28 },
    { header: 'Phone Number', key: 'phone', width: 18 },
    { header: 'Message', key: 'message', width: 90 },
    ...META_COLUMNS,
  ];
  sheet.getRow(1).font = { bold: true };
  sheet.getRow(1).alignment = { vertical: 'middle' };
  for (const row of rows) {
    const added = sheet.addRow({ name: row.name, phone: row.phone, message: row.message, ...metaRow(row) });
    added.getCell('message').alignment = { wrapText: true, vertical: 'top' };
  }
  return workbook.xlsx.writeBuffer();
}

module.exports = {
  listExportableWhatsAppNudges,
  buildWhatsAppExportRows,
  buildWhatsAppExportWorkbook,
  claimForExport,
  listAlreadyExportedRows,
};
