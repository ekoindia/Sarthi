'use strict';

// HTTP surface for the Agent Plan Review & Nudge-Agent feature (docs/api-contract.md
// §7-8): GET /agent-plans, GET /agent-plans/{id}[/versions], POST /agent-plans/{id}
// /acknowledge|/guardrail-approval, GET/POST /agent-feedback, POST /agent-feedback/{id}
// /revoke, GET /jobs/{id}. These are the routes the Plans review-queue UI
// (web/src/features/plans) calls that the original agent router (./router.js) never
// exposed — that gap 404'd every Plans UI list/detail load (docs/api-review.md, README
// "Known limitations"). Reads are plain SQL against the persisted agent_plan/nudge/
// agent_feedback tables (populated for real now that ./router.js plans through
// ports/sqliteDataStore.js); writes reuse the same AgentEngine + SqliteAgentDataStore the
// planning routes use, so acknowledge/feedback-submit/revoke go through the identical
// versioning and re-planning logic, not a second copy of it.

const crypto = require('node:crypto');
const agent = require('./index');
const { resolveScopeBusinessId, AuthorizationError, openStore } = require('./router');
const { publicWithheldReason } = require('./ports/sqliteDataStore');
const enums = require('./domain/enums');

const PREFIX_PLANS = '/api/v1/agent-plans';
// The CSP-level focus layer (migrations/0020, agent/focusPlanner.js) — read/
// acknowledge only. It never sends anything itself, so there is no "run"
// action here the way agent-plans has none either — acknowledging just
// records review; the chosen focus Goal's own AgentPlan still needs its own
// separate Acknowledge before jobs/nudgeSender will ever pick it up.
const PREFIX_FOCUS_PLANS = '/api/v1/agent-focus-plans';
const PREFIX_FEEDBACK = '/api/v1/agent-feedback';
const PREFIX_JOBS = '/api/v1/jobs';
const MAX_LIMIT = 200;
const DEFAULT_LIMIT = 50;

