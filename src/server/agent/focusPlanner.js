'use strict';

// The CSP-level aggregation layer above per-Goal planning (planner.js).
// Every Goal still gets its own independent AgentPlan/Nudge exactly as
// before — this module runs AFTER all of one Micro-entrepreneur's Goals
// have been (re)planned this sweep (see engine.js#drain's hook), looks
// across their freshly-updated progress, and decides which ONE product this
// CSP should actually be nudged about: whichever move unlocks the DFS
// Incentive Slab bonus (see domain/slabRules.js — the fixed threshold table
// read directly off the Calling Sheet's own "Slab" tab), or, when no slab is
// one product away, whichever Goal is furthest behind pace. Every OTHER
// Goal's just-planned Nudge is then withheld — this is a pure
// prioritization/suppression step: it never sends anything itself, and the
// chosen focus Goal's own Nudge still needs a human Acknowledge on its
// AgentPlan before jobs/nudgeSender will ever pick it up (unchanged).
//
// A Micro-entrepreneur with 0 or 1 active Goal is skipped outright — with
// only one product there is nothing to choose between; that Goal's own plan
// already IS the focus.
//
// This module is also the "main CSP agent" the periodic Insights review
// (jobs/insights/runner.js) reports up to — the SAME agent, just entered
// from a second door. planMeFocus() runs every sweep off live progress/slab
// data; applyInsightAdjustments() runs every day off the per-product
// Insight sub-agents' evaluations. Same ranking style (severity, then
// pace), same bounded/audited write (AgentFeedback), same "no AI in the
// decision itself" rule — only now scoped to the SPECIFIC Goal a
// recommendation is about, not the whole CSP, so accepting it changes only
// that one product's own plan, not every product this partner has.

const dates = require('./domain/dates');
const slabRules = require('./domain/slabRules');
const { effectiveTarget } = require('./domain/progress');

const PACE_RANK = { missed: 0, at_risk: 1, on_track: 2, achieved: 3 };
const INSIGHT_SEVERITY_RANK = { high: 0, medium: 1, low: 2 };
const MAX_INSIGHT_ADJUSTMENTS = 3;
const INSIGHT_FEEDBACK_TTL_DAYS = 3; // next daily review + a 2-day buffer

// The Goal's own `current_period_start` is kept current every cycle by
// planner.js's updateGoalRollup call, so slicing it here for a periodKey is
// the same real value domain/progress.js just used to decide pace_status —
// this just needs to agree with that, for a partner whose target the agent
// has revised (migrations/0040) not to show a stale pre-revision gap here.
function goalPeriodKey(goal) {
  return goal.current_period_start ? goal.current_period_start.slice(0, 7) : null;
}

function relativeGap(goal) {
  const target = effectiveTarget(goal, goalPeriodKey(goal)) || 0;
  if (target <= 0) return 0;
  return Math.max(0, target - Number(goal.progress_value || 0)) / target;
}

// Worst-pace-first, then largest relative gap as a tiebreak.
function furthestBehind(goals) {
  return goals.slice().sort((a, b) => {
    const rankDiff = (PACE_RANK[a.pace_status] ?? 2) - (PACE_RANK[b.pace_status] ?? 2);
    if (rankDiff !== 0) return rankDiff;
    return relativeGap(b) - relativeGap(a);
  })[0];
}

// With SBI's directives fed for the business (org/sbi.js), the schemes at the same pace are not ranked by gap alone: the one with the most
// scorecard marks still to win counts in full, one that is already green for the BC (PMJDY) counts for half. Pace still comes first, and a
// goal that is not one of the four schemes is compared by its plain gap, as before.
function furthestBehindWeighted(withProduct, weights) {
  const isScheme = (x) => Boolean(x.product && weights[x.product.external_ref] !== undefined);
  const worst = Math.min(...withProduct.map((x) => PACE_RANK[x.goal.pace_status] ?? 2));
  const tied = withProduct.filter((x) => (PACE_RANK[x.goal.pace_status] ?? 2) === worst);
  const byGap = (a, b) => relativeGap(b.goal) - relativeGap(a.goal);
  const bestScheme = tied.filter(isScheme).sort((a, b) => relativeGap(b.goal) * weights[b.product.external_ref] - relativeGap(a.goal) * weights[a.product.external_ref])[0] || null;
  const bestOther = tied.filter((x) => !isScheme(x)).sort(byGap)[0] || null;
  if (bestScheme && bestOther) return (relativeGap(bestOther.goal) > relativeGap(bestScheme.goal) ? bestOther : bestScheme).goal;
  return (bestScheme || bestOther).goal;
}

