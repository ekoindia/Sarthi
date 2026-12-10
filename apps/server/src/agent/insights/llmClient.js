'use strict';

// The Insights agent's per-product sub-agent — deterministic, same
// no-AI-in-the-decision-path guarantee routine per-Goal planning already
// gives (Settings -> LLM Provider = 'offline'). This module previously
// shelled out to a real `claude` CLI process per product per CSP; that
// meant genuine AI reasoning ran on every server, for every partner,
// without ever going through the app's own Settings -> LLM Provider gate —
// invisible AI usage the operator never explicitly turned on, and (at real
// data scale — 500+ CSPs) a subprocess-per-product review job that could
// saturate the whole server for as long as it ran. `evaluateProduct` keeps
// its exact same signature and `{ raw, text }` return shape so runner.js's
// call site, and parseProductEvaluation's parsing of `text`, need no
// changes — only how the evaluation itself gets produced.

const ALLOWED_DIRECTIVE_TYPES = ['priority_change', 'tone'];

function hasActiveDirective(existingFeedback, directiveType) {
  return (existingFeedback || []).some((f) => f.directive_type === directiveType);
}

function singleChannelUsed(sentByChannel) {
  const used = Object.entries(sentByChannel || {}).filter(([, count]) => count > 0);
  return used.length === 1 ? used[0][0] : null;
}

// Same conclusions the LLM-backed version reliably reached in practice
// (channel-switch once a CSP is stuck on one channel with no movement;
// priority-raise once repeated outreach hasn't moved a stalled goal) —
// just reached by reading the same facts directly instead of asking a
// model to restate them.
function evaluateProductDeterministic({ product, existingFeedback }) {
  const { pace_status: paceStatus, progress_pct: progressPct, sent_total: sentTotal, sent_by_channel: sentByChannel, priority } = product;
  const alreadyHighPriority = priority === 'high' || priority === 'urgent';
  let severity = 'low';
  let assessment;
  let recommendation = null;

  if (paceStatus === 'achieved') {
    assessment = 'Target achieved for this cycle.';
  } else if (paceStatus === 'on_track') {
    assessment = `On track at ${progressPct}% of target.`;
  } else if (paceStatus === 'missed') {
    severity = 'high';
    assessment = `Missed the target after ${sentTotal} nudge(s), ${progressPct}% of goal reached.`;
    if (!alreadyHighPriority && !hasActiveDirective(existingFeedback, 'priority_change')) {
      recommendation = {
        directive_type: 'priority_change',
        instruction: 'Raise this goal to high priority given the missed target despite repeated outreach.',
        rationale: `${sentTotal} nudge(s) sent, only ${progressPct}% of target reached before the deadline.`,
      };
    }
  } else {
    // at_risk
    severity = sentTotal >= 3 ? 'high' : 'medium';
    assessment = `At risk at ${progressPct}% of target after ${sentTotal} nudge(s).`;
    const singleChannel = singleChannelUsed(sentByChannel);
    if (sentTotal >= 3 && singleChannel && !hasActiveDirective(existingFeedback, 'tone')) {
      recommendation = {
        directive_type: 'tone',
        instruction: `Switch outreach from ${singleChannel}-only to a different channel for this partner.`,
        rationale: `All ${sentTotal} send(s) so far were ${singleChannel}-only, yielding ${progressPct}% progress.`,
      };
    } else if (sentTotal >= 3 && !alreadyHighPriority && !hasActiveDirective(existingFeedback, 'priority_change')) {
      recommendation = {
        directive_type: 'priority_change',
        instruction: 'Raise this goal’s priority since repeated outreach has not moved progress.',
        rationale: `${sentTotal} nudge(s) sent, still ${progressPct}% of target with pace at_risk.`,
      };
    }
  }

  return { assessment, severity, recommendation };
}

// An operator's own priority instruction for this goal stands: the review does not add its own on top. Its own earlier instruction does not count, it is replaced each day.
function dropIfOperatorHasOne(rec, existingFeedback) {
  if (!rec) return null;
  const theirs = (existingFeedback || []).some((f) => f.directive_type === rec.directive_type && f.created_by && !String(f.created_by).startsWith('system:insights'));
  return theirs ? null : rec;
}

// Kept async to match the previous provider-backed signature — callers
// (runner.js) already `await` this, and a future real provider could be
// slotted back in behind the same interface without touching runner.js.
async function evaluateProduct(input) {
  // with the facts about the CSP the product is diagnosed by named scenario; without them (no daily numbers) it is judged the plain way
  const diagnosis = input.facts ? require('./scenarios').diagnose(input.facts, input.product) : null;
  const evaluation = diagnosis
    ? { assessment: diagnosis.assessment, severity: diagnosis.severity, recommendation: dropIfOperatorHasOne(diagnosis.recommendation, input.existingFeedback), scenario: diagnosis.scenario, evidence: diagnosis.evidence, also: diagnosis.also }
    : evaluateProductDeterministic(input);
  const text = JSON.stringify(evaluation);
  return { raw: text, text };
}

module.exports = { evaluateProduct, evaluateProductDeterministic, ALLOWED_DIRECTIVE_TYPES };
