'use strict';

// Public surface of the Scheduled Context Refresh Job track (apps/server/src/jobs/). Everything
// an assembly step needs to wire this job into the running app: the recurring timer, the
// single refresh orchestration entry point, and the pure domain functions the gate/UI
// tracks read the same way this job does, so every surface agrees (docs/JOB-PIPELINE-
// CHANGE.md "one number everywhere"). See runContextRefresh.js's header for the exact
// store/engine interface this job depends on.

const { config, DEFAULT_REQUIRED_FIELDS, DEFAULT_HARD_REQUIRED_FIELDS } = require('./config');
const { isDue, cadenceWindowMs } = require('./isDue');
const { freshnessOf } = require('./freshness');
const contextSnapshot = require('./contextSnapshot');
const completeness = require('./completeness');
const { runContextRefresh, RefreshInProgressError } = require('./runContextRefresh');
const { createScheduler } = require('./scheduler');

module.exports = {
  config,
  DEFAULT_REQUIRED_FIELDS,
  DEFAULT_HARD_REQUIRED_FIELDS,
  isDue,
  cadenceWindowMs,
  freshnessOf,
  buildContextSnapshot: contextSnapshot.build,
  snapshotChanged: contextSnapshot.snapshotChanged,
  checkCompleteness: completeness.check,
  runContextRefresh,
  RefreshInProgressError,
  createScheduler,
};
