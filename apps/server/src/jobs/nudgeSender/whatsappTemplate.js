'use strict';

// Builds the actual outbound WhatsApp send for a Nudge, now that all 5
// Meta-approved templates exist (Settings → Message Templates). Picks the
// SAME shape emailTemplate.js's pickShape() would (same real Goal/focus-plan
// state, same 5 shapes — monthly_progress/slab_incentive/compliance_deadline/
// achieved/onetime_progress), looks up THIS business's own registered
// template for that shape (entities/whatsappTemplates — the numeric id is
// per-WhatsApp-Business-Account, never hardcoded here), and fills its
// variable slots in the fixed order below using the same real-data
// formatters emailTemplate.js uses — so the WhatsApp and Email versions of
// the same Nudge always agree on numbers/wording.
//
// The variable ORDER here is fixed by this code (not read off the
// business's own free-text `variables` labels — those are just a
// human-readable reminder of what was submitted to Meta). A registered
// template whose variable COUNT doesn't match what a shape needs is a
// misconfiguration, not something to guess through: it fails loud (that
// Nudge's send_error names exactly what's wrong) rather than sending
// mismatched slots to a real Meta template.

const { findByName } = require('../../entities/whatsappTemplates/repository');
const { pickShape, fmtAmount, daysUntil, parseSlabRationale } = require('./emailTemplate');
const focusDigest = require('../focusDigest/runner');
const { VARIANTS_BY_KEY, pickVariant } = require('../focusDigest/variants');

// English, not emailTemplate.js's Hindi `fmtDate` — Meta template variable
// slots here are plain data (date/name), not Hindi prose like the email
// body, so they stay in English regardless of the app's Hindi UI copy.
function fmtDateEn(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
}

// shape -> { templateName, varCount } — varCount matches exactly what was
// registered for SBI Kiosk's 5 approved templates (Settings → Message
// Templates): monthly_progress(6), slab_incentive(5),
// compliance_deadline_template(4), achieved_template(2),
// one_time_progress_template(4).
const SHAPE_TEMPLATES = {
  monthly_progress: { templateName: 'monthly_progress', varCount: 6 },
  slab_incentive: { templateName: 'slab_incentive', varCount: 5 },
  compliance_deadline: { templateName: 'compliance_deadline_template', varCount: 4 },
  achieved: { templateName: 'achieved_template', varCount: 2 },
  onetime_progress: { templateName: 'one_time_progress_template', varCount: 4 },
};

// goinfinito's templateinfo wire format is tilde-separated
// ("<id>~<var1>~<var2>~..."), so a variable value containing a literal '~'
// would corrupt the slot boundaries — strip it (Hindi/Latin names, amounts,
// and dates never legitimately contain one) and collapse newlines, which
// the format also can't carry.
function sanitizeVar(v) {
  return String(v ?? '')
    .replace(/~/g, ' ')
    .replace(/[\r\n]+/g, ' ')
    .trim();
}

// Same per-shape variable values as emailTemplate.js's composeCopy(), just
// returned as an ordered array (Meta template slots are positional, not
// named) instead of Hindi sentences.
function buildWhatsAppVars(shape, { me, goal, product, focusPlan }) {
  const name = (me && me.full_name) || 'Partner';
  const productName = (product && product.name) || goal.title;
  const progressPct = Math.round(Number(goal.progress_pct || 0));
  const gap = Math.max(0, Number(goal.target_value || 0) - Number(goal.progress_value || 0));
  const gapStr = fmtAmount(gap, goal.unit);
  const progressStr = `${fmtAmount(goal.progress_value, goal.unit)}/${fmtAmount(goal.target_value, goal.unit)}`;
  const deadline = fmtDateEn(goal.current_period_end);
  const daysLeft = daysUntil(goal.current_period_end);

  switch (shape) {
    case 'achieved':
      return [name, productName];
    case 'slab_incentive': {
      const { amount, tier } = parseSlabRationale(focusPlan && focusPlan.rationale);
      return [name, gapStr, amount ? `₹${amount}` : '', tier || 'DFS', deadline];
    }
    case 'compliance_deadline':
      return [name, productName, deadline, gapStr];
    case 'onetime_progress':
      return [name, productName, gapStr, deadline];
    default: // monthly_progress
      return [name, productName, progressStr, `${progressPct}%`, daysLeft != null ? String(daysLeft) : '', deadline];
  }
}

