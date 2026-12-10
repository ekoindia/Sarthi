'use strict';

// Public surface of the bulk-io track: bulk-upload file parsing/validation and the
// daily-plan .md export's document-level parsing/validation. Everything under
// domain/entities and lib is an implementation detail reached through here.

const { parseUploadFile, FileLevelError } = require('./lib/fileParser');
const { buildImportBatch, ENTITY_MODULES } = require('./importBatch');
const { computeDiff } = require('./domain/diff');
const { exportFailedRowsCsv } = require('./failedRowsExport');
const { buildDailyPlanMarkdown, validateDailyPlanMarkdown, SCHEMA_VERSION } = require('./dailyPlanExport');
const enums = require('./domain/enums');

module.exports = {
  // Bulk upload
  parseUploadFile,
  buildImportBatch,
  computeDiff,
  exportFailedRowsCsv,
  FileLevelError,
  ENTITY_TYPES: Object.keys(ENTITY_MODULES),

  // Daily plan .md export
  buildDailyPlanMarkdown,
  validateDailyPlanMarkdown,
  DAILY_PLAN_SCHEMA_VERSION: SCHEMA_VERSION,

  enums,
};
