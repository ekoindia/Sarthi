'use strict';

// The READ face of context-grounded planning — "what does the agent actually know about this
// micro-entrepreneur, and what did it use to plan?"
//
// Everything the planner consumes (planner.js steps 1-4) was already built and persisted, but
// nothing SURFACED it: there was no endpoint that returned a partner's context, so the only
// visible context screen had to render invented sample data. This module composes the same
// values the planner computes — from the SAME domain functions, never a parallel
// re-implementation — so what an operator reads here is exactly what the agent planned on:
//
//   background   the operator-recorded profile facts (location, tier, tenure, achievement/awards,
//                channel preference) — the "who is this partner" half of the context
//   snapshot     the refresh job's derived performance rollup (current/prior reading, trend)
//   completeness the 8-field score (domain/completeness.js) — the SAME call the planning gate
//                makes, so the meter can never disagree with why a plan was blocked
//   evidence     the chips (domain/evidence.js) the planner would cite for the headline goal
//   freshness    read-time staleness vs the configured cadence (jobs/contextRefresh/freshness)
//
// Pure composition over an injected store + cadence — no HTTP, no SQL of its own.

const progressLib = require('./domain/progress');
const channelsLib = require('./domain/channels');
const completenessLib = require('./domain/completeness');
const evidenceLib = require('./domain/evidence');
const { config: defaultConfig } = require('./config');
const { freshnessOf } = require('../jobs/contextRefresh/freshness');

// One ME's full context view. `goals` are that ME's goals; `asOf` is the planning date the
// numbers are computed against (tenure and pace are both as-of-dependent).
function buildMeContext(store, me, goals, opts = {}) {
  const cfg = opts.config || defaultConfig;
  const asOf = opts.asOf;
  const business = opts.business || store.getBusiness(me.business_id);
  const now = opts.now instanceof Date ? opts.now : new Date();
  const cadence = opts.cadence || (cfg.contextRefresh ? cfg.contextRefresh.cadence : 'off') || 'off';

  const activeGoals = (goals || []).filter((g) => g && !g.deleted_at && g.status === 'active');

  // Per-goal progress via the planner's own computation, so pace/trend here are the numbers
  // the plan was built from. A data error on one goal is skipped, never fatal to the view.
  const perGoal = [];
  for (const goal of activeGoals) {
    try {
      const progress = progressLib.computeGoalProgress(goal, store.listProgressEventsForGoal(goal.id), asOf);
      perGoal.push({ goal, progress });
    } catch {
      /* mixed value_kind etc. — surfaced by the planner as a failed plan, not here */
    }
  }

  // Headline goal = the one the partner is furthest along on among those with a real reading
  // (identical choice to domain/contextSnapshot.js), so the chips describe a real goal.
  let headline = null;
  for (const row of perGoal) {
    if (row.progress.event_count < 1) continue;
    if (!headline || row.progress.progress_pct > headline.progress.progress_pct) headline = row;
  }
  const headlineProgress = headline ? headline.progress : null;

  const snapshot = typeof store.getContextSnapshot === 'function' ? store.getContextSnapshot(me.id) : null;

  // Channel eligibility drives the HARD `contactable_channel` field — consent + business
  // ceiling + a reachable address, not a raw opt-in flag.
  const eligibleForContact = business ? channelsLib.eligibleChannels(me, business, new Set()) : null;

  const completeness = completenessLib.check(
    me,
    { progress: headlineProgress, eligibleForContact, snapshot },
    { threshold: cfg.contextRefresh ? cfg.contextRefresh.completeness.threshold : undefined }
  );

  const contextTier = evidenceLib.buildContextTier(me, headlineProgress, snapshot, asOf);
  const evidence = evidenceLib.buildEvidenceChips(contextTier, headlineProgress);

  return {
    micro_entrepreneur_id: me.id,
    full_name: me.full_name,
    external_ref: me.external_ref,
    // The background an operator supplies — the half of context that CANNOT be derived from
    // activity and must be recorded on the profile.
    background: {
      geo_state: me.geo_state || null,
      geo_city: me.geo_city || null,
      tier: me.tier || null,
      tenure_start: me.tenure_start || null,
      latest_achievement_summary: me.latest_achievement_summary || null,
      latest_achievement_at: me.latest_achievement_at || null,
      awards: me.awards || null,
      preferred_channel: me.preferred_channel || null,
      quiet_hours: me.quiet_hours || null,
      eligible_channels: eligibleForContact || [],
    },
    // The derived half, refreshed by the context-refresh job.
    snapshot: snapshot
      ? {
          current_progress_reading: snapshot.current_progress_reading,
          current_progress_reading_metric: snapshot.current_progress_reading_metric,
          current_progress_reading_at: snapshot.current_progress_reading_at,
          prior_progress_reading: snapshot.prior_progress_reading,
          performance_trend_label: snapshot.performance_trend_label,
          context_refreshed_at: snapshot.context_refreshed_at,
          context_refresh_status: snapshot.context_refresh_status,
          context_refresh_source: snapshot.context_refresh_source,
        }
      : null,
    freshness: freshnessOf(snapshot, cadence, now),
    completeness: {
      complete: completeness.complete,
      score: completeness.score,
      total: completeness.total,
      missing_fields: completeness.missing_fields,
      hard_missing: completeness.hard_missing,
      // Human labels for the meter's missing-field list, from the same enum the gate uses.
      missing_labels: completeness.missing_fields.map((k) => completenessLib.labelFor(k)),
    },
    // What the planner WOULD cite for this partner right now (empty when there is nothing
    // real to cite — chips are never fabricated; see domain/evidence.js).
    evidence,
    headline_goal: headline
      ? {
          goal_id: headline.goal.id,
          metric: headline.goal.metric,
          progress_pct: headlineProgress.progress_pct,
          pace_status: headlineProgress.pace_status,
        }
      : null,
    active_goal_count: activeGoals.length,
  };
}

// Every active ME in the store's business, newest-context-first is not meaningful here, so
// the natural (name) order the store returns is preserved.
function listBusinessContext(store, opts = {}) {
  const business = store.getBusiness(store.businessId);
  const goals = store.listActiveGoals();
  const byMe = new Map();
  for (const g of goals) {
    if (!byMe.has(g.micro_entrepreneur_id)) byMe.set(g.micro_entrepreneur_id, []);
    byMe.get(g.micro_entrepreneur_id).push(g);
  }
  return store
    .listActiveMes()
    .map((me) => buildMeContext(store, me, byMe.get(me.id) || [], { ...opts, business }));
}

module.exports = { buildMeContext, listBusinessContext };
