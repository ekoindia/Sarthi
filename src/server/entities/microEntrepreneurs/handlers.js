'use strict';

// Framework-agnostic route handlers for /api/v1/micro-entrepreneurs (api-contract §2).
// Each handler takes `ctx = { db, actor, params, query, body }` and returns
// `{ status, headers?, body }` — no Express/http dependency, so any adapter (the
// node:http one in router.js, or a future Express app) can drive these directly.

const auth = require('./auth');
const repo = require('./repository');
const { validateCreate, validatePatch } = require('./domain/validation');
const { serializeRow } = require('./domain/serialize');

function errorBody(code, message, fieldErrors) {
  const error = { code, message };
  if (fieldErrors) error.field_errors = fieldErrors;
  return { error };
}

function authErrorResponse(result) {
  return { status: result.status, body: errorBody(result.code, result.message, result.field_errors) };
}

function serialize(db, row) {
  return serializeRow(row, { tags: repo.tagsFor(db, row.id), activeGoalCount: repo.activeGoalCountFor(db, row.id) });
}

function parseListQuery(query) {
  const toArray = (v) => (v === undefined ? undefined : Array.isArray(v) ? v : [v]);
  const limitRaw = query.limit !== undefined ? Number(query.limit) : 50;
  const limit = Number.isFinite(limitRaw) ? Math.min(200, Math.max(1, Math.trunc(limitRaw))) : 50;
  const sort = query.sort;
  return {
    business_id: query.business_id,
    business_ids: toArray(query.business_ids),
    status: query.status,
    tier: query.tier,
    geo_state: query.geo_state,
    geo_city: query.geo_city,
    tag: toArray(query.tag),
    preferred_channel: query.preferred_channel,
    q: query.q,
    cursor: query.cursor,
    limit,
    sortDesc: sort === '-created_at',
  };
}

function list(ctx) {
  const q = parseListQuery(ctx.query || {});
  const scope = auth.scopeForList(ctx.actor, { business_id: q.business_id, business_ids: q.business_ids });
  if (!scope.ok) return authErrorResponse(scope);

  let businessIds = scope.businessIds;
  if (scope.all) {
    businessIds = ctx.db.prepare('SELECT id FROM business').all().map((r) => r.id);
  }

  const result = repo.list(ctx.db, {
    businessIds,
    status: q.status,
    tier: q.tier,
    geoState: q.geo_state,
    geoCity: q.geo_city,
    tags: q.tag,
    preferredChannel: q.preferred_channel,
    q: q.q,
    cursor: q.cursor,
    limit: q.limit,
    sortDesc: q.sortDesc,
  });

  return {
    status: 200,
    body: {
      data: result.rows.map((row) => serialize(ctx.db, row)),
      page: { limit: result.limit, next_cursor: result.nextCursor, total_count: result.totalCount },
    },
  };
}

function getOne(ctx) {
  const row = repo.findById(ctx.db, ctx.params.id);
  const scope = auth.scopeForRow(ctx.actor, row);
  if (!scope.ok) return authErrorResponse(scope);
  return { status: 200, body: serialize(ctx.db, row) };
}

function getByRef(ctx) {
  if (!ctx.actor) return authErrorResponse({ status: 401, code: 'unauthorized', message: 'No/invalid/expired session.' });

  let businessId;
  if (ctx.actor.role === 'business_admin') {
    if (ctx.query.business_id && ctx.query.business_id !== ctx.actor.businessId) {
      return authErrorResponse({ status: 403, code: 'forbidden', message: "business_id does not match the caller's Business." });
    }
    businessId = ctx.actor.businessId;
  } else {
    if (!ctx.query.business_id) {
      return {
        status: 422,
        body: errorBody('validation_error', 'business_id is required.', [{ field: 'business_id', reason: 'required' }]),
      };
    }
    businessId = ctx.query.business_id;
  }

  const row = repo.findByExternalRef(ctx.db, businessId, ctx.params.external_ref);
  if (!row) return { status: 404, body: errorBody('not_found', 'No such resource.') };
  return { status: 200, body: serialize(ctx.db, row) };
}

function create(ctx) {
  const bodyBusinessId = ctx.body && typeof ctx.body === 'object' ? ctx.body.business_id : undefined;
  const scope = auth.scopeForCreate(ctx.actor, bodyBusinessId);
  if (!scope.ok) return authErrorResponse(scope);

  const { errors, normalized } = validateCreate(ctx.body || {});
  if (errors.length) return { status: 422, body: errorBody('validation_error', errors[0].reason, errors) };

  const existing = repo.findByExternalRef(ctx.db, scope.businessId, normalized.external_ref);
  if (existing) {
    return {
      status: 409,
      body: errorBody('conflict', `external_ref '${normalized.external_ref}' already exists in this Business.`),
    };
  }

  const created = repo.create(ctx.db, { businessId: scope.businessId, normalized, actorId: ctx.actor.userId || 'unknown' });
  return { status: 201, body: serialize(ctx.db, created) };
}

function patch(ctx) {
  const row = repo.findById(ctx.db, ctx.params.id);
  const scope = auth.scopeForRow(ctx.actor, row);
  if (!scope.ok) return authErrorResponse(scope);

  const { errors, patch: changes } = validatePatch(row, ctx.body || {});
  if (errors.length) return { status: 422, body: errorBody('validation_error', errors[0].reason, errors) };

  const updated = repo.update(ctx.db, { existing: row, patch: changes, actorId: ctx.actor.userId || 'unknown' });
  return { status: 200, body: serialize(ctx.db, updated) };
}

// DELETE /micro-entrepreneurs/{id}: deactivate (soft-delete — functional-spec §10 CC3).
// A Micro-entrepreneur with active dependent Goals is gated: without `?confirm=true` the
// first call previews the dependent count (`confirmation_required`) instead of deactivating,
// so a UI can surface the confirmation step and an in-flight agent plan is never silently
// orphaned. With no active dependents there is nothing to confirm, so the call completes
// directly. Mirrors the Businesses archive precedent (businesses/controller.js#remove).
function remove(ctx) {
  const row = repo.findById(ctx.db, ctx.params.id);
  const scope = auth.scopeForRow(ctx.actor, row);
  if (!scope.ok) return authErrorResponse(scope);

  const confirmed = ctx.query && (ctx.query.confirm === 'true' || ctx.query.confirm === true);
  if (!confirmed) {
    const dependents = repo.activeGoalCountFor(ctx.db, row.id);
    if (dependents > 0) {
      return { status: 200, body: { confirmation_required: true, micro_entrepreneur: serialize(ctx.db, row), dependents } };
    }
  }

  const updated = repo.softDelete(ctx.db, { existing: row, actorId: ctx.actor.userId || 'unknown' });
  return { status: 200, body: serialize(ctx.db, updated) };
}

module.exports = { list, getOne, getByRef, create, patch, remove };