async function planMeFocus(store, meId, opts = {}) {
  const asOf = opts.asOf;
  dates.assertIsoDate(asOf, 'asOf');

  const me = store.getMe(meId);
  if (!me) return { meId, decision: 'skip', detail: 'me not found' };

  const goals = store.listActiveGoals({ businessId: me.business_id, micro_entrepreneur_id: meId }).filter((g) => g.micro_entrepreneur_id === meId);
  if (goals.length < 2) return { meId, decision: 'skip', detail: 'fewer than 2 active goals — nothing to focus between' };

  const withProduct = goals.map((goal) => ({ goal, product: store.getProduct(goal.product_activity_id) }));

  // Progress-by-DFS-product, keyed by product_activity.external_ref — the
  // exact slugs Sheet Sync created (pmjdy/apy/pmjjby/pmsby).
  const progressByProduct = {};
  for (const { goal, product } of withProduct) {
    if (product && slabRules.DFS_PRODUCTS.includes(product.external_ref)) {
      progressByProduct[product.external_ref] = Number(goal.progress_value || 0);
    }
  }

  const considered = withProduct.map(({ goal, product }) => {
    const target = effectiveTarget(goal, goalPeriodKey(goal));
    return {
      goal_id: goal.id,
      product: product ? product.external_ref : null,
      product_name: product ? product.name : goal.title,
      pace_status: goal.pace_status,
      progress_value: goal.progress_value,
      target_value: target,
      gap: Math.max(0, target - Number(goal.progress_value || 0)),
    };
  });

  const unlock = slabRules.slabUnlockCandidate(progressByProduct);
  let focusGoal;
  let focusReason;
  let rationale;

  if (unlock) {
    focusGoal = withProduct.find(({ product }) => product && product.external_ref === unlock.product).goal;
    focusReason = 'slab_unlock';
    rationale = `${unlock.product.toUpperCase()} is ${unlock.gap} short of the ${slabRules.tierLabel(unlock.tier)} threshold — closing that gap unlocks a ₹${slabRules.tierIncentiveInr(unlock.tier)}/month DFS incentive (3 of 4 products already qualify).`;
  } else {
    const sbiWeights = store.db && me.business_id ? require('../org/sbi').schemeWeights(store.db, me.business_id, opts.now || Date.now()) : null;
    focusGoal = sbiWeights ? furthestBehindWeighted(withProduct, sbiWeights) : furthestBehind(goals);
    focusReason = 'furthest_behind';
    const gapPct = Math.round(relativeGap(focusGoal) * 100);
    rationale = `No DFS slab is one product away from unlocking — focusing on the goal furthest behind pace (${focusGoal.pace_status}, ${gapPct}% short of target).${sbiWeights ? ' Schemes at the same pace are weighed by what each is worth on SBI\'s BC scorecard (APY 11 marks, PMJJBY 9, PMSBY 9, PMJDY 5) and where Eko stands on each.' : ''}`;
  }

  const mine = store.db ? store.db.prepare('SELECT external_ref FROM micro_entrepreneur WHERE id = ? AND business_id = ?').get(meId, me.business_id) : null;
  const writeProductAgents = () => { if (mine) require('../org/productAgents').refresh(store.db, { businessId: me.business_id, cspCode: mine.external_ref, considered, focusGoalId: focusGoal.id, now: opts.now || Date.now() }); };

  // An operator instruction to focus on a product wins over the automatic pick (the reason code stays one the table allows).
  const told = typeof store.getFocusInstruction === 'function' ? store.getFocusInstruction(meId, opts.now || Date.now()) : null;
  if (told) {
    const want = String(told.product).toLowerCase();
    const hit = withProduct.find(({ goal, product }) => [goal.title, product && product.name, product && product.external_ref].some((x) => x && String(x).toLowerCase() === want));
    if (hit) {
      focusGoal = hit.goal;
      focusReason = 'furthest_behind';
      rationale = `Following your instruction: ${told.text}`.slice(0, 500);
    }
  }

  writeProductAgents();

  // Idempotent no-write: if the decision hasn't actually changed since the
  // current version (same focus Goal, same reason), re-persisting it would
  // just be churn — a real regression this caused once the Supervisor
  // started re-checking every 90s: tens of thousands of identical versions
  // piling up in minutes with nothing to show for it. Only write when the
  // decision itself moved.
  const current = store.getCurrentCspFocusPlan(meId);
  if (current && current.focus_goal_id === focusGoal.id && current.focus_reason === focusReason) {
    return { meId, decision: 'unchanged', focusPlan: current };
  }

  const version = (store.maxVersionForMe(meId) || 0) + 1;
  const focusPlan = store.saveCspFocusPlan({
    business_id: me.business_id,
    micro_entrepreneur_id: meId,
    version,
    status: 'running',
    planned_for: asOf,
    focus_goal_id: focusGoal.id,
    focus_reason: focusReason,
    rationale,
    considered,
    last_planned_at: opts.now || Date.now(),
  });

  store.withholdSiblingNudges(meId, focusGoal.id);

  return { meId, decision: 'proceed', focusPlan };
}

