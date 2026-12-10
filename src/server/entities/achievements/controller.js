'use strict';

// Transport-agnostic request handlers for the Achievement (`progress_event`) resource.
// Each function takes `ctx = { db, auth }` plus the parsed request pieces and returns a
// plain `{ status, body }` — the http.js adapter is the only place that touches Node's
// req/res. Keeping this layer pure makes it trivial to unit-test without a real server
// (see __tests__/controller.test.js).

const repository = require('./repository');
const validation = require('./validation');
const rollup = require('./rollup');
const auth = require('./auth');
const { EventSource, OpenGoalStatuses } = require('./enums');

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

// Resolves the Goal a create/upsert targets from the request body's goal_id/goal_ref
// (api-contract §0.3), enforcing tenant scoping (§0.2) along the way. Returns
// `{ errorResult }` or `{ goal }`.
function resolveGoalForWrite(ctx, body, refResolution) {
  if (refResolution.goalId) {
    const goal = repository.findGoalById(ctx.db, refResolution.goalId);
    if (!goal || !auth.canAccessBusiness(ctx.auth, goal.business_id)) {
      return { errorResult: errorResponse(404, 'not_found', 'No such Goal.') };
    }
    if (auth.isAdminOwn(ctx.auth) && body.business_id && body.business_id !== goal.business_id) {
      return { errorResult: errorResponse(403, 'forbidden', 'business_id does not match your session.') };
    }
    return { goal };
  }

  let businessId;
  if (auth.isAdminOwn(ctx.auth)) {
    if (body.business_id && body.business_id !== ctx.auth.businessId) {
      return { errorResult: errorResponse(403, 'forbidden', 'business_id does not match your session.') };
    }
    businessId = ctx.auth.businessId;
  } else {
    if (validation.isBlank(body.business_id)) {
      return {
        errorResult: errorResponse(400, 'validation_error', 'business_id is required when addressing a Goal by goal_ref.'),
      };
    }
    businessId = body.business_id;
  }

  const goal = repository.findGoalByExternalRef(ctx.db, businessId, refResolution.goalRef);
  if (!goal) {
    return { errorResult: errorResponse(404, 'not_found', 'No such Goal.') };
  }
  return { goal };
}

function list(ctx, query = {}) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;

  const limit = parseLimit(query.limit);
  if (limit === null) {
    return errorResponse(400, 'validation_error', 'limit must be an integer between 1 and 200');
  }
  if (query.source && !EventSource.includes(query.source)) {
    return errorResponse(400, 'validation_error', `source must be one of ${EventSource.join('/')}`);
  }

  let businessId;
  let businessIds;
  if (auth.isAdminOwn(ctx.auth)) {
    if (query.business_id && query.business_id !== ctx.auth.businessId) {
      return errorResponse(403, 'forbidden', 'business_id does not match your session.');
    }
    businessId = ctx.auth.businessId;
  } else {
    const rawIds = query.business_ids;
    if (rawIds === 'all') {
      businessIds = undefined;
      businessId = undefined;
    } else if (query.business_id) {
      businessId = query.business_id;
    } else if (rawIds) {
      businessIds = Array.isArray(rawIds) ? rawIds : [rawIds];
    } else {
      return errorResponse(
        400,
        'validation_error',
        'business_id or business_ids (or business_ids=all) is required for an Operator call.'
      );
    }
  }

  const { data, totalCount, nextCursor } = repository.list(ctx.db, {
    businessId,
    businessIds,
    goalId: query.goal_id,
    microEntrepreneurId: query.micro_entrepreneur_id,
    occurredOnFrom: query.occurred_on_from,
    occurredOnTo: query.occurred_on_to,
    source: query.source,
    limit,
    cursor: query.cursor,
  });

  return {
    status: 200,
    body: { data, page: { limit, next_cursor: nextCursor, total_count: totalCount } },
  };
}

