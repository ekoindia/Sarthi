'use strict';

// Daily WhatsApp "scheme status + today's focus" digest — the real
// Meta-approved template the business registered (Settings → Message
// Templates, name 'focus_product_weekly'): "Hi !! Namaste *{{1}}* ji !!
// Aapke aaj ke fayde kii baat, *{{2}}* Aasha krte ha yeh jankarii aapke
// liye kaam aayegi or aapki growth me help karegi Dhanyawad !!"
//
// {{1}} is the CSP's real name. {{2}} is a real per-CSP rendering of:
//   - their live DFS scheme status (PMJJBY/PMSBY/APY/PMJDY — real
//     target/achieved/remaining straight off agent/focusPlanner.js's last
//     sweep, the same real numbers the Plans screen shows), and
//   - whichever ONE of those schemes focusPlanner.js has already chosen as
//     this CSP's current focus (the real "SARA" — scheme achievement —
//     decision), with a next-step line naming that product.
//
// This is deliberately scoped to CSPs whose CURRENT focus IS a DFS scheme —
// a CSP whose focusPlanner.js picked a non-scheme product (e.g. Eric's
// rural-commission products) has nothing scheme-related to report, so is
// correctly skipped rather than sent a digest about the wrong thing.
//
// Runs automatically every real day (user request 2026-08-27: "the agent
// should learn and send different messages daily... automatically"). The
// NUMBERS are naturally different every day (read fresh off real, live DB
// state — Agent Sweep/focusPlanner.js and the Sheet Syncs update
// progress_value/target_value/the focus decision daily). The WORDING is
// also deliberately varied — see ./variants.js's 7 real message tones —
// and WHICH tone gets picked is a real, learning choice: variants.js's
// pickVariant() is a small bandit over two real, measurable signals this
// module tracks per send: whether the message actually delivered
// ("reaching" — action='messaged' vs 'send_failed') and whether this CSP's
// real focus-scheme progress_value went UP since their last digest
// ("enhancing" — the only honest measurable proxy for "did this help"
// available here; WhatsApp gives no open/read receipt this app can see).
// Both roll up into `focus_digest_variant_stat`, business-wide (any one CSP
// only gets one real data point a day — pooling across the whole roster is
// what makes the signal real), and bias every subsequent pick.
//
// The append-only audit log's UNIQUE(micro_entrepreneur_id, day_key)
// constraint stops a CSP being messaged twice on the same real UTC
// calendar day even if the job ticks more than once inside it — same dedup
// shape as ruralCommission/runner.js's month-window dedup, just
// daily-grained.
//
// WhatsApp only (this digest exists BECAUSE a real WhatsApp template was
// registered for it) — a CSP with no phone on file or no WhatsApp consent
// is recorded as skipped, never silently dropped. Meta template parameters
// cannot contain newline characters (a real platform constraint, not a
// goinfinito quirk — see jobs/nudgeSender/whatsappTemplate.js#sanitizeVar,
// which this reuses the same logic from): the multi-line rendering below is
// what's stored in the audit log for a human to read, but the value
// actually sent over the wire has its newlines collapsed to spaces.

const crypto = require('node:crypto');
const { resolveMessageSender } = require('../../adapters');
const gateway = require('../../org/focusGateway');
const { findByName } = require('../../entities/whatsappTemplates/repository');
const { VARIANTS_BY_KEY, pickVariantExcluding } = require('./variants');
const daily = require('./daily');

const TEMPLATE_NAME = 'focus_product_weekly';
const SCHEME_DISPLAY_ORDER = ['pmjjby', 'pmsby', 'apy', 'pmjdy'];
const SCHEME_LABELS = { pmjjby: 'PMJJBY', pmsby: 'PMSBY', apy: 'APY', pmjdy: 'PMJDY' };
const SCHEME_FULL_NAMES = {
  pmjjby: 'Pradhan Mantri Jeevan Jyoti Bima Yojana',
  pmsby: 'Pradhan Mantri Suraksha Bima Yojana',
  apy: 'Atal Pension Yojana',
  pmjdy: 'Pradhan Mantri Jan Dhan Yojana',
};

