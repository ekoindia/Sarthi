'use strict';

// The engine orchestrator (system-architecture §5 dirty-queue seam,
// agent-engine-architecture.md §3.1, §7). Drains a debounced dirty-queue of
// (business, goal) markers, runs the daily sweep, applies "nudge the agent" feedback and
// returns the regenerated plan(s) (api-contract §8), and generates the daily .md export.
// The dirty-queue is in-process here (no queue table in migrations/0002 yet); when one is
// added this class drains it instead — the planGoal contract is unchanged.

const { planGoal, createProviderReasoningClient } = require('./planner');
const { planMeFocus } = require('./focusPlanner');
const { generateDailyExport } = require('./export/dailyPlanExport');
const feedbackLib = require('./domain/feedback');
const contextSnapshot = require('./domain/contextSnapshot');
const dates = require('./domain/dates');
const { config: defaultConfig } = require('./config');
const { makeYielder } = require('./yield');

class AgentEngine {
  constructor(opts = {}) {
    if (!opts.store) throw new Error('AgentEngine requires a data store');
    this.store = opts.store;
    this.config = opts.config || defaultConfig;
    // Reasoning is routed through the operator-selected provider (llm-provider-architecture
    // §7). The wiring layer injects { settings, secrets } so the client resolves the persisted
    // selection and fails loud when it isn't configured — never a silent templated downgrade.
    this.settings = opts.settings || null;
    this.secrets = opts.secrets || null;
    this.reasoningClient =
      opts.reasoningClient ||
      createProviderReasoningClient({ config: this.config, settings: this.settings, secrets: this.secrets });
    this.callApprovalBusinessIds = opts.callApprovalBusinessIds instanceof Set ? opts.callApprovalBusinessIds : new Set();
    this.dirty = new Set(); // goal ids awaiting (re)plan — Set = structural debounce
  }

  markDirty(goalId) {
    if (goalId) this.dirty.add(goalId);
    return this;
  }

  // Event-driven path (§3.1): a new/updated ProgressEvent marks exactly one goal dirty;
  // ten uploads for one goal collapse to one marker.
  recordProgressEvent(event) {
    this.store.putProgressEvent(event);
    this.markDirty(event.goal_id);
    return this;
  }

  _planOpts(asOf) {
    return {
      asOf,
      config: this.config,
      reasoningClient: this.reasoningClient,
      callApprovalBusinessIds: this.callApprovalBusinessIds,
    };
  }

  // Drain the queue: plan each dirty goal once. Ordered so that when several of an ME's
  // goals compete for the last frequency-cap slot, the higher-priority / more-at-risk /
  // sooner-due goal is planned first and wins the slot (planning-spec §4.1 ordering).
  async drain(asOf) {
    const ids = [...this.dirty];
    this.dirty.clear();
    ids.sort((a, b) => this._planningRank(a) - this._planningRank(b));
    const results = [];
    const pause = makeYielder(); // lets the web server in between goals; see agent/yield.js
    for (const goalId of ids) {
      results.push(await planGoal(this.store, goalId, this._planOpts(asOf)));
      await pause();
    }

    // CSP-level focus layer (agent/focusPlanner.js): after every Goal in
    // this drain has its own fresh AgentPlan/Nudge, pick one focus product
    // per Micro-entrepreneur that had ≥2 goals planned this round and
    // withhold the rest — both dailySweep and the feedback re-plan paths
    // funnel through this one method, so this covers both automatically.
    const meIds = new Set();
    for (const r of results) {
      const goal = this.store.getGoal(r.goalId);
      if (goal) meIds.add(goal.micro_entrepreneur_id);
    }
    for (const meId of meIds) {
      await planMeFocus(this.store, meId, this._planOpts(asOf));
      await pause();
    }

    return results;
  }

  _planningRank(goalId) {
    const g = this.store.getGoal(goalId);
    if (!g) return 1e9;
    const priorityRank = { urgent: 0, high: 1, normal: 2, low: 3 }[g.priority || 'normal'];
    const paceRank = { missed: 0, at_risk: 1, on_track: 2, achieved: 3 }[g.pace_status || 'on_track'];
    // sooner deadline/period-end first → convert the date to a day ordinal tiebreak.
    const due = g.due_date || g.current_period_end || '9999-12-31';
    return priorityRank * 1e6 + paceRank * 1e3 + dateOrdinal(due);
  }

