'use strict';

// Deterministic model-tier routing (agent-engine-architecture.md §1). The harness picks
// the tier from computed signals; the choice is recorded on the plan so an auditor sees
// which model produced which plan. Also exposes the boolean the channel policy reads to
// decide whether escalation to a more intrusive channel is warranted.

const { config } = require('../config');

// A goal is "compliance-flavored" when it's a non-sales activity with a hard deadline
// (planning-spec §4.4) — those get the higher-scrutiny planner.
function isCompliance(goal, productKind) {
  return productKind === 'activity' && goal.goal_type === 'one_time' && Boolean(goal.due_date);
}

// escalation ctx: { goal, progress, productKind, priorPlan, priorityBias }
function computeEscalation(ctx) {
  const { goal, progress } = ctx;
  const pace = progress.pace_status;
  const atRisk = pace === 'at_risk' || pace === 'missed';
  const effectivePriority = goal.priority || 'normal';
  const highPriority = effectivePriority === 'high' || effectivePriority === 'urgent' || (ctx.priorityBias || 0) > 0;
  const compliance = isCompliance(goal, ctx.productKind);
  const firstPlanOfPeriod =
    !ctx.priorPlan ||
    (goal.goal_type === 'monthly_recurring' &&
      ctx.priorPlan.planned_period_key &&
      ctx.priorPlan.planned_period_key !== progress.period_key);

  const total = Math.max(1, require('./dates').daysBetween(progress.current_period_start, progress.current_period_end));
  const daysRemainingFraction = progress.days_remaining / total;
  const shortTime = daysRemainingFraction <= config.guardrails.escalationDaysFraction;

  const escalate = atRisk || highPriority || compliance || firstPlanOfPeriod;
  const tier = escalate ? 'planner' : 'default'; // planner=Opus, default=Sonnet
  const level = escalate
    ? [atRisk && 'at_risk', highPriority && 'priority', compliance && 'compliance', firstPlanOfPeriod && 'first_plan']
        .filter(Boolean)
        .join('+')
    : 'routine';

  return {
    tier,
    model: config.models[tier],
    level,
    atRisk,
    compliance,
    highPriority,
    shortTime,
    daysRemainingFraction,
    // Channel escalation (a more intrusive channel) is warranted ONLY by the pace/deadline
    // triggers of planning-spec §1.4 — at_risk AND little time left. A goal's static
    // baseline priority still routes the higher model tier (see `escalate` above) and lifts
    // copy priority, but it is NOT a §1.4 channel-escalation trigger on its own, so an
    // on_track high-priority goal is not blasted up the intrusion ladder. Operator
    // priority_change is layered in by the planner via softEffects.priorityBias.
    channelEscalation: atRisk && shortTime,
  };
}

module.exports = { computeEscalation, isCompliance };
