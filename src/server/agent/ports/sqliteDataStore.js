'use strict';

// SQLite-backed implementation of the same port `ports/dataStore.js` (InMemoryDataStore)
// exposes, against the real tables in migrations/0002_entities_goals.sql. This is what
// makes AgentPlan/Nudge/AgentFeedback survive past a single HTTP request — the engine and
// planner are unchanged (agent-engine-architecture.md §11 extraction seam: "when the
// db-schema track's SQLite adapter lands, construct an AgentEngine with a store that
// implements the ports/dataStore surface ... nothing else changes").
//
// Every read is scoped to exactly one `businessId` (the constructor argument) — deny-by-
// default, matching docs/security-scope-isolation.md's tenant-isolation posture: a lookup
// for an id belonging to another Business returns null/empty rather than leaking it.
//
// Two convenience fields the engine reads/writes are NOT persisted because no column for
// them exists in the shipped migration (`agent_plan.planned_period_key`,
// `nudge.held_for_approval` — see ports/dataStore.js's own header comment: "runtime-derived
// artifacts the schema does not carry ... live on the returned plan object ... but are NOT
// persisted here"). This store degrades the same way: it best-effort derives
// `withheld_reason` back out of the persisted `rationale` text for parked/failed plans (the
// one schema gap that would otherwise flap `is_new_since_review` on every re-sweep of an
// unchanged parked plan), and otherwise leaves `planned_period_key` unset across a fresh
// read (only affects a minor reasoning-tier escalation signal, not correctness of the plan
// itself).

const crypto = require('node:crypto');

const WITHHELD_REASON_TOKENS = [
  'fatigue_cap',
  'no_consent',
  'quiet_hours',
  'goal_already_achieved',
  'operator_suppressed',
  'missing_contact',
  'context_incomplete',
  'provider_not_configured',
  'reasoning_unavailable',
];
const WITHHELD_REASON_RE = new RegExp(`\\((${WITHHELD_REASON_TOKENS.join('|')})\\)`);

// The subset that is also a valid `nudge.withheld_reason` (the wire-contract's
// WithheldReason enum, web/src/features/plans/types.ts). `provider_not_configured` /
// `reasoning_unavailable` are real derived reasons (surfaced via `rationale` text) but are
// NOT in that enum, so callers building an API response should map them to `null` rather
// than hand the UI a value it has no label for.
const CANONICAL_WITHHELD_REASONS = [
  'fatigue_cap',
  'no_consent',
  'quiet_hours',
  'goal_already_achieved',
  'operator_suppressed',
  'missing_contact',
  'context_incomplete',
];

function deriveWithheldReason(rationale) {
  if (!rationale) return null;
  const m = rationale.match(WITHHELD_REASON_RE);
  return m ? m[1] : null;
}

function publicWithheldReason(rationale) {
  const reason = deriveWithheldReason(rationale);
  return reason && CANONICAL_WITHHELD_REASONS.includes(reason) ? reason : null;
}

function attachDerived(row) {
  if (!row) return row;
  if (row.status === 'parked' || row.status === 'failed') {
    // migrations/0039 added a real, stored column — that's now the primary
    // source of truth. The regex-derived fallback only still matters for a
    // historical row written before that migration (real rationale text,
    // real trailing "(<token>)" marker, no column value to read).
    row.withheld_reason = row.withheld_reason || deriveWithheldReason(row.rationale);
  }
  // Citations (migration 0009, additive). grounded_in is JSON-on-disk; parse it back to an
  // array so read surfaces (plans API, review UI) get structured EvidenceChips, and normalise
  // the fallback flag to a real boolean. A pre-0009 row (columns absent/NULL) reads as [] /
  // false — exactly "not grounded / not generic", so old plans render as today.
  row.grounded_in = parseJsonArray(row.grounded_in);
  row.grounded_count = row.grounded_in.length;
  row.is_generic_fallback = Boolean(row.is_generic_fallback);
  return row;
}

