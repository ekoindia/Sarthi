'use strict';

// Transport-agnostic handlers for data-source credentials (a Job's
// `data_source.secretKey` points at one of these). `ctx = { db, secrets, auth }`,
// same shape as channelSettings/controller.js.

const { google } = require('googleapis');
const repository = require('./repository');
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

function isBlank(v) {
  return v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
}

const KEY_RE = /^[a-zA-Z0-9_.-]{1,64}$/;

// GET /data-source-credentials?business_id=... — never returns the JSON key,
// only which credentials exist (key/label/configured).
function list(ctx, query) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;

  const scope = auth.resolveBusinessId(ctx.auth, query.business_id);
  if (scope.error === 'missing') return errorResponse(400, 'validation_error', 'business_id is required.');
  if (scope.error === 'mismatch') return errorResponse(403, 'forbidden', "business_id does not match the caller's Business.");

  const rows = repository.list(ctx.db, scope.businessId);
  return { status: 200, body: { data: rows.map((r) => ({ key: r.key, label: r.label, configured: true, updated_at: r.updatedAt })) } };
}

// PUT /data-source-credentials/{key}
function putCredential(ctx, key, body) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;
  if (!KEY_RE.test(key || '')) {
    return errorResponse(422, 'validation_error', 'key must be 1-64 alphanumeric/underscore/dot/hyphen characters.');
  }

  const scope = auth.resolveBusinessId(ctx.auth, body && body.business_id);
  if (scope.error === 'missing') return errorResponse(400, 'validation_error', 'business_id is required.');
  if (scope.error === 'mismatch') return errorResponse(403, 'forbidden', "business_id does not match the caller's Business.");

  const label = typeof (body && body.label) === 'string' && body.label.trim() ? body.label.trim() : key;
  const json = body && body.serviceAccountJson;
  if (isBlank(json)) {
    return errorResponse(422, 'validation_error', 'One or more fields are invalid.', [
      { field: 'serviceAccountJson', reason: 'is required' },
    ]);
  }
  let parsed;
  try {
    parsed = typeof json === 'string' ? JSON.parse(json) : json;
  } catch {
    return errorResponse(422, 'validation_error', 'One or more fields are invalid.', [
      { field: 'serviceAccountJson', reason: 'must be valid JSON' },
    ]);
  }
  if (!parsed || parsed.type !== 'service_account' || isBlank(parsed.client_email) || isBlank(parsed.private_key)) {
    return errorResponse(422, 'validation_error', 'One or more fields are invalid.', [
      { field: 'serviceAccountJson', reason: "must be a Google service-account key (type: 'service_account', with client_email and private_key)" },
    ]);
  }

  const secretKey = repository.secretKeyFor(scope.businessId, key);
  ctx.secrets.set(secretKey, JSON.stringify(parsed));
  const saved = repository.upsert(ctx.db, scope.businessId, key, label, ctx.auth.userId);

  return { status: 200, body: { key: saved.key, label: saved.label, configured: true, client_email: parsed.client_email } };
}

// DELETE /data-source-credentials/{key}?business_id=...
function deleteCredential(ctx, key, query) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;

  const scope = auth.resolveBusinessId(ctx.auth, query.business_id);
  if (scope.error === 'missing') return errorResponse(400, 'validation_error', 'business_id is required.');
  if (scope.error === 'mismatch') return errorResponse(403, 'forbidden', "business_id does not match the caller's Business.");

  const secretKey = repository.secretKeyFor(scope.businessId, key);
  ctx.secrets.delete(secretKey);
  repository.remove(ctx.db, scope.businessId, key);
  return { status: 200, body: { ok: true } };
}

// POST /data-source-credentials/{key}/test — a real read against
// `body.spreadsheetId`/`body.range`, so you can confirm the sheet is shared
// with the service account before wiring a Job to it.
async function testCredential(ctx, key, body) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;

  const scope = auth.resolveBusinessId(ctx.auth, body && body.business_id);
  if (scope.error === 'missing') return errorResponse(400, 'validation_error', 'business_id is required.');
  if (scope.error === 'mismatch') return errorResponse(403, 'forbidden', "business_id does not match the caller's Business.");
  if (isBlank(body && body.spreadsheetId)) return errorResponse(400, 'validation_error', 'spreadsheetId is required.');

  const setting = repository.get(ctx.db, scope.businessId, key);
  if (!setting) return errorResponse(404, 'not_found', 'No saved credential with that key yet.');
  const raw = ctx.secrets.get(setting.secretKey);
  if (!raw) return errorResponse(409, 'conflict', 'Saved credential is missing its value — re-save it.');

  try {
    const credentials = JSON.parse(raw);
    const googleAuth = new google.auth.GoogleAuth({ credentials, scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'] });
    const sheets = google.sheets({ version: 'v4', auth: googleAuth });
    const range = isBlank(body.range) ? undefined : body.range;
    const { data } = range
      ? await sheets.spreadsheets.values.get({ spreadsheetId: body.spreadsheetId, range })
      : await sheets.spreadsheets.get({ spreadsheetId: body.spreadsheetId });
    const rowCount = range ? (data.values || []).length : undefined;
    const sheetTitles = range ? undefined : (data.sheets || []).map((s) => s.properties?.title);
    return { status: 200, body: { ok: true, row_count: rowCount, sheet_titles: sheetTitles } };
  } catch (err) {
    return { status: 200, body: { ok: false, error: err.message } };
  }
}

module.exports = { list, putCredential, deleteCredential, testCredential };
