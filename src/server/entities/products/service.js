'use strict';

// Business logic for the Products/Activities CRUD + bulk-upload surface
// (docs/api-contract.md §3, §6). Framework-agnostic — routes.js is the only place that
// knows about HTTP; everything here takes/returns plain data and throws ApiError.

const crypto = require('node:crypto');
const repo = require('./repository');
const importRepo = require('./importRepository');
const { validateCreate, validatePatch } = require('./domain/validation');
const authScope = require('./authScope');
const errors = require('./errors');
// Public surface of the bulk-io track (src/server/bulk/index.js) — file parsing and
// per-row validation for bulk-upload staging. Not the DB write path: this track owns
// persisting the staged batch and committing valid rows into product_activity.
const bulk = require('../../bulk');

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const MAX_UPLOAD_ROWS = 20000;
const IDEMPOTENCY_WINDOW_MS = 24 * 60 * 60 * 1000;

// Per-process Idempotency-Key replay cache (api-contract §0.9). Not durable across
// restarts — acceptable for the 24h retry-safety window this is meant to cover in a
// single running instance; a shared store is an integration-time upgrade.
const idempotencyStore = new Map();

function hashBody(body) {
  return crypto.createHash('sha256').update(JSON.stringify(body ?? null)).digest('hex');
}

function withIdempotency(key, body, fn) {
  if (!key) return fn();
  const now = Date.now();
  const existing = idempotencyStore.get(key);
  const bodyHash = hashBody(body);
  if (existing && existing.expiresAt > now) {
    if (existing.bodyHash !== bodyHash) {
      throw errors.conflict('Idempotency-Key was already used with a different request body');
    }
    return existing.response;
  }
  const response = fn();
  idempotencyStore.set(key, { bodyHash, response, expiresAt: now + IDEMPOTENCY_WINDOW_MS });
  return response;
}

function clampLimit(raw) {
  const n = parseInt(raw, 10);
  if (!Number.isFinite(n) || n <= 0) return 50;
  return Math.min(n, 200);
}

function parseBoolQuery(raw) {
  if (raw === undefined) return undefined;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  throw errors.badRequest("is_active must be 'true' or 'false'");
}

function actorOf(auth) {
  return (auth && auth.userId) || 'unknown';
}

// ---------------------------------------------------------------------------------
// Manual CRUD (docs/api-contract.md §3)
// ---------------------------------------------------------------------------------

function withActiveGoalCount(db, apiRow) {
  return { ...apiRow, active_goal_count: repo.activeGoalCountFor(db, apiRow.id) };
}

function listProducts(db, auth, query) {
  const { businessIds } = authScope.resolveListScope(auth, query);
  const limit = clampLimit(query.limit);
  const { data, nextCursor, totalCount } = repo.list(db, {
    businessIds,
    kind: query.kind,
    isActive: parseBoolQuery(query.is_active),
    defaultMetric: query.default_metric,
    q: query.q,
    cursor: query.cursor,
    limit,
  });
  return {
    data: data.map((row) => withActiveGoalCount(db, row)),
    page: { limit, next_cursor: nextCursor, total_count: totalCount },
  };
}

function getProduct(db, auth, id) {
  const row = repo.findById(db, id);
  authScope.assertRowInScope(auth, row);
  return withActiveGoalCount(db, repo.toApiShape(row));
}

function getProductByRef(db, auth, businessId, externalRef) {
  if (!authScope.isOperator(auth) && businessId && businessId !== auth.businessId) {
    throw errors.forbidden(`business_id '${businessId}' is outside your Business scope`);
  }
  const scopedBusinessId = authScope.isOperator(auth) ? businessId : auth.businessId;
  if (!scopedBusinessId) throw errors.badRequest('business_id is required');
  const row = repo.findByExternalRef(db, scopedBusinessId, externalRef);
  if (!row) throw errors.notFound();
  return withActiveGoalCount(db, repo.toApiShape(row));
}

function createProduct(db, auth, body, opts = {}) {
  return withIdempotency(opts.idempotencyKey, body, () => {
    const businessId = authScope.resolveWriteBusinessId(auth, body || {});
    if (!repo.businessExists(db, businessId)) {
      throw errors.badRequest(`business_id '${businessId}' does not exist`);
    }
    const { fieldErrors, normalized } = validateCreate(body);
    if (fieldErrors.length) throw errors.unprocessable('Validation failed', fieldErrors);

    const existing = repo.findByExternalRef(db, businessId, normalized.external_ref);
    if (existing) {
      throw errors.conflict(`external_ref '${normalized.external_ref}' already exists in this Business`, [
        { field: 'external_ref', reason: 'must be unique within the Business' },
      ]);
    }

    const row = repo.insert(db, { business_id: businessId, ...normalized }, actorOf(auth));
    return repo.toApiShape(row);
  });
}

function updateProduct(db, auth, id, body) {
  const existingRow = repo.findById(db, id);
  authScope.assertRowInScope(auth, existingRow);
  const existingApi = repo.toApiShape(existingRow);

  const { fieldErrors, patch } = validatePatch(body, existingApi);
  if (fieldErrors.length) throw errors.unprocessable('Validation failed', fieldErrors);

  if (
    Object.prototype.hasOwnProperty.call(patch, 'external_ref') &&
    patch.external_ref !== existingRow.external_ref
  ) {
    const conflictRow = repo.findByExternalRef(db, existingRow.business_id, patch.external_ref);
    if (conflictRow && conflictRow.id !== id) {
      throw errors.conflict(`external_ref '${patch.external_ref}' already exists in this Business`);
    }
  }

  if (!Object.keys(patch).length) return existingApi;
  const updated = repo.updateById(db, id, patch, actorOf(auth));
  return repo.toApiShape(updated);
}

