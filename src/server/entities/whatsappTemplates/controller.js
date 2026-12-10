'use strict';

// Transport-agnostic handlers for the WhatsApp Template resource. Same
// `{status, body}` shape as every other entity controller in this app.

const repository = require('./repository');
const validation = require('./validation');
const auth = require('./auth');

function errorResponse(status, code, message, fieldErrors) {
  return {
    status,
    body: { error: { code, message, ...(fieldErrors && fieldErrors.length ? { field_errors: fieldErrors } : {}) } },
  };
}

function requireAuth(ctx) {
  if (!ctx.auth || !ctx.auth.role || !ctx.auth.userId) {
    return errorResponse(401, 'unauthorized', 'No or invalid session.');
  }
  return null;
}

function list(ctx, query) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;

  const scope = auth.resolveListBusinessScope(ctx.auth, query);
  if (scope.error) return errorResponse(400, 'validation_error', 'business_id is required.');

  return { status: 200, body: { data: repository.list(ctx.db, scope.businessId) } };
}

function get(ctx, id) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;

  const tmpl = repository.findById(ctx.db, id);
  if (!tmpl || !auth.canAccess(ctx.auth, tmpl.business_id)) {
    return errorResponse(404, 'not_found', 'No such template.');
  }
  return { status: 200, body: tmpl };
}

function create(ctx, body) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;

  const scope = auth.resolveWriteBusinessId(ctx.auth, body && body.business_id);
  if (scope.error === 'missing') return errorResponse(400, 'validation_error', 'business_id is required.');
  if (scope.error === 'mismatch') return errorResponse(403, 'forbidden', "business_id does not match the caller's Business.");

  const result = validation.validateCreate(body || {});
  if (result.fieldErrors) return errorResponse(422, 'validation_error', 'One or more fields are invalid.', result.fieldErrors);

  if (repository.findByName(ctx.db, scope.businessId, result.value.name)) {
    return errorResponse(409, 'conflict', `A template named '${result.value.name}' already exists in this Business.`);
  }

  const tmpl = repository.create(ctx.db, result.value, scope.businessId, ctx.auth.userId);
  return { status: 201, body: tmpl };
}

function patch(ctx, id, body) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;

  const existing = repository.findById(ctx.db, id);
  if (!existing || !auth.canAccess(ctx.auth, existing.business_id)) {
    return errorResponse(404, 'not_found', 'No such template.');
  }

  const result = validation.validatePatch(body || {});
  if (result.fieldErrors) return errorResponse(422, 'validation_error', 'One or more fields are invalid.', result.fieldErrors);

  if (result.value.name && result.value.name !== existing.name) {
    const dup = repository.findByName(ctx.db, existing.business_id, result.value.name);
    if (dup && dup.id !== id) {
      return errorResponse(409, 'conflict', `A template named '${result.value.name}' already exists in this Business.`);
    }
  }

  const tmpl = repository.update(ctx.db, id, result.value, ctx.auth.userId);
  return { status: 200, body: tmpl };
}

function remove(ctx, id) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;

  const existing = repository.findById(ctx.db, id);
  if (!existing || !auth.canAccess(ctx.auth, existing.business_id)) {
    return errorResponse(404, 'not_found', 'No such template.');
  }

  const tmpl = repository.remove(ctx.db, id, ctx.auth.userId);
  return { status: 200, body: tmpl };
}

module.exports = { list, get, create, patch, remove };