// GET /achievements/summary — real product-wise and CSP-wise rollups (what's
// being worked on, how much has real been achieved), same tenant scoping as
// list() above, reused verbatim so an Operator/Business Admin/Standard User
// see exactly the same Business(es) here as on the raw log.
function summary(ctx, query = {}) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;

  let businessId;
  let businessIds;
  if (auth.isAdminOwn(ctx.auth)) {
    if (query.business_id && query.business_id !== ctx.auth.businessId) {
      return errorResponse(403, 'forbidden', 'business_id does not match your session.');
    }
    businessId = ctx.auth.businessId;
  } else {
    const rawIds = query.business_ids;
    if (rawIds === 'all') {
      businessIds = undefined;
      businessId = undefined;
    } else if (query.business_id) {
      businessId = query.business_id;
    } else if (rawIds) {
      businessIds = Array.isArray(rawIds) ? rawIds : [rawIds];
    } else {
      return errorResponse(
        400,
        'validation_error',
        'business_id or business_ids (or business_ids=all) is required for an Operator call.'
      );
    }
  }

  const result = repository.summary(ctx.db, { businessId, businessIds });
  return { status: 200, body: result };
}

// GET /achievements/summary/{productActivityId} — which CSPs did this product,
// and how much (the drill-down behind clicking a "By product" card). Same
// tenant scoping as summary()/list() above.
function productCsps(ctx, productActivityId, query = {}) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;

  let businessId;
  let businessIds;
  if (auth.isAdminOwn(ctx.auth)) {
    if (query.business_id && query.business_id !== ctx.auth.businessId) {
      return errorResponse(403, 'forbidden', 'business_id does not match your session.');
    }
    businessId = ctx.auth.businessId;
  } else {
    const rawIds = query.business_ids;
    if (rawIds === 'all') {
      businessIds = undefined;
      businessId = undefined;
    } else if (query.business_id) {
      businessId = query.business_id;
    } else if (rawIds) {
      businessIds = Array.isArray(rawIds) ? rawIds : [rawIds];
    } else {
      return errorResponse(
        400,
        'validation_error',
        'business_id or business_ids (or business_ids=all) is required for an Operator call.'
      );
    }
  }

  const data = repository.productCsps(ctx.db, { businessId, businessIds, productActivityId });
  return { status: 200, body: { data } };
}

function get(ctx, id) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;

  const achievement = repository.findById(ctx.db, id);
  if (!achievement || !auth.canAccessBusiness(ctx.auth, achievement.business_id)) {
    return errorResponse(404, 'not_found', 'No such Achievement.');
  }
  return { status: 200, body: achievement };
}

// POST /achievements — "Create (upserts on (goal_id, occurred_on))" (api-contract §5):
// a fresh (goal_id, occurred_on) pair creates a new row (201); re-posting an existing
// live pair updates it in place (200), matching data-architecture §1.5.1's normal path.
function create(ctx, body) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;
  if (body == null || typeof body !== 'object' || Array.isArray(body)) {
    return errorResponse(400, 'validation_error', 'body must be a JSON object');
  }

  const refResolution = validation.resolveGoalRef(body);
  if (refResolution.fieldErrors) {
    return errorResponse(422, 'validation_error', 'Exactly one of goal_id or goal_ref is required.', refResolution.fieldErrors);
  }

  const resolved = resolveGoalForWrite(ctx, body, refResolution);
  if (resolved.errorResult) return resolved.errorResult;
  const { goal } = resolved;

  if (!OpenGoalStatuses.includes(goal.status)) {
    return errorResponse(
      422,
      'validation_error',
      `Achievements cannot be added to a Goal with status '${goal.status}'; use a Historical Correction instead.`
    );
  }

  const { fieldErrors, value } = validation.validateCreate(body, goal);
  if (fieldErrors) {
    return errorResponse(422, 'validation_error', 'One or more fields are invalid.', fieldErrors);
  }

  const today = validation.todayIso();
  if (rollup.isPeriodClosed(goal, value.occurred_on, today)) {
    return errorResponse(
      409,
      'period_closed',
      `The period containing ${value.occurred_on} is already closed — use POST /achievements/{id}/corrections instead.`
    );
  }

  if (value.external_ref) {
    const dup = repository.findByExternalRef(ctx.db, goal.business_id, value.external_ref);
    if (dup && !(dup.goal_id === goal.id && dup.occurred_on === value.occurred_on)) {
      return errorResponse(409, 'conflict', `external_ref '${value.external_ref}' already exists in this Business.`);
    }
  }

  const later = repository.findLaterLowerValue(ctx.db, goal.id, value.occurred_on, value.value);

  const periodKey = rollup.periodKeyFor(goal, value.occurred_on);
  const { achievement, wasUpdate } = repository.upsert(
    ctx.db,
    goal,
    { ...value, period_key: periodKey },
    ctx.auth.userId
  );

  return {
    status: wasUpdate ? 200 : 201,
    body: later
      ? {
          ...achievement,
          warning: `value ${value.value} is higher than the later-dated record on ${later.occurred_on} (${later.value}) — progress appears to have gone backward for that later date.`,
        }
      : achievement,
  };
}