function rankInsightEvaluations(evaluations) {
  return evaluations
    .filter((e) => e.recommendation)
    .slice()
    .sort((a, b) => {
      const severityDelta = INSIGHT_SEVERITY_RANK[a.severity] - INSIGHT_SEVERITY_RANK[b.severity];
      if (severityDelta !== 0) return severityDelta;
      return (PACE_RANK[a.pace_status] ?? 9) - (PACE_RANK[b.pace_status] ?? 9);
    })
    .slice(0, MAX_INSIGHT_ADJUSTMENTS);
}

// A completed Insights review always replaces its own prior conclusion for
// a Goal, even down to nothing — never stacks with an earlier cycle's.
function revokePriorGoalInsightFeedback(store, businessId, goalId) {
  const active = store
    .listActiveFeedback({ businessId })
    .filter((fb) => fb.scope === 'goal' && fb.goal_id === goalId && fb.created_by === 'system:insights-agent');
  for (const fb of active) store.setFeedbackStatus(fb.id, 'revoked');
}

// The other door into this same CSP agent: `evaluations` is every product
// the periodic Insights review considered for this CSP this cycle —
// [{ goal_id, product_activity_id, product_name, pace_status, severity,
// recommendation }], `recommendation` null where that product's sub-agent
// found nothing worth changing. Ranks by severity then by how far behind
// pace, caps at MAX_INSIGHT_ADJUSTMENTS, and writes each accepted one as an
// ordinary Goal-scoped AgentFeedback row — the exact mechanism a human's
// "nudge the agent" already uses — so it reaches that ONE product's own
// plan through the same reviewed pipeline every directive goes through,
// never a new effect path.
function applyInsightAdjustments(store, meId, evaluations, opts = {}) {
  const me = store.getMe(meId);
  if (!me) return { meId, applied: [] };
  const asOf = opts.asOf;
  dates.assertIsoDate(asOf, 'asOf');

  for (const e of evaluations) revokePriorGoalInsightFeedback(store, me.business_id, e.goal_id);

  const ranked = rankInsightEvaluations(evaluations);
  const effectiveUntil = dates.addDays(asOf, INSIGHT_FEEDBACK_TTL_DAYS);
  const applied = ranked.map((e) => {
    const fb = store.insertFeedback({
      business_id: me.business_id,
      scope: 'goal',
      goal_id: e.goal_id,
      instruction: `${e.recommendation.instruction} (insights agent, ${e.product_name}: ${e.recommendation.rationale})`,
      directive_type: e.recommendation.directive_type,
      effective_from: asOf,
      effective_until: effectiveUntil,
      created_by: 'system:insights-agent',
    });
    return { goal_id: e.goal_id, feedback_id: fb.id };
  });

  return { meId, applied };
}

module.exports = { planMeFocus, applyInsightAdjustments, furthestBehindWeighted, MAX_INSIGHT_ADJUSTMENTS };
