'use strict';

// Transport-agnostic request handlers for the Goal resource. Each function takes
// `ctx = { db, auth }` plus the parsed request pieces and returns a plain
// `{ status, body }` — the http.js adapter is the only place that touches Node's
// req/res. Keeping this layer pure makes it trivial to unit-test without a real
// server (see __tests__/controller.test.js) and reusable if/when a shared framework
// (Express or otherwise) is wired in by the app-bootstrap track.

const repository = require('./repository');
const validation = require('./validation');
const auth = require('./auth');
const { GoalType, GoalStatus, PaceStatus, Metric, Priority } = require('./enums');
const { AgentEngine, SqliteAgentDataStore } = require('../../agent');
const settingsModule = require('../../settings');

// A newly-created Goal otherwise sits with no Plan until tomorrow's 07:00
// Agent Sweep — up to a 17-hour wait doing nothing. Plan it immediately
// instead, through the exact same markDirty→drain path the sweep itself
// uses (agent/engine.js), so a real Plan appears in the Plans list right
// after creation instead of waiting for the next scheduled sweep.
//
// Deliberately fire-and-forget from create()'s point of view: `create` stays
// synchronous (so none of its many existing callers need to become async),
// and a planning failure must never fail Goal creation itself — the next
// sweep will pick up any Goal this misses regardless, same safety net as
// today.
async function planNewGoalNow(db, businessId, actorId, goalId) {
  try {
    const store = new SqliteAgentDataStore(db, businessId, actorId);
    const engine = new AgentEngine({
      store,
      settings: { get: (key) => settingsModule.appSettings.get(db, key) },
      secrets: settingsModule.secrets.createSecretStore(),
    });
    engine.markDirty(goalId);
    await engine.drain(new Date().toISOString().slice(0, 10));
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(`immediate plan-on-create failed for goal ${goalId}:`, err.message);
  }
}

const MAX_LIMIT = 200;
const DEFAULT_LIMIT = 50;

function errorResponse(status, code, message, fieldErrors) {
  return {
    status,
    body: {
      error: {
        code,
        message,
        ...(fieldErrors && fieldErrors.length ? { field_errors: fieldErrors } : {}),
      },
    },
  };
}

function requireAuth(ctx) {
  if (!ctx.auth || !ctx.auth.role || !ctx.auth.userId) {
    return errorResponse(401, 'unauthorized', 'No or invalid session.');
  }
  return null;
}

function parseLimit(rawLimit) {
  if (rawLimit === undefined) return DEFAULT_LIMIT;
  const n = Number(rawLimit);
  if (!Number.isInteger(n) || n < 1 || n > MAX_LIMIT) return null;
  return n;
}

function list(ctx, query = {}) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;

  const limit = parseLimit(query.limit);
  if (limit === null) {
    return errorResponse(400, 'validation_error', 'limit must be an integer between 1 and 200');
  }
  for (const [param, allowed] of [
    ['goal_type', GoalType],
    ['status', GoalStatus],
    ['pace_status', PaceStatus],
    ['metric', Metric],
    ['priority', Priority],
  ]) {
    if (query[param] && !allowed.includes(query[param])) {
      return errorResponse(400, 'validation_error', `${param} must be one of ${allowed.join('/')}`);
    }
  }

  const scope = auth.resolveListBusinessScope(ctx.auth, query);
  if (scope.error) {
    return errorResponse(
      400,
      'validation_error',
      'business_id or business_ids (or business_ids=all) is required for an Operator list.'
    );
  }

  const { data, totalCount, nextCursor } = repository.list(ctx.db, {
    businessIds: scope.all ? undefined : scope.businessIds,
    microEntrepreneurId: query.micro_entrepreneur_id,
    productActivityId: query.product_activity_id,
    goalType: query.goal_type,
    status: query.status,
    paceStatus: query.pace_status,
    metric: query.metric,
    priority: query.priority,
    dueBefore: query.due_before,
    dueAfter: query.due_after,
    q: query.q,
    limit,
    cursor: query.cursor,
  });

  const focusMap = repository.focusMapForMes(ctx.db, data.map((g) => g.micro_entrepreneur_id));
  const dataWithFocus = data.map((g) => {
    const focus = focusMap.get(g.micro_entrepreneur_id);
    if (!focus) return { ...g, is_focus_goal: null, focus_reason: null };
    return { ...g, is_focus_goal: focus.focusGoalId === g.id, focus_reason: focus.focusReason };
  });

  return {
    status: 200,
    body: { data: dataWithFocus, page: { limit, next_cursor: nextCursor, total_count: totalCount } },
  };
}

