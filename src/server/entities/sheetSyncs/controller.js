'use strict';

// Transport-agnostic request handlers for the Sheet Sync resource — same
// `{status, body}` shape as entities/jobs/controller.js. Adds POST .../run,
// GET .../runs, .../runs/:runId/details beyond plain CRUD.

const repository = require('./repository');
const validation = require('./validation');
const auth = require('./auth');
const { runSheetSync } = require('../../jobs/sheetSync/runner');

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

function list(ctx, query = {}) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;

  const scope = auth.resolveListBusinessScope(ctx.auth, query);
  if (scope.error) return errorResponse(400, 'validation_error', 'business_id or business_ids is required.');

  return { status: 200, body: { data: repository.list(ctx.db, { businessIds: scope.all ? undefined : scope.businessIds }) } };
}

function get(ctx, id) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;

  const sync = repository.findById(ctx.db, id);
  if (!sync || !auth.canAccess(ctx.auth, sync.business_id)) {
    return errorResponse(404, 'not_found', 'No such Sheet Sync.');
  }
  return { status: 200, body: sync };
}

function create(ctx, body) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;

  const scope = auth.resolveWriteBusinessId(ctx.auth, body && body.business_id);
  if (scope.error === 'missing') return errorResponse(400, 'validation_error', 'business_id is required.');
  if (scope.error === 'mismatch') return errorResponse(403, 'forbidden', "business_id does not match the caller's Business.");

  const result = validation.validateCreate(body || {});
  if (result.fieldErrors) return errorResponse(422, 'validation_error', 'One or more fields are invalid.', result.fieldErrors);

  const sync = repository.create(ctx.db, result.value, scope.businessId, ctx.auth.userId);
  return { status: 201, body: sync };
}

function patch(ctx, id, body) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;

  const existing = repository.findById(ctx.db, id);
  if (!existing || !auth.canAccess(ctx.auth, existing.business_id)) {
    return errorResponse(404, 'not_found', 'No such Sheet Sync.');
  }

  const result = validation.validatePatch(body || {}, existing);
  if (result.fieldErrors) return errorResponse(422, 'validation_error', 'One or more fields are invalid.', result.fieldErrors);

  const sync = repository.update(ctx.db, id, result.value, ctx.auth.userId);
  return { status: 200, body: sync };
}

function remove(ctx, id) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;

  const existing = repository.findById(ctx.db, id);
  if (!existing || !auth.canAccess(ctx.auth, existing.business_id)) {
    return errorResponse(404, 'not_found', 'No such Sheet Sync.');
  }

  const sync = repository.remove(ctx.db, id, ctx.auth.userId);
  return { status: 200, body: sync };
}

async function run(ctx, id) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;

  const existing = repository.findById(ctx.db, id);
  if (!existing || !auth.canAccess(ctx.auth, existing.business_id)) {
    return errorResponse(404, 'not_found', 'No such Sheet Sync.');
  }

  const result = await runSheetSync(ctx.db, existing, { trigger: 'manual' });
  return { status: 202, body: result };
}

function listRuns(ctx, id) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;

  const existing = repository.findById(ctx.db, id);
  if (!existing || !auth.canAccess(ctx.auth, existing.business_id)) {
    return errorResponse(404, 'not_found', 'No such Sheet Sync.');
  }

  return { status: 200, body: { data: repository.listRuns(ctx.db, id) } };
}

function getRunDetails(ctx, id, runId) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;

  const existing = repository.findById(ctx.db, id);
  if (!existing || !auth.canAccess(ctx.auth, existing.business_id)) {
    return errorResponse(404, 'not_found', 'No such Sheet Sync.');
  }

  const runRow = repository.findRunById(ctx.db, runId);
  if (!runRow || runRow.sheet_sync_id !== id) {
    return errorResponse(404, 'not_found', 'No such Sheet Sync run.');
  }

  return { status: 200, body: { data: repository.listDetails(ctx.db, runId) } };
}

module.exports = { list, get, create, patch, remove, run, listRuns, getRunDetails };