// Same tilde/newline stripping jobs/nudgeSender/whatsappTemplate.js#sanitizeVar
// uses, duplicated rather than imported (that module isn't exported for
// reuse, and this job track stays independently movable/deletable — same
// rationale every other job's isDue.js duplication gives).
function sanitizeVar(v) {
  return String(v ?? '')
    .replace(/~/g, ' ')
    .replace(/[\r\n]+/g, ' ')
    .trim();
}

// Real UTC calendar date, 'YYYY-MM-DD' — the dedup grain: one real send per
// CSP per real day.
function isoDayKey(date) {
  return date.toISOString().slice(0, 10);
}

// A CSP's `considered` JSON is scheme-focus-eligible only when it has real
// DFS entries AND its current focus_goal_id points at one of them. Returns
// null (not eligible) or { dfsEntries, focusEntry }.
// The focus plan's `considered` list is a COPY of every goal's numbers, taken the day the pick last CHANGED
// (focusPlanner does not re-save a pick that is unchanged), so for most CSPs it is days old: on 13 Oct a CSP
// was told "PMJDY-1" when the Calling Sheet said 4. Anything that tells a person their numbers must read the
// live goals instead; this overlays today's progress, target and gap on the copy and leaves the rest as it was.
function freshenConsidered(db, considered) {
  const ids = (considered || []).map((c) => c.goal_id).filter(Boolean);
  if (!ids.length) return considered || [];
  const rows = db
    .prepare(`SELECT id, progress_value, target_value, agent_target_value, agent_target_effective_period, current_period_start FROM goal WHERE id IN (${ids.map(() => '?').join(',')})`)
    .all(...ids);
  const live = new Map(rows.map((r) => [r.id, r]));
  return considered.map((c) => {
    const g = live.get(c.goal_id);
    if (!g) return c;
    // the real target, never the agent's stretch target: "abhi N enrollment baki hain" is read by the CSP as what is left to reach SBI's target
    // (on 26 Oct 2026 PMJDY target 20, done 3 was sent as 22 left, because the stretch target was 25)
    const target = Number(g.target_value || 0);
    const progress = Number(g.progress_value || 0);
    return { ...c, progress_value: progress, target_value: target, gap: Math.max(0, target - progress) };
  });
}

function extractSchemeFocus(considered, focusGoalId) {
  const dfsEntries = considered.filter((c) => SCHEME_DISPLAY_ORDER.includes(c.product));
  const focusEntry = considered.find((c) => c.goal_id === focusGoalId);
  if (!dfsEntries.length || !focusEntry || !SCHEME_DISPLAY_ORDER.includes(focusEntry.product)) return null;
  return { dfsEntries, focusEntry };
}

// One row per active CSP with a real, current (non-superseded) focus plan —
// a CSP focusPlanner.js hasn't planned yet (fewer than 2 active goals, or
// no sweep has run) has nothing real to report, so is correctly absent.
function listCspsWithFocusPlans(db, businessId) {
  return db
    .prepare(
      `SELECT me.id AS me_id, me.full_name, me.phone_e164, me.whatsapp_opt_in,
              fp.focus_goal_id, fp.considered
       FROM micro_entrepreneur me
       JOIN csp_focus_plan fp ON fp.micro_entrepreneur_id = me.id AND fp.superseded_by IS NULL
       WHERE me.business_id = ? AND me.status = 'active' AND me.deleted_at IS NULL`
    )
    .all(businessId);
}

function alreadyActioned(db, { meId, dayKey }) {
  return Boolean(
    db.prepare('SELECT 1 FROM csp_focus_digest_action WHERE micro_entrepreneur_id = ? AND day_key = ?').get(meId, dayKey)
  );
}

// The most recent prior send for this CSP (any earlier real day) — the
// baseline "enhancing" is measured against. Always strictly BEFORE today's
// row (called before today's INSERT), so each prior row is evaluated
// exactly once, the next time this CSP is sent a digest.
function findLastAction(db, meId) {
  return db.prepare('SELECT * FROM csp_focus_digest_action WHERE micro_entrepreneur_id = ? ORDER BY day_key DESC LIMIT 1').get(meId);
}

function logAction(db, { businessId, meId, dayKey, focusProduct, action, detail, variantKey, progressValueAtSend, now }) {
  db.prepare(
    `INSERT INTO csp_focus_digest_action (
      id, business_id, micro_entrepreneur_id, day_key, focus_product, action, detail,
      variant_key, progress_value_at_send, created_at, created_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'system:sara-agent')`
  ).run(crypto.randomUUID(), businessId, meId, dayKey, focusProduct, action, detail || null, variantKey, progressValueAtSend, now);
}

