'use strict';

// The data-access PORT the engine reads/writes through — the "businessId-scoped
// data-access layer" of agent-engine-architecture.md §2. The engine never touches SQL
// directly; it depends only on this narrow interface, so when the db-schema track wires
// the real SQLite adapter it implements these same methods against migrations/0002's
// tables (agent_plan, nudge, agent_feedback, …) with no engine change (§11 extraction
// seam). This file also ships an in-memory implementation used by the tests and the
// runnable demo, so the engine is exercisable end-to-end with zero external setup.
//
// Column names below match migrations/0002_entities_goals.sql exactly. The engine writes
// only columns that exist; runtime-derived artifacts the schema does not carry
// (success_criterion, considered_and_rejected — flagged additive in §6.4) live on the
// returned plan object for the review UI/audit but are NOT persisted here.

const crypto = require('node:crypto');

let SEQ = 0;
function nextTs(base) {
  // Monotonic integer timestamp; base lets the caller pin a deterministic clock.
  SEQ += 1;
  return base + SEQ;
}

class InMemoryDataStore {
  constructor(opts = {}) {
    this.clockBase = opts.clockBase || 1_750_000_000_000; // fixed base → deterministic
    this.actor = opts.actor || 'agent-engine';
    this.businesses = new Map();
    this.mes = new Map();
    this.products = new Map();
    this.goals = new Map();
    this.progressEvents = [];
    this.plans = [];
    this.nudges = [];
    this.focusPlans = []; // csp_focus_plan (migrations/0020) — one current row per ME
    this.feedback = [];
    this.appliedFeedback = []; // {agent_feedback_id, agent_plan_id, applied_at}
    this.exports = [];
    this.exportNudges = [];
    this.snapshots = new Map(); // micro_entrepreneur_id -> me_context_snapshot row
    this.contextRefreshRuns = []; // append-only run history
    this.goalTargetRevisions = []; // goal_target_revision (migrations/0040) — append-only
  }

  _ts() {
    return nextTs(this.clockBase);
  }
  _id() {
    return crypto.randomUUID();
  }

  // ---- seed / raw insert (used by demo + bulk-imported entities in the real app) -----
  putBusiness(b) {
    this.businesses.set(b.id, b);
    return b;
  }
  putMe(m) {
    this.mes.set(m.id, m);
    return m;
  }
  putProduct(p) {
    this.products.set(p.id, p);
    return p;
  }
  putGoal(g) {
    this.goals.set(g.id, g);
    return g;
  }
  putProgressEvent(e) {
    this.progressEvents.push(e);
    return e;
  }

  // ---- reads ---------------------------------------------------------------------------
  getBusiness(id) {
    return this.businesses.get(id) || null;
  }
  getMe(id) {
    return this.mes.get(id) || null;
  }
  getProduct(id) {
    return this.products.get(id) || null;
  }
  getGoal(id) {
    return this.goals.get(id) || null;
  }
  listProgressEventsForGoal(goalId) {
    return this.progressEvents.filter((e) => e.goal_id === goalId);
  }
  listActiveGoals(filter = {}) {
    return [...this.goals.values()].filter(
      (g) =>
        !g.deleted_at &&
        g.status === 'active' &&
        (!filter.businessId || g.business_id === filter.businessId) &&
        (!filter.micro_entrepreneur_id || g.micro_entrepreneur_id === filter.micro_entrepreneur_id)
    );
  }
  listAllGoals(filter = {}) {
    return [...this.goals.values()].filter(
      (g) => !g.deleted_at && (!filter.businessId || g.business_id === filter.businessId)
    );
  }
  // Current plan for a goal = highest version that has not been superseded.
  getCurrentPlan(goalId) {
    const forGoal = this.plans.filter((p) => p.goal_id === goalId && !p.superseded_by);
    if (forGoal.length === 0) return null;
    return forGoal.reduce((a, b) => (b.version > a.version ? b : a));
  }
  listPlansForGoal(goalId) {
    return this.plans.filter((p) => p.goal_id === goalId).sort((a, b) => b.version - a.version);
  }
  getPlan(id) {
    return this.plans.find((p) => p.id === id) || null;
  }
  getNudgesForPlan(planId) {
    return this.nudges.filter((n) => n.agent_plan_id === planId);
  }
  maxVersionForGoal(goalId) {
    return this.plans.filter((p) => p.goal_id === goalId).reduce((m, p) => Math.max(m, p.version), 0);
  }
  // Fatigue counter: nudges to this ME across ALL goals in [from,to], not withheld
  // (planning-spec §4.1 — a partner-level ceiling).
  countMeNudgesInWindow(meId, fromDate, toDate) {
    // A nudge whose own plan version has since been superseded (the goal was
    // re-planned again before this one ever sent) never actually reached the
    // partner — counting it toward the fatigue cap forever would let repeated
    // re-planning alone exhaust the cap with nothing real ever sent. Only a
    // nudge that was actually 'sent', or still belongs to the CURRENT plan
    // version, counts.
    const plansById = new Map(this.plans.map((p) => [p.id, p]));
    return this.nudges.filter((n) => {
      if (n.micro_entrepreneur_id !== meId) return false;
      if (n.status === 'withheld') return false;
      if (n.scheduled_for < fromDate || n.scheduled_for > toDate) return false;
      if (n.status === 'sent') return true;
      const plan = plansById.get(n.agent_plan_id);
      return !plan || plan.superseded_by == null;
    }).length;
  }
  channelsUsedForGoalInWindow(goalId, fromDate, toDate) {
    const set = new Set();
    for (const n of this.nudges) {
      if (n.goal_id === goalId && n.status !== 'withheld' && n.scheduled_for >= fromDate && n.scheduled_for <= toDate) {
        set.add(n.channel);
      }
    }
    return set;
  }
  listActiveFeedback(filter = {}) {
    return this.feedback.filter(
      (f) => f.status === 'active' && !f.deleted_at && (!filter.businessId || f.business_id === filter.businessId)
    );
  }
  getFeedback(id) {
    return this.feedback.find((f) => f.id === id) || null;
  }
  // Plans planned for a date whose owning goal is in scope, current version only.
  listCurrentPlansForDate(planDate, filter = {}) {
    return this.plans.filter(
      (p) =>
        !p.superseded_by &&
        p.planned_for === planDate &&
        (!filter.businessId || p.business_id === filter.businessId)
    );
  }
  // The CSP-level focus layer (migrations/0020, agent/focusPlanner.js).
  getCurrentCspFocusPlan(meId) {
    const forMe = this.focusPlans.filter((p) => p.micro_entrepreneur_id === meId && !p.superseded_by);
    if (forMe.length === 0) return null;
    return forMe.reduce((a, b) => (b.version > a.version ? b : a));
  }
  maxVersionForMe(meId) {
    return this.focusPlans.filter((p) => p.micro_entrepreneur_id === meId).reduce((m, p) => Math.max(m, p.version), 0);
  }

