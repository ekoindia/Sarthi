'use strict';

// Builds the actual outbound email for a Nudge — HTML + a plain-text
// fallback, in Hindi, in the same colloquial/"desi" register as the
// WhatsApp templates (जी for warm-but-respectful address; टारगेट/बोनस kept
// as spoken rather than translated to formal Sanskrit-derived words). Five
// shapes, one per branch `agent/reasoning/localComposer.js` and
// `agent/focusPlanner.js`'s slab-unlock case can produce — chosen from the
// real Goal/focus-plan state below, never from AI, so the wording is fixed
// and reviewable exactly like the WhatsApp templates are.
//
// Table-based HTML layout with only inline styles — the classic
// email-client-safe subset (Outlook desktop doesn't run flexbox/grid, and
// strips <style> blocks in some builds), so every visual element here is a
// <table>/<td> with inline `style=`, never a class.

const opportunities = require('../opportunities/runner');
const dfsRule = require('../opportunities/dfs');
const { isCompliance } = require('../../agent/domain/escalation');
const slabRules = require('../../agent/domain/slabRules');
const ruralCommission = require('../ruralCommission/runner');
const inactivityControl = require('../inactivityControl/runner');

const BRAND = {
  ink: '#1c2b28',
  paper: '#f4f6f2',
  card: '#ffffff',
  accent: '#1f5d50',
  accentDark: '#163f37',
  amber: '#c9791f',
  line: '#dde3dc',
  muted: '#5c6b64',
};

function fmtAmount(value, unit) {
  const n = Number(value);
  if (unit === 'inr') return '₹' + n.toLocaleString('en-IN');
  return String(n);
}

// `goal.days_remaining` isn't a stored column (it's computed at plan time
// and only survives into the Nudge's already-composed English rationale) —
// recomputed here from the stored `current_period_end` instead.
function daysUntil(iso) {
  if (!iso) return null;
  const end = new Date(iso);
  if (Number.isNaN(end.getTime())) return null;
  return Math.max(0, Math.ceil((end.getTime() - Date.now()) / (24 * 60 * 60 * 1000)));
}

function fmtDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('hi-IN', { day: 'numeric', month: 'long', year: 'numeric' });
}

// Extracts the ₹ amount + tier label the CSP focus agent already generated
// in its own rationale string (agent/focusPlanner.js) rather than
// recomputing the slab math here — one source of truth for that number.
function parseSlabRationale(rationale) {
  const amountMatch = /₹([\d,]+)\/month/.exec(rationale || '');
  const tierMatch = /the ([\w\s-]+?) threshold/.exec(rationale || '');
  return {
    amount: amountMatch ? amountMatch[1] : null,
    tier: tierMatch ? tierMatch[1].trim() : null,
  };
}

function pickShape({ goal, product, focusPlan }) {
  const isMonthly = goal.goal_type === 'monthly_recurring';
  if (isMonthly) {
    if (goal.pace_status === 'achieved') return 'achieved';
    if (focusPlan && focusPlan.focus_goal_id === goal.id && focusPlan.focus_reason === 'slab_unlock') {
      return 'slab_incentive';
    }
    return 'monthly_progress';
  }
  const compliance = isCompliance(goal, product ? product.kind : null);
  return compliance ? 'compliance_deadline' : 'onetime_progress';
}