function loadVariantStats(db, businessId) {
  const rows = db.prepare('SELECT * FROM focus_digest_variant_stat WHERE business_id = ?').all(businessId);
  const stats = {};
  for (const r of rows) stats[r.variant_key] = { sent: r.sent_count, delivered: r.delivered_count, progressed: r.progressed_count };
  return stats;
}

function bumpStat(db, { businessId, variantKey, sentDelta = 0, deliveredDelta = 0, progressedDelta = 0, now }) {
  db.prepare(
    `INSERT INTO focus_digest_variant_stat (business_id, variant_key, sent_count, delivered_count, progressed_count, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(business_id, variant_key) DO UPDATE SET
       sent_count = sent_count + excluded.sent_count,
       delivered_count = delivered_count + excluded.delivered_count,
       progressed_count = progressed_count + excluded.progressed_count,
       updated_at = excluded.updated_at`
  ).run(businessId, variantKey, sentDelta, deliveredDelta, progressedDelta, now);
}

// The real {{2}} content, multi-line (for the audit log / a human reading
// it) — sanitizeVar() collapses this to one line before it's actually sent.
// Hinglish (Roman-script Hindi), matching the real example message the
// user gave 2026-08-27: "Namaste Abhimanyu Kumar Singh ji! Is mahine ab
// tak: PMJJBY-1, PMSBY-6, APY-1, PMJDY-7 enrolment hue hain. Aaj ka focus:
// APY mein abhi 11 enrollment baki hain..." `variant` only picks the
// closing encouragement line (variants.js) — the DATA (real per-scheme
// achieved counts, the real gap, the real focus scheme's full name) is
// always real and unvaried.
function buildSchemeSummary(dfsEntries, focusEntry, variant, monthLine = null, parts = null) {
  const byProduct = Object.fromEntries(dfsEntries.map((e) => [e.product, e]));
  const countsLine = SCHEME_DISPLAY_ORDER.filter((p) => byProduct[p])
    .map((p) => `${SCHEME_LABELS[p]}-${byProduct[p].progress_value}`)
    .join(', ');
  const focusFullName = SCHEME_FULL_NAMES[focusEntry.product];

  const lines = [
    parts && parts.opener ? parts.opener(countsLine) : `Is mahine ab tak: ${countsLine} enrolment hue hain.`,
    '',
    ...(parts && parts.progressLine ? [parts.progressLine, ''] : []),
    ...(monthLine ? [monthLine, ''] : []),
    `Aaj ka focus: ${focusFullName} mein abhi ${focusEntry.gap} enrollment baki hain, aaj grahako ko ${focusFullName.toLowerCase()} ki jankari dein.`,
    ...(parts && parts.tip ? ['', parts.tip] : []),
    '',
    variant.encouragement,
    '',
    'Shubhkamnayein 🌟',
  ];
  return lines.join('\n');
}