  // ---- writes --------------------------------------------------------------------------
  insertPlan(plan) {
    const ts = this._ts();
    const row = {
      id: plan.id || this._id(),
      business_id: plan.business_id,
      goal_id: plan.goal_id,
      micro_entrepreneur_id: plan.micro_entrepreneur_id,
      version: plan.version,
      status: plan.status,
      planned_for: plan.planned_for,
      rationale: plan.rationale,
      recommended_channel: plan.recommended_channel,
      nudge_count_in_window: plan.nudge_count_in_window || 0,
      is_new_since_review: plan.is_new_since_review ? 1 : 0,
      acknowledged_by: plan.acknowledged_by || null,
      acknowledged_at: plan.acknowledged_at || null,
      acknowledged_version: plan.acknowledged_version || null,
      superseded_by: null,
      last_planned_at: plan.last_planned_at || ts,
      created_at: ts,
      created_by: this.actor,
      updated_at: ts,
      updated_by: this.actor,
      // engine-local (not a DB column): the period this plan targeted, so re-plan can tell
      // a new period apart from a re-run of the same one (escalation.firstPlanOfPeriod).
      planned_period_key: plan.planned_period_key || null,
      withheld_reason: plan.withheld_reason || null, // convenience mirror for parked/failed
      // Context-grounded planning (migration 0009): the cited evidence + generic-fallback flag.
      grounded_in: Array.isArray(plan.grounded_in) ? plan.grounded_in : [],
      grounded_count: Array.isArray(plan.grounded_in) ? plan.grounded_in.length : 0,
      is_generic_fallback: Boolean(plan.is_generic_fallback),
    };
    this.plans.push(row);
    return row;
  }
  supersedePlan(oldPlanId, byPlanId) {
    const old = this.getPlan(oldPlanId);
    if (old) {
      old.superseded_by = byPlanId;
      old.updated_at = this._ts();
    }
  }
  insertNudge(nudge) {
    const ts = this._ts();
    const row = {
      id: nudge.id || this._id(),
      business_id: nudge.business_id,
      agent_plan_id: nudge.agent_plan_id,
      goal_id: nudge.goal_id,
      micro_entrepreneur_id: nudge.micro_entrepreneur_id,
      channel: nudge.channel,
      what: nudge.what,
      why: nudge.why,
      why_progress_event_id: nudge.why_progress_event_id || null,
      cta: nudge.cta,
      cta_link: nudge.cta_link || null,
      scheduled_for: nudge.scheduled_for,
      send_window: nudge.send_window ? JSON.stringify(nudge.send_window) : null,
      priority: nudge.priority || 'normal',
      language: nudge.language,
      status: nudge.status || 'planned',
      withheld_reason: nudge.withheld_reason || null,
      // Context-grounded planning (migration 0009): the one signal that drove this "why".
      cited_signal: nudge.cited_signal || null,
      created_at: ts,
      created_by: this.actor,
      updated_at: ts,
      updated_by: this.actor,
      // engine-local flag: a call held pending per-Business approval is excluded from the
      // export until approved (planning-spec §4.4). Not a DB column in v1.
      held_for_approval: nudge.held_for_approval || false,
    };
    this.nudges.push(row);
    return row;
  }
  updateGoalRollup(goalId, fields) {
    const g = this.goals.get(goalId);
    if (!g) return;
    Object.assign(g, fields, { updated_at: this._ts(), updated_by: this.actor });
  }
  // goal_target_revision (migrations/0040) — real, append-only audit row for
  // an actual target revision. Mirrors the UNIQUE(goal_id, decided_period_key)
  // dedup a real DB enforces via constraint: this checks it in code instead,
  // returning null (no-op) on a repeat instead of inserting a duplicate.
  insertGoalTargetRevision(row) {
    const exists = this.goalTargetRevisions.some(
      (r) => r.goal_id === row.goal_id && r.decided_period_key === row.decided_period_key
    );
    if (exists) return null;
    const ts = this._ts();
    const inserted = { id: row.id || this._id(), created_at: ts, created_by: row.created_by || this.actor, ...row };
    this.goalTargetRevisions.push(inserted);
    return inserted;
  }
  setAgentTargetOverride(goalId, { value, effectivePeriod }) {
    const g = this.goals.get(goalId);
    if (!g) return;
    g.agent_target_value = value;
    g.agent_target_effective_period = effectivePeriod;
  }
  saveCspFocusPlan(plan) {
    const ts = this._ts();
    const prior = this.getCurrentCspFocusPlan(plan.micro_entrepreneur_id);
    const row = {
      id: plan.id || this._id(),
      business_id: plan.business_id,
      micro_entrepreneur_id: plan.micro_entrepreneur_id,
      version: plan.version,
      status: plan.status,
      planned_for: plan.planned_for,
      focus_goal_id: plan.focus_goal_id || null,
      focus_reason: plan.focus_reason || null,
      rationale: plan.rationale,
      considered: Array.isArray(plan.considered) ? plan.considered : [],
      acknowledged_by: plan.acknowledged_by || null,
      acknowledged_at: plan.acknowledged_at || null,
      acknowledged_version: plan.acknowledged_version || null,
      superseded_by: null,
      last_planned_at: plan.last_planned_at || ts,
      created_at: ts,
      created_by: this.actor,
      updated_at: ts,
      updated_by: this.actor,
    };
    if (prior) prior.superseded_by = row.id;
    this.focusPlans.push(row);
    return row;
  }
  // Suppresses every OTHER currently-'planned' Nudge for this ME.
  withholdSiblingNudges(meId, exceptGoalId) {
    const ts = this._ts();
    for (const n of this.nudges) {
      if (n.micro_entrepreneur_id === meId && n.goal_id !== exceptGoalId && n.status === 'planned') {
        n.status = 'withheld';
        n.withheld_reason = 'not_focus_this_period';
        n.updated_at = ts;
      }
    }
  }
  linkAppliedFeedback(feedbackId, planId) {
    this.appliedFeedback.push({ agent_feedback_id: feedbackId, agent_plan_id: planId, applied_at: this._ts() });
  }
  appliedPlanIdsForFeedback(feedbackId) {
    return this.appliedFeedback.filter((a) => a.agent_feedback_id === feedbackId).map((a) => a.agent_plan_id);
  }
  insertFeedback(fb) {
    const ts = this._ts();
    const row = {
      id: fb.id || this._id(),
      business_id: fb.business_id,
      scope: fb.scope,
      agent_plan_id: fb.agent_plan_id || null,
      goal_id: fb.goal_id || null,
      micro_entrepreneur_id: fb.micro_entrepreneur_id || null,
      segment_key: fb.segment_key || null,
      instruction: fb.instruction,
      directive_type: fb.directive_type,
      effective_from: fb.effective_from,
      effective_until: fb.effective_until || null,
      status: fb.status || 'active',
      created_at: ts,
      created_by: fb.created_by || this.actor,
      updated_at: ts,
      updated_by: fb.created_by || this.actor,
      deleted_at: null,
    };
    this.feedback.push(row);
    return row;
  }
  setFeedbackStatus(id, status) {
    const f = this.getFeedback(id);
    if (f) {
      f.status = status;
      f.updated_at = this._ts();
    }
  }
  setPlanAck(planId, actorId) {
    const p = this.getPlan(planId);
    if (!p) return null;
    p.acknowledged_by = actorId;
    p.acknowledged_at = this._ts();
    p.acknowledged_version = p.version;
    p.is_new_since_review = 0;
    p.status = 'verified';
    p.updated_at = this._ts();
    return p;
  }
  // See sqliteDataStore.js's twin for why this exists separately from setPlanAck.
  acknowledgeWithoutStatusChange(planId, actorId) {
    const p = this.getPlan(planId);
    if (!p) return null;
    p.acknowledged_by = actorId;
    p.acknowledged_at = this._ts();
    p.acknowledged_version = p.version;
    p.is_new_since_review = 0;
    p.updated_at = this._ts();
    return p;
  }
  insertExport(exp, nudgeIds) {
    const ts = this._ts();
    const row = {
      id: exp.id || this._id(),
      business_id: exp.business_id || null,
      plan_date: exp.plan_date,
      generated_at: exp.generated_at || ts,
      status: exp.status || 'finalized',
      nudge_count: exp.nudge_count,
      channel_breakdown: JSON.stringify(exp.channel_breakdown),
      md_document: exp.md_document,
      md_schema_version: exp.md_schema_version,
      checksum: exp.checksum,
      created_at: ts,
      created_by: this.actor,
      updated_at: ts,
      updated_by: this.actor,
    };
    this.exports.push(row);
    for (const nid of nudgeIds || []) this.exportNudges.push({ daily_plan_export_id: row.id, nudge_id: nid });
    return row;
  }
  markNudgesIncluded(nudgeIds) {
    const set = new Set(nudgeIds);
    for (const n of this.nudges) {
      if (set.has(n.id)) {
        n.status = 'included_in_export';
        n.updated_at = this._ts();
      }
    }
  }

