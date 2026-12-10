'use strict';

// Transport-agnostic request handlers for the Job resource — same `{status, body}`
// shape as entities/goals/controller.js. Adds two actions beyond plain CRUD:
// POST .../run (trigger a run now) and GET .../runs, .../runs/:runId/alerts (audit
// trail), mirroring E.Y.E.S.'s own job-runs API (docs in the approved plan).

const repository = require('./repository');
const validation = require('./validation');
const auth = require('./auth');
const { runJob } = require('../../jobs/playbooks/runner');
const { draftJob } = require('../../agent/reasoning/jobDraft/client');
const { config } = require('../../agent/config');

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

function list(ctx, query = {}) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;

  const scope = auth.resolveListBusinessScope(ctx.auth, query);
  if (scope.error) {
    return errorResponse(400, 'validation_error', 'business_id or business_ids is required.');
  }
  const jobs = repository.list(ctx.db, { businessIds: scope.all ? undefined : scope.businessIds });
  return { status: 200, body: { data: jobs } };
}

function get(ctx, id) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;

  const job = repository.findById(ctx.db, id);
  if (!job || !auth.canAccess(ctx.auth, job.business_id)) {
    return errorResponse(404, 'not_found', 'No such Job.');
  }
  return { status: 200, body: job };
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

  const result = validation.validateCreate(body || {});
  if (result.fieldErrors) {
    return errorResponse(422, 'validation_error', 'One or more fields are invalid.', result.fieldErrors);
  }

  const job = repository.create(ctx.db, result.value, scope.businessId, ctx.auth.userId);
  return { status: 201, body: job };
}

// Guarantees the shape JobForm.tsx's toValues() expects is present even if the
// model omitted a key entirely — never sends `undefined` for an array/object
// field the frontend maps/spreads over.
function sanitizeDraftShape(raw) {
  const draft = raw && typeof raw === 'object' ? raw : {};
  return {
    name: typeof draft.name === 'string' ? draft.name : '',
    enabled: draft.enabled === undefined ? true : Boolean(draft.enabled),
    data_source: draft.data_source && typeof draft.data_source === 'object' ? draft.data_source : { type: 'internal', entity: 'goal' },
    conditions: Array.isArray(draft.conditions) ? draft.conditions : [],
    recipients: Array.isArray(draft.recipients) ? draft.recipients : [],
    cadence: typeof draft.cadence === 'string' ? draft.cadence : 'manual',
    time_of_day: draft.time_of_day ?? null,
  };
}

// POST /playbooks/draft — turns a free-text description into a Job draft via
// the LLM provider already configured under Settings → LLM Provider (never a
// second AI setup). Never persists anything — the caller reviews/edits the
// returned draft in the normal create form and only a real POST /playbooks
// (create, above) writes to the database.
async function draft(ctx, body) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;

  const description = body && typeof body.description === 'string' ? body.description.trim() : '';
  if (!description) {
    return errorResponse(400, 'validation_error', 'description is required.');
  }

  let rawDraft;
  try {
    rawDraft = await draftJob({ config, settings: ctx.settings, secrets: ctx.secrets }, description);
  } catch (err) {
    if (err.code === 'provider_not_configured') {
      return errorResponse(409, 'provider_not_configured', err.message);
    }
    return errorResponse(502, 'reasoning_unavailable', err.message || 'Failed to draft a Job from that description.');
  }

  let result = validation.validateCreate(rawDraft);
  const selection = ctx.settings && ctx.settings.get('llm.provider');
  if (result.fieldErrors && selection !== 'offline') {
    try {
      const repaired = await draftJob({ config, settings: ctx.settings, secrets: ctx.secrets }, description, {
        repairFieldErrors: result.fieldErrors,
      });
      const repairedResult = validation.validateCreate(repaired);
      rawDraft = repaired;
      result = repairedResult;
    } catch {
      // Keep the first attempt if the repair call itself fails — still better
      // than nothing, and the user reviews it either way.
    }
  }

  if (result.fieldErrors) {
    return { status: 200, body: { draft: sanitizeDraftShape(rawDraft), field_errors: result.fieldErrors } };
  }
  return { status: 200, body: { draft: sanitizeDraftShape(result.value) } };
}

function patch(ctx, id, body) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;

  const existing = repository.findById(ctx.db, id);
  if (!existing || !auth.canAccess(ctx.auth, existing.business_id)) {
    return errorResponse(404, 'not_found', 'No such Job.');
  }

  const result = validation.validatePatch(body || {});
  if (result.fieldErrors) {
    return errorResponse(422, 'validation_error', 'One or more fields are invalid.', result.fieldErrors);
  }

  const job = repository.update(ctx.db, id, result.value, ctx.auth.userId);
  return { status: 200, body: job };
}

function remove(ctx, id) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;

  const existing = repository.findById(ctx.db, id);
  if (!existing || !auth.canAccess(ctx.auth, existing.business_id)) {
    return errorResponse(404, 'not_found', 'No such Job.');
  }

  const job = repository.remove(ctx.db, id, ctx.auth.userId);
  return { status: 200, body: job };
}

// POST /jobs/{id}/run — trigger a run immediately, outside its cadence.
async function run(ctx, id) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;

  const existing = repository.findById(ctx.db, id);
  if (!existing || !auth.canAccess(ctx.auth, existing.business_id)) {
    return errorResponse(404, 'not_found', 'No such Job.');
  }

  const result = await runJob(ctx.db, existing, { trigger: 'manual' });
  return { status: 202, body: result };
}

function listRuns(ctx, id) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;

  const existing = repository.findById(ctx.db, id);
  if (!existing || !auth.canAccess(ctx.auth, existing.business_id)) {
    return errorResponse(404, 'not_found', 'No such Job.');
  }

  return { status: 200, body: { data: repository.listRuns(ctx.db, id) } };
}

function getRunAlerts(ctx, id, runId) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;

  const existing = repository.findById(ctx.db, id);
  if (!existing || !auth.canAccess(ctx.auth, existing.business_id)) {
    return errorResponse(404, 'not_found', 'No such Job.');
  }

  const runRow = repository.findRunById(ctx.db, runId);
  if (!runRow || runRow.job_id !== id) {
    return errorResponse(404, 'not_found', 'No such Job run.');
  }

  return { status: 200, body: { data: repository.listAlerts(ctx.db, runId) } };
}

module.exports = { list, get, create, patch, remove, run, listRuns, getRunAlerts, draft };
