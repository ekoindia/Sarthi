'use strict';

// Staging persistence for `import_batch` / `import_batch_row` (data-architecture.md
// §4.1), scoped to entity_type = 'product_activity'. These tables are shared across all
// five importable entities, but each entity track writes/reads only the rows it staged
// (filtered by entity_type + business scope) — no cross-entity-type read here.
//
// The staging tables (fixed by db/migrations/0002, out of this track's control) persist the
// audit trail (raw_row, status, diff) but have no column for the *normalized* values
// buildImportBatch() computed — those are needed again at commit time to actually write
// product_activity. Rather than re-deriving them from raw_row (which would require
// reaching into another track's internal row-validation module), they're cached here,
// keyed by batch id, for the lifetime of this process. This is a deliberate v1
// trade-off: a server restart between "stage" and "commit" loses the cached normalized
// payload and the batch must be re-uploaded — acceptable since staging→commit is a single
// review session, but worth promoting to a real column in a future migration.

const crypto = require('node:crypto');

const normalizedCache = new Map(); // batchId -> Map<rowNumber, normalized>

function insertBatch(db, batch) {
  db.prepare(
    `INSERT INTO import_batch
       (id, business_id, entity_type, file_name, uploaded_by, uploaded_at, status,
        total_rows, valid_rows, failed_rows, committed_at)
     VALUES (?, ?, 'product_activity', ?, ?, ?, ?, ?, ?, ?, NULL)`
  ).run(
    batch.id,
    batch.business_id,
    batch.file_name,
    batch.uploaded_by,
    batch.uploaded_at,
    batch.status,
    batch.total_rows,
    batch.valid_rows,
    batch.failed_rows
  );
}

function insertRows(db, rows) {
  const stmt = db.prepare(
    `INSERT INTO import_batch_row
       (id, import_batch_id, row_number, raw_row, row_status, error_reason,
        diff_preview, target_external_ref, target_entity_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`
  );
  for (const row of rows) {
    stmt.run(
      crypto.randomUUID(),
      row.import_batch_id,
      row.row_number,
      JSON.stringify(row.raw_row),
      row.row_status,
      row.error_reason,
      row.diff_preview ? JSON.stringify(row.diff_preview) : null,
      row.target_external_ref
    );
  }
}

function cacheNormalized(batchId, rows) {
  const map = new Map();
  for (const r of rows) {
    if (r.row_status === 'valid') map.set(r.row_number, r.normalized);
  }
  normalizedCache.set(batchId, map);
}

function getCachedNormalized(batchId, rowNumber) {
  const map = normalizedCache.get(batchId);
  return map ? map.get(rowNumber) : undefined;
}

function getBatch(db, id) {
  const row = db.prepare('SELECT * FROM import_batch WHERE id = ? AND entity_type = ?').get(id, 'product_activity');
  return row || null;
}

function getBatchInBusiness(db, businessId, id) {
  const row = db
    .prepare('SELECT * FROM import_batch WHERE id = ? AND entity_type = ? AND business_id = ?')
    .get(id, 'product_activity', businessId);
  return row || null;
}

function listRows(db, batchId, filter) {
  const where = ['import_batch_id = ?'];
  const params = [batchId];
  if (filter && filter.rowStatus) {
    where.push('row_status = ?');
    params.push(filter.rowStatus);
  }
  const limit = (filter && filter.limit) || 50;
  let offsetClause = '';
  let cursorParams = [];
  if (filter && filter.cursor) {
    const parsed = parseInt(Buffer.from(filter.cursor, 'base64url').toString('utf8'), 10);
    if (Number.isFinite(parsed)) {
      offsetClause = ' AND row_number > ?';
      cursorParams = [parsed];
    }
  }
  const rows = db
    .prepare(
      `SELECT * FROM import_batch_row WHERE ${where.join(' AND ')}${offsetClause}
       ORDER BY row_number ASC LIMIT ?`
    )
    .all(...params, ...cursorParams, limit + 1);
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const nextCursor = hasMore
    ? Buffer.from(String(page[page.length - 1].row_number), 'utf8').toString('base64url')
    : null;
  return {
    data: page.map((r) => ({
      row_number: r.row_number,
      row_status: r.row_status,
      error_reason: r.error_reason,
      raw_row: JSON.parse(r.raw_row),
      diff_preview: r.diff_preview ? JSON.parse(r.diff_preview) : null,
      target_external_ref: r.target_external_ref,
      target_entity_id: r.target_entity_id,
    })),
    nextCursor,
  };
}

function listValidRows(db, batchId) {
  return db
    .prepare("SELECT * FROM import_batch_row WHERE import_batch_id = ? AND row_status = 'valid' ORDER BY row_number ASC")
    .all(batchId);
}

function markRowCommitted(db, rowId, targetEntityId) {
  db.prepare("UPDATE import_batch_row SET row_status = 'committed', target_entity_id = ? WHERE id = ?").run(
    targetEntityId,
    rowId
  );
}

function markRowFailed(db, rowId, errorReason) {
  db.prepare("UPDATE import_batch_row SET row_status = 'invalid', error_reason = ? WHERE id = ?").run(errorReason, rowId);
}

function setBatchStatus(db, id, status, extra) {
  const committedAt = extra && extra.committedAt !== undefined ? extra.committedAt : null;
  db.prepare('UPDATE import_batch SET status = ?, committed_at = COALESCE(?, committed_at) WHERE id = ?').run(
    status,
    committedAt,
    id
  );
}

function setBatchCommitting(db, id) {
  db.prepare("UPDATE import_batch SET status = 'committing' WHERE id = ?").run(id);
}

function deleteBatch(db, id) {
  db.prepare('DELETE FROM import_batch_row WHERE import_batch_id = ?').run(id);
  db.prepare('DELETE FROM import_batch WHERE id = ?').run(id);
  normalizedCache.delete(id);
}

module.exports = {
  insertBatch,
  insertRows,
  cacheNormalized,
  getCachedNormalized,
  getBatch,
  getBatchInBusiness,
  listRows,
  listValidRows,
  markRowCommitted,
  markRowFailed,
  setBatchStatus,
  setBatchCommitting,
  deleteBatch,
};