// In-process job ledger for the async "Nudge the Agent" regeneration path (api-contract
// §8, §0.8). There is no task-queue capability pack in this app (unlike payments/
// messaging), and the underlying regeneration already runs synchronously in-process
// (AgentEngine.submitFeedback drains its dirty-queue before returning) — so a job here
// is genuinely executed and its real result recorded before the HTTP response is sent,
// then kept queryable via GET /jobs/{id}. This is a real completed record, not a fake
// placeholder; it just does not survive a process restart (acceptable — an in-flight
// regeneration wouldn't either, in the real async version this stands in for).
const jobs = new Map();

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function errorBody(code, message, fieldErrors) {
  return { error: { code, message, ...(fieldErrors && fieldErrors.length ? { field_errors: fieldErrors } : {}) } };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error('Malformed JSON body'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

function isoFromEpoch(ms) {
  return ms == null ? null : new Date(ms).toISOString();
}

function parseSendWindow(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function csvOrArray(v) {
  if (v == null) return [];
  if (Array.isArray(v)) return v;
  return String(v)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

// Operator/admin:own list-scoping, mirroring entities/goals/auth.js's
// resolveListBusinessScope, extended for this feature's `business_ids=all` convention.
function resolveListBusinessScope(actor, query) {
  if (actor.role === 'business_admin') return { businessIds: [actor.businessId] };
  if (query.business_id) return { businessIds: [query.business_id] };
  if (query.business_ids === 'all') return { all: true };
  if (query.business_ids) return { businessIds: csvOrArray(query.business_ids) };
  return { error: 'missing' };
}

function goalPeriodLabel(row) {
  if (row.goal_type === 'monthly_recurring') {
    return row.current_period_start && row.current_period_end
      ? `${row.current_period_start} – ${row.current_period_end}`
      : null;
  }
  return row.due_date ? `Due ${row.due_date}` : null;
}

function rowToSummary(row) {
  return {
    id: row.id,
    business_id: row.business_id,
    business_name: row.business_name,
    goal_id: row.goal_id,
    goal_title: row.goal_title,
    goal_type: row.goal_type,
    goal_target_value: row.goal_target_value,
    // Real agent-revised target (migrations/0040) — null unless
    // planner.js#maybeReviseTarget has actually revised this Goal, in which
    // case `goal_target_value` above stays the original sheet-owned number
    // and THIS is what's actually in effect from `goal_agent_target_effective_period` onward.
    goal_agent_target_value: row.goal_agent_target_value ?? null,
    goal_agent_target_effective_period: row.goal_agent_target_effective_period ?? null,
    goal_progress_value: row.goal_progress_value,
    goal_progress_pct: row.goal_progress_pct,
    goal_unit: row.goal_unit,
    goal_pace_status: row.goal_pace_status,
    goal_period_label: goalPeriodLabel(row),
    micro_entrepreneur_id: row.micro_entrepreneur_id,
    micro_entrepreneur_name: row.me_full_name,
    micro_entrepreneur_ref: row.me_ref,
    micro_entrepreneur_tier: row.me_tier,
    micro_entrepreneur_region: row.me_region,
    version: row.version,
    status: row.status,
    planned_for: row.planned_for,
    rationale: row.rationale,
    recommended_channel: row.recommended_channel,
    nudge_count_in_window: row.nudge_count_in_window,
    is_new_since_review: Boolean(row.is_new_since_review),
    acknowledged_by: row.acknowledged_by,
    acknowledged_at: isoFromEpoch(row.acknowledged_at),
    acknowledged_version: row.acknowledged_version,
    superseded_by: row.superseded_by,
    last_planned_at: isoFromEpoch(row.last_planned_at),
    nudge_count: row.nudge_count,
    // migrations/0039 added a real, stored column — that's the primary
    // source of truth (matches ports/sqliteDataStore.js#attachDerived). The
    // regex-derived fallback only still matters for a historical plan
    // written before that migration (real rationale text, no column value).
    withheld_reason:
      row.status === 'parked' || row.status === 'failed' ? row.withheld_reason || publicWithheldReason(row.rationale) : null,
    // Distinct from the plan-level withheld_reason above: this plan can be
    // 'running'/'verified' (nothing wrong with the plan itself) while its own
    // Nudge was withheld afterward by the CSP-level focus layer — the Review
    // Queue badges this so a suppressed sibling doesn't look identical to a
    // normal live plan.
    nudge_status: row.nudge_status ?? null,
    nudge_withheld_reason: row.nudge_withheld_reason ?? null,
    // No per-business Call-approval flag is wired in this schema (planner.js's
    // `business.call_requires_approval` has no backing column) — always false, an
    // honest reflection of "nothing is currently gating a Call nudge," not a fabricated
    // pending state (see ports/sqliteDataStore.js header note).
    pending_guardrail_approval: false,
  };
}

function rowToNudge(row, goalRef, goalTitle) {
  return {
    id: row.id,
    agent_plan_id: row.agent_plan_id,
    goal_id: row.goal_id,
    goal_ref: goalRef,
    goal_title: goalTitle,
    micro_entrepreneur_id: row.micro_entrepreneur_id,
    channel: row.channel,
    what: row.what,
    why: row.why,
    why_progress_event_id: row.why_progress_event_id,
    cta: row.cta,
    cta_link: row.cta_link,
    scheduled_for: row.scheduled_for,
    send_window: parseSendWindow(row.send_window),
    priority: row.priority,
    language: row.language,
    status: row.status,
    withheld_reason: row.withheld_reason,
    // Real send outcome (migrations/0019) — distinct from `status` above,
    // which also covers the pre-send planning states ('planned',
    // 'included_in_export'). Per explicit user request 2026-09-15 ("this
    // message will be sent... this was the previous message"): the Plan
    // Detail timeline needs a real "sent at" timestamp to tell a message
    // that already went out from one still scheduled — `scheduled_for`
    // alone (just a date) can't distinguish those.
    sent_at: isoFromEpoch(row.sent_at),
    send_error: row.send_error,
  };
}

const FOCUS_PLAN_SELECT = `
  SELECT cfp.*, b.name AS business_name,
         me.full_name AS me_full_name, me.external_ref AS me_ref, me.tier AS me_tier, me.geo_state AS me_region,
         g.title AS focus_goal_title, g.external_ref AS focus_goal_ref
  FROM csp_focus_plan cfp
  JOIN micro_entrepreneur me ON me.id = cfp.micro_entrepreneur_id
  JOIN business b ON b.id = cfp.business_id
  LEFT JOIN goal g ON g.id = cfp.focus_goal_id
`;

function rowToFocusSummary(row) {
  return {
    id: row.id,
    business_id: row.business_id,
    business_name: row.business_name,
    micro_entrepreneur_id: row.micro_entrepreneur_id,
    micro_entrepreneur_name: row.me_full_name,
    micro_entrepreneur_ref: row.me_ref,
    micro_entrepreneur_tier: row.me_tier,
    micro_entrepreneur_region: row.me_region,
    version: row.version,
    status: row.status,
    planned_for: row.planned_for,
    focus_goal_id: row.focus_goal_id,
    focus_goal_title: row.focus_goal_title,
    focus_goal_ref: row.focus_goal_ref,
    focus_reason: row.focus_reason,
    rationale: row.rationale,
    considered: parseSendWindow(row.considered) || [], // generic JSON-parse-with-fallback helper, not send-window-specific despite its name
    acknowledged_by: row.acknowledged_by,
    acknowledged_at: isoFromEpoch(row.acknowledged_at),
    acknowledged_version: row.acknowledged_version,
    superseded_by: row.superseded_by,
    last_planned_at: isoFromEpoch(row.last_planned_at),
  };
}

function listFocusPlans(db, actor, query) {
  const scope = resolveListBusinessScope(actor, query);
  if (scope.error) throw new AuthorizationError('business_scope_required', 'A businessId within your scope is required');

  const limit = Math.min(MAX_LIMIT, Math.max(1, Number(query.limit) || DEFAULT_LIMIT));
  const offset = decodeOffset(query.cursor);
  const clauses = [];
  const params = [];
  if (!scope.all) {
    clauses.push(`cfp.business_id IN (${scope.businessIds.map(() => '?').join(',')})`);
    params.push(...scope.businessIds);
  }
  const current = query.current === undefined || query.current === '' ? true : query.current !== 'false';
  if (current) clauses.push('cfp.superseded_by IS NULL');
  if (query.micro_entrepreneur_id) {
    clauses.push('cfp.micro_entrepreneur_id = ?');
    params.push(query.micro_entrepreneur_id);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';

  const totalRow = db
    .prepare(`SELECT COUNT(*) AS n FROM csp_focus_plan cfp JOIN micro_entrepreneur me ON me.id = cfp.micro_entrepreneur_id ${where}`)
    .get(...params);
  const rows = db
    .prepare(`${FOCUS_PLAN_SELECT} ${where} ORDER BY cfp.last_planned_at DESC, cfp.id ASC LIMIT ? OFFSET ?`)
    .all(...params, limit + 1, offset);

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  return {
    data: page.map(rowToFocusSummary),
    page: { limit, next_cursor: hasMore ? encodeCursor(offset + limit) : null, total_count: totalRow.n },
  };
}

function findFocusPlanRow(db, actor, id) {
  const row = db.prepare(`${FOCUS_PLAN_SELECT} WHERE cfp.id = ?`).get(id);
  if (!row) return null;
  if (actor.role === 'business_admin' && row.business_id !== actor.businessId) return null;
  return row;
}

function rowToFeedback(row) {
  return {
    id: row.id,
    business_id: row.business_id,
    scope: row.scope,
    agent_plan_id: row.agent_plan_id,
    goal_id: row.goal_id,
    micro_entrepreneur_id: row.micro_entrepreneur_id,
    segment_id: row.segment_key,
    instruction: row.instruction,
    directive_type: row.directive_type,
    effective_from: row.effective_from,
    effective_until: row.effective_until,
    status: row.status,
    applied_in_plan_ids: row.applied_in_plan_ids
      ? String(row.applied_in_plan_ids).split(',').filter(Boolean)
      : [],
    created_by: row.created_by,
    created_at: isoFromEpoch(row.created_at),
  };
}

const PLAN_SELECT = `
  SELECT ap.*, b.name AS business_name,
         g.title AS goal_title, g.goal_type AS goal_type, g.target_value AS goal_target_value,
         g.agent_target_value AS goal_agent_target_value, g.agent_target_effective_period AS goal_agent_target_effective_period,
         g.progress_value AS goal_progress_value, g.progress_pct AS goal_progress_pct,
         g.unit AS goal_unit, g.pace_status AS goal_pace_status,
         g.current_period_start AS current_period_start, g.current_period_end AS current_period_end,
         g.due_date AS due_date, g.external_ref AS goal_ref,
         me.full_name AS me_full_name, me.external_ref AS me_ref, me.tier AS me_tier, me.geo_state AS me_region,
         (SELECT COUNT(*) FROM nudge n WHERE n.agent_plan_id = ap.id) AS nudge_count,
         -- A 'running'/'verified' plan's own Nudge can still get withheld AFTER
         -- planning by the CSP-level focus layer (migrations/0020) — this
         -- surfaces that real state on the summary the Review Queue already
         -- renders, instead of a second UI needing to cross-reference
         -- csp_focus_plan itself just to know a plan looks normal but sends nothing.
         (SELECT n.status FROM nudge n WHERE n.agent_plan_id = ap.id ORDER BY n.created_at DESC LIMIT 1) AS nudge_status,
         (SELECT n.withheld_reason FROM nudge n WHERE n.agent_plan_id = ap.id ORDER BY n.created_at DESC LIMIT 1) AS nudge_withheld_reason
  FROM agent_plan ap
  JOIN goal g ON g.id = ap.goal_id
  JOIN micro_entrepreneur me ON me.id = ap.micro_entrepreneur_id
  JOIN business b ON b.id = ap.business_id
`;

function encodeCursor(offset) {
  return Buffer.from(JSON.stringify({ offset }), 'utf8').toString('base64url');
}
function decodeOffset(cursor) {
  if (!cursor) return 0;
  try {
    const decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    return Number.isInteger(decoded.offset) && decoded.offset >= 0 ? decoded.offset : 0;
  } catch {
    return 0;
  }
}

function buildPlanWhere(db, actor, query) {
  const scope = resolveListBusinessScope(actor, query);
  if (scope.error) throw new AuthorizationError('business_scope_required', 'A businessId within your scope is required');

  const clauses = [];
  const params = [];

  if (!scope.all) {
    clauses.push(`ap.business_id IN (${scope.businessIds.map(() => '?').join(',')})`);
    params.push(...scope.businessIds);
  }
  const current = query.current === undefined || query.current === '' ? true : query.current !== 'false';
  if (current) clauses.push('ap.superseded_by IS NULL');

  // A plan withheld for 'missing_contact' (no consented, business-allowed,
  // contactable channel on file for this partner AT ALL) can never send no
  // matter how many times the agent re-plans it — there is nothing a human
  // reviewer can act on here until someone adds a real phone/email for this
  // partner elsewhere (Micro-entrepreneurs). Per explicit user request
  // 2026-09-10 ("the persons whose number is not there remove it from
  // plan"): these never show up in the Review Queue (table or status
  // chips) at all, rather than sitting as permanent, un-actionable noise.
  clauses.push("NOT (ap.status = 'failed' AND ap.withheld_reason = 'missing_contact')");

  if (query.micro_entrepreneur_id) {
    clauses.push('ap.micro_entrepreneur_id = ?');
    params.push(query.micro_entrepreneur_id);
  }
  if (query.goal_id) {
    clauses.push('ap.goal_id = ?');
    params.push(query.goal_id);
  }
  const statuses = csvOrArray(query.status).filter((s) => enums.PlanStatus.includes(s));
  if (statuses.length) {
    clauses.push(`ap.status IN (${statuses.map(() => '?').join(',')})`);
    params.push(...statuses);
  }

  // Most 'parked' plans are parked for a routine, self-resolving reason —
  // this partner already hit their message-fatigue cap this window, or
  // their goal is already achieved — not something a reviewer needs to act
  // on. Per explicit user request 2026-09-15 ("everything is seen as
  // parked"): live data showed these two reasons alone make up 71% of all
  // plans (2,295 of 3,223), drowning out the real Failed/Running items.
  // Hidden from the default ("All plans") view; still fully visible the
  // moment someone explicitly filters to the Parked status, same as
  // clicking that chip — this is a default-view fix, not a permanent
  // exclusion like missing_contact above.
  if (!statuses.includes('parked')) {
    clauses.push("NOT (ap.status = 'parked' AND ap.withheld_reason IN ('fatigue_cap', 'goal_already_achieved'))");
  }
  if (query.channel && enums.Channel.includes(query.channel)) {
    clauses.push('ap.recommended_channel = ?');
    params.push(query.channel);
  }
  if (query.is_new_since_review !== undefined && query.is_new_since_review !== '') {
    clauses.push('ap.is_new_since_review = ?');
    params.push(query.is_new_since_review === 'true' ? 1 : 0);
  }
  if (query.acknowledged !== undefined && query.acknowledged !== '') {
    clauses.push(query.acknowledged === 'true' ? 'ap.acknowledged_at IS NOT NULL' : 'ap.acknowledged_at IS NULL');
  }
  if (query.pending_guardrail_approval === 'true') {
    // Nothing is ever pending in this schema (see rowToSummary) — an honest empty result.
    clauses.push('1 = 0');
  }
  if (query.planned_for_from) {
    clauses.push('ap.planned_for >= ?');
    params.push(query.planned_for_from);
  }
  if (query.planned_for_to) {
    clauses.push('ap.planned_for <= ?');
    params.push(query.planned_for_to);
  }
  if (query.tag) {
    clauses.push('EXISTS (SELECT 1 FROM me_tag mt WHERE mt.micro_entrepreneur_id = ap.micro_entrepreneur_id AND mt.tag = ?)');
    params.push(query.tag);
  }
  if (query.tier) {
    clauses.push('me.tier = ?');
    params.push(query.tier);
  }
  if (query.geo_state) {
    clauses.push('me.geo_state = ?');
    params.push(query.geo_state);
  }

  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  return { where, params };
}

// Failed (broken, needs a fix) > Running (new/changed content about to
// actually send — the thing a reviewer most needs to see) > Parked (on
// hold, lower urgency) > Verified (already reviewed, unchanged — nothing to
// do). Used as the primary sort key so the queue reads most-urgent-first
// instead of a 443-deep wall of Parked plans with the 12 Failed ones
// scattered somewhere inside it.
const STATUS_SEVERITY = `CASE ap.status WHEN 'failed' THEN 0 WHEN 'running' THEN 1 WHEN 'parked' THEN 2 WHEN 'verified' THEN 3 ELSE 4 END`;

function sortClause(sort) {
  if (sort === '-planned_for') return 'ORDER BY ap.planned_for DESC, ap.last_planned_at DESC, ap.id ASC';
  if (sort === 'priority') {
    return `ORDER BY CASE g.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 WHEN 'low' THEN 3 ELSE 4 END ASC, ap.last_planned_at DESC, ap.id ASC`;
  }
  // default and '-is_new_since_review': most-urgent-status first, then
  // newest/most-changed within the same urgency (functional-spec §6.2).
  return `ORDER BY ${STATUS_SEVERITY} ASC, ap.is_new_since_review DESC, ap.last_planned_at DESC, ap.id ASC`;
}

function listPlans(db, actor, query) {
  const limit = Math.min(MAX_LIMIT, Math.max(1, Number(query.limit) || DEFAULT_LIMIT));
  const offset = decodeOffset(query.cursor);
  const { where, params } = buildPlanWhere(db, actor, query);

  const totalRow = db.prepare(`SELECT COUNT(*) AS n FROM agent_plan ap
     JOIN goal g ON g.id = ap.goal_id JOIN micro_entrepreneur me ON me.id = ap.micro_entrepreneur_id ${where}`).get(...params);

  const rows = db
    .prepare(`${PLAN_SELECT} ${where} ${sortClause(query.sort)} LIMIT ? OFFSET ?`)
    .all(...params, limit + 1, offset);

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const data = page.map(rowToSummary);

  if (query.expand === 'nudges') {
    for (let i = 0; i < data.length; i += 1) {
      const nudgeRows = db.prepare('SELECT * FROM nudge WHERE agent_plan_id = ?').all(page[i].id);
      data[i].nudges = nudgeRows.map((n) => rowToNudge(n, page[i].goal_ref, page[i].goal_title));
    }
  }

  return {
    data,
    page: { limit, next_cursor: hasMore ? encodeCursor(offset + limit) : null, total_count: totalRow.n },
  };
}

function findPlanRow(db, actor, id) {
  const row = db.prepare(`${PLAN_SELECT} WHERE ap.id = ?`).get(id);
  if (!row) return null;
  if (actor.role === 'business_admin' && row.business_id !== actor.businessId) return null;
  return row;
}

function planDetailBody(db, row) {
  const summary = rowToSummary(row);
  const nudgeRows = db.prepare('SELECT * FROM nudge WHERE agent_plan_id = ?').all(row.id);
  const appliedRows = db
    .prepare(
      `SELECT af.id, af.scope, af.instruction, af.directive_type
       FROM agent_feedback_applied_plan afp
       JOIN agent_feedback af ON af.id = afp.agent_feedback_id
       WHERE afp.agent_plan_id = ?
       ORDER BY afp.applied_at ASC`
    )
    .all(row.id);
  return {
    ...summary,
    nudges: nudgeRows.map((n) => rowToNudge(n, row.goal_ref, row.goal_title)),
    applied_feedback: appliedRows,
  };
}

function listVersions(db, actor, planId, query) {
  const anchor = findPlanRow(db, actor, planId);
  if (!anchor) return null;
  const limit = Math.min(MAX_LIMIT, Math.max(1, Number(query.limit) || 20));
  const offset = decodeOffset(query.cursor);
  const where = 'WHERE ap.goal_id = ? AND ap.id != ?';
  const totalRow = db
    .prepare(`SELECT COUNT(*) AS n FROM agent_plan ap ${where}`)
    .get(anchor.goal_id, planId);
  const rows = db
    .prepare(`${PLAN_SELECT} ${where} ORDER BY ap.version DESC LIMIT ? OFFSET ?`)
    .all(anchor.goal_id, planId, limit + 1, offset);
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  return {
    data: page.map(rowToSummary),
    page: { limit, next_cursor: hasMore ? encodeCursor(offset + limit) : null, total_count: totalRow.n },
  };
}

// ---- agent-feedback ----------------------------------------------------------------

const FEEDBACK_SELECT = `
  SELECT af.*, (
    SELECT GROUP_CONCAT(agent_plan_id) FROM agent_feedback_applied_plan WHERE agent_feedback_id = af.id
  ) AS applied_in_plan_ids
  FROM agent_feedback af
`;

function buildFeedbackWhere(actor, query) {
  const scope = resolveListBusinessScope(actor, query);
  if (scope.error) throw new AuthorizationError('business_scope_required', 'A businessId within your scope is required');

  const clauses = [];
  const params = [];
  if (!scope.all) {
    clauses.push(`af.business_id IN (${scope.businessIds.map(() => '?').join(',')})`);
    params.push(...scope.businessIds);
  }
  if (query.scope && enums.FeedbackScope.includes(query.scope)) {
    clauses.push('af.scope = ?');
    params.push(query.scope);
  }
  if (query.status) {
    clauses.push('af.status = ?');
    params.push(query.status);
  }
  if (query.goal_id) {
    clauses.push('af.goal_id = ?');
    params.push(query.goal_id);
  }
  if (query.agent_plan_id) {
    clauses.push('af.agent_plan_id = ?');
    params.push(query.agent_plan_id);
  }
  if (query.micro_entrepreneur_id) {
    clauses.push('af.micro_entrepreneur_id = ?');
    params.push(query.micro_entrepreneur_id);
  }
  if (query.directive_type) {
    clauses.push('af.directive_type = ?');
    params.push(query.directive_type);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  return { where, params };
}

function listFeedback(db, actor, query) {
  const limit = Math.min(MAX_LIMIT, Math.max(1, Number(query.limit) || DEFAULT_LIMIT));
  const offset = decodeOffset(query.cursor);
  const { where, params } = buildFeedbackWhere(actor, query);
  const totalRow = db.prepare(`SELECT COUNT(*) AS n FROM agent_feedback af ${where}`).get(...params);
  const rows = db
    .prepare(`${FEEDBACK_SELECT} ${where} ORDER BY af.created_at DESC LIMIT ? OFFSET ?`)
    .all(...params, limit + 1, offset);
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  return {
    data: page.map(rowToFeedback),
    page: { limit, next_cursor: hasMore ? encodeCursor(offset + limit) : null, total_count: totalRow.n },
  };
}

const FEEDBACK_SCOPE_FIELD = {
  plan: 'agent_plan_id',
  goal: 'goal_id',
  micro_entrepreneur: 'micro_entrepreneur_id',
  segment: 'segment_key',
};

function validateFeedbackInput(body) {
  const errors = [];
  if (!body.business_id) errors.push({ field: 'business_id', reason: 'required' });
  if (!enums.FeedbackScope.includes(body.scope)) errors.push({ field: 'scope', reason: 'invalid' });
  if (!body.instruction) errors.push({ field: 'instruction', reason: 'required' });
  if (!enums.DirectiveType.includes(body.directive_type)) errors.push({ field: 'directive_type', reason: 'invalid' });
  if (!body.effective_from) errors.push({ field: 'effective_from', reason: 'required' });
  if (body.scope && body.scope !== 'global') {
    const field = FEEDBACK_SCOPE_FIELD[body.scope];
    if (field && !body[field]) errors.push({ field, reason: `required when scope is '${body.scope}'` });
  }
  return errors;
}

function createJob(type) {
  const job = {
    id: crypto.randomUUID(),
    type,
    status: 'queued',
    result: null,
    error: null,
    created_at: new Date().toISOString(),
    started_at: null,
    completed_at: null,
  };
  jobs.set(job.id, job);
  return job;
}

async function submitFeedback(db, actor, body) {
  const errors = validateFeedbackInput(body || {});
  if (errors.length) return { status: 422, body: errorBody('validation_error', 'One or more fields are invalid.', errors) };

  const businessId = resolveScopeBusinessId(actor, body.business_id);
  const store = openStore(db, businessId, actor.userId);
  const engine = new agent.AgentEngine({ store });
  const asOf = body.effective_from || today();

  const broad = body.scope === 'micro_entrepreneur' || body.scope === 'segment' || body.scope === 'global';
  const job = broad ? createJob('agent_feedback_regeneration') : null;
  if (job) {
    job.status = 'running';
    job.started_at = new Date().toISOString();
  }

  try {
    const result = await engine.submitFeedback(
      {
        business_id: businessId,
        scope: body.scope,
        agent_plan_id: body.agent_plan_id,
        goal_id: body.goal_id,
        micro_entrepreneur_id: body.micro_entrepreneur_id,
        segment_key: body.segment_key,
        instruction: body.instruction,
        directive_type: body.directive_type,
        effective_from: body.effective_from,
        effective_until: body.effective_until,
        created_by: actor.userId,
      },
      asOf
    );

    const feedback = rowToFeedback({
      ...result.feedback,
      applied_in_plan_ids: result.regenerated_plans.map((p) => p.id).join(','),
    });

    if (!job) {
      const planRow = result.regenerated_plans[0] ? findPlanRow(db, actor, result.regenerated_plans[0].id) : null;
      return {
        status: 200,
        body: {
          feedback,
          regenerated_plan: planRow ? planDetailBody(db, planRow) : null,
        },
      };
    }

    job.status = 'succeeded';
    job.completed_at = new Date().toISOString();
    job.result = { affected_goal_count: result.affected_goal_count, regenerated_plan_ids: result.regenerated_plans.map((p) => p.id) };
    return {
      status: 202,
      body: {
        feedback,
        regeneration_job: { id: job.id, status: job.status, affected_goal_count_estimate: result.affected_goal_count },
      },
    };
  } catch (err) {
    if (job) {
      job.status = 'failed';
      job.completed_at = new Date().toISOString();
      job.error = { code: err.code || 'agent_error', message: err.message };
      return {
        status: 202,
        body: {
          feedback: null,
          regeneration_job: { id: job.id, status: job.status, affected_goal_count_estimate: 0 },
        },
      };
    }
    throw err;
  }
}

async function revokeFeedback(db, actor, id) {
  const existing = db.prepare('SELECT * FROM agent_feedback WHERE id = ?').get(id);
  if (!existing || (actor.role === 'business_admin' && existing.business_id !== actor.businessId)) {
    return { status: 404, body: errorBody('not_found', 'No such AgentFeedback.') };
  }
  const store = openStore(db, existing.business_id, actor.userId);
  const engine = new agent.AgentEngine({ store });
  const result = await engine.revokeFeedback(id, today());
  return { status: 200, body: { feedback: rowToFeedback({ ...result.feedback, applied_in_plan_ids: null }) } };
}

function createPlansAndFeedbackHandler(db) {
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://internal');
    const p = url.pathname;
    const matchesPlans = p === PREFIX_PLANS || p.startsWith(`${PREFIX_PLANS}/`);
    const matchesFocusPlans = p === PREFIX_FOCUS_PLANS || p.startsWith(`${PREFIX_FOCUS_PLANS}/`);
    const matchesFeedback = p === PREFIX_FEEDBACK || p.startsWith(`${PREFIX_FEEDBACK}/`);
    const matchesJobs = p.startsWith(`${PREFIX_JOBS}/`);
    if (!matchesPlans && !matchesFocusPlans && !matchesFeedback && !matchesJobs) return false;

    if (!req.auth) {
      sendJson(res, 401, errorBody('unauthorized', 'Sign in first.'));
      return true;
    }
    const actor = req.auth;
    const query = Object.fromEntries(url.searchParams.entries());
    // Repeated query keys (status, business_ids) — collect all values, not just the last.
    for (const key of new Set(url.searchParams.keys())) {
      const all = url.searchParams.getAll(key);
      if (all.length > 1) query[key] = all;
    }

    try {
      if (matchesFocusPlans) {
        const rest = p.slice(PREFIX_FOCUS_PLANS.length).replace(/^\/+/, '');
        const [rawId, action] = rest.split('/');
        const id = rawId ? decodeURIComponent(rawId) : null;

        if (!id) {
          if (req.method !== 'GET') {
            sendJson(res, 405, errorBody('method_not_allowed', `${req.method} not allowed on ${PREFIX_FOCUS_PLANS}`));
            return true;
          }
          sendJson(res, 200, listFocusPlans(db, actor, query));
          return true;
        }

        const row = findFocusPlanRow(db, actor, id);
        if (!row) {
          sendJson(res, 404, errorBody('not_found', 'No such CSP Focus Plan.'));
          return true;
        }

        if (!action) {
          if (req.method !== 'GET') {
            sendJson(res, 405, errorBody('method_not_allowed', `${req.method} not allowed on ${PREFIX_FOCUS_PLANS}/{id}`));
            return true;
          }
          sendJson(res, 200, rowToFocusSummary(row));
          return true;
        }

        if (action === 'acknowledge' && req.method === 'POST') {
          if (row.superseded_by) {
            sendJson(res, 409, errorBody('conflict', 'This focus plan has a newer version — refetch before acknowledging.'));
            return true;
          }
          const store = openStore(db, row.business_id, actor.userId);
          store.setFocusPlanAck(id, actor.userId);
          sendJson(res, 200, rowToFocusSummary(findFocusPlanRow(db, actor, id)));
          return true;
        }

        sendJson(res, 404, errorBody('not_found', 'No such CSP Focus Plan route.'));
        return true;
      }

      if (matchesJobs) {
        if (req.method !== 'GET') {
          sendJson(res, 405, errorBody('method_not_allowed', `${req.method} not allowed on ${PREFIX_JOBS}`));
          return true;
        }
        const jobId = p.slice(PREFIX_JOBS.length + 1);
        const job = jobs.get(jobId);
        if (!job) {
          sendJson(res, 404, errorBody('not_found', 'No such job.'));
          return true;
        }
        sendJson(res, 200, job);
        return true;
      }

      if (matchesFeedback) {
        const rest = p.slice(PREFIX_FEEDBACK.length).replace(/^\/+/, '');
        const [id, action] = rest.split('/');

        if (!id) {
          if (req.method === 'GET') {
            sendJson(res, 200, listFeedback(db, actor, query));
          } else if (req.method === 'POST') {
            const body = await readBody(req);
            const result = await submitFeedback(db, actor, body);
            sendJson(res, result.status, result.body);
          } else {
            sendJson(res, 405, errorBody('method_not_allowed', `${req.method} not allowed on ${PREFIX_FEEDBACK}`));
          }
          return true;
        }
        if (action === 'revoke' && req.method === 'POST') {
          const result = await revokeFeedback(db, actor, decodeURIComponent(id));
          sendJson(res, result.status, result.body);
          return true;
        }
        sendJson(res, 404, errorBody('not_found', 'No such AgentFeedback route.'));
        return true;
      }

      // matchesPlans
      const rest = p.slice(PREFIX_PLANS.length).replace(/^\/+/, '');
      const [rawId, action] = rest.split('/');
      const id = rawId ? decodeURIComponent(rawId) : null;

      if (!id) {
        if (req.method !== 'GET') {
          sendJson(res, 405, errorBody('method_not_allowed', `${req.method} not allowed on ${PREFIX_PLANS}`));
          return true;
        }
        sendJson(res, 200, listPlans(db, actor, query));
        return true;
      }

      if (!action) {
        if (req.method !== 'GET') {
          sendJson(res, 405, errorBody('method_not_allowed', `${req.method} not allowed on ${PREFIX_PLANS}/{id}`));
          return true;
        }
        const row = findPlanRow(db, actor, id);
        if (!row) {
          sendJson(res, 404, errorBody('not_found', 'No such AgentPlan.'));
          return true;
        }
        sendJson(res, 200, planDetailBody(db, row));
        return true;
      }

      if (action === 'versions' && req.method === 'GET') {
        const page = listVersions(db, actor, id, query);
        if (!page) {
          sendJson(res, 404, errorBody('not_found', 'No such AgentPlan.'));
          return true;
        }
        sendJson(res, 200, page);
        return true;
      }

      if (action === 'acknowledge' && req.method === 'POST') {
        const row = findPlanRow(db, actor, id);
        if (!row) {
          sendJson(res, 404, errorBody('not_found', 'No such AgentPlan.'));
          return true;
        }
        if (row.superseded_by) {
          sendJson(res, 409, errorBody('conflict', 'This plan has a newer version — refetch before acknowledging.'));
          return true;
        }
        const store = openStore(db, row.business_id, actor.userId);
        store.setPlanAck(id, actor.userId);
        const updated = findPlanRow(db, actor, id);
        sendJson(res, 200, planDetailBody(db, updated));
        return true;
      }

      if (action === 'guardrail-approval' && req.method === 'POST') {
        const row = findPlanRow(db, actor, id);
        if (!row) {
          sendJson(res, 404, errorBody('not_found', 'No such AgentPlan.'));
          return true;
        }
        // No pending Call-approval state exists in this schema (rowToSummary note) —
        // acknowledge the request as a no-op against the current (already-eligible) plan
        // rather than fabricate a state change.
        sendJson(res, 200, planDetailBody(db, row));
        return true;
      }

      sendJson(res, 404, errorBody('not_found', 'No such AgentPlan route.'));
      return true;
    } catch (err) {
      if (err instanceof AuthorizationError) {
        sendJson(res, err.status, errorBody(err.code, err.message));
        return true;
      }
      const status = err.status || err.statusCode || 400;
      const code = err.code || 'bad_request';
      sendJson(res, status, errorBody(code, err.message));
      return true;
    }
  };
}

module.exports = {
  createPlansAndFeedbackHandler,
  PREFIX_PLANS,
  PREFIX_FOCUS_PLANS,
  PREFIX_FEEDBACK,
  PREFIX_JOBS,
  // Exported for reuse by ../dashboard (GET /dashboard/plans shares this exact list
  // shape/filter vocabulary, api-contract §9.3) rather than re-implementing the join.
  PLAN_SELECT,
  buildPlanWhere,
  sortClause,
  rowToSummary,
  encodeCursor,
  decodeOffset,
  resolveListBusinessScope,
  findPlanRow,
  planDetailBody,
};