function get(ctx, id) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;

  const goal = repository.findById(ctx.db, id);
  if (!goal || !auth.canAccess(ctx.auth, goal.business_id)) {
    return errorResponse(404, 'not_found', 'No such Goal.');
  }
  return { status: 200, body: goal };
}

function create(ctx, body) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;

  const scope = auth.resolveWriteBusinessId(ctx.auth, body && body.business_id);
  if (scope.error === 'missing') {
    return errorResponse(400, 'validation_error', 'business_id is required.');
  }
  if (scope.error === 'mismatch') {
    return errorResponse(403, 'forbidden', "business_id does not match the caller's Business.");
  }
  const businessId = scope.businessId;

  const result = validation.validateCreate(body || {}, { db: ctx.db, businessId });
  if (result.fieldErrors) {
    return errorResponse(422, 'validation_error', 'One or more fields are invalid.', result.fieldErrors);
  }
  const { value } = result;

  if (repository.findByExternalRef(ctx.db, businessId, value.external_ref)) {
    return errorResponse(409, 'conflict', `external_ref '${value.external_ref}' already exists in this Business.`);
  }

  if (value.status === 'active') {
    const conflict = repository.findActiveTriple(ctx.db, {
      microEntrepreneurId: value.micro_entrepreneur_id,
      productActivityId: value.product_activity_id,
      metric: value.metric,
    });
    if (conflict) {
      return errorResponse(
        409,
        'conflict',
        `An active Goal already exists for this Micro-entrepreneur + Product/Activity + Metric combination (id: ${conflict.id}).`
      );
    }
  }

  const goal = repository.create(ctx.db, value, businessId, ctx.auth.userId);
  if (goal.status === 'active') {
    planNewGoalNow(ctx.db, businessId, ctx.auth.userId, goal.id).catch(() => {
      /* planNewGoalNow already logs — creation must never fail because of this */
    });
  }
  return { status: 201, body: goal };
}

function patch(ctx, id, body) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;

  const existing = repository.findById(ctx.db, id);
  if (!existing || !auth.canAccess(ctx.auth, existing.business_id)) {
    return errorResponse(404, 'not_found', 'No such Goal.');
  }

  const result = validation.validatePatch(body || {}, existing, { db: ctx.db });

  if (result.terminal) {
    return errorResponse(409, 'conflict', `Goal is ${existing.status} (terminal) and cannot be edited.`);
  }
  if (result.immutableFields) {
    return errorResponse(
      422,
      'validation_error',
      `Field(s) are immutable after create: ${result.immutableFields.join(', ')}.`
    );
  }
  if (result.fieldErrors) {
    return errorResponse(422, 'validation_error', 'One or more fields are invalid.', result.fieldErrors);
  }

  const { value } = result;

  if (value.external_ref && value.external_ref !== existing.external_ref) {
    const dup = repository.findByExternalRef(ctx.db, existing.business_id, value.external_ref);
    if (dup && dup.id !== id) {
      return errorResponse(409, 'conflict', `external_ref '${value.external_ref}' already exists in this Business.`);
    }
  }

  const effectiveMetric = value.metric || existing.metric;
  const effectiveStatus = value.status || existing.status;
  const metricOrStatusChanged = 'metric' in value || 'status' in value;
  if (effectiveStatus === 'active' && metricOrStatusChanged) {
    const conflict = repository.findActiveTriple(
      ctx.db,
      {
        microEntrepreneurId: existing.micro_entrepreneur_id,
        productActivityId: existing.product_activity_id,
        metric: effectiveMetric,
      },
      id
    );
    if (conflict) {
      return errorResponse(
        409,
        'conflict',
        `An active Goal already exists for this Micro-entrepreneur + Product/Activity + Metric combination (id: ${conflict.id}).`
      );
    }
  }

  const goal = repository.update(ctx.db, id, value, ctx.auth.userId);
  return { status: 200, body: goal };
}

// DELETE /goals/{id}: soft-delete (status -> cancelled, deleted_at set). Idempotent —
// re-deleting an already-cancelled Goal is a no-op success, matching Business archive.
function remove(ctx, id) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;

  const existing = repository.findById(ctx.db, id);
  if (!existing || !auth.canAccess(ctx.auth, existing.business_id)) {
    return errorResponse(404, 'not_found', 'No such Goal.');
  }
  if (existing.status === 'cancelled') {
    return { status: 200, body: existing };
  }

  const goal = repository.cancel(ctx.db, id, ctx.auth.userId);
  return { status: 200, body: goal };
}

module.exports = { list, get, create, patch, remove, planNewGoalNow };
