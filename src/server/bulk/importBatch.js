'use strict';

const crypto = require('node:crypto');
const { parseUploadFile, requireHeaders, FileLevelError } = require('./lib/fileParser');
const business = require('./domain/entities/business');
const microEntrepreneur = require('./domain/entities/microEntrepreneur');
const productActivity = require('./domain/entities/productActivity');
const goal = require('./domain/entities/goal');
const progressEvent = require('./domain/entities/progressEvent');

const ENTITY_MODULES = {
  business,
  micro_entrepreneur: microEntrepreneur,
  product_activity: productActivity,
  goal,
  progress_event: progressEvent,
};

const UPSERT_KEY_STRATEGY = {
  business: (raw) => (raw.external_ref || '').trim(),
  micro_entrepreneur: (raw) => (raw.external_ref || '').trim(),
  product_activity: (raw) => (raw.external_ref || '').trim(),
  goal: (raw) => (raw.external_ref || '').trim(),
  // ProgressEvent's natural key is (goal_ref, occurred_on), not external_ref
  // (data-architecture §4.2) — computed loosely (pre-validation) purely to catch an
  // unambiguously duplicated target within the file before any row is parsed for
  // content, per functional-spec §1.4's "duplicate upsert key is a file-level error."
  progress_event: (raw) => `${(raw.goal_ref || '').trim()}@${(raw.occurred_on || '').trim()}`,
};

// Row-count / file-size ceilings are Business-configurable (api-contract §6) — pass
// them in via `limits`; this module has no opinion on the default.
function checkFileLimits(file, limits) {
  if (limits && limits.maxFileSizeBytes && file.buffer.length > limits.maxFileSizeBytes) {
    throw new FileLevelError(
      'file_too_large',
      `File is ${file.buffer.length} bytes, exceeding the ${limits.maxFileSizeBytes}-byte limit`
    );
  }
}

function findDuplicateUpsertKeys(rows, keyOf) {
  const seenAt = new Map();
  const duplicateRowNumbers = new Set();
  for (const row of rows) {
    const key = keyOf(row.raw);
    if (!key) continue;
    if (seenAt.has(key)) {
      duplicateRowNumbers.add(seenAt.get(key));
      duplicateRowNumbers.add(row.rowNumber);
    } else {
      seenAt.set(key, row.rowNumber);
    }
  }
  return duplicateRowNumbers;
}

// Second pass, goal entity only: two rows in the same file both resolving to an
// active Goal for the same (micro_entrepreneur, product_activity, metric) triple is
// the same 409 the single-row/resolver check catches against already-committed data
// (functional-spec §4.7 AC4), but the resolver can't see a sibling row that hasn't
// committed yet — so it's re-checked here across the batch's own valid rows.
function suppressWithinBatchDuplicateActiveGoals(results) {
  const firstSeenAt = new Map();
  for (const result of results) {
    if (result.row_status !== 'valid' || !result.meta || result.meta.effective_status !== 'active') continue;
    const key = `${result.meta.micro_entrepreneur_id}|${result.meta.product_activity_id}|${result.meta.metric}`;
    if (firstSeenAt.has(key)) {
      const firstRef = firstSeenAt.get(key);
      result.row_status = 'invalid';
      result.error_reason = `would create a second active Goal for this (micro_entrepreneur, product_activity, metric) — conflicts with row for external_ref '${firstRef}' earlier in this file`;
      result.normalized = null;
      result.diff_preview = null;
    } else {
      firstSeenAt.set(key, result.target_external_ref);
    }
  }
}

// entityType: one of ENTITY_MODULES' keys.
// file: { filename, buffer }
// context: { businessId, businessExternalRef, today? } — the single Business this
//   upload is scoped to (functional-spec §2.1); ignored for entityType='business'.
// resolver: entity-specific lookup functions — see each ./domain/entities/*.js.
// limits: { maxFileSizeBytes?, maxRows? }
function buildImportBatch({ entityType, fileName, uploadedBy, uploadedAt, file, context, resolver, limits }) {
  const entityModule = ENTITY_MODULES[entityType];
  if (!entityModule) {
    throw new FileLevelError('unknown_entity_type', `Unknown bulk-upload entity type '${entityType}'`);
  }

  checkFileLimits(file, limits);

  const { headers, rows } = parseUploadFile(file);
  requireHeaders(headers, entityModule.REQUIRED_HEADERS);

  if (limits && limits.maxRows && rows.length > limits.maxRows) {
    throw new FileLevelError('too_many_rows', `File has ${rows.length} rows, exceeding the ${limits.maxRows}-row limit`);
  }

  const keyOf = UPSERT_KEY_STRATEGY[entityType];
  const duplicateRowNumbers = findDuplicateUpsertKeys(rows, keyOf);
  if (duplicateRowNumbers.size > 0) {
    throw new FileLevelError(
      'duplicate_upsert_key',
      `File contains ${duplicateRowNumbers.size} row(s) with an ambiguous duplicate upsert key: rows ${[...duplicateRowNumbers].sort((a, b) => a - b).join(', ')}`,
      { rowNumbers: [...duplicateRowNumbers] }
    );
  }

  const results = rows.map((row) => entityModule.validateRow({ raw: row.raw, rowNumber: row.rowNumber, context: context || {}, resolver }));

  if (entityType === 'goal') suppressWithinBatchDuplicateActiveGoals(results);

  const validRows = results.filter((r) => r.row_status === 'valid').length;
  const failedRows = results.length - validRows;

  const importBatch = {
    id: crypto.randomUUID(),
    business_id: (context && context.businessId) || null,
    entity_type: entityType,
    file_name: fileName,
    uploaded_by: uploadedBy,
    uploaded_at: uploadedAt || Date.now(),
    status: 'ready_to_commit',
    total_rows: results.length,
    valid_rows: validRows,
    failed_rows: failedRows,
    committed_at: null,
  };

  const importBatchRows = results.map((r) => ({
    import_batch_id: importBatch.id,
    row_number: r.row_number,
    raw_row: r.raw_row,
    row_status: r.row_status,
    error_reason: r.error_reason,
    warning: r.warning || null,
    requires_confirmation: !!r.requires_confirmation,
    diff_preview: r.diff_preview,
    target_external_ref: r.target_external_ref,
    target_entity_id: null,
    is_update: r.is_update,
    normalized: r.normalized,
  }));

  return { import_batch: importBatch, rows: importBatchRows };
}

module.exports = { buildImportBatch, ENTITY_MODULES, FileLevelError };
