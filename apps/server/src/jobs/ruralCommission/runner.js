'use strict';

// "Eric" — Rural Commission Assurance, as described in the customer's own
// growth-inputs report: "Every CSP category has a target for logins and
// transactions to become eligible for a fixed ₹2,000 rural commission.
// Analyses performance, identifies each CSP's gap, and autonomously
// decides what to send by email and WhatsApp at month-start and
// month-end." This is a faithful, real-data build of that description:
//
//   - The two real inputs are Sheet-Sync-fed Goals, not new schema: the
//     'login-days' product (target 21, fixed) and the 'total-transactions'
//     product (target read per-CSP from the sheet's own target column,
//     via that sync's target_field). Eligibility is simply
//     progress_value >= target_value on BOTH — whatever real target each
//     one carries, never a hardcoded number here.
//   - "Month-start and month-end" is a real two-window-per-month cadence,
//     not a daily nudge: this job can tick daily (same shape as every
//     other System Job), but only ACTS inside two real UTC calendar
//     windows (day 1-5 = month_start, day >=24 = month_end), and the
//     append-only audit log's UNIQUE(micro_entrepreneur_id, month_key,
//     phase) constraint is what stops a CSP being messaged twice for the
//     same window even if the job runs every day inside it.
//   - "Messages... by email and WhatsApp" — email only for now, same real
//     constraint E.Y.E.S already documents: no WhatsApp template exists
//     for this message shape yet. A CSP with no email on file or no email
//     consent is recorded as skipped, never silently dropped.

const { resolveMessageSender } = require('../../adapters');
const gateway = require('../../org/focusGateway');

const MONTH_START_LAST_DAY = 5; // UTC day-of-month 1-5
const MONTH_END_FIRST_DAY = 24; // UTC day-of-month 24+

