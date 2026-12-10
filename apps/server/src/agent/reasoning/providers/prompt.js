'use strict';

// Shared prompt surface for every REAL provider (Anthropic API, OpenRouter, Claude CLI).
// This is the forced `emit_plan` structured-output contract (agent-engine-architecture.md
// §5.1) plus the layered system/user prompt, lifted verbatim from the original
// anthropicComposer.js so all three adapters speak the identical contract and the existing
// Ring C validator + one-repair-turn loop (reasoningClient.js) works unchanged for each.
//
// Keeping this in one place is what lets OpenRouter (OpenAI-style function calling) and the
// Claude CLI (instructed JSON) reuse the exact same schema and prose the Anthropic path uses.

// The forced structured-output schema (agent-engine-architecture.md §5.1).
const EMIT_PLAN_TOOL = {
  name: 'emit_plan',
  description: 'Emit the final plan for this ME×Goal. Call exactly once.',
  input_schema: {
    type: 'object',
    additionalProperties: false,
    required: ['proceed', 'rationale'],
    properties: {
      proceed: { type: 'boolean' },
      rationale: { type: 'string', minLength: 20 },
      // Additive, OPTIONAL (Feature 2). The model MAY cite which <context> signals drove the
      // plan; the harness re-derives the authoritative, fact-backed citation list in code, so
      // these are advisory and never fabricate evidence. Omitting them keeps every existing
      // provider working unchanged.
      grounded_in: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            signal: { type: 'string' },
            glyph: { type: 'string' },
            label: { type: 'string' },
            delta: { type: 'string' },
          },
        },
      },
      nudge: {
        type: 'object',
        additionalProperties: false,
        required: ['channel', 'what', 'why', 'cta', 'priority', 'language'],
        properties: {
          channel: { enum: ['sms', 'whatsapp', 'email', 'call'] },
          what: { type: 'string' },
          why: { type: 'string' },
          cta: { type: 'string' },
          cta_link: { type: 'string' },
          priority: { enum: ['low', 'normal', 'high', 'urgent'] },
          language: { type: 'string' },
          cited_signal: {
            type: 'object',
            properties: {
              signal: { type: 'string' },
              glyph: { type: 'string' },
              label: { type: 'string' },
              delta: { type: 'string' },
            },
          },
          send_window: {
            type: 'object',
            properties: { earliest: { type: 'string' }, latest: { type: 'string' }, tz: { type: 'string' } },
          },
          success_criterion: {
            type: 'object',
            required: ['metric', 'target_delta', 'by'],
            properties: {
              metric: { type: 'string' },
              target_delta: { type: 'number' },
              by: { type: 'string' },
            },
          },
          considered_and_rejected: { type: 'array', items: { type: 'string' } },
        },
      },
    },
  },
};

function systemPrompt(bundle) {
  return [
    'You are a planning agent for ONE micro-entrepreneur\'s ONE goal. You do not send messages.',
    'You compose the substance and choose ONLY among the channels offered in <policy>.eligible_channels.',
    'Hard rules: never promise guaranteed returns or earnings; never use coercive or shame framing;',
    'every claim in `why` MUST cite a number present in <facts>; never invent a channel not offered;',
    'never claim progress that did not happen.',
    `Business tone policy: ${bundle.business.tone_policy || 'financial_strict'}.`,
    'Frame monthly goals as pace-within-period; one-time goals as time-to-deadline + absolute gap.',
    'End by calling emit_plan exactly once.',
  ].join(' ');
}

