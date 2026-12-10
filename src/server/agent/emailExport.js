'use strict';

const consent = require('../consent/store');

// Mirrors agent/whatsappExport.js exactly, for channel='email' instead of
// 'whatsapp'. Per explicit user request (same pattern as the 2026-09-23
// WhatsApp externalization): email-channel Nudges (Eric's rural commission
// emails, E.Y.E.S's inactivity-checkpoint emails — built by
// jobs/nudgeSender/emailTemplate.js) now go out through an external Gmail-
// sending platform instead of TARA's own internal SMTP send
// (channelSettings/smtp.js via adapters.js#resolveMessageSender). This
// module is the hand-off point — it turns today's real, acknowledged, email-
// channel Nudges into a real name/email/message row set, ready to download
// as .xlsx and feed into that external platform.
//
// No SARA branch here — SARA's own digest is WhatsApp-only
// (buildSaraExportContent lives in whatsappExport.js, not reused here).
// buildEmailContentForNudge already natively produces ruralCommissionMeta/
// eyesMeta/targetGapMeta for the email channel, so this file is simpler than
// its WhatsApp sibling.
//
// A Nudge is claimed atomically (`included_in_export`) the same way
// nudgeSender/runner.js#claim() claims one for a real send: once claimed, it
// can never also be picked up and sent a second time by the internal
// nudgeSender (once 'email' is removed from its SENDABLE_CHANNELS), and a
// second concurrent export run can never double-claim it either.

const ExcelJS = require('exceljs');
const { buildEmailContentForNudge } = require('../jobs/nudgeSender/emailTemplate');
const { recordRuralCommissionOutcome, recordEyesOutcome } = require('../jobs/nudgeSender/runner');

// The EKO email platform wraps every message in its own template: it adds the greeting ("Hi {name},") and the sign-off.
// So the text handed to it must NOT carry TARA's own greeting or "automatic update" footer, or the reader sees both.
function forPlatform(text) {
  return String(text || '')
    .replace(/नमस्ते [^,\n]+ जी,\s*/, '')
    .replace(/\n+यह एक ऑटोमेटिक अपडेट है[^\n]*\s*$/, '')
    .trim();
}

// The closing line of a nudge (nudge.cta) is text saved when the plan was made, so its numbers can be old ("close the 83 gap" for a
// goal whose whole target is now 68). The rest of the email is built from TODAY'S goal figures. So the saved line is kept only if
// every number in it is one of today's real figures; otherwise it is replaced by a short line built from today's figures.
function safeCta(nudge, goal, product) {
  const cta = String((nudge && nudge.cta) || '');
  const target = Number(goal.target_value || 0);
  const progress = Number(goal.progress_value || 0);
  const gap = Math.max(0, target - progress);
  const live = new Set([target, progress, gap, Number(goal.progress_pct || 0)]);
  const numbers = (cta.match(/\d[\d,]*/g) || []).map((x) => Number(x.replace(/,/g, '')));
  if (numbers.every((n) => live.has(n))) return cta;
  if (gap <= 0) return '';
  const name = (product && product.name) || goal.title;
  const amount = goal.unit === 'inr' ? `₹${gap.toLocaleString('en-IN')}` : String(gap);
  return `${name} mein aaj ${amount} aur karein — target poora!`;
}

const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[A-Za-z]{2,}$/;
const PRIORITY_RANK = { urgent: 0, high: 1, normal: 2, low: 3 };

// One email per partner per day: a partner with several planned emails (one per goal) gets only the most important one
// (highest priority, then the earliest). The others are left untouched.
function chooseOnePerPartner(nudges) {
  const best = new Map();
  const dropped = [];
  for (const n of nudges) {
    const cur = best.get(n.micro_entrepreneur_id);
    const better = !cur || (PRIORITY_RANK[n.priority] ?? 2) < (PRIORITY_RANK[cur.priority] ?? 2) || ((PRIORITY_RANK[n.priority] ?? 2) === (PRIORITY_RANK[cur.priority] ?? 2) && n.created_at < cur.created_at);
    if (better) {
      if (cur) dropped.push(cur);
      best.set(n.micro_entrepreneur_id, n);
    } else {
      dropped.push(n);
    }
  }
  return { chosen: [...best.values()], dropped };
}