  // Goals a feedback directive's scope touches (for enqueueing re-plans).
  goalsInScope(fb) {
    const store = this.store;
    switch (fb.scope) {
      case 'plan': {
        const plan = fb.agent_plan_id ? store.getPlan(fb.agent_plan_id) : null;
        return plan ? [plan.goal_id] : [];
      }
      case 'goal':
        return fb.goal_id ? [fb.goal_id] : [];
      case 'micro_entrepreneur':
        return store
          .listActiveGoals({ businessId: fb.business_id })
          .filter((g) => g.micro_entrepreneur_id === fb.micro_entrepreneur_id)
          .map((g) => g.id);
      case 'segment':
        return store
          .listActiveGoals({ businessId: fb.business_id })
          .filter((g) => {
            const me = store.getMe(g.micro_entrepreneur_id);
            return me && feedbackLib.segmentKeysForMe(me).includes(fb.segment_key);
          })
          .map((g) => g.id);
      case 'global':
        return store.listActiveGoals({ businessId: fb.business_id }).map((g) => g.id);
      default:
        return [];
    }
  }

  // Submit a steering directive → persist, enqueue affected goals, regenerate, and return
  // the regenerated plan(s) + a first-class "no applicable plans" signal (planning-spec §3.3).
  async submitFeedback(fbInput, asOf) {
    dates.assertIsoDate(asOf, 'asOf');
    const fb = this.store.insertFeedback({ ...fbInput, effective_from: fbInput.effective_from || asOf });
    const goalIds = this.goalsInScope(fb);
    for (const id of goalIds) this.markDirty(id);
    const results = await this.drain(asOf);
    const regenerated = results.filter((r) => r.plan);
    return {
      feedback: fb,
      regenerated_plans: regenerated.map((r) => r.plan),
      results,
      no_applicable_plans: goalIds.length === 0 || regenerated.length === 0,
      affected_goal_count: goalIds.length,
    };
  }

  async revokeFeedback(feedbackId, asOf) {
    const fb = this.store.getFeedback(feedbackId);
    if (!fb) throw new Error(`feedback ${feedbackId} not found`);
    this.store.setFeedbackStatus(feedbackId, 'revoked');
    const goalIds = this.goalsInScope(fb);
    for (const id of goalIds) this.markDirty(id);
    const results = await this.drain(asOf);
    return { feedback: this.store.getFeedback(feedbackId), results };
  }

  acknowledgePlan(planId, actorId) {
    return this.store.setPlanAck(planId, actorId);
  }

  // The daily sweep (planning-spec §1.2 minimum cadence): expire elapsed feedback (which
  // re-plans its goals WITHOUT the directive — a clean, auditable reversion), then
  // (re)plan every active goal ahead of the export cutoff.
  async dailySweep(asOf) {
    dates.assertIsoDate(asOf, 'asOf');
    for (const fb of this.store.listActiveFeedback()) {
      if (fb.effective_until && dates.isAfter(asOf, fb.effective_until)) {
        this.store.setFeedbackStatus(fb.id, 'expired');
        for (const id of this.goalsInScope({ ...fb, status: 'active' })) this.markDirty(id);
      }
    }
    for (const g of this.store.listActiveGoals()) this.markDirty(g.id);
    return this.drain(asOf);
  }