async function runFocusDigest(db, businessId, { now = Date.now(), sender, rand } = {}) {
  const nowDate = new Date(now);
  const result = { checked: 0, messaged: 0, skipped: 0, failed: 0, already_actioned: 0, not_scheme_focus: 0 };

  const template = findByName(db, businessId, TEMPLATE_NAME);
  if (!template) return { ...result, error: `no WhatsApp template registered for "${TEMPLATE_NAME}"` };

  const dayKey = isoDayKey(nowDate);
  const csps = listCspsWithFocusPlans(db, businessId);
  const messageSender = sender || resolveMessageSender(db, { businessId });
  const stats = loadVariantStats(db, businessId); // kept in-memory + updated as we go, so the bandit adapts within this same run too

  for (const me of csps) {
    const considered = freshenConsidered(db, JSON.parse(me.considered || '[]'));
    const schemeFocus = extractSchemeFocus(considered, me.focus_goal_id);
    if (!schemeFocus) {
      result.not_scheme_focus += 1;
      continue; // this CSP's current focus isn't a DFS scheme — not this digest's territory
    }
    const { dfsEntries, focusEntry: plannedFocus } = schemeFocus;
    // the scheme of the day (see daily.js): rotates with the weekday, falls back to the planner's choice when nothing is left to do on it
    const focusEntry = daily.pickTodaysFocus(dfsEntries, plannedFocus, dayKey);

    if (alreadyActioned(db, { meId: me.me_id, dayKey })) {
      result.already_actioned += 1;
      continue;
    }
    result.checked += 1;

    // Evaluate the LAST send's real outcome before picking today's variant —
    // real progress since then is credited to whatever variant was used.
    const priorAction = findLastAction(db, me.me_id);
    if (priorAction && priorAction.action === 'messaged' && priorAction.variant_key && priorAction.progress_value_at_send != null) {
      // the scheme changes from day to day, so progress is judged on the scheme the last message was about
      const priorEntry = dfsEntries.find((e) => e.product === priorAction.focus_product) || focusEntry;
      if (priorEntry.progress_value > priorAction.progress_value_at_send) {
        bumpStat(db, { businessId, variantKey: priorAction.variant_key, progressedDelta: 1, now });
        stats[priorAction.variant_key] = stats[priorAction.variant_key] || { sent: 0, delivered: 0, progressed: 0 };
        stats[priorAction.variant_key].progressed += 1;
      }
    }

    const variantKey = pickVariantExcluding(stats, rand, priorAction ? priorAction.variant_key : null);
    const variant = VARIANTS_BY_KEY[variantKey];

    let action;
    let detail = null;
    const saraBase = { businessId, meId: me.me_id, logic: 'sara', audience: 'csp', channel: 'whatsapp', recipient: me.phone_e164 || null, now,
      because: `Scheme status and today's focus: ${focusEntry && (focusEntry.product || focusEntry.name) ? (focusEntry.product || focusEntry.name) : 'the current focus scheme'}`,
      facts: { focus: focusEntry ? { product: focusEntry.product || focusEntry.name || null, progress: focusEntry.progress_value, target: focusEntry.target_value } : null, schemes: dfsEntries ? dfsEntries.length : 0 } };
    if (!me.phone_e164) {
      action = 'skipped_no_contact';
      result.skipped += 1;
      gateway.blocked(db, { ...saraBase, action });
    } else if (!me.whatsapp_opt_in) {
      action = 'skipped_no_consent';
      result.skipped += 1;
      gateway.blocked(db, { ...saraBase, action });
    } else {
      const name = sanitizeVar(me.full_name || 'Partner');
      const summary = sanitizeVar(buildSchemeSummary(dfsEntries, focusEntry, variant, require('../../org/summaryLines').forMessage(db, me.me_id, { nowMs: now }), daily.dailyParts({ dayKey, meId: me.me_id, todays: focusEntry, priorAction, dfsEntries })));
      const templateInfo = [template.template_id, name, summary].join('~');
      try {
        const sendResult = await gateway.route(db, { ...saraBase, facts: { ...saraBase.facts, summary }, send: () => messageSender.send({ channel: 'whatsapp', to: me.phone_e164, template: templateInfo }) });
        if (!sendResult || !sendResult.ok) throw new Error('sender reported failure');
        action = 'messaged';
        result.messaged += 1;
      } catch (err) {
        action = 'send_failed';
        detail = err.message;
        result.failed += 1;
      }
    }

    bumpStat(db, { businessId, variantKey, sentDelta: 1, deliveredDelta: action === 'messaged' ? 1 : 0, now });
    stats[variantKey] = stats[variantKey] || { sent: 0, delivered: 0, progressed: 0 };
    stats[variantKey].sent += 1;
    if (action === 'messaged') stats[variantKey].delivered += 1;

    logAction(db, {
      businessId,
      meId: me.me_id,
      dayKey,
      focusProduct: focusEntry.product,
      action,
      detail,
      variantKey,
      progressValueAtSend: focusEntry.progress_value,
      now,
    });
  }

  return result;
}

module.exports = {
  runFocusDigest,
  listCspsWithFocusPlans,
  extractSchemeFocus,
  freshenConsidered,
  buildSchemeSummary,
  loadVariantStats,
  findLastAction,
  logAction,
  bumpStat,
  alreadyActioned,
  isoDayKey,
  sanitizeVar,
  TEMPLATE_NAME,
  SCHEME_DISPLAY_ORDER,
};