function parseJsonArray(v) {
  if (Array.isArray(v)) return v;
  if (typeof v !== 'string' || !v) return [];
  try {
    const parsed = JSON.parse(v);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function safeParse(v) {
  if (v == null || typeof v !== 'string') return v;
  try {
    return JSON.parse(v);
  } catch {
    return null;
  }
}

// grounded_in is stored as a JSON array string; [] and null both mean "no citations". We
// persist NULL for the empty case so a pre-0009 read and a grounded-nothing plan look the same.
function serializeGroundedIn(v) {
  if (!Array.isArray(v) || v.length === 0) return null;
  return JSON.stringify(v);
}

class SqliteAgentDataStore {
  constructor(db, businessId, actorId) {
    if (!businessId) throw new Error('SqliteAgentDataStore requires a businessId');
    this.db = db;
    this.businessId = businessId;
    this.actor = actorId || 'agent-engine';
  }

  _ts() {
    return Date.now();
  }
  _id() {
    return crypto.randomUUID();
  }

  // ---- reads ---------------------------------------------------------------------------
  getBusiness(id) {
    if (id !== this.businessId) return null;
    return this.db.prepare('SELECT * FROM business WHERE id = ? AND deleted_at IS NULL').get(id) || null;
  }
  getMe(id) {
    return (
      this.db
        .prepare('SELECT * FROM micro_entrepreneur WHERE id = ? AND business_id = ? AND deleted_at IS NULL')
        .get(id, this.businessId) || null
    );
  }
  getProduct(id) {
    return (
      this.db
        .prepare('SELECT * FROM product_activity WHERE id = ? AND business_id = ? AND deleted_at IS NULL')
        .get(id, this.businessId) || null
    );
  }
  getGoal(id) {
    return (
      this.db.prepare('SELECT * FROM goal WHERE id = ? AND business_id = ? AND deleted_at IS NULL').get(id, this.businessId) ||
      null
    );
  }
  listProgressEventsForGoal(goalId) {
    return this.db
      .prepare(
        'SELECT * FROM progress_event WHERE goal_id = ? AND business_id = ? AND deleted_at IS NULL AND superseded_at IS NULL'
      )
      .all(goalId, this.businessId);
  }
  // `filter.micro_entrepreneur_id` narrows to one CSP IN SQL (indexed on goal.micro_entrepreneur_id). Callers that only
  // want one CSP's goals must pass it: loading the whole business and filtering in JS made each per-CSP planning step
  // read thousands of rows, which kept the single-threaded server at ~100% CPU for minutes after every sync.
  listActiveGoals(filter = {}) {
    if (filter.micro_entrepreneur_id) {
      return this.db
        .prepare("SELECT * FROM goal WHERE micro_entrepreneur_id = ? AND business_id = ? AND status = 'active' AND deleted_at IS NULL")
        .all(filter.micro_entrepreneur_id, this.businessId);
    }
    return this.db
      .prepare("SELECT * FROM goal WHERE business_id = ? AND status = 'active' AND deleted_at IS NULL")
      .all(this.businessId);
  }
  listAllGoals() {
    return this.db.prepare('SELECT * FROM goal WHERE business_id = ? AND deleted_at IS NULL').all(this.businessId);
  }
  getCurrentPlan(goalId) {
    const row = this.db
      .prepare('SELECT * FROM agent_plan WHERE goal_id = ? AND business_id = ? AND superseded_by IS NULL')
      .get(goalId, this.businessId);
    return attachDerived(row) || null;
  }
  listPlansForGoal(goalId) {
    return this.db
      .prepare('SELECT * FROM agent_plan WHERE goal_id = ? AND business_id = ? ORDER BY version DESC')
      .all(goalId, this.businessId)
      .map(attachDerived);
  }
  getPlan(id) {
    const row = this.db.prepare('SELECT * FROM agent_plan WHERE id = ? AND business_id = ?').get(id, this.businessId);
    return attachDerived(row) || null;
  }
  getNudgesForPlan(planId) {
    return this.db
      .prepare('SELECT * FROM nudge WHERE agent_plan_id = ? AND business_id = ?')
      .all(planId, this.businessId)
      .map((n) => {
        if (n) n.cited_signal = n.cited_signal ? safeParse(n.cited_signal) : null;
        return n;
      });
  }
  maxVersionForGoal(goalId) {
    const row = this.db
      .prepare('SELECT MAX(version) AS m FROM agent_plan WHERE goal_id = ? AND business_id = ?')
      .get(goalId, this.businessId);
    return (row && row.m) || 0;
  }
  countMeNudgesInWindow(meId, fromDate, toDate) {
    // A nudge whose own plan version has since been superseded (the goal was
    // re-planned again before this one ever sent) never actually reached the
    // partner — counting it toward the fatigue cap forever would let repeated
    // re-planning alone exhaust the cap with nothing real ever sent. Only a
    // nudge that was actually 'sent', or still belongs to the CURRENT plan
    // version (superseded_by IS NULL), counts.
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM nudge n
         JOIN agent_plan ap ON ap.id = n.agent_plan_id
         WHERE n.micro_entrepreneur_id = ? AND n.business_id = ? AND n.status != 'withheld'
           AND n.scheduled_for >= ? AND n.scheduled_for <= ?
           AND (n.status = 'sent' OR ap.superseded_by IS NULL)`
      )
      .get(meId, this.businessId, fromDate, toDate);
    return row ? row.n : 0;
  }
  channelsUsedForGoalInWindow(goalId, fromDate, toDate) {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT channel FROM nudge
         WHERE goal_id = ? AND business_id = ? AND status != 'withheld'
           AND scheduled_for >= ? AND scheduled_for <= ?`
      )
      .all(goalId, this.businessId, fromDate, toDate);
    return new Set(rows.map((r) => r.channel));
  }
  listActiveFeedback() {
    return this.db
      .prepare("SELECT * FROM agent_feedback WHERE business_id = ? AND status = 'active' AND deleted_at IS NULL")
      .all(this.businessId);
  }
  getFeedback(id) {
    return (
      this.db.prepare('SELECT * FROM agent_feedback WHERE id = ? AND business_id = ?').get(id, this.businessId) || null
    );
  }
  listCurrentPlansForDate(planDate) {
    return this.db
      .prepare("SELECT * FROM agent_plan WHERE business_id = ? AND superseded_by IS NULL AND planned_for = ?")
      .all(this.businessId, planDate)
      .map(attachDerived);
  }
  // The CSP-level focus layer (migrations/0020, agent/focusPlanner.js) — one
  // current row per Micro-entrepreneur, same "current = superseded_by IS
  // NULL" convention as agent_plan.
  getCurrentCspFocusPlan(meId) {
    const row = this.db
      .prepare('SELECT * FROM csp_focus_plan WHERE micro_entrepreneur_id = ? AND business_id = ? AND superseded_by IS NULL')
      .get(meId, this.businessId);
    if (!row) return null;
    row.considered = safeParse(row.considered) || [];
    return row;
  }
  maxVersionForMe(meId) {
    const row = this.db
      .prepare('SELECT MAX(version) AS m FROM csp_focus_plan WHERE micro_entrepreneur_id = ? AND business_id = ?')
      .get(meId, this.businessId);
    return (row && row.m) || 0;
  }

  // ---- writes --------------------------------------------------------------------------
  // Superseding the prior current plan and inserting the new current plan for the same
  // goal_id must happen atomically in that order: agent_plan has a partial unique index
  // (one non-superseded row per goal_id), so inserting a second NULL-superseded_by row
  // before the old one is marked superseded would violate it. Doing the supersede-then-
  // insert here (inside insertPlan itself) keeps planner.js's call order
  // (insertPlan, ..., supersedePlan) unchanged and correct — the later explicit
  // supersedePlan(priorPlan.id, plan.id) call planner.js makes is then a harmless no-op.
  insertPlan(plan) {
    const ts = this._ts();
    const id = plan.id || this._id();
    this.db.exec('BEGIN');
    try {
      // `superseded_by` REFERENCES agent_plan(id), and the supersede UPDATE must run BEFORE
      // the INSERT (the partial unique index ux_agent_plan_current_per_goal allows only one
      // non-superseded row per goal). Those two requirements are only compatible if FK
      // checking is deferred to COMMIT — otherwise the UPDATE points at the new plan's id a
      // statement before that row exists and SQLite raises "FOREIGN KEY constraint failed",
      // which broke every RE-plan (daily sweep / context-refresh re-plan) while leaving
      // first-ever v1 plans working (their UPDATE matches no rows). The pragma is
      // transaction-scoped and resets itself at COMMIT/ROLLBACK; both constraints are still
      // fully enforced at COMMIT, so nothing is weakened.
      this.db.exec('PRAGMA defer_foreign_keys = ON');
      this.db
        .prepare('UPDATE agent_plan SET superseded_by = ?, updated_at = ? WHERE goal_id = ? AND business_id = ? AND superseded_by IS NULL')
        .run(id, ts, plan.goal_id, this.businessId);
      this.db
        .prepare(
          `INSERT INTO agent_plan (
            id, business_id, goal_id, micro_entrepreneur_id, version, status, planned_for, rationale,
            recommended_channel, nudge_count_in_window, is_new_since_review, acknowledged_by,
            acknowledged_at, acknowledged_version, superseded_by, last_planned_at,
            grounded_in, is_generic_fallback, withheld_reason,
            created_at, created_by, updated_at, updated_by
          ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
        )
        .run(
          id,
          plan.business_id,
          plan.goal_id,
          plan.micro_entrepreneur_id,
          plan.version,
          plan.status,
          plan.planned_for,
          plan.rationale,
          plan.recommended_channel,
          plan.nudge_count_in_window || 0,
          plan.is_new_since_review ? 1 : 0,
          plan.acknowledged_by || null,
          plan.acknowledged_at || null,
          plan.acknowledged_version || null,
          null,
          plan.last_planned_at || ts,
          serializeGroundedIn(plan.grounded_in),
          plan.is_generic_fallback ? 1 : 0,
          plan.withheld_reason || null,
          ts,
          this.actor,
          ts,
          this.actor
        );
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    const row = this.getPlan(id);
    // Not a DB column (see header comment) — carried on the in-request object only, so
    // this planning cycle's escalation/park-diff logic can still read it this one time.
    row.planned_period_key = plan.planned_period_key || null;
    return row;
  }
  supersedePlan(oldPlanId, byPlanId) {
    // Usually already applied by insertPlan's own supersede step; harmless if re-run.
    this.db
      .prepare('UPDATE agent_plan SET superseded_by = ?, updated_at = ? WHERE id = ? AND business_id = ?')
      .run(byPlanId, this._ts(), oldPlanId, this.businessId);
  }
  insertNudge(nudge) {
    const ts = this._ts();
    const id = nudge.id || this._id();
    this.db
      .prepare(
        `INSERT INTO nudge (
          id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why,
          why_progress_event_id, cta, cta_link, scheduled_for, send_window, priority, language,
          status, withheld_reason, cited_signal, created_at, created_by, updated_at, updated_by
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      )
      .run(
        id,
        nudge.business_id,
        nudge.agent_plan_id,
        nudge.goal_id,
        nudge.micro_entrepreneur_id,
        nudge.channel,
        nudge.what,
        nudge.why,
        nudge.why_progress_event_id || null,
        nudge.cta,
        nudge.cta_link || null,
        nudge.scheduled_for,
        nudge.send_window ? JSON.stringify(nudge.send_window) : null,
        nudge.priority || 'normal',
        nudge.language,
        nudge.status || 'planned',
        nudge.withheld_reason || null,
        nudge.cited_signal ? JSON.stringify(nudge.cited_signal) : null,
        ts,
        this.actor,
        ts,
        this.actor
      );
    const row = this.db.prepare('SELECT * FROM nudge WHERE id = ?').get(id);
    row.cited_signal = row.cited_signal ? safeParse(row.cited_signal) : null;
    // Not a DB column (see header comment) — carried on the in-request object only.
    row.held_for_approval = Boolean(nudge.held_for_approval);
    return row;
  }
  updateGoalRollup(goalId, fields) {
    this.db
      .prepare(
        `UPDATE goal SET
           current_period_start = ?, current_period_end = ?, progress_value = ?,
           progress_pct = ?, pace_status = ?, progress_updated_at = ?, updated_at = ?, updated_by = ?
         WHERE id = ? AND business_id = ?`
      )
      .run(
        fields.current_period_start || null,
        fields.current_period_end || null,
        fields.progress_value,
        fields.progress_pct,
        fields.pace_status,
        fields.progress_updated_at || this._ts(),
        this._ts(),
        this.actor,
        goalId,
        this.businessId
      );
  }
  // goal_target_revision (migrations/0040) — real, append-only audit row for
  // an actual target revision (planner.js#maybeReviseTarget). Real dedup via
  // the table's own UNIQUE(goal_id, decided_period_key) — `ON CONFLICT DO
  // NOTHING` plus checking `changes` is how this reports "already revised
  // for this Goal+period" without a separate SELECT.
  insertGoalTargetRevision(row) {
    const id = row.id || this._id();
    const ts = this._ts();
    const result = this.db
      .prepare(
        `INSERT INTO goal_target_revision (
           id, business_id, goal_id, micro_entrepreneur_id, decided_period_key,
           previous_target, new_target, effective_period_key, reason, created_at, created_by
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(goal_id, decided_period_key) DO NOTHING`
      )
      .run(
        id,
        row.business_id,
        row.goal_id,
        row.micro_entrepreneur_id,
        row.decided_period_key,
        row.previous_target,
        row.new_target,
        row.effective_period_key,
        row.reason,
        ts,
        row.created_by || this.actor
      );
    if (result.changes === 0) return null; // already revised this Goal for this period
    return { id, created_at: ts, created_by: row.created_by || this.actor, ...row };
  }
  setAgentTargetOverride(goalId, { value, effectivePeriod }) {
    this.db
      .prepare('UPDATE goal SET agent_target_value = ?, agent_target_effective_period = ? WHERE id = ? AND business_id = ?')
      .run(value, effectivePeriod, goalId, this.businessId);
  }
  // Same supersede-then-insert shape as insertPlan (see its own header
  // comment for why defer_foreign_keys is needed): the prior current focus
  // plan for this ME (if any) is superseded inside the same transaction as
  // the new one is inserted, so ux_csp_focus_plan_current_per_me is never
  // violated by a moment where two non-superseded rows exist.
  saveCspFocusPlan(plan) {
    const ts = this._ts();
    const id = plan.id || this._id();
    this.db.exec('BEGIN');
    try {
      this.db.exec('PRAGMA defer_foreign_keys = ON');
      this.db
        .prepare(
          'UPDATE csp_focus_plan SET superseded_by = ?, updated_at = ? WHERE micro_entrepreneur_id = ? AND business_id = ? AND superseded_by IS NULL'
        )
        .run(id, ts, plan.micro_entrepreneur_id, this.businessId);
      this.db
        .prepare(
          `INSERT INTO csp_focus_plan (
            id, business_id, micro_entrepreneur_id, version, status, planned_for,
            focus_goal_id, focus_reason, rationale, considered, acknowledged_by,
            acknowledged_at, acknowledged_version, superseded_by, last_planned_at,
            created_at, created_by, updated_at, updated_by
          ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
        )
        .run(
          id,
          plan.business_id,
          plan.micro_entrepreneur_id,
          plan.version,
          plan.status,
          plan.planned_for,
          plan.focus_goal_id || null,
          plan.focus_reason || null,
          plan.rationale,
          JSON.stringify(plan.considered || []),
          plan.acknowledged_by || null,
          plan.acknowledged_at || null,
          plan.acknowledged_version || null,
          null,
          plan.last_planned_at || ts,
          ts,
          this.actor,
          ts,
          this.actor
        );
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return this.getCurrentCspFocusPlan(plan.micro_entrepreneur_id);
  }
  // Suppresses every OTHER currently-'planned' Nudge for this ME — never
  // touches the chosen focus goal's own Nudge, and never touches one that's
  // already progressed past 'planned' (sent/send_failed/withheld already)
  // so this can't undo a real send or double-withhold something.
  getFocusInstruction(meId, nowMs) {
    const me = this.db.prepare('SELECT external_ref FROM micro_entrepreneur WHERE id = ? AND business_id = ?').get(meId, this.businessId);
    if (!me) return null;
    // an operator's own instruction wins; otherwise a running campaign points the CSP at the scheme it is furthest short on, so its daily message carries the campaign line
    try { return require('../../org/instructions').focusFor(this.db, this.businessId, me.external_ref, nowMs) || require('../../org/campaign').focusFor(this.db, this.businessId, me.external_ref, { nowMs }); } catch { return null; }
  }
  withholdSiblingNudges(meId, exceptGoalId) {
    const ts = this._ts();
    this.db
      .prepare(
        `UPDATE nudge SET status = 'withheld', withheld_reason = 'not_focus_this_period', updated_at = ?
         WHERE micro_entrepreneur_id = ? AND business_id = ? AND goal_id != ? AND status = 'planned'`
      )
      .run(ts, meId, this.businessId, exceptGoalId);
  }
  linkAppliedFeedback(feedbackId, planId) {
    this.db
      .prepare(
        'INSERT OR IGNORE INTO agent_feedback_applied_plan (agent_feedback_id, agent_plan_id, applied_at) VALUES (?,?,?)'
      )
      .run(feedbackId, planId, this._ts());
  }
  appliedPlanIdsForFeedback(feedbackId) {
    return this.db
      .prepare('SELECT agent_plan_id FROM agent_feedback_applied_plan WHERE agent_feedback_id = ? ORDER BY applied_at ASC')
      .all(feedbackId)
      .map((r) => r.agent_plan_id);
  }
  insertFeedback(fb) {
    const ts = this._ts();
    const id = fb.id || this._id();
    this.db
      .prepare(
        `INSERT INTO agent_feedback (
          id, business_id, scope, agent_plan_id, goal_id, micro_entrepreneur_id, segment_key,
          instruction, directive_type, effective_from, effective_until, status,
          created_at, created_by, updated_at, updated_by
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      )
      .run(
        id,
        fb.business_id,
        fb.scope,
        fb.agent_plan_id || null,
        fb.goal_id || null,
        fb.micro_entrepreneur_id || null,
        fb.segment_key || null,
        fb.instruction,
        fb.directive_type,
        fb.effective_from,
        fb.effective_until || null,
        fb.status || 'active',
        ts,
        fb.created_by || this.actor,
        ts,
        fb.created_by || this.actor
      );
    return this.getFeedback(id);
  }
  setFeedbackStatus(id, status) {
    this.db
      .prepare('UPDATE agent_feedback SET status = ?, updated_at = ? WHERE id = ? AND business_id = ?')
      .run(status, this._ts(), id, this.businessId);
  }
  setFocusPlanAck(focusPlanId, actorId) {
    const ts = this._ts();
    this.db
      .prepare(
        `UPDATE csp_focus_plan SET acknowledged_by = ?, acknowledged_at = ?, acknowledged_version = version, updated_at = ?
         WHERE id = ? AND business_id = ?`
      )
      .run(actorId, ts, ts, focusPlanId, this.businessId);
    const row = this.db.prepare('SELECT * FROM csp_focus_plan WHERE id = ?').get(focusPlanId);
    if (row) row.considered = safeParse(row.considered) || [];
    return row || null;
  }
  setPlanAck(planId, actorId) {
    const plan = this.getPlan(planId);
    if (!plan) return null;
    const ts = this._ts();
    this.db
      .prepare(
        `UPDATE agent_plan SET
           acknowledged_by = ?, acknowledged_at = ?, acknowledged_version = ?,
           is_new_since_review = 0, status = 'verified', updated_at = ?
         WHERE id = ? AND business_id = ?`
      )
      .run(actorId, ts, plan.version, ts, planId, this.businessId);
    return this.getPlan(planId);
  }
  // Same acknowledgment bookkeeping as setPlanAck, but never flips status to
  // 'verified' — for a plan with no Nudge to send (e.g. parked because the
  // Goal is already achieved), forcing 'verified' would misrepresent it as
  // ready-to-send. This just clears it off the unacknowledged queue while
  // keeping its real status intact.
  acknowledgeWithoutStatusChange(planId, actorId) {
    const plan = this.getPlan(planId);
    if (!plan) return null;
    const ts = this._ts();
    this.db
      .prepare(
        `UPDATE agent_plan SET
           acknowledged_by = ?, acknowledged_at = ?, acknowledged_version = ?,
           is_new_since_review = 0, updated_at = ?
         WHERE id = ? AND business_id = ?`
      )
      .run(actorId, ts, plan.version, ts, planId, this.businessId);
    return this.getPlan(planId);
  }
  insertExport(exp, nudgeIds) {
    const ts = this._ts();
    const id = exp.id || this._id();
    this.db
      .prepare(
        `INSERT INTO daily_plan_export (
          id, business_id, plan_date, generated_at, status, nudge_count, channel_breakdown,
          md_document, md_schema_version, checksum, created_at, created_by, updated_at, updated_by
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      )
      .run(
        id,
        exp.business_id || null,
        exp.plan_date,
        exp.generated_at || ts,
        exp.status || 'finalized',
        exp.nudge_count,
        JSON.stringify(exp.channel_breakdown),
        exp.md_document,
        exp.md_schema_version,
        exp.checksum,
        ts,
        this.actor,
        ts,
        this.actor
      );
    const insertLink = this.db.prepare(
      'INSERT OR IGNORE INTO daily_plan_export_nudge (daily_plan_export_id, nudge_id) VALUES (?, ?)'
    );
    for (const nid of nudgeIds || []) insertLink.run(id, nid);
    return this.db.prepare('SELECT * FROM daily_plan_export WHERE id = ?').get(id);
  }
  markNudgesIncluded(nudgeIds) {
    if (!nudgeIds || nudgeIds.length === 0) return;
    const ts = this._ts();
    const stmt = this.db.prepare(
      "UPDATE nudge SET status = 'included_in_export', updated_at = ? WHERE id = ? AND business_id = ?"
    );
    for (const id of nudgeIds) stmt.run(ts, id, this.businessId);
  }

  // ---- context refresh / snapshot (migration 0009) -------------------------------------
  // Active MEs in this Business — the set the refresh job iterates (F1) and the dashboard
  // freshness/blocked counts are computed over.
  listActiveMes() {
    return this.db
      .prepare("SELECT * FROM micro_entrepreneur WHERE business_id = ? AND status = 'active' AND deleted_at IS NULL")
      .all(this.businessId);
  }
  getContextSnapshot(meId) {
    const row = this.db
      .prepare('SELECT * FROM me_context_snapshot WHERE micro_entrepreneur_id = ? AND business_id = ?')
      .get(meId, this.businessId);
    if (row && row.context_completeness_missing) row.missing_fields = parseJsonArray(row.context_completeness_missing);
    return row || null;
  }
  listContextSnapshots() {
    return this.db
      .prepare('SELECT * FROM me_context_snapshot WHERE business_id = ?')
      .all(this.businessId)
      .map((row) => {
        if (row && row.context_completeness_missing) row.missing_fields = parseJsonArray(row.context_completeness_missing);
        return row;
      });
  }
  // Idempotent upsert (1:1 with the ME). `meta` carries the refresh outcome the store stamps.
  upsertContextSnapshot(fields, meta = {}) {
    const ts = this._ts();
    const existing = this.db
      .prepare('SELECT micro_entrepreneur_id, created_at FROM me_context_snapshot WHERE micro_entrepreneur_id = ? AND business_id = ?')
      .get(fields.micro_entrepreneur_id, this.businessId);
    const status = meta.status || 'ok';
    const source = meta.source || 'in_app';
    const refreshedAt = meta.refreshedAt != null ? meta.refreshedAt : ts;
    const error = meta.error || null;
    const createdAt = existing ? existing.created_at : ts;
    this.db
      .prepare(
        `INSERT INTO me_context_snapshot (
           micro_entrepreneur_id, business_id, current_progress_reading, current_progress_reading_metric,
           current_progress_reading_at, prior_progress_reading, prior_progress_reading_at,
           performance_trend_label, latest_achievement_summary, latest_achievement_at, awards,
           context_completeness_score, context_completeness_total, context_completeness_missing,
           context_refreshed_at, context_refresh_status, context_refresh_source, context_refresh_error,
           created_at, updated_at
         ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(micro_entrepreneur_id) DO UPDATE SET
           current_progress_reading = excluded.current_progress_reading,
           current_progress_reading_metric = excluded.current_progress_reading_metric,
           current_progress_reading_at = excluded.current_progress_reading_at,
           prior_progress_reading = excluded.prior_progress_reading,
           prior_progress_reading_at = excluded.prior_progress_reading_at,
           performance_trend_label = excluded.performance_trend_label,
           latest_achievement_summary = excluded.latest_achievement_summary,
           latest_achievement_at = excluded.latest_achievement_at,
           awards = excluded.awards,
           context_completeness_score = excluded.context_completeness_score,
           context_completeness_total = excluded.context_completeness_total,
           context_completeness_missing = excluded.context_completeness_missing,
           context_refreshed_at = excluded.context_refreshed_at,
           context_refresh_status = excluded.context_refresh_status,
           context_refresh_source = excluded.context_refresh_source,
           context_refresh_error = excluded.context_refresh_error,
           updated_at = excluded.updated_at`
      )
      .run(
        fields.micro_entrepreneur_id,
        this.businessId,
        fields.current_progress_reading != null ? fields.current_progress_reading : null,
        fields.current_progress_reading_metric || null,
        fields.current_progress_reading_at || null,
        fields.prior_progress_reading != null ? fields.prior_progress_reading : null,
        fields.prior_progress_reading_at || null,
        fields.performance_trend_label || null,
        fields.latest_achievement_summary || null,
        fields.latest_achievement_at || null,
        fields.awards || null,
        fields.context_completeness_score || 0,
        fields.context_completeness_total || 0,
        fields.context_completeness_missing || null,
        refreshedAt,
        status,
        source,
        error,
        createdAt,
        ts
      );
    return this.getContextSnapshot(fields.micro_entrepreneur_id);
  }
  insertContextRefreshRun(run) {
    const ts = this._ts();
    const id = run.id || this._id();
    this.db
      .prepare(
        `INSERT INTO context_refresh_run (
           id, scope, business_id, micro_entrepreneur_id, trigger, started_at, finished_at, status,
           refreshed_count, unchanged_count, failed_count, failed_me_ids, triggered_by, created_at
         ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      )
      .run(
        id,
        run.scope,
        run.scope === 'platform' ? null : this.businessId,
        run.micro_entrepreneur_id || null,
        run.trigger || 'manual',
        run.started_at || ts,
        run.finished_at || null,
        run.status || 'running',
        run.refreshed_count || 0,
        run.unchanged_count || 0,
        run.failed_count || 0,
        run.failed_me_ids ? JSON.stringify(run.failed_me_ids) : null,
        run.triggered_by || null,
        ts
      );
    return this.db.prepare('SELECT * FROM context_refresh_run WHERE id = ?').get(id);
  }
  finishContextRefreshRun(id, fields) {
    this.db
      .prepare(
        `UPDATE context_refresh_run SET finished_at = ?, status = ?, refreshed_count = ?,
           unchanged_count = ?, failed_count = ?, failed_me_ids = ?
         WHERE id = ?`
      )
      .run(
        fields.finished_at || this._ts(),
        fields.status,
        fields.refreshed_count || 0,
        fields.unchanged_count || 0,
        fields.failed_count || 0,
        fields.failed_me_ids ? JSON.stringify(fields.failed_me_ids) : null,
        id
      );
    return this.db.prepare('SELECT * FROM context_refresh_run WHERE id = ?').get(id);
  }
  listContextRefreshRuns(opts = {}) {
    const limit = Number.isFinite(opts.limit) ? opts.limit : 5;
    return this.db
      .prepare(
        `SELECT * FROM context_refresh_run
         WHERE (scope = 'platform' OR business_id = ?)
         ORDER BY started_at DESC LIMIT ?`
      )
      .all(this.businessId, limit)
      .map((r) => {
        if (r && r.failed_me_ids) r.failed_me_ids = parseJsonArray(r.failed_me_ids);
        return r;
      });
  }
  hasRunningContextRefreshRun() {
    const row = this.db
      .prepare(
        "SELECT id FROM context_refresh_run WHERE status = 'running' AND (scope = 'platform' OR business_id = ?) LIMIT 1"
      )
      .get(this.businessId);
    return Boolean(row);
  }
}

module.exports = { SqliteAgentDataStore, deriveWithheldReason, publicWithheldReason };
