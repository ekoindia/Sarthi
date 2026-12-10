'use strict';

// Transport-agnostic request handlers for the Business resource. Each function
// takes `ctx = { db, auth }` plus the parsed request pieces and returns a plain
// `{ status, body }` — the http.js adapter is the only place that touches
// Node's req/res. Keeping this layer pure makes it trivial to unit-test without a
// real server (see __tests__/controller.test.js) and reusable if/when a shared
// framework (Express or otherwise) is wired in by the app-bootstrap track.

const repository = require('./repository');
const validation = require('./validation');
const auth = require('./auth');
const { BusinessStatus } = require('./enums');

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
  if (query.status && !BusinessStatus.includes(query.status)) {
    return errorResponse(400, 'validation_error', `status must be one of ${BusinessStatus.join('/')}`);
  }

  const businessId = auth.listScopeBusinessId(ctx.auth);
  const { data, totalCount, nextCursor } = repository.list(ctx.db, {
    status: query.status,
    q: query.q,
    businessId,
    limit,
    cursor: query.cursor,
  });

  return {
    status: 200,
    body: { data, page: { limit, next_cursor: nextCursor, total_count: totalCount } },
  };
}

function get(ctx, id) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;

  if (!auth.canReadId(ctx.auth, id)) {
    return errorResponse(404, 'not_found', 'No such Business.');
  }
  const business = repository.findById(ctx.db, id);
  if (!business) {
    return errorResponse(404, 'not_found', 'No such Business.');
  }
  return { status: 200, body: business };
}

function create(ctx, body) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;

  if (!auth.isOperator(ctx.auth)) {
    return errorResponse(403, 'forbidden', 'Only a Platform Operator may create a Business.');
  }

  const { fieldErrors, value } = validation.validateCreate(body || {});
  if (fieldErrors) {
    return errorResponse(422, 'validation_error', 'One or more fields are invalid.', fieldErrors);
  }

  if (repository.findByExternalRef(ctx.db, value.external_ref)) {
    return errorResponse(409, 'conflict', `external_ref '${value.external_ref}' already exists.`);
  }

  const business = repository.create(ctx.db, value, ctx.auth.userId);
  return { status: 201, body: business };
}

function patch(ctx, id, body) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;

  if (!auth.canReadId(ctx.auth, id)) {
    return errorResponse(404, 'not_found', 'No such Business.');
  }
  const existing = repository.findById(ctx.db, id);
  if (!existing) {
    return errorResponse(404, 'not_found', 'No such Business.');
  }

  const allowedFields = auth.patchFieldAllowList(ctx.auth);
  const result = validation.validatePatch(body || {}, existing, allowedFields);

  if (result.forbiddenFields) {
    return errorResponse(
      403,
      'forbidden',
      `Business Admins may only edit ${[...validation.ADMIN_PATCHABLE_FIELDS].join(', ')}; forbidden field(s): ${result.forbiddenFields.join(', ')}.`
    );
  }
  if (result.fieldErrors) {
    return errorResponse(422, 'validation_error', 'One or more fields are invalid.', result.fieldErrors);
  }

  if (result.value.external_ref && result.value.external_ref !== existing.external_ref) {
    const dup = repository.findByExternalRef(ctx.db, result.value.external_ref);
    if (dup && dup.id !== id) {
      return errorResponse(409, 'conflict', `external_ref '${result.value.external_ref}' already exists.`);
    }
  }

  const business = repository.update(ctx.db, id, result.value, ctx.auth.userId);
  return { status: 200, body: business };
}

// DELETE /businesses/{id}: archive (functional-spec §1.5 — no hard delete). Without
// `?confirm=true` this previews the dependent counts instead of archiving so a UI
// can show the required confirmation step; `confirm=true` performs the archive and
// is idempotent if the Business is already archived.
function remove(ctx, id, query = {}) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;

  if (!auth.isOperator(ctx.auth)) {
    return errorResponse(403, 'forbidden', 'Only a Platform Operator may archive a Business.');
  }
  const existing = repository.findById(ctx.db, id);
  if (!existing) {
    return errorResponse(404, 'not_found', 'No such Business.');
  }

  const confirmed = query.confirm === 'true' || query.confirm === true;
  if (!confirmed) {
    const dependents = repository.countDependents(ctx.db, id);
    return {
      status: 200,
      body: { confirmation_required: true, business: existing, dependents },
    };
  }

  const business = repository.archive(ctx.db, id, ctx.auth.userId);
  return { status: 200, body: business };
}

module.exports = { list, get, create, patch, remove };
