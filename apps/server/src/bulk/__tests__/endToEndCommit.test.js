'use strict';

// Independent verification (not a re-run of apps/server/src/entities/products/__tests__/
// service.test.js's own bulk-upload tests) that CC2/CC4 (functional-spec §10) hold at
// the one persistence-backed path this repo actually wires the bulk-io track's
// buildImportBatch() through end-to-end: Products/Activities
// (apps/server/src/entities/products/service.js requires ../../bulk, and its
// startBulkUpload/commitImportBatch route is mounted on the running app via
// productsAdapter.js — confirmed by `grep -n "require('../../bulk')"
// apps/server/src/entities/*/*.js` returning only that one file). This test exercises the
// real SQLite migrations (apps/server/src/entities/products/db.js#openDb(':memory:')), not
// a hand-rolled fixture, so a partial-write bug in the actual commit path (this
// module's buildImportBatch output feeding entities/products/repository.js#upsert)
// would show up here even though it lives outside this track's own files.
//
// CC2 = "no bulk upload ever partially commits a row — each row fully commits or is
// fully rejected, never partially-applied." CC4 = "Business scoping is enforced
// identically across manual UI, bulk uploads, dashboard views, and the plan review
// queue." businesses/goals/micro_entrepreneurs/progress_events have no such reachable
// path yet (see docs/product/tracks/coverage-bulk/test-report.md) — this file cannot exercise
// those five entity types end-to-end because no HTTP/service wiring for them exists.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { openDb } = require('../../entities/products/db');
const service = require('../../entities/products/service');

function freshDb() {
  return openDb(':memory:');
}

function insertBusiness(db, externalRef) {
  const id = crypto.randomUUID();
  const now = 1_750_000_000_000;
  db.prepare(
    `INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, ?, ?, 'test', ?, 'test')`
  ).run(id, externalRef, `Business ${externalRef}`, now, now);
  return id;
}

function admin(businessId) {
  return { role: 'business_admin', businessId, userId: 'admin-1' };
}

function csvFile(rows) {
  return { filename: 'upload.csv', buffer: Buffer.from(rows.join('\n'), 'utf8') };
}

test('CC2: a mixed valid/invalid file, committed end-to-end through the real DB, leaves invalid rows out of product_activity entirely — never a half-written row', () => {
  const db = freshDb();
  const businessId = insertBusiness(db, 'AEPS');

  const staged = service.startBulkUpload(db, admin(businessId), {
    file: csvFile([
      'external_ref,name,kind,default_metric,default_unit',
      'P1,Good Row,product,txn_value,inr',
      'P2,Bad Kind Row,not-a-real-kind,txn_value,inr',
      'P3,Also Good,activity,doc_submitted,boolean',
    ]),
    fileName: 'upload.csv',
  });
  assert.equal(staged.import_batch.valid_rows, 2);
  assert.equal(staged.import_batch.failed_rows, 1);

  const result = service.commitImportBatch(db, admin(businessId), staged.import_batch.id, {});
  assert.equal(result.committed, 2);
  assert.equal(result.failed_during_commit, 0);
  // 'committed_partial' means a valid-at-staging row failed during the commit step
  // itself; the staging-invalid row here was never a commit candidate at all
  // (importRepo.listValidRows only selects already-valid rows), so a clean commit of
  // both valid rows is 'committed', not 'committed_partial'.
  assert.equal(result.batch_status, 'committed');

  const { data } = service.listProducts(db, admin(businessId), {});
  assert.deepEqual(data.map((r) => r.external_ref).sort(), ['P1', 'P3']);

  // The invalid row was never partially written: no row/column trace of it anywhere,
  // not even a soft-deleted or half-populated one.
  const row = db.prepare("SELECT * FROM product_activity WHERE external_ref = 'P2'").get();
  assert.equal(row, undefined);

  const rows = service.listImportBatchRows(db, admin(businessId), staged.import_batch.id, {});
  const invalidRow = rows.data.find((r) => r.row_status === 'invalid');
  assert.ok(invalidRow, 'the invalid row is reported, not silently dropped');
  assert.match(invalidRow.error_reason, /kind must be one of/);
});

test('CC4: a business_ref column naming a different Business is rejected per-row while the rest of the same-Business file still commits', () => {
  const db = freshDb();
  const businessId = insertBusiness(db, 'AEPS');
  insertBusiness(db, 'DMT'); // a second, real Business the row wrongly names

  const staged = service.startBulkUpload(db, admin(businessId), {
    file: csvFile([
      'external_ref,name,kind,default_metric,default_unit,business_ref',
      'P1,In Scope,product,txn_value,inr,AEPS',
      'P2,Wrong Business,product,txn_value,inr,DMT',
    ]),
    fileName: 'upload.csv',
  });
  assert.equal(staged.import_batch.valid_rows, 1);
  assert.equal(staged.import_batch.failed_rows, 1);

  const rows = service.listImportBatchRows(db, admin(businessId), staged.import_batch.id, {});
  const rejected = rows.data.find((r) => r.row_status === 'invalid');
  assert.match(rejected.error_reason, /business_ref 'DMT' does not match this upload's Business \('AEPS'\)/);

  service.commitImportBatch(db, admin(businessId), staged.import_batch.id, {});
  const { data } = service.listProducts(db, admin(businessId), {});
  assert.equal(data.length, 1);
  assert.equal(data[0].external_ref, 'P1');
  assert.equal(data[0].business_id, businessId);
});

test('CC4: the reachable bulk-upload path itself is scoped — a Business Admin cannot stage a file against a different Business, at the service layer the running app actually calls', () => {
  const db = freshDb();
  const ownBusiness = insertBusiness(db, 'AEPS');
  const otherBusiness = insertBusiness(db, 'DMT');

  assert.throws(
    () =>
      service.startBulkUpload(db, admin(ownBusiness), {
        file: csvFile(['external_ref,name,kind,default_metric,default_unit', 'P1,AA,product,txn_value,inr']),
        fileName: 'upload.csv',
        businessIdField: otherBusiness,
      }),
    (err) => err.status === 403
  );
});