// PATCH /achievements/{id} — in-place edit, only while the Goal's current period is
// open (api-contract §5). `goal_id`/`occurred_on` are immutable (record identity).
function patch(ctx, id, body) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;

  const existing = repository.findById(ctx.db, id);
  if (!existing || !auth.canAccessBusiness(ctx.auth, existing.business_id)) {
    return errorResponse(404, 'not_found', 'No such Achievement.');
  }
  if (existing.superseded_at) {
    return errorResponse(409, 'conflict', 'This Achievement has been superseded by a correction and can no longer be edited.');
  }

  const goal = repository.findGoalById(ctx.db, existing.goal_id);
  const today = validation.todayIso();
  if (goal && rollup.isPeriodClosed(goal, existing.occurred_on, today)) {
    return errorResponse(
      409,
      'period_closed',
      `The period containing ${existing.occurred_on} is already closed — use POST /achievements/${id}/corrections instead.`
    );
  }

  const result = validation.validatePatch(body || {}, existing, goal);
  if (result.fieldErrors) {
    return errorResponse(422, 'validation_error', 'One or more fields are invalid.', result.fieldErrors);
  }

  if (result.value.external_ref) {
    const dup = repository.findByExternalRef(ctx.db, existing.business_id, result.value.external_ref);
    if (dup && dup.id !== id) {
      return errorResponse(409, 'conflict', `external_ref '${result.value.external_ref}' already exists in this Business.`);
    }
  }

  const achievement = repository.patch(ctx.db, existing, result.value, ctx.auth.userId);
  return { status: 200, body: achievement };
}

// POST /achievements/{id}/corrections — Operator-only Historical Correction
// (functional-spec §5.6 AC5), for a closed Monthly period or a terminal One-time Goal.
function correct(ctx, id, body) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;

  if (!auth.canCorrect(ctx.auth)) {
    return errorResponse(403, 'forbidden', 'Only a Platform Operator may issue a Historical Correction.');
  }

  const existing = repository.findById(ctx.db, id);
  if (!existing) {
    return errorResponse(404, 'not_found', 'No such Achievement.');
  }
  if (existing.superseded_at) {
    return errorResponse(409, 'conflict', 'This Achievement has already been superseded by a prior correction.');
  }

  const goal = repository.findGoalById(ctx.db, existing.goal_id);
  const today = validation.todayIso();
  if (!goal || !rollup.isPeriodClosed(goal, existing.occurred_on, today)) {
    return errorResponse(
      409,
      'period_open',
      'Historical Correction is only for a closed Monthly period or a terminal one-time Goal; this record is still open — use PATCH instead.'
    );
  }

  const { fieldErrors, value } = validation.validateCorrection(body || {});
  if (fieldErrors) {
    return errorResponse(422, 'validation_error', 'One or more fields are invalid.', fieldErrors);
  }

  const result = repository.correct(ctx.db, existing, value.value, value.reason, ctx.auth.userId);
  return {
    status: 201,
    body: {
      superseded_event: { id: result.supersededEvent.id, superseded_at: result.supersededEvent.superseded_at },
      new_event: result.newEvent,
      correction_log_id: result.correctionLogId,
    },
  };
}

module.exports = { list, summary, productCsps, get, create, patch, correct };