function deleteProduct(db, auth, id) {
  const row = repo.findById(db, id);
  authScope.assertRowInScope(auth, row);
  const updated = repo.softDeleteById(db, id, actorOf(auth));
  return repo.toApiShape(updated);
}

// ---------------------------------------------------------------------------------
// Bulk upload (docs/api-contract.md §3, §6)
// ---------------------------------------------------------------------------------

function toBatchApiShape(batch) {
  return {
    id: batch.id,
    entity_type: 'product_activity',
    business_id: batch.business_id,
    file_name: batch.file_name,
    status: batch.status,
    total_rows: batch.total_rows,
    valid_rows: batch.valid_rows,
    failed_rows: batch.failed_rows,
    uploaded_by: batch.uploaded_by,
    uploaded_at: new Date(batch.uploaded_at).toISOString(),
    committed_at: batch.committed_at ? new Date(batch.committed_at).toISOString() : null,
  };
}

// file: { filename, buffer }. businessIdField: the multipart `business_id` field
// (required for an operator upload, ignored/validated for an admin upload).
function startBulkUpload(db, auth, { file, fileName, businessIdField }, opts = {}) {
  return withIdempotency(opts.idempotencyKey, { fileName, size: file.buffer.length }, () => {
    const businessId = authScope.resolveWriteBusinessId(auth, { business_id: businessIdField });
    const businessExternalRef = repo.getBusinessExternalRef(db, businessId);
    if (!businessExternalRef) throw errors.badRequest(`business_id '${businessId}' does not exist`);

    const resolver = { findExisting: (bId, ref) => repo.findByExternalRef(db, bId, ref) };

    let built;
    try {
      built = bulk.buildImportBatch({
        entityType: 'product_activity',
        fileName,
        uploadedBy: opts.uploadedBy || actorOf(auth),
        uploadedAt: opts.now,
        file,
        context: { businessId, businessExternalRef },
        resolver,
        limits: { maxFileSizeBytes: MAX_UPLOAD_BYTES, maxRows: MAX_UPLOAD_ROWS },
      });
    } catch (err) {
      if (err && err.code) throw errors.badRequest(err.message, err.details ? [{ field: 'file', reason: err.message }] : undefined);
      throw err;
    }

    importRepo.insertBatch(db, built.import_batch);
    importRepo.insertRows(db, built.rows);
    importRepo.cacheNormalized(built.import_batch.id, built.rows);

    return { import_batch: toBatchApiShape(built.import_batch) };
  });
}

function getScopedBatch(db, auth, batchId) {
  const batch = importRepo.getBatch(db, batchId);
  if (!batch) throw errors.notFound();
  if (!authScope.isOperator(auth) && batch.business_id !== auth.businessId) throw errors.notFound();
  return batch;
}

function getImportBatch(db, auth, batchId) {
  return toBatchApiShape(getScopedBatch(db, auth, batchId));
}

function listImportBatchRows(db, auth, batchId, query) {
  getScopedBatch(db, auth, batchId);
  const limit = clampLimit(query.limit);
  const { data, nextCursor } = importRepo.listRows(db, batchId, {
    rowStatus: query.row_status,
    cursor: query.cursor,
    limit,
  });
  return { data, page: { limit, next_cursor: nextCursor } };
}

function commitImportBatch(db, auth, batchId, body, opts = {}) {
  const batch = getScopedBatch(db, auth, batchId);

  if (batch.status === 'committed') {
    return { committed: 0, failed_during_commit: 0, batch_status: 'committed' };
  }
  if (batch.status === 'committing') {
    throw errors.conflict('This batch is already being committed');
  }

  importRepo.setBatchCommitting(db, batchId);

  const rowNumberFilter =
    body && Array.isArray(body.row_numbers) ? new Set(body.row_numbers) : null;
  const candidateRows = importRepo
    .listValidRows(db, batchId)
    .filter((r) => !rowNumberFilter || rowNumberFilter.has(r.row_number));

  const actor = opts.actor || actorOf(auth);
  const now = opts.now;
  let committed = 0;
  let failed = 0;

  for (const row of candidateRows) {
    try {
      const normalized = importRepo.getCachedNormalized(batchId, row.row_number);
      if (!normalized) {
        throw new Error(
          'normalized row data is no longer available for commit (server restarted since staging) — re-upload the file'
        );
      }
      const { row: entityRow } = repo.upsert(db, batch.business_id, normalized, actor, now);
      importRepo.markRowCommitted(db, row.id, entityRow.id);
      committed += 1;
    } catch (err) {
      importRepo.markRowFailed(db, row.id, err.message);
      failed += 1;
    }
  }

  const finalStatus = failed > 0 ? 'committed_partial' : 'committed';
  importRepo.setBatchStatus(db, batchId, finalStatus, { committedAt: now ?? Date.now() });

  return { committed, failed_during_commit: failed, batch_status: finalStatus };
}

function discardImportBatch(db, auth, batchId) {
  const batch = getScopedBatch(db, auth, batchId);
  if (batch.status === 'committed' || batch.status === 'committed_partial') {
    return; // no-op after committed (api-contract §6)
  }
  importRepo.deleteBatch(db, batchId);
}

module.exports = {
  listProducts,
  getProduct,
  getProductByRef,
  createProduct,
  updateProduct,
  deleteProduct,
  startBulkUpload,
  getImportBatch,
  listImportBatchRows,
  commitImportBatch,
  discardImportBatch,
};