// Returns { subject, heading, lines, cta } — the Hindi copy, still plain
// strings. Wrapped into HTML/text by buildEmailContent below.
function composeCopy(shape, { me, goal, product, nudge, focusPlan }) {
  const name = (me && me.full_name) || 'साथी';
  const productName = (product && product.name) || goal.title;
  const progressPct = Number(goal.progress_pct || 0);
  const gap = Math.max(0, Number(goal.target_value || 0) - Number(goal.progress_value || 0));
  const gapStr = fmtAmount(gap, goal.unit);
  const progressStr = `${fmtAmount(goal.progress_value, goal.unit)} / ${fmtAmount(goal.target_value, goal.unit)}`;
  const deadline = fmtDate(goal.current_period_end);
  const daysLeft = daysUntil(goal.current_period_end);

  switch (shape) {
    case 'achieved':
      return {
        subject: `बधाई हो ${name} जी — ${productName} टारगेट पूरा!`,
        heading: 'टारगेट पूरा हुआ 🎉',
        lead: `नमस्ते ${name} जी, बधाई हो! आपने इस महीने अपना ${productName} टारगेट पूरा कर लिया है। बहुत बढ़िया काम!`,
        progressPct: 100,
        stat: null,
        cta: null,
      };
    case 'slab_incentive': {
      const { amount, tier } = parseSlabRationale(focusPlan && focusPlan.rationale);
      return {
        subject: `${name} जी, ₹${amount || ''} बोनस बस एक कदम दूर है!`,
        heading: `₹${amount || ''} बोनस पक्का करें`,
        lead: `नमस्ते ${name} जी, सिर्फ ${gapStr} और — फिर आपका ₹${amount || ''} का ${tier || 'DFS'} बोनस पक्का! ${deadline} से पहले पूरा करो, बोनस मिस मत करो।`,
        progressPct,
        stat: { label: productName, value: progressStr },
        cta: nudge && nudge.cta,
      };
    }
    case 'compliance_deadline':
      return {
        subject: `${name} जी, ${productName} अभी अधूरा है`,
        heading: 'डेडलाइन नज़दीक है',
        lead: `नमस्ते ${name} जी, आपका ${productName} अभी अधूरा है — ${deadline} से पहले ${gapStr} और जमा करें। आज ही पूरा कर लें।`,
        progressPct,
        stat: { label: productName, value: progressStr },
        cta: nudge && nudge.cta,
      };
    case 'onetime_progress':
      return {
        subject: `${name} जी, ${productName} टारगेट में ${gapStr} बचा है`,
        heading: 'थोड़ा और बाकी है',
        lead: `नमस्ते ${name} जी, आपके ${productName} टारगेट को पूरा करने के लिए अभी ${gapStr} और चाहिए, आखिरी तारीख ${deadline} है। थोड़ा और करो, टारगेट पूरा करो!`,
        progressPct,
        stat: { label: productName, value: progressStr },
        cta: nudge && nudge.cta,
      };
    default: // monthly_progress
      return {
        subject: `${name} जी, ${productName} टारगेट — ${progressPct}% पूरा`,
        heading: 'इस महीने का अपडेट',
        lead: `नमस्ते ${name} जी, आपका ${productName} का टारगेट: ${progressStr} हो गया (${progressPct}%)। ${
          daysLeft != null ? `बस ${daysLeft} दिन बचे हैं ${deadline} से पहले — ` : ''
        }थोड़ी मेहनत और, टारगेट पूरा!`,
        progressPct,
        stat: { label: productName, value: progressStr },
        cta: nudge && nudge.cta,
      };
  }
}