  // The Scheduled Context Refresh Job's single entry point (Feature 1, ARCH-CHANGE §3;
  // API-CONTRACT-CHANGE §2.1). A scheduled tick, a "Run now", and a per-partner "Refresh now"
  // all converge here, so there is exactly one refresh code path. For each active ME it
  // rebuilds the context snapshot from current progress/achievement data, upserts it, and
  // marks that ME's active goals dirty so freshened context flows into the NEXT re-plan via
  // the existing debounced dirty-queue (no new re-plan path). A `context_refresh_run` row
  // records the tally. Per-ME isolation: one ME's failure tallies as `failed` and preserves
  // its last-known snapshot (badge shows stale, never a false-fresh blank) without aborting
  // the run.
  async refreshContext(asOf, opts = {}) {
    dates.assertIsoDate(asOf, 'asOf');
    const store = this.store;
    const scope = opts.scope || (opts.meId ? 'micro_entrepreneur' : 'business');
    const nowTs = () => (store._ts ? store._ts() : Date.parse(asOf));

    // Overlap guard (ARCH-CHANGE §3): a tick firing mid-run is a no-op.
    if (typeof store.hasRunningContextRefreshRun === 'function' && store.hasRunningContextRefreshRun()) {
      const err = new Error('A context refresh is already in progress');
      err.code = 'refresh_in_progress';
      err.status = 409;
      throw err;
    }

    const run = store.insertContextRefreshRun({
      scope,
      business_id: opts.businessId || null,
      micro_entrepreneur_id: opts.meId || null,
      trigger: opts.trigger || 'manual',
      started_at: nowTs(),
      status: 'running',
      triggered_by: opts.triggeredBy || null,
    });

    const mes = opts.meId
      ? [store.getMe(opts.meId)].filter(Boolean)
      : store.listActiveMes(opts.businessId ? { businessId: opts.businessId } : {});

    let refreshed = 0;
    let unchanged = 0;
    let failed = 0;
    const failedIds = [];

    for (const me of mes) {
      try {
        const goals = store
          .listAllGoals(opts.businessId ? { businessId: opts.businessId } : {})
          .filter((g) => g.micro_entrepreneur_id === me.id);
        const eventsByGoal = {};
        for (const g of goals) eventsByGoal[g.id] = store.listProgressEventsForGoal(g.id);
        const fields = contextSnapshot.build(me, goals, eventsByGoal, asOf);
        const prev = store.getContextSnapshot(me.id);
        store.upsertContextSnapshot(fields, { status: 'ok', source: 'in_app', refreshedAt: nowTs() });
        if (snapshotUnchanged(prev, fields)) unchanged += 1;
        else refreshed += 1;
        // Fresh context → re-plan this ME's active goals on the next drain.
        for (const g of goals) if (g.status === 'active' && !g.deleted_at) this.markDirty(g.id);
      } catch (err) {
        failed += 1;
        failedIds.push(me.id);
        // Preserve the last-known snapshot; flag the failure so the badge reads stale, not fresh.
        try {
          const prev = store.getContextSnapshot(me.id);
          if (prev) {
            store.upsertContextSnapshot(prev, {
              status: 'failed',
              source: 'in_app',
              error: err.message,
              refreshedAt: prev.context_refreshed_at,
            });
          }
        } catch {
          /* isolation: a bookkeeping failure never sinks the run */
        }
      }
    }

    const status = failed === 0 ? 'succeeded' : refreshed + unchanged > 0 ? 'partial' : 'failed';
    const finished = store.finishContextRefreshRun(run.id, {
      status,
      refreshed_count: refreshed,
      unchanged_count: unchanged,
      failed_count: failed,
      failed_me_ids: failedIds.length ? failedIds : null,
      finished_at: nowTs(),
    });
    return finished || { ...run, status, refreshed_count: refreshed, unchanged_count: unchanged, failed_count: failed };
  }

  // Render + persist today's .md (C6's job in the real topology; here the engine drives it
  // for the runnable demo/tests).
  generateExport(opts) {
    return generateDailyExport(this.store, opts);
  }
}

// Idempotency/debounce signal: did this refresh actually change the ME's rolled-up context?
// Compares the fields that drive plans + the completeness count; freshness timestamps are
// deliberately excluded (a re-run that changes nothing but the clock counts as `unchanged`).
function snapshotUnchanged(prev, next) {
  if (!prev) return false;
  const keys = [
    'current_progress_reading',
    'prior_progress_reading',
    'performance_trend_label',
    'latest_achievement_summary',
    'awards',
    'context_completeness_score',
    'context_completeness_total',
  ];
  return keys.every((k) => (prev[k] == null ? null : prev[k]) === (next[k] == null ? null : next[k]));
}

// Day ordinal for an ISO date, used only as a deadline tiebreak in the planning rank
// (sooner due-date/period-end plans first). A guard keeps a malformed date from throwing
// mid-drain — it sinks to the back of the order instead.
function dateOrdinal(isoDate) {
  try {
    return dates.daysBetween('1970-01-01', isoDate);
  } catch {
    return Number.MAX_SAFE_INTEGER;
  }
}

module.exports = { AgentEngine };
