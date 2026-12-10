'use strict';

// Transport-agnostic handlers for the two schedulers that actually
// produce/adjust Agent Plans — Agent Sweep and Insights. Read/patch/run
// only (no create/delete: these two jobs always exist). Same
// `{status, body}` shape as every other entity controller in this app.

const repository = require('./repository');
const validation = require('./validation');
const auth = require('./auth');
const settingsModule = require('../../settings');
const { runAgentSweep } = require('../../jobs/agentSweep/runner');
const { runInsightsAgent } = require('../../jobs/insights/runner');
const agentSweepScheduler = require('../../jobs/agentSweep/scheduler');
const insightsScheduler = require('../../jobs/insights/scheduler');

// E.Y.E.S/Eric/SARA no longer have their own RUNNERS entries — "Run now" on
// agentSweep already covers all three (see jobs/agentSweep/runner.js).
const RUNNERS = {
  agentSweep: (db, ctx) => runAgentSweep(db, ctx, { asOf: null, actorId: `user:${ctx.actorId}` }),
  insights: (db, ctx) => runInsightsAgent(db, { now: Date.now(), settings: ctx.settings, secrets: ctx.secrets }),
};

// Same real-outcome computation the scheduler's own tick uses (a resolved
// run isn't automatically "healthy" — see agentSweep/insights scheduler.js
// headers) — reused here so a manual "Run now" gets the identical
// last_run_ok/last_run_error tracking a scheduled tick does, not a second,
// looser notion of "ok".
const OUTCOME_FNS = {
  agentSweep: agentSweepScheduler.outcomeFromRun,
  insights: insightsScheduler.outcomeFromRun,
};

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

function requireOperator(ctx) {
  if (!auth.isOperator(ctx.auth)) {
    return errorResponse(403, 'forbidden', 'Only a Platform Operator may manage this job.');
  }
  return null;
}

function list(ctx) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;
  return { status: 200, body: { data: repository.list(ctx.db) } };
}

function get(ctx, jobName) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;
  const job = repository.findByName(ctx.db, jobName);
  if (!job) return errorResponse(404, 'not_found', 'No such job.');
  return { status: 200, body: job };
}

function patch(ctx, jobName, body) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;
  const opErr = requireOperator(ctx);
  if (opErr) return opErr;

  const existing = repository.findByName(ctx.db, jobName);
  if (!existing) return errorResponse(404, 'not_found', 'No such job.');

  const result = validation.validatePatch(body || {}, existing);
  if (result.fieldErrors) return errorResponse(422, 'validation_error', 'One or more fields are invalid.', result.fieldErrors);

  if (!Object.keys(result.value).length) return { status: 200, body: existing };
  const updated = repository.update(ctx.db, jobName, result.value, ctx.auth.userId);
  return { status: 200, body: updated };
}

// POST /system-jobs/{name}/run — trigger a run immediately, outside its
// cadence. Writes last_run_started_at through the same repository function
// the scheduler's own tick uses, so "Last run" reflects this either way.
async function run(ctx, jobName) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;
  const opErr = requireOperator(ctx);
  if (opErr) return opErr;

  const existing = repository.findByName(ctx.db, jobName);
  if (!existing) return errorResponse(404, 'not_found', 'No such job.');

  const runFn = RUNNERS[jobName];
  if (!runFn) return errorResponse(404, 'not_found', 'No such job.');

  repository.setLastRunStartedAt(ctx.db, jobName, Date.now());
  const runCtx = {
    settings: { get: (key) => settingsModule.appSettings.get(ctx.db, key) },
    secrets: settingsModule.secrets.createSecretStore(),
    actorId: ctx.auth.userId,
  };
  try {
    const result = await runFn(ctx.db, runCtx);
    const outcomeFn = OUTCOME_FNS[jobName];
    repository.recordRunOutcome(ctx.db, jobName, outcomeFn ? outcomeFn(result) : { ok: true });
    return { status: 202, body: result };
  } catch (err) {
    repository.recordRunOutcome(ctx.db, jobName, { ok: false, error: err.message });
    throw err;
  }
}

module.exports = { list, get, patch, run };