function monthKeyOf(date) {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

// Which real window (if any) `now` falls inside. Returns null outside both
// windows — the agent simply has nothing to do that day, same as
// isDue()'s "not due yet" no-op.
function determinePhase(now) {
  const day = now.getUTCDate();
  if (day <= MONTH_START_LAST_DAY) return 'month_start';
  if (day >= MONTH_END_FIRST_DAY) return 'month_end';
  return null;
}

// One row per active CSP who has BOTH real Goals this agent needs — a CSP
// missing either (no Sheet Sync coverage yet, or a paused Goal) has
// nothing real to judge eligibility against, so is correctly absent here
// rather than guessed at.
function listCspsWithCommissionGoals(db, businessId) {
  return db
    .prepare(
      `SELECT me.id AS me_id, me.full_name, me.email, me.email_opt_in,
              lg.progress_value AS login_days, lg.target_value AS login_target,
              tg.progress_value AS txn_count, tg.target_value AS txn_target
       FROM micro_entrepreneur me
       JOIN goal lg ON lg.micro_entrepreneur_id = me.id AND lg.status = 'active' AND lg.deleted_at IS NULL
       JOIN product_activity lpa ON lpa.id = lg.product_activity_id AND lpa.external_ref = 'login-days' AND lpa.business_id = me.business_id
       JOIN goal tg ON tg.micro_entrepreneur_id = me.id AND tg.status = 'active' AND tg.deleted_at IS NULL
       JOIN product_activity tpa ON tpa.id = tg.product_activity_id AND tpa.external_ref = 'total-transactions' AND tpa.business_id = me.business_id
       WHERE me.business_id = ? AND me.status = 'active' AND me.deleted_at IS NULL`
    )
    .all(businessId);
}

function alreadyActioned(db, { meId, monthKey, phase }) {
  return Boolean(
    db
      .prepare('SELECT 1 FROM csp_rural_commission_action WHERE micro_entrepreneur_id = ? AND month_key = ? AND phase = ?')
      .get(meId, monthKey, phase)
  );
}

function logAction(db, { businessId, meId, monthKey, phase, loginDays, loginTarget, txnCount, txnTarget, eligible, action, detail, now }) {
  const crypto = require('node:crypto');
  db.prepare(
    `INSERT INTO csp_rural_commission_action (
      id, business_id, micro_entrepreneur_id, month_key, phase, login_days, login_target,
      txn_count, txn_target, eligible, action, detail, created_at, created_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'system:eric-agent')`
  ).run(
    crypto.randomUUID(),
    businessId,
    meId,
    monthKey,
    phase,
    loginDays,
    loginTarget,
    txnCount,
    txnTarget,
    eligible ? 1 : 0,
    action,
    detail || null,
    now
  );
}

function buildCommissionEmail(me, { loginDays, loginTarget, txnCount, txnTarget, eligible, phase }) {
  if (eligible) {
    const subject = `${me.full_name} जी, बधाई हो! आपका ₹2,000 ग्रामीण कमीशन पक्का है`;
    const bodyLine = `इस महीने आपने ${loginDays} login days और ${txnCount} transactions पूरे कर लिए हैं — दोनों target से ऊपर। आपका ₹2,000 ग्रामीण कमीशन इस महीने के लिए पक्का है। इसी तरह बनाए रखें।`;
    return wrapEmail(subject, bodyLine);
  }

  const loginGap = Math.max(0, loginTarget - loginDays);
  const txnGap = Math.max(0, txnTarget - txnCount);
  const gapParts = [];
  if (loginGap > 0) gapParts.push(`${loginGap} login days`);
  if (txnGap > 0) gapParts.push(`${txnGap} transactions`);
  const gapText = gapParts.join(' और ');

  if (phase === 'month_start') {
    const subject = `${me.full_name} जी, इस महीने ₹2,000 कमीशन पाने का लक्ष्य`;
    const bodyLine = `₹2,000 का ग्रामीण कमीशन पाने के लिए इस महीने आपको ${loginTarget} login days और ${txnTarget} transactions पूरे करने हैं। अभी तक आपके ${loginDays} login days और ${txnCount} transactions हुए हैं — अभी भी ${gapText} बाकी है। महीने की शुरुआत में ही रफ़्तार पकड़ लें तो यह लक्ष्य आराम से पूरा हो जाएगा।`;
    return wrapEmail(subject, bodyLine);
  }

  const subject = `${me.full_name} जी, ₹2,000 कमीशन के लिए अभी भी ${gapText} बाकी है`;
  const bodyLine = `महीना खत्म होने वाला है और ₹2,000 का ग्रामीण कमीशन पाने के लिए अभी भी ${gapText} बाकी है (अभी तक ${loginDays}/${loginTarget} login days, ${txnCount}/${txnTarget} transactions)। बचे हुए दिनों में यह पूरा कर लें ताकि यह कमीशन हाथ से न निकले।`;
  return wrapEmail(subject, bodyLine);
}

function wrapEmail(subject, bodyLine) {
  const text = `${subject}\n\n${bodyLine}`;
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#1a1613;line-height:1.6;padding:16px">
    <p style="margin:0 0 10px">${subject}</p>
    <p style="margin:0">${bodyLine}</p>
  </div>`;
  return { subject, text, html };
}

async function runRuralCommissionAssurance(db, businessId, { now = Date.now(), sender } = {}) {
  const nowDate = new Date(now);
  const phase = determinePhase(nowDate);

  const result = { checked: 0, messaged: 0, skipped: 0, failed: 0, eligible: 0, already_actioned: 0, phase };
  if (!phase) return result; // outside both real monthly windows — nothing to do today

  const monthKey = monthKeyOf(nowDate);
  const csps = listCspsWithCommissionGoals(db, businessId);
  const messageSender = sender || resolveMessageSender(db, { businessId });

  for (const me of csps) {
    if (alreadyActioned(db, { meId: me.me_id, monthKey, phase })) {
      result.already_actioned += 1;
      continue;
    }
    result.checked += 1;

    const eligible = me.login_days >= me.login_target && me.txn_count >= me.txn_target;
    if (eligible) result.eligible += 1;

    let action;
    let detail = null;
    const ericBase = { businessId, meId: me.me_id, logic: 'eric', audience: 'csp', channel: 'email', recipient: me.email || null, now,
      because: `${phase === 'month_start' ? 'Month start' : 'Month end'}: ${me.login_days} of ${me.login_target} login days and ${me.txn_count} of ${me.txn_target} transactions done for the Rs 2,000 rural commission${eligible ? ' (eligible)' : ''}`,
      facts: { phase, month: monthKey, login_days: me.login_days, login_target: me.login_target, transactions: me.txn_count, transaction_target: me.txn_target, eligible } };
    if (!me.email) {
      action = 'skipped_no_contact';
      result.skipped += 1;
      gateway.blocked(db, { ...ericBase, action });
    } else if (!me.email_opt_in) {
      action = 'skipped_no_consent';
      result.skipped += 1;
      gateway.blocked(db, { ...ericBase, action });
    } else {
      const { subject, text, html } = buildCommissionEmail(me, {
        loginDays: me.login_days,
        loginTarget: me.login_target,
        txnCount: me.txn_count,
        txnTarget: me.txn_target,
        eligible,
        phase,
      });
      try {
        const sendResult = await gateway.route(db, { ...ericBase, send: () => messageSender.send({ channel: 'email', to: me.email, template: text, subject, html }) });
        if (!sendResult || !sendResult.ok) throw new Error('sender reported failure');
        action = 'messaged';
        result.messaged += 1;
      } catch (err) {
        action = 'send_failed';
        detail = err.message;
        result.failed += 1;
      }
    }

    logAction(db, {
      businessId,
      meId: me.me_id,
      monthKey,
      phase,
      loginDays: me.login_days,
      loginTarget: me.login_target,
      txnCount: me.txn_count,
      txnTarget: me.txn_target,
      eligible,
      action,
      detail,
      now,
    });
  }

  return result;
}

module.exports = {
  runRuralCommissionAssurance,
  listCspsWithCommissionGoals,
  buildCommissionEmail,
  alreadyActioned,
  logAction,
  determinePhase,
  monthKeyOf,
  MONTH_START_LAST_DAY,
  MONTH_END_FIRST_DAY,
};