function listExportableEmailNudges(db, businessId, dateStr) {
  return db
    .prepare(
      `SELECT n.* FROM nudge n
       JOIN agent_plan p ON p.id = n.agent_plan_id
       WHERE n.business_id = ?
         AND n.status = 'planned'
         AND n.channel = 'email'
         AND n.scheduled_for = ?
         AND p.superseded_by IS NULL
         AND p.acknowledged_at IS NOT NULL
         AND NOT EXISTS (
           SELECT 1 FROM nudge x
            WHERE x.business_id = n.business_id AND x.micro_entrepreneur_id = n.micro_entrepreneur_id AND x.channel = 'email'
              AND x.scheduled_for = n.scheduled_for AND x.status = 'included_in_export')`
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

// Identical to whatsappExport.js#claimForExport — see that file's comment.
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

// buildEmailExportRows(db, businessId, dateStr, now?) -> { rows, skipped }
// `rows`: [{ nudge_id, name, email, subject, message, shape, meta }], one per
// real partner with a real email on file. `skipped`: nudges left untouched
// (still 'planned') because a real partner/goal record was missing or this
// partner has no email on file.
// `opts.preview`: build the exact rows but claim and record NOTHING (so a person can look at today's list first).
function buildEmailExportRows(db, businessId, dateStr, now = Date.now(), opts = {}) {
  const preview = Boolean(opts.preview);
  const { chosen: nudges, dropped } = chooseOnePerPartner(listExportableEmailNudges(db, businessId, dateStr));
  const rows = [];
  const skipped = dropped.map((n) => ({ nudge_id: n.id, reason: 'another email was chosen for this partner today (one per partner per day)' }));

  for (const nudge of nudges) {
    const { goal, me, product, focusPlan } = loadContext(db, nudge);
    if (!goal || !me) {
      skipped.push({ nudge_id: nudge.id, reason: 'goal or partner record missing' });
      continue;
    }
    if (!me.email) {
      skipped.push({ nudge_id: nudge.id, reason: 'no email on file for this partner' });
      continue;
    }
    const address = String(me.email).trim().toLowerCase();
    if (!EMAIL_RE.test(address)) {
      skipped.push({ nudge_id: nudge.id, reason: 'the email address on file is not valid' });
      continue;
    }
    if (consent.isBlocked(db, businessId, 'email', address)) {
      skipped.push({ nudge_id: nudge.id, reason: 'on the do-not-contact list' });
      continue;
    }

    const content = buildEmailContentForNudge(db, businessId, { me, goal, product, nudge: { ...nudge, cta: safeCta(nudge, goal, product) }, focusPlan }, new Date(now));
    const shape = content.shape || null;
    const baseMeta = content.eyesMeta || content.ruralCommissionMeta || content.targetGapMeta || null;
    // `subject` isn't part of any shape's own meta object (only the WhatsApp
    // side ever needed shape/numbers) — folded into the persisted meta blob
    // here specifically so a later safe re-read (listAlreadyExportedRows)
    // can recover the real subject line too, not just the body.
    const message = forPlatform(content.text);
    // the exact text is kept, so a recovery run after a dropped connection sends the SAME email, not a recomposed one
    const meta = baseMeta ? { ...baseMeta, subject: content.subject, message } : { subject: content.subject, message };

    if (preview) {
      rows.push({ nudge_id: nudge.id, name: me.full_name, email: address, subject: content.subject, message, shape, meta: baseMeta });
      continue;
    }
    // Learning loop: a fixed slice of CSPs is held out of the routine monthly-progress message for the week, so its real effect can be measured (agent/holdout.js)
    if (require('./holdout').apply(db, { businessId, nudge, shape, now })) {
      skipped.push({ nudge_id: nudge.id, reason: 'hold-out group this week (measuring what the message changes)' });
      continue;
    }
    if (!claimForExport(db, nudge.id, now, { shape, meta })) {
      // Lost the race — the internal sender or a concurrent export already
      // claimed this row between listExportableEmailNudges and here.
      continue;
    }

    // Same real audit trail / learning-loop bookkeeping a successful
    // internal send used to trigger (nudgeSender/runner.js) — an exported
    // row IS the real hand-off now, so it's recorded as a real 'messaged'
    // outcome, not left silently unaudited.
    if (content.ruralCommissionMeta) recordRuralCommissionOutcome(db, businessId, content.ruralCommissionMeta, { ok: true, now });
    if (content.eyesMeta) recordEyesOutcome(db, businessId, content.eyesMeta, { ok: true, now });

    rows.push({
      nudge_id: nudge.id,
      name: me.full_name,
      email: address,
      subject: content.subject,
      message,
      shape,
      meta: baseMeta,
    });
  }

  return { rows, skipped };
}

// Read-only re-list of Nudges already claimed by a PRIOR export call this
// same date — mirrors whatsappExport.js#listAlreadyExportedRows exactly, see
// its comment for why this exists (a dropped connection must not lose the
// real content). Uses the Nudge's own persisted `what`/`cta` rather than
// recomposing, for the same reason: recomposing could re-run a real dedup
// check and silently produce different content on a second look.
function listAlreadyExportedRows(db, businessId, dateStr) {
  const nudges = db
    .prepare(
      `SELECT * FROM nudge
       WHERE business_id = ? AND channel = 'email' AND scheduled_for = ? AND status = 'included_in_export'`
    )
    .all(businessId, dateStr);
  const rows = [];
  for (const nudge of nudges) {
    const me = db.prepare('SELECT full_name, email FROM micro_entrepreneur WHERE id = ?').get(nudge.micro_entrepreneur_id);
    if (!me || !me.email) continue;
    let message = nudge.cta ? `${nudge.what}\n\n${nudge.cta}` : nudge.what;
    let meta = null;
    let subject = null;
    if (nudge.export_meta) {
      try {
        const parsed = JSON.parse(nudge.export_meta);
        if (parsed && typeof parsed === 'object') {
          const { subject: s, message: exactText, ...rest } = parsed;
          subject = s || null;
          if (exactText) message = exactText; // the text exactly as first exported
          meta = Object.keys(rest).length ? rest : null;
        }
      } catch {
        meta = null;
      }
    }
    if (!EMAIL_RE.test(String(me.email).trim())) continue;
    rows.push({ nudge_id: nudge.id, name: me.full_name, email: String(me.email).trim().toLowerCase(), subject, message, shape: nudge.export_shape || null, meta });
  }
  return rows;
}

// Same union-of-real-fields columns as whatsappExport.js's META_COLUMNS —
// kept as a SEPARATE copy (not a shared import) so the two export formats
// can diverge independently without one channel's column change silently
// touching the other's sheet.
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

async function buildEmailExportWorkbook(rows) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Email Nudges');
  sheet.columns = [
    { header: 'Name', key: 'name', width: 28 },
    { header: 'Email', key: 'email', width: 28 },
    { header: 'Subject', key: 'subject', width: 40 },
    { header: 'Message', key: 'message', width: 90 },
    ...META_COLUMNS,
  ];
  sheet.getRow(1).font = { bold: true };
  sheet.getRow(1).alignment = { vertical: 'middle' };
  for (const row of rows) {
    const added = sheet.addRow({ name: row.name, email: row.email, subject: row.subject || '', message: row.message, ...metaRow(row) });
    added.getCell('message').alignment = { wrapText: true, vertical: 'top' };
  }
  return workbook.xlsx.writeBuffer();
}

module.exports = {
  forPlatform,
  safeCta,
  chooseOnePerPartner,
  listExportableEmailNudges,
  buildEmailExportRows,
  buildEmailExportWorkbook,
  claimForExport,
  listAlreadyExportedRows,
};