  // ---- context refresh / snapshot (migration 0009) -------------------------------------
  listActiveMes(filter = {}) {
    return [...this.mes.values()].filter(
      (m) => !m.deleted_at && (m.status || 'active') === 'active' && (!filter.businessId || m.business_id === filter.businessId)
    );
  }
  getContextSnapshot(meId) {
    return this.snapshots.get(meId) || null;
  }
  listContextSnapshots() {
    return [...this.snapshots.values()];
  }
  upsertContextSnapshot(fields, meta = {}) {
    const ts = this._ts();
    const existing = this.snapshots.get(fields.micro_entrepreneur_id);
    const row = {
      ...existing,
      ...fields,
      missing_fields: parseMissing(fields.context_completeness_missing),
      context_refreshed_at: meta.refreshedAt != null ? meta.refreshedAt : ts,
      context_refresh_status: meta.status || 'ok',
      context_refresh_source: meta.source || 'in_app',
      context_refresh_error: meta.error || null,
      created_at: existing ? existing.created_at : ts,
      updated_at: ts,
    };
    this.snapshots.set(fields.micro_entrepreneur_id, row);
    return row;
  }
  insertContextRefreshRun(run) {
    const ts = this._ts();
    const row = {
      id: run.id || this._id(),
      scope: run.scope,
      business_id: run.scope === 'platform' ? null : run.business_id || null,
      micro_entrepreneur_id: run.micro_entrepreneur_id || null,
      trigger: run.trigger || 'manual',
      started_at: run.started_at || ts,
      finished_at: run.finished_at || null,
      status: run.status || 'running',
      refreshed_count: run.refreshed_count || 0,
      unchanged_count: run.unchanged_count || 0,
      failed_count: run.failed_count || 0,
      failed_me_ids: run.failed_me_ids || null,
      triggered_by: run.triggered_by || null,
      created_at: ts,
    };
    this.contextRefreshRuns.push(row);
    return row;
  }
  finishContextRefreshRun(id, fields) {
    const row = this.contextRefreshRuns.find((r) => r.id === id);
    if (!row) return null;
    Object.assign(row, {
      finished_at: fields.finished_at || this._ts(),
      status: fields.status,
      refreshed_count: fields.refreshed_count || 0,
      unchanged_count: fields.unchanged_count || 0,
      failed_count: fields.failed_count || 0,
      failed_me_ids: fields.failed_me_ids || null,
    });
    return row;
  }
  listContextRefreshRuns(opts = {}) {
    const limit = Number.isFinite(opts.limit) ? opts.limit : 5;
    return [...this.contextRefreshRuns].sort((a, b) => b.started_at - a.started_at).slice(0, limit);
  }
  hasRunningContextRefreshRun() {
    return this.contextRefreshRuns.some((r) => r.status === 'running');
  }
}

function parseMissing(v) {
  if (Array.isArray(v)) return v;
  if (typeof v !== 'string' || !v) return [];
  try {
    const p = JSON.parse(v);
    return Array.isArray(p) ? p : [];
  } catch {
    return [];
  }
}

module.exports = { InMemoryDataStore };