// SARA — the real DFS-scheme (PMJJBY/PMSBY/APY/PMJDY) status+focus digest,
// now sent through the SAME real Nudge/AgentPlan pipeline every other
// channel/product goes through, per explicit user request 2026-08-27: "the
// sara one is the same as of the product... nudges should be sent for it
// only" — i.e. stop maintaining a second, parallel autonomous send path
// (jobs/focusDigest's now-deleted standalone scheduler) for the exact same
// decision agent/focusPlanner.js already makes per-Goal; instead, WHEN the
// CSP's currently-focused Goal's own real Nudge is acknowledged and sent
// (same human-in-the-loop as every other Nudge), send THIS content if it's
// a scheme Goal, so "Partners Nudged Today"/"Plans Executed Today" and
// this send are the same real event, not two disconnected numbers.
//
// Only fires when: this Nudge's Goal IS the CSP's current real focus_goal_id
// (agent/focusPlanner.js's decision) AND that focus is a DFS scheme (not
// Eric's rural-commission territory) AND the business has registered the
// 'focus_product_weekly' template. Any of those being false falls straight
// through to the ordinary 5-shape system below — never a silent no-op.
//
// Returns null (not this shape) rather than throwing, since "not the
// scheme focus" is the ordinary case for most Nudges, not a
// misconfiguration.
function buildFocusDigestContent(db, businessId, { me, goal, focusPlan }, now = new Date()) {
  if (!focusPlan || focusPlan.focus_goal_id !== goal.id) return null;
  const considered = JSON.parse(focusPlan.considered || '[]');
  const schemeFocus = focusDigest.extractSchemeFocus(considered, focusPlan.focus_goal_id);
  if (!schemeFocus) return null;

  const template = findByName(db, businessId, focusDigest.TEMPLATE_NAME);
  if (!template) return null; // not registered — fall back to the ordinary shape system

  // Real dedup: this CSP may already have been reached today by ANOTHER
  // path — the old standalone batch's leftover data, a manual "Run now",
  // or a second Nudge for a different Goal that also happened to be their
  // scheme focus. Found live 2026-08-27: without this check, a second real
  // attempt still tries to send, then the audit-log INSERT hits
  // csp_focus_digest_action's real UNIQUE(micro_entrepreneur_id, day_key)
  // constraint and throws INSIDE the send try/catch — which marks an
  // otherwise-successful real WhatsApp send as `send_failed`, a false
  // failure record for a message that may have actually gone out. Checking
  // first avoids the duplicate real send entirely, not just the DB error.
  const dayKey = focusDigest.isoDayKey(now);
  if (focusDigest.alreadyActioned(db, { meId: me.id, dayKey })) return null;

  const { dfsEntries, focusEntry } = schemeFocus;
  const stats = focusDigest.loadVariantStats(db, businessId);
  const variantKey = pickVariant(stats);
  const variant = VARIANTS_BY_KEY[variantKey];
  const name = sanitizeVar((me && me.full_name) || 'Partner');
  const summary = sanitizeVar(focusDigest.buildSchemeSummary(dfsEntries, focusEntry, variant, require('../../org/summaryLines').forMessage(db, me.id, { nowMs: now instanceof Date ? now.getTime() : now })));
  const templateInfo = [template.template_id, name, summary].join('~');

  return {
    templateInfo,
    shape: 'scheme_focus_digest',
    templateName: focusDigest.TEMPLATE_NAME,
    focusDigestMeta: { meId: me.id, focusProduct: focusEntry.product, variantKey, progressValueAtSend: focusEntry.progress_value },
  };
}

// buildWhatsAppContent(db, businessId, { me, goal, product, nudge, focusPlan }, now?)
//   -> { templateInfo, shape, templateName, focusDigestMeta? }
// Throws (never sends a guessed/misaligned message) when this business
// hasn't registered a template for the shape, or registered one with the
// wrong variable count.
function buildWhatsAppContent(db, businessId, input, now = new Date()) {
  const focusDigestContent = buildFocusDigestContent(db, businessId, input, now);
  if (focusDigestContent) return focusDigestContent;

  const shape = pickShape(input);
  const { templateName, varCount } = SHAPE_TEMPLATES[shape];
  const template = findByName(db, businessId, templateName);
  if (!template) {
    throw new Error(
      `no WhatsApp template registered for "${templateName}" — register its Meta-approved template ID under Settings → Message Templates`
    );
  }
  if (template.variables.length !== varCount) {
    throw new Error(
      `WhatsApp template "${templateName}" has ${template.variables.length} variable(s) registered, but this message needs ${varCount} — check it against the approved Meta template body`
    );
  }
  const values = buildWhatsAppVars(shape, input).map(sanitizeVar);
  const templateInfo = [template.template_id, ...values].join('~');
  return { templateInfo, shape, templateName };
}

module.exports = { buildWhatsAppContent, buildFocusDigestContent, SHAPE_TEMPLATES, buildWhatsAppVars, sanitizeVar };
