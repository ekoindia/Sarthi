'use strict';

// The park/proceed gate — planning-spec §1.3 step 4, evaluated in strict order (first
// true wins). Runs in code BEFORE any model call (Ring A) so a parked/failed goal costs
// zero tokens and can never be nudged past a consent/fatigue/suppress wall
// (agent-engine-architecture.md §3, §6.1).

// ctx: {
//   goal, progress (from computeGoalProgress), me, business,
//   eligibleForContact: string[]   // consent+business+contact channels (ignores fatigue)
//   fatigue: { count, cap },
//   suppressDirective: feedbackRow|null,
//   sendWindow: {...}|null,          // null => no viable send time today
//   completeness: {complete, score, total, missing_fields[], hard_missing[]}|null,
//   completenessPolicy: 'off' | 'block' | 'generic',   // per-Business, default 'off'
// }
// Returns { decision, withheldReason, detail }.
//   decision: 'skip' | 'park' | 'fail' | 'proceed'
function evaluateGate(ctx) {
  const { goal, progress } = ctx;

  // 1. Goal not open for planning → no plan at all this cycle.
  if (goal.status !== 'active') {
    return { decision: 'skip', detail: `goal status is '${goal.status}', not active` };
  }

  // 1b. Context completeness gate (Feature 3, ARCH-CHANGE §5). Placed immediately after the
  //     goal-active check and BEFORE the achieved/fatigue/contact walls because "do we have
  //     enough context to individualise at all" is logically upstream of "should we nudge
  //     this cycle". Runs only when the Business has opted into a policy — with the default
  //     'off' the check is computed for the UI but never gates, so pre-rollout planning is
  //     byte-for-byte unchanged (ACCEPTANCE-CHANGE §AC3.1, §R1). First-true-wins as always.
  if (ctx.completeness && !ctx.completeness.complete) {
    const policy = ctx.completenessPolicy || 'off';
    if (policy === 'block' || policy === 'generic') {
      const c = ctx.completeness;
      const detail =
        `${c.score}/${c.total} required context fields present` +
        (c.hard_missing && c.hard_missing.length ? `; hard-required missing: ${c.hard_missing.join(', ')}` : '') +
        (c.missing_fields && c.missing_fields.length ? `; missing: ${c.missing_fields.join(', ')}` : '');
      if (policy === 'generic') {
        // Proceed, but flag the composer to build a segment/tier-level plan with NO
        // per-partner evidence — the plan is honestly labelled generic downstream.
        return { decision: 'proceed', genericFallback: true, completeness: c, detail };
      }
      // Block: refuse to plan. A `failed` plan with the new reason, no model call, no nudge.
      return { decision: 'fail', withheldReason: 'context_incomplete', detail, completeness: c };
    }
  }

  // 2. Current-period target already met → park (goal_already_achieved).
  if (progress.achieved) {
    return {
      decision: 'park',
      withheldReason: 'goal_already_achieved',
      detail:
        goal.goal_type === 'monthly_recurring'
          ? `period ${progress.period} target met (${progress.progress_value}/${progress.target_value} ${progress.unit})`
          : `one-time target met (${progress.progress_value}/${progress.target_value} ${progress.unit})`,
    };
  }

  // 3. Fatigue cap reached across all of this ME's goals → park (fatigue_cap).
  if (ctx.fatigue && ctx.fatigue.count >= ctx.fatigue.cap) {
    return {
      decision: 'park',
      withheldReason: 'fatigue_cap',
      detail: `ME at ${ctx.fatigue.count}/${ctx.fatigue.cap} nudges this ${ctx.fatigue.windowDays || 7}-day window`,
    };
  }

  // 4. No consented, business-allowed, contactable channel → fail (missing_contact) —
  //    needs operator attention, not a quiet hold.
  if (!ctx.eligibleForContact || ctx.eligibleForContact.length === 0) {
    return {
      decision: 'fail',
      withheldReason: 'missing_contact',
      detail: 'no consented, business-allowed, contactable channel for this partner',
    };
  }

  // 5. Active suppress_contact directive matches → park (operator_suppressed).
  if (ctx.suppressDirective) {
    return {
      decision: 'park',
      withheldReason: 'operator_suppressed',
      detail: `operator suppressed contact: "${ctx.suppressDirective.instruction}"`,
      appliedFeedbackId: ctx.suppressDirective.id,
    };
  }

  // 6. Quiet hours cover the whole plan day for every viable channel → park (quiet_hours),
  //    re-evaluated next cycle (not a standing park).
  if (!ctx.sendWindow) {
    return {
      decision: 'park',
      withheldReason: 'quiet_hours',
      detail: 'no viable send time outside quiet hours today',
    };
  }

  // 7. Proceed.
  return { decision: 'proceed' };
}

module.exports = { evaluateGate };