function escapeHtml(str) {
  return String(str || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function renderHtml(copy) {
  const pct = Math.max(0, Math.min(100, Math.round(copy.progressPct || 0)));
  const statRow = copy.stat
    ? `<tr><td style="padding:0 28px 4px;font-family:Arial,Helvetica,sans-serif;font-size:13px;color:${BRAND.muted};">${escapeHtml(copy.stat.label)}: <strong style="color:${BRAND.ink};">${escapeHtml(copy.stat.value)}</strong></td></tr>`
    : '';
  const progressBar = `
    <tr><td style="padding:10px 28px 6px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
        <tr>
          <td style="background:${BRAND.accent};height:10px;border-radius:6px 0 0 6px;width:${pct}%;font-size:0;line-height:0;">&nbsp;</td>
          <td style="background:${BRAND.line};height:10px;border-radius:0 6px 6px 0;width:${100 - pct}%;font-size:0;line-height:0;">&nbsp;</td>
        </tr>
      </table>
      <div style="font-family:Arial,Helvetica,sans-serif;font-size:12px;color:${BRAND.muted};margin-top:6px;">${pct}%</div>
    </td></tr>`;
  const ctaRow = copy.cta
    ? `<tr><td style="padding:22px 28px 6px;">
        <table role="presentation" cellpadding="0" cellspacing="0">
          <tr><td style="background:${BRAND.amber};border-radius:6px;">
            <span style="display:inline-block;padding:12px 24px;font-family:Arial,Helvetica,sans-serif;font-size:15px;color:#ffffff;font-weight:bold;">${escapeHtml(copy.cta)}</span>
          </td></tr>
        </table>
      </td></tr>`
    : '';

  return `<!doctype html>
<html lang="hi">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="margin:0;padding:0;background:${BRAND.paper};">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${BRAND.paper};padding:24px 0;">
    <tr><td align="center">
      <table role="presentation" width="480" cellpadding="0" cellspacing="0" style="width:480px;max-width:92%;background:${BRAND.card};border-radius:10px;overflow:hidden;border:1px solid ${BRAND.line};">
        <tr><td style="background:${BRAND.accentDark};padding:20px 28px;">
          <span style="font-family:Arial,Helvetica,sans-serif;font-size:15px;color:#ffffff;letter-spacing:0.02em;">एको भारत वेंचर्स</span>
        </td></tr>
        <tr><td style="padding:26px 28px 4px;">
          <span style="font-family:'Noto Sans Devanagari',Arial,sans-serif;font-size:21px;font-weight:bold;color:${BRAND.ink};">${escapeHtml(copy.heading)}</span>
        </td></tr>
        <tr><td style="padding:8px 28px 14px;">
          <span style="font-family:'Noto Sans Devanagari',Arial,sans-serif;font-size:16px;line-height:1.6;color:${BRAND.ink};">${escapeHtml(copy.lead)}</span>
        </td></tr>
        ${statRow}
        ${progressBar}
        ${ctaRow}
        <tr><td style="padding:26px 28px 22px;border-top:1px solid ${BRAND.line};margin-top:20px;">
          <span style="font-family:Arial,Helvetica,sans-serif;font-size:12px;color:${BRAND.muted};">यह एक ऑटोमेटिक अपडेट है — एको भारत वेंचर्स</span>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

function renderText(copy) {
  const lines = [copy.heading, '', copy.lead];
  if (copy.stat) lines.push('', `${copy.stat.label}: ${copy.stat.value} (${Math.round(copy.progressPct || 0)}%)`);
  if (copy.cta) lines.push('', copy.cta);
  lines.push('', 'यह एक ऑटोमेटिक अपडेट है — एको भारत वेंचर्स');
  return lines.join('\n');
}

// buildEmailContent({ me, goal, product, nudge, focusPlan }) -> { subject, html, text, shape, targetGapMeta }
//
// `targetGapMeta` carries the real numbers composeCopy() already computes
// (productName/gap/progress/target/deadline/daysLeft) BEFORE turning them
// into Hindi prose — added so a consumer (whatsappExport.js) can read the
// real structured values directly instead of having to regex-parse them
// back out of the composed sentence. Mirrors the eyesMeta/ruralCommissionMeta
// pattern buildInactivityContent/buildRuralCommissionContent already use.
// Real incident 2026-09-29..10-01: a standalone script downstream of the
// WhatsApp export was reverse-engineering these exact numbers from prose via
// regex, and broke on every wording variant TARA's own composer legitimately
// produces (early vs. end-of-month phase, partial-completion edge cases,
// etc.) — this is the structural fix, not another regex patch.
function buildEmailContent(input) {
  const { goal, product } = input;
  const shape = pickShape(input);
  const copy = composeCopy(shape, input);
  return {
    subject: copy.subject,
    html: renderHtml(copy),
    text: renderText(copy),
    shape,
    targetGapMeta: {
      meId: input.me && input.me.id,
      productName: (product && product.name) || goal.title,
      gap: Math.max(0, Number(goal.target_value || 0) - Number(goal.progress_value || 0)),
      progressValue: Number(goal.progress_value || 0),
      targetValue: Number(goal.target_value || 0),
      unit: goal.unit,
      period: goal.period || null,
      deadline: goal.current_period_end || null,
      daysLeft: daysUntil(goal.current_period_end),
    },
  };
}

// True when `goalId` is the ONLY real active Goal this ME has — the E.Y.E.S
// "carrier" fallback for a CSP focusPlanner.js never runs focus-selection
// for at all (it skips anyone with fewer than 2 active goals,
// agent/focusPlanner.js:72), so `focusPlan` is null but there's still
// exactly one unambiguous Goal to attach the inactivity message to.
function isSoleActiveGoal(db, meId) {
  const row = db.prepare("SELECT COUNT(*) AS n FROM goal WHERE micro_entrepreneur_id = ? AND status = 'active' AND deleted_at IS NULL").get(meId);
  return row.n === 1;
}

// E.Y.E.S — Inactivity Control (jobs/inactivityControl/runner.js), the CSP-
// facing checkpoint email only (DC/RM escalation stays entirely separate —
// a Plan/Nudge needs a Goal + a micro_entrepreneur_id recipient, neither of
// which a District Coordinator/RM is), moved into this same real Nudge/
// AgentPlan pipeline per explicit user request 2026-09-07, the same move
// SARA/Eric already went through 2026-08-27.
//
// "Carrier" Goal — the ONE Goal this ME's inactivity message attaches to,
// since inactivity is a whole-CSP signal, not tied to any one Goal's
// progress the way SARA's/Eric's real content is: the CSP's real focus
// Goal (same Goal SARA already uses) when one exists, else their sole
// active Goal when focusPlanner.js never ran for them at all. Neither ->
// no carrier this sweep, the same "some Plans get gated/skipped some days"
// tradeoff SARA/Eric already accept.
//
// Checked BEFORE Eric below — real inactivity (a CSP doing nothing at all)
// outranks which scheme they're behind on.
function buildInactivityContent(db, businessId, { me, goal, focusPlan }, now = new Date()) {
  const isCarrier = (focusPlan && focusPlan.focus_goal_id === goal.id) || (!focusPlan && isSoleActiveGoal(db, me.id));
  if (!isCarrier) return null;

  const result = inactivityControl.checkNewCheckpoint(db, me.id, now.getTime());
  if (!result) return null;

  const { subject, text, html } = inactivityControl.buildInactivityEmail(me, result.daysInactive, result.checkpointDays);
  return {
    subject,
    html,
    text,
    shape: 'eyes_inactivity',
    eyesMeta: {
      meId: me.id,
      checkpointDays: result.checkpointDays,
      daysInactive: result.daysInactive,
      escalated: result.checkpointDays >= inactivityControl.ESCALATION_THRESHOLD_DAYS,
    },
  };
}

// Eric — Rural Commission Assurance (jobs/ruralCommission/runner.js), now
// sent through the SAME real Nudge/AgentPlan pipeline every other product
// goes through, per the same 2026-08-27 user request that moved SARA over:
// "everything should be interconnected" — stop a second, parallel
// autonomous scheduler covering ground the real per-Goal pipeline already
// does. Eric's real decision spans TWO goals (login-days AND
// total-transactions), so it's anchored to whichever Nudge already exists
// for the CSP's 'total-transactions' Goal — the login-days Goal keeps
// getting its own ordinary Nudge unaffected.
//
// Only fires when: this Nudge's Goal IS the CSP's real 'total-transactions'
// Goal, the CSP also has a real 'login-days' Goal, `now` falls inside a
// real month-start/month-end window (jobs/ruralCommission/runner.js's own
// determinePhase), and this CSP hasn't already been actioned for this real
// (month, phase) — mirroring the standalone job's own dedup exactly, so
// acknowledging several days' worth of total-transactions Nudges inside
// the same window still only sends Eric's email once. Any of those being
// false falls straight through to the ordinary 5-shape system.
function buildRuralCommissionContent(db, businessId, { me, goal, product }, now = new Date()) {
  if (!product || product.external_ref !== 'total-transactions') return null;
  const phase = ruralCommission.determinePhase(now);
  if (!phase) return null;

  const loginGoal = db
    .prepare(
      `SELECT g.progress_value, g.target_value FROM goal g
       JOIN product_activity pa ON pa.id = g.product_activity_id
       WHERE pa.external_ref = 'login-days' AND g.micro_entrepreneur_id = ? AND g.status = 'active' AND g.deleted_at IS NULL`
    )
    .get(me.id);
  if (!loginGoal) return null;

  const monthKey = ruralCommission.monthKeyOf(now);
  if (ruralCommission.alreadyActioned(db, { meId: me.id, monthKey, phase })) return null;

  const eligible = loginGoal.progress_value >= loginGoal.target_value && goal.progress_value >= goal.target_value;
  const { subject, text, html } = ruralCommission.buildCommissionEmail(me, {
    loginDays: loginGoal.progress_value,
    loginTarget: loginGoal.target_value,
    txnCount: goal.progress_value,
    txnTarget: goal.target_value,
    eligible,
    phase,
  });

  return {
    subject,
    html,
    text,
    shape: 'rural_commission',
    ruralCommissionMeta: {
      meId: me.id,
      monthKey,
      phase,
      loginDays: loginGoal.progress_value,
      loginTarget: loginGoal.target_value,
      txnCount: goal.progress_value,
      txnTarget: goal.target_value,
      eligible,
    },
  };
}

// Slab push — the focus-products message. SBI pays PMJDY / PMJJBY / PMSBY / APY through a monthly
// slab (jobs/opportunities/dfs.js): a slab is reached when 3 of the 4 schemes meet its column, and it
// pays ₹1,200-₹2,200 extra AND sets the average-balance commission at 85-100% of its full amount.
// For a CSP who is within reach of their target slab this says exactly what is left ("2 PMJDY aur,
// 3 PMJJBY aur") and what it is worth, instead of a generic one-product gap.
//
// Switched OFF unless SLAB_PUSH_MESSAGES=on. It needs its own WhatsApp template
// (tara_slab_push_v1) and Meta must approve that first; until the sender knows how to send
// this shape a CSP would lose the day's message. Same "carrier" Goal rule as E.Y.E.S: attached
// to the CSP's focus Goal (or their only Goal) so there is still one nudge per CSP per day.
const SLAB_PUSH_MAX_EXTRA = Number(process.env.SLAB_PUSH_MAX_EXTRA) || 12; // "within reach" = this many enrolments or fewer
const SLAB_PUSH_MIN_GAIN_INR = Number(process.env.SLAB_PUSH_MIN_GAIN_INR) || 300;
const slabCache = { key: null, at: 0, map: null };

function slabLevers(db, businessId) {
  const key = businessId;
  if (slabCache.key === key && slabCache.map && Date.now() - slabCache.at < 60_000) return slabCache.map;
  let map = new Map();
  try {
    map = opportunities.perCspMap(db, { businessId });
  } catch {
    map = new Map(); // engine not migrated/run: no slab message, the ordinary one still goes
  }
  slabCache.key = key;
  slabCache.at = Date.now();
  slabCache.map = map;
  return map;
}

const HINDI_SCHEME = { pmjdy: 'PMJDY', pmjjby: 'PMJJBY', pmsby: 'PMSBY', apy: 'APY' };

function buildSlabPushContent(db, businessId, { me, goal, focusPlan }, now = new Date()) {
  if (process.env.SLAB_PUSH_MESSAGES !== 'on') return null;
  const isCarrier = (focusPlan && focusPlan.focus_goal_id === goal.id) || (!focusPlan && isSoleActiveGoal(db, me.id));
  if (!isCarrier) return null;

  const lever = (slabLevers(db, businessId).get(me.external_ref) || {}).dfs_slab;
  if (!lever || !lever.detail || lever.monthly_inr < SLAB_PUSH_MIN_GAIN_INR) return null;
  const target = dfsRule.byName(lever.detail.target_slab);
  if (!target) return null;

  const rows = db
    .prepare(
      `SELECT pa.external_ref AS ref, g.progress_value AS progress, g.current_period_end AS period_end
         FROM goal g JOIN product_activity pa ON pa.id = g.product_activity_id
        WHERE g.micro_entrepreneur_id = ? AND g.status = 'active' AND g.deleted_at IS NULL AND pa.external_ref IN ('pmjdy', 'pmjjby', 'pmsby', 'apy')`
    )
    .all(me.id);
  if (rows.length < dfsRule.SCHEMES_NEEDED) return null;
  const counts = Object.fromEntries(rows.map((r) => [r.ref, r.progress]));
  const plan = dfsRule.planToSlab(counts, target);
  if (plan.already || plan.extra_total === 0 || plan.extra_total > SLAB_PUSH_MAX_EXTRA) return null;

  const daysLeft = daysUntil((rows.find((r) => r.period_end) || {}).period_end);
  if (daysLeft === null || daysLeft < 1) return null;

  const needs = plan.pick.filter((r) => r.more > 0).map((r) => `${r.more} ${HINDI_SCHEME[r.scheme]}`).join(' और ');
  const incentive = target.inr.toLocaleString('en-IN');
  const text =
    `नमस्ते ${me.full_name} जी, इस महीने ${target.name} पाने के लिए बस ${needs} बाकी हैं। इससे ₹${incentive} एक्स्ट्रा इंसेंटिव ` +
    `और बैलेंस कमीशन ${target.abm_pct}% मिलेगा। ${daysLeft} दिन बचे हैं, आज ही करें।`;
  return {
    subject: `${target.name} पाने का मौका`,
    html: `<p>${escapeHtml(text)}</p>`,
    text,
    shape: 'slab_push',
    slabPushMeta: {
      meId: me.id,
      slab: target.name,
      slabIncentive: incentive,
      slabAbmPct: target.abm_pct,
      slabNeeds: needs,
      daysLeft,
      gain: Math.round(lever.monthly_inr),
      extraTotal: plan.extra_total,
    },
  };
}

// buildEmailContentForNudge(db, businessId, input, now?) -> same shape as
// buildEmailContent, plus an optional `eyesMeta`/`ruralCommissionMeta` when
// E.Y.E.S's/Eric's content was used (checked in that priority order — real
// inactivity outranks commission eligibility). The real send path
// (nudgeSender/runner.js) calls this; buildEmailContent(input) alone stays
// the plain, db-free builder for read-only reconstruction (dashboard
// message-log preview, settings template preview) where showing the exact
// E.Y.E.S/Eric wording isn't essential.
function buildEmailContentForNudge(db, businessId, input, now = new Date()) {
  const eyes = buildInactivityContent(db, businessId, input, now);
  if (eyes) return eyes;
  const rc = buildRuralCommissionContent(db, businessId, input, now);
  if (rc) return rc;
  const slab = buildSlabPushContent(db, businessId, input, now);
  if (slab) return slab;
  return buildEmailContent(input);
}

module.exports = {
  buildEmailContent,
  buildEmailContentForNudge,
  buildInactivityContent,
  buildSlabPushContent,
  pickShape,
  composeCopy,
  fmtAmount,
  daysUntil,
  fmtDate,
  parseSlabRationale,
};
