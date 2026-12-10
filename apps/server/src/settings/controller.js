'use strict';

// Transport-agnostic request handlers for the Settings → LLM Provider resource.
// Each function takes `ctx = { db, secrets, auth }` and returns a plain
// `{ status, body }` — the http.js adapter is the only place that touches Node's
// req/res, mirroring apps/server/src/entities/businesses/controller.js.

const repository = require('./repository');
const validation = require('./validation');
const auth = require('./auth');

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

function requireOperator(ctx) {
  if (!ctx.auth || !ctx.auth.role || !ctx.auth.userId) {
    return errorResponse(401, 'unauthorized', 'No or invalid session.');
  }
  if (!auth.isOperator(ctx.auth)) {
    return errorResponse(403, 'forbidden', 'Only a Platform Operator may view or change LLM provider settings.');
  }
  return null;
}

function getSettings(ctx) {
  const err = requireOperator(ctx);
  if (err) return err;
  return { status: 200, body: repository.getSettings(ctx.db, ctx.secrets) };
}

function putSelection(ctx, body) {
  const err = requireOperator(ctx);
  if (err) return err;

  const { fieldErrors, value } = validation.validateSelection(body || {});
  if (fieldErrors) {
    return errorResponse(422, 'validation_error', 'One or more fields are invalid.', fieldErrors);
  }

  repository.saveSelection(ctx.db, value, ctx.auth.userId);
  return { status: 200, body: { ok: true, ...repository.getSettings(ctx.db, ctx.secrets) } };
}

function putKey(ctx, body) {
  const err = requireOperator(ctx);
  if (err) return err;

  const { fieldErrors, value } = validation.validateKey(body || {});
  if (fieldErrors) {
    return errorResponse(422, 'validation_error', 'One or more fields are invalid.', fieldErrors);
  }

  repository.saveKey(ctx.secrets, value.provider, value.apiKey);
  return { status: 200, body: { ok: true } };
}

function deleteKey(ctx, body) {
  const err = requireOperator(ctx);
  if (err) return err;

  const { fieldErrors, value } = validation.validateProviderOnly(body || {});
  if (fieldErrors) {
    return errorResponse(422, 'validation_error', 'One or more fields are invalid.', fieldErrors);
  }

  repository.deleteKey(ctx.secrets, value.provider);
  return { status: 200, body: { ok: true } };
}

function testProvider(ctx, body) {
  const err = requireOperator(ctx);
  if (err) return err;

  const { fieldErrors, value } = validation.validateProviderOnly(body || {});
  if (fieldErrors) {
    return errorResponse(422, 'validation_error', 'One or more fields are invalid.', fieldErrors);
  }

  const settings = repository.getSettings(ctx.db, ctx.secrets);
  const status = settings.providers.find((p) => p.id === value.provider);
  if (!status) {
    return errorResponse(404, 'not_found', 'Unknown provider.');
  }
  return { status: 200, body: { provider: status.id, configured: status.configured, detail: status.detail } };
}

module.exports = { getSettings, putSelection, putKey, deleteKey, testProvider };
