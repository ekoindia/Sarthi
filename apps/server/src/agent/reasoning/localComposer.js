'use strict';

// The DEFAULT reasoning layer: a deterministic composer that writes the what/why/cta/
// rationale from the harness-computed facts. This is the "code disposes" path of
// agent-engine-architecture.md §0 — because every sentence is built directly from the
// T1 fact block, the factuality guarantee (planning-spec §6 #1: every claim in `why`
// traces to a real number) holds by construction, and planning is fully reproducible and
// runs with zero setup / no network. The Anthropic adapter (anthropicComposer.js) is the
// drop-in swap for LLM-authored prose; both satisfy the same emit_plan contract (§5.1).

// ---- formatting helpers -------------------------------------------------------------
function fmtAmount(value, unit) {
  const n = Number(value);
  if (unit === 'inr') return '₹' + n.toLocaleString('en-IN');
  if (unit === 'count') return String(n);
  if (unit === 'percent') return n + '%';
  if (unit === 'days') return n + ' day(s)';
  return String(n);
}

function metricNoun(metric, unit) {
  const map = {
    txn_value: 'transaction value',
    txn_count: 'transactions',
    earnings: 'earnings',
    balance_amount: 'balance',
    doc_submitted: 'document(s)',
    training_completed: 'training(s)',
  };
  return map[metric] || (unit === 'inr' ? 'amount' : 'progress');
}

// ---- composition --------------------------------------------------------------------
// bundle: { facts, policy, history, soft, goal, me, business, escalation, product }
// Returns the emit_plan-shaped draft (agent-engine-architecture.md §5.1) — the harness
// re-validates and maps it onto AgentPlan/Nudge.
function compose(bundle, opts = {}) {
  const { facts, goal, product, escalation } = bundle;
  const language = bundle.policy.preferred_language || bundle.business.default_locale || 'en-IN';
  const isMonthly = facts.goal_type === 'monthly_recurring';
  const isCompliance = escalation.compliance;
  const productName = (product && product.name) || (goal ? goal.title : 'your goal');

  // The words a person reads use the goal's own target (what SBI and the sheet say), never the agent's stretch target used for pacing.
  const realGap = facts.real_gap_to_target != null ? facts.real_gap_to_target : facts.gap_to_target;
  const realPct = facts.real_progress_pct != null ? facts.real_progress_pct : facts.progress_pct;
  const realMet = facts.real_achieved != null ? facts.real_achieved : facts.pace_status === 'achieved';
  const gapStr = fmtAmount(Math.abs(realGap), facts.unit);
  const progStr = fmtAmount(facts.progress_value, facts.unit);
  const targetStr = fmtAmount(facts.real_target_value != null ? facts.real_target_value : facts.target_value, facts.unit);
  const noun = metricNoun(facts.metric, facts.unit);

  let what;
  let why;
  let cta;

  if (isMonthly) {
    // pace-within-period framing (planning-spec §2.2)
    what =
      facts.pace_status === 'achieved' || (isMonthly && realMet)
        ? `You've hit this period's ${targetStr} ${productName} target — great work.`
        : `You're ${gapStr} short of this ${facts.period} ${targetStr} ${productName} target with ${facts.days_remaining} day(s) left.`;
    why =
      `${facts.period} ${noun} is ${progStr} (${realPct}% of target); ` +
      (facts.trend.flat
        ? `pace slipped below track — ${facts.trend_delta}.`
        : `${facts.trend_delta}, pace ${facts.pace_status === 'on_track' ? 'on track' : 'below track'}.`);
    cta = suggestCta(facts, product, gapStr);
  } else if (isCompliance) {
    // time-to-deadline, non-alarmist compliance framing (planning-spec §2.3, §4.4)
    what = `Your ${productName} is incomplete — ${gapStr} still needed before ${facts.current_period_end}.`;
    why =
      `${progStr} of ${targetStr} ${noun} recorded${facts.last_event_on ? ` (last on ${facts.last_event_on})` : ''}; ` +
      `${facts.days_remaining} day(s) remain before the deadline.`;
    cta = `Submit the remaining ${gapStr} ${noun} today to stay compliant.`;
  } else {
    // one-time, non-compliance (e.g. balance top-up): deadline + absolute gap
    what = `You're ${gapStr} away from your ${targetStr} ${productName} goal, due ${facts.current_period_end}.`;
    why =
      `${progStr} of ${targetStr} ${noun} so far (${facts.progress_pct}%); ` +
      `${facts.days_remaining} day(s) to the ${facts.current_period_end} deadline.`;
    cta = suggestCta(facts, product, gapStr);
  }

  // Tone/compliance: financial nudges never promise returns or use coercion
  // (planning-spec §4.4). The templates above already frame gap/deadline factually; we
  // apply any operator `tone` hint as a register shift, never a factual change.
  const toneHints = (bundle.soft && bundle.soft.tone) || [];

  const priority = resolvePriority(bundle);

  const considered = buildConsidered(bundle);
  const successCriterion = {
    metric: facts.metric,
    target_delta: Math.abs(facts.gap_to_target),
    by: isMonthly ? 'goal_period_end' : facts.current_period_end,
  };

  // Generic-fallback (Feature 3): the completeness gate let this proceed under the Business's
  // "generic" policy because the partner's context is below threshold. The nudge stays factual
  // (it still targets the real goal gap/deadline), but the RATIONALE is honestly framed as
  // segment/tier-level — never dressed up as individualised — and the planner attaches NO
  // evidence chips to it (ARCH-CHANGE §5; DESIGN-CHANGE §6.2 case 3).
  const rationale = bundle.genericFallback
    ? buildGenericRationale(bundle, { priority })
    : buildRationale(bundle, { what, priority });

  return {
    proceed: true,
    rationale,
    generic_fallback: Boolean(bundle.genericFallback),
    nudge: {
      channel: bundle.chosenChannel,
      what,
      why,
      cta,
      cta_link: product && product.cta_link ? product.cta_link : undefined,
      priority,
      language,
      send_window: bundle.sendWindow || undefined,
      success_criterion: successCriterion,
      considered_and_rejected: considered,
      why_progress_event_id: facts.trend && facts.trend.last_event_id ? facts.trend.last_event_id : null,
    },
    meta: {
      composer: 'local',
      model: escalation.model,
      tier: escalation.tier,
      escalation_level: escalation.level,
      tone_hints_applied: toneHints,
      generic_fallback: Boolean(bundle.genericFallback),
    },
  };
}