function userMessage(bundle) {
  const facts = {
    metric: bundle.facts.metric,
    unit: bundle.facts.unit,
    progress_value: bundle.facts.progress_value,
    target_value: bundle.facts.target_value,
    progress_pct: bundle.facts.progress_pct,
    gap_to_target: bundle.facts.gap_to_target,
    pace_status: bundle.facts.pace_status,
    days_remaining: bundle.facts.days_remaining,
    period: bundle.facts.period,
    goal_type: bundle.facts.goal_type,
    trend_delta: bundle.facts.trend_delta,
    last_event_on: bundle.facts.last_event_on,
    current_period_end: bundle.facts.current_period_end,
  };
  const policy = {
    eligible_channels: bundle.eligibleChannels,
    preferred_channel: bundle.policy.preferred_channel,
    preferred_language: bundle.policy.preferred_language,
    product_kind: bundle.product ? bundle.product.kind : null,
    tone_policy: bundle.business.tone_policy || 'financial_strict',
    priority: bundle.goal.priority || 'normal',
    chosen_channel_hint: bundle.chosenChannel,
    send_window: bundle.sendWindow,
  };
  const directives = [...((bundle.soft && bundle.soft.directives) || []), ...((bundle.hard && bundle.hard.directives) || [])];
  // <context> tier (Feature 2): the partner-context signals available to individualise the
  // plan. Presentation for the model only — the harness independently builds the persisted,
  // fact-backed citations. When the plan is a generic fallback, the model is told to keep the
  // copy segment-level and NOT cite this partner's own context.
  const context = bundle.context
    ? {
        tier: bundle.context.tier,
        location: bundle.context.geo_city || bundle.context.geo_state || null,
        tenure_start: bundle.context.tenure_start,
        awards: bundle.context.awards,
        latest_achievement: bundle.context.latest_achievement_summary,
        performance_trend_label: bundle.context.performance_trend_label,
        progress_pct: bundle.context.progress_pct,
        pace_status: bundle.context.pace_status,
        generic_fallback: Boolean(bundle.genericFallback),
      }
    : null;
  return [
    `<facts>\n${JSON.stringify(facts)}\n</facts>`,
    `<policy>\n${JSON.stringify(policy)}\n</policy>`,
    `<context>\n${JSON.stringify(context || {})}\n</context>`,
    `<history>\n${JSON.stringify(bundle.history || {})}\n</history>`,
    `<operator_directives>\n${JSON.stringify(directives.map((d) => ({ directive_type: d.directive_type, instruction: d.instruction, effective_from: d.effective_from })))}\n</operator_directives>`,
    bundle.genericFallback
      ? 'This partner has incomplete context — compose a SEGMENT-LEVEL plan. Keep the copy factual to the goal gap; do NOT cite this partner\'s own trend/awards/tenure.'
      : 'Compose the plan for this goal and return it via the emit_plan tool.',
  ].join('\n\n');
}

// The single repair turn quotes the specific violation (agent-engine-architecture.md §3).
function repairMessage(violation) {
  return `Your previous draft violated a hard rule: ${violation}. Re-emit emit_plan fixing exactly that; keep everything else.`;
}

// Map the raw emit_plan tool input (identical shape from all three real providers) onto the
// PlanDraft the engine consumes (agent-engine-architecture.md §5.1). `composer` names the
// provider so the produced plan is auditable back to the model that authored it.
function toolInputToDraft(out, bundle, { composer, model }) {
  return {
    proceed: out.proceed !== false,
    rationale: out.rationale,
    // Advisory (Feature 2): carried through for audit, but the planner re-derives the
    // authoritative citations in code — a model that omits these changes nothing.
    grounded_in: Array.isArray(out.grounded_in) ? out.grounded_in : undefined,
    generic_fallback: Boolean(bundle.genericFallback),
    nudge: out.nudge
      ? {
          channel: out.nudge.channel,
          what: out.nudge.what,
          why: out.nudge.why,
          cta: out.nudge.cta,
          cta_link: out.nudge.cta_link,
          priority: out.nudge.priority,
          language: out.nudge.language,
          send_window: out.nudge.send_window,
          success_criterion: out.nudge.success_criterion,
          considered_and_rejected: out.nudge.considered_and_rejected,
          cited_signal: out.nudge.cited_signal || null,
          why_progress_event_id: bundle.facts.trend && bundle.facts.trend.last_event_id,
        }
      : null,
    meta: {
      composer,
      model,
      tier: bundle.escalation.tier,
      escalation_level: bundle.escalation.level,
    },
  };
}

module.exports = { EMIT_PLAN_TOOL, systemPrompt, userMessage, repairMessage, toolInputToDraft };