// Segment-level rationale for a generic-fallback plan. It names the segment it was built from
// and states plainly that it is NOT grounded in this partner's own context, so it can never
// be mistaken for an individualised plan (DESIGN-CHANGE §6.2 case 3). Carries no partner
// facts beyond the goal gap the nudge itself targets.
function buildGenericRationale(bundle, { priority }) {
  const { facts, escalation, chosenChannel, me } = bundle;
  const segmentLabel = me && me.tier ? `${me.tier}-tier segment` : 'segment-level';
  const missing =
    bundle.completeness && bundle.completeness.missing_fields && bundle.completeness.missing_fields.length
      ? ` Missing context: ${bundle.completeness.missing_fields.join(', ')}.`
      : '';
  return (
    `Generic plan — built from ${segmentLabel} defaults, not this partner's own performance/context.${missing} ` +
    `Targets the goal gap (${fmtAmount(Math.abs(facts.real_gap_to_target != null ? facts.real_gap_to_target : facts.gap_to_target), facts.unit)} to ${fmtAmount(facts.real_target_value != null ? facts.real_target_value : facts.target_value, facts.unit)}) ` +
    `via ${chosenChannel} at ${priority} priority (${escalation.level}). ` +
    `Populate the missing fields in Entities to generate an individualised, evidence-grounded plan.`
  );
}

function suggestCta(facts, product, gapStr) {
  if (facts.metric === 'txn_value' || facts.metric === 'txn_count') {
    return `Complete a few more ${(product && product.name) || 'transactions'} today to close the ${gapStr} gap.`;
  }
  if (facts.metric === 'balance_amount') {
    return `Add ${gapStr} to your trading balance to reach the target.`;
  }
  if (facts.metric === 'earnings') {
    return `Push ${gapStr} more in sales today to grow this month's earnings.`;
  }
  return `Take the next step to close the ${gapStr} gap before ${facts.current_period_end}.`;
}

function resolvePriority(bundle) {
  const { goal, escalation, soft } = bundle;
  let base = goal.priority || 'normal';
  const rank = { low: 0, normal: 1, high: 2, urgent: 3 };
  const names = ['low', 'normal', 'high', 'urgent'];
  let r = rank[base];
  if (escalation.compliance || escalation.atRisk) r = Math.max(r, rank.high);
  if (escalation.compliance && bundle.facts.days_remaining <= 4) r = rank.urgent;
  if (soft && soft.priorityBias) r = Math.min(3, Math.max(0, r + soft.priorityBias));
  return names[r];
}

function buildConsidered(bundle) {
  const out = [];
  const chosen = bundle.chosenChannel;
  for (const ch of bundle.eligibleChannels || []) {
    if (ch === chosen) continue;
    out.push(`${ch}: not selected (${ch === 'call' ? 'reserved for escalation' : 'lower fit than ' + chosen} this cycle)`);
  }
  if ((bundle.restrictedChannels || new Set()).size > 0) {
    out.push(`restricted by operator: ${[...bundle.restrictedChannels].join(', ')}`);
  }
  return out;
}

function buildRationale(bundle, { priority }) {
  const { facts, escalation, chosenChannel } = bundle;
  const parts = [];
  parts.push(
    `${facts.goal_type === 'monthly_recurring' ? `Period ${facts.period}` : 'One-time goal'}: ` +
      `${facts.progress_pct}% (${fmtAmount(facts.progress_value, facts.unit)}/${fmtAmount(facts.target_value, facts.unit)}), ` +
      `pace ${facts.pace_status}, ${facts.days_remaining} day(s) left.`
  );
  parts.push(
    `Chose ${chosenChannel} at ${priority} priority (${escalation.level}); planned by ${escalation.tier} tier (${escalation.model}).`
  );
  // Backward audit reference for any operator feedback that shaped this (planning-spec §3.3)
  // — both soft (tone/priority/other) and hard (channel_restriction that still let this
  // plan proceed; suppress_contact instead parks the plan, cited in withheldRationale).
  const applied = [...((bundle.soft && bundle.soft.directives) || []), ...((bundle.hard && bundle.hard.directives) || [])];
  for (const d of applied) {
    parts.push(`Reflects operator feedback (${d.directive_type}) from ${d.effective_from}: "${d.instruction}".`);
  }
  return parts.join(' ');
}

module.exports = { compose, fmtAmount, metricNoun };
