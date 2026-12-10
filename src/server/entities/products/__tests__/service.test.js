'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const service = require('../service');
const { ApiError } = require('../errors');
const { freshDb, insertBusiness } = require('./helpers');

function operator() {
  return { role: 'operator', businessId: null, userId: 'op-1' };
}
function admin(businessId) {
  return { role: 'business_admin', businessId, userId: 'admin-1' };
}

function assertApiError(fn, status) {
  try {
    fn();
    assert.fail('expected an ApiError to be thrown');
  } catch (err) {
    assert.ok(err instanceof ApiError, `expected ApiError, got ${err}`);
    assert.equal(err.status, status);
  }
}

// ---------------------------------------------------------------------------------
// Manual CRUD
// ---------------------------------------------------------------------------------

test('createProduct: operator must supply business_id; admin has it implicit', () => {
  const db = freshDb();
  const businessId = insertBusiness(db);

  assertApiError(
    () =>
      service.createProduct(db, operator(), {
        external_ref: 'X',
        name: 'AA',
        kind: 'product',
        default_metric: 'txn_value',
        default_unit: 'inr',
      }),
    400
  );

  const created = service.createProduct(db, admin(businessId), {
    external_ref: 'X',
    name: 'AA',
    kind: 'product',
    default_metric: 'txn_value',
    default_unit: 'inr',
  });
  assert.equal(created.business_id, businessId);
  assert.equal(created.external_ref, 'X');
});

test('createProduct: strict create — duplicate external_ref in the same Business is 409', () => {
  const db = freshDb();
  const businessId = insertBusiness(db);
  const body = { external_ref: 'DUP', name: 'AA', kind: 'product', default_metric: 'txn_value', default_unit: 'inr' };
  service.createProduct(db, admin(businessId), body);
  assertApiError(() => service.createProduct(db, admin(businessId), { ...body, name: 'BB' }), 409);
});

test('createProduct: validation errors surface as 422 with field_errors', () => {
  const db = freshDb();
  const businessId = insertBusiness(db);
  try {
    service.createProduct(db, admin(businessId), { name: 'AA' });
    assert.fail('expected 422');
  } catch (err) {
    assert.equal(err.status, 422);
    assert.ok(err.fieldErrors.length > 0);
  }
});

test('createProduct: unknown business_id is rejected', () => {
  const db = freshDb();
  assertApiError(
    () =>
      service.createProduct(db, operator(), {
        business_id: 'nonexistent',
        external_ref: 'X',
        name: 'AA',
        kind: 'product',
        default_metric: 'txn_value',
        default_unit: 'inr',
      }),
    400
  );
});

test('createProduct: Idempotency-Key replays the same response for a retried identical request', () => {
  const db = freshDb();
  const businessId = insertBusiness(db);
  const body = { external_ref: 'X', name: 'AA', kind: 'product', default_metric: 'txn_value', default_unit: 'inr' };
  const first = service.createProduct(db, admin(businessId), body, { idempotencyKey: 'k1' });
  const second = service.createProduct(db, admin(businessId), body, { idempotencyKey: 'k1' });
  assert.equal(first.id, second.id);
  // only one row was actually created
  const { data } = service.listProducts(db, admin(businessId), {});
  assert.equal(data.length, 1);
});

test('createProduct: same Idempotency-Key with a different body is a conflict', () => {
  const db = freshDb();
  const businessId = insertBusiness(db);
  service.createProduct(
    db,
    admin(businessId),
    { external_ref: 'X', name: 'AA', kind: 'product', default_metric: 'txn_value', default_unit: 'inr' },
    { idempotencyKey: 'k2' }
  );
  assertApiError(
    () =>
      service.createProduct(
        db,
        admin(businessId),
        { external_ref: 'Y', name: 'BB', kind: 'product', default_metric: 'txn_value', default_unit: 'inr' },
        { idempotencyKey: 'k2' }
      ),
    409
  );
});

test('getProduct: tenant scoping hides another Business’s row behind 404, not 403', () => {
  const db = freshDb();
  const b1 = insertBusiness(db);
  const b2 = insertBusiness(db);
  const created = service.createProduct(db, admin(b1), {
    external_ref: 'X',
    name: 'AA',
    kind: 'product',
    default_metric: 'txn_value',
    default_unit: 'inr',
  });
  assertApiError(() => service.getProduct(db, admin(b2), created.id), 404);
  // Operator can see it regardless of business.
  const got = service.getProduct(db, operator(), created.id);
  assert.equal(got.id, created.id);
});

test('updateProduct: PATCH is a JSON merge patch — omitted fields are unchanged', () => {
  const db = freshDb();
  const businessId = insertBusiness(db);
  const created = service.createProduct(db, admin(businessId), {
    external_ref: 'X',
    name: 'Old',
    kind: 'product',
    default_metric: 'txn_value',
    default_unit: 'inr',
    description: 'desc',
  });
  const updated = service.updateProduct(db, admin(businessId), created.id, { name: 'New' });
  assert.equal(updated.name, 'New');
  assert.equal(updated.description, 'desc');
});

test('updateProduct: kind is immutable after create — 422', () => {
  const db = freshDb();
  const businessId = insertBusiness(db);
  const created = service.createProduct(db, admin(businessId), {
    external_ref: 'X',
    name: 'AA',
    kind: 'product',
    default_metric: 'txn_value',
    default_unit: 'inr',
  });
  assertApiError(() => service.updateProduct(db, admin(businessId), created.id, { kind: 'activity' }), 422);
});

test('deleteProduct: soft-deletes (is_active=false) and it disappears from list/get', () => {
  const db = freshDb();
  const businessId = insertBusiness(db);
  const created = service.createProduct(db, admin(businessId), {
    external_ref: 'X',
    name: 'AA',
    kind: 'product',
    default_metric: 'txn_value',
    default_unit: 'inr',
  });
  const deleted = service.deleteProduct(db, admin(businessId), created.id);
  assert.equal(deleted.is_active, false);
  assertApiError(() => service.getProduct(db, admin(businessId), created.id), 404);
});

test('listProducts: business_admin is confined to their own Business even if they pass another', () => {
  const db = freshDb();
  const b1 = insertBusiness(db);
  const b2 = insertBusiness(db);
  service.createProduct(db, admin(b1), { external_ref: 'X', name: 'AA', kind: 'product', default_metric: 'txn_value', default_unit: 'inr' });
  service.createProduct(db, admin(b2), { external_ref: 'X', name: 'AA', kind: 'product', default_metric: 'txn_value', default_unit: 'inr' });

  const own = service.listProducts(db, admin(b1), {});
  assert.equal(own.data.length, 1);
  assert.equal(own.data[0].business_id, b1);

  assertApiError(() => service.listProducts(db, admin(b1), { business_id: b2 }), 403);
});

test('listProducts: operator must pass business_ids explicitly (no unscoped list)', () => {
  const db = freshDb();
  insertBusiness(db);
  assertApiError(() => service.listProducts(db, operator(), {}), 400);
});

// ---------------------------------------------------------------------------------
// Bulk upload
// ---------------------------------------------------------------------------------

function csvFile(rows) {
  return { filename: 'products.csv', buffer: Buffer.from(rows.join('\n'), 'utf8') };
}

test('bulk upload: stage → review rows → commit creates/updates product_activity rows', () => {
  const db = freshDb();
  const businessId = insertBusiness(db, { external_ref: 'AEPS' });

  const file = csvFile([
    'external_ref,name,kind,default_metric,default_unit',
    'P1,AePS Cash-out,product,txn_value,inr',
    'P2,KYC Docs,activity,doc_submitted,boolean',
    ',,,,', // invalid row: everything blank
  ]);

  const staged = service.startBulkUpload(db, admin(businessId), {
    file,
    fileName: 'products.csv',
    businessIdField: undefined,
  });
  assert.equal(staged.import_batch.status, 'ready_to_commit');
  assert.equal(staged.import_batch.total_rows, 2); // the fully-blank row is filtered as blank by the parser
  assert.equal(staged.import_batch.valid_rows, 2);

  const batch = service.getImportBatch(db, admin(businessId), staged.import_batch.id);
  assert.equal(batch.id, staged.import_batch.id);

  const rows = service.listImportBatchRows(db, admin(businessId), staged.import_batch.id, {});
  assert.equal(rows.data.length, 2);
  assert.ok(rows.data.every((r) => r.row_status === 'valid'));

  const commitResult = service.commitImportBatch(db, admin(businessId), staged.import_batch.id, {});
  assert.equal(commitResult.committed, 2);
  assert.equal(commitResult.failed_during_commit, 0);
  assert.equal(commitResult.batch_status, 'committed');

  const list = service.listProducts(db, admin(businessId), {});
  assert.equal(list.data.length, 2);
  assert.deepEqual(
    list.data.map((r) => r.external_ref).sort(),
    ['P1', 'P2']
  );
});

test('bulk upload: invalid rows are reported per-row, not an all-or-nothing failure', () => {
  const db = freshDb();
  const businessId = insertBusiness(db);

  const file = csvFile([
    'external_ref,name,kind,default_metric,default_unit',
    'P1,Valid Product,product,txn_value,inr',
    'P2,Bad Kind,not-a-kind,txn_value,inr',
  ]);

  const staged = service.startBulkUpload(db, admin(businessId), { file, fileName: 'products.csv' });
  assert.equal(staged.import_batch.valid_rows, 1);
  assert.equal(staged.import_batch.failed_rows, 1);

  const rows = service.listImportBatchRows(db, admin(businessId), staged.import_batch.id, {});
  const invalid = rows.data.find((r) => r.row_status === 'invalid');
  assert.ok(invalid);
  assert.match(invalid.error_reason, /kind must be one of/);

  service.commitImportBatch(db, admin(businessId), staged.import_batch.id, {});
  const list = service.listProducts(db, admin(businessId), {});
  assert.equal(list.data.length, 1);
  assert.equal(list.data[0].external_ref, 'P1');
});

test('bulk upload: re-uploading the same external_ref updates the existing record (upsert)', () => {
  const db = freshDb();
  const businessId = insertBusiness(db);

  const first = service.startBulkUpload(db, admin(businessId), {
    file: csvFile([
      'external_ref,name,kind,default_metric,default_unit',
      'P1,Original Name,product,txn_value,inr',
    ]),
    fileName: 'a.csv',
  });
  service.commitImportBatch(db, admin(businessId), first.import_batch.id, {});

  const second = service.startBulkUpload(db, admin(businessId), {
    file: csvFile([
      'external_ref,name,kind,default_metric,default_unit',
      'P1,Renamed,product,txn_value,inr',
    ]),
    fileName: 'b.csv',
  });
  service.commitImportBatch(db, admin(businessId), second.import_batch.id, {});

  const list = service.listProducts(db, admin(businessId), {});
  assert.equal(list.data.length, 1);
  assert.equal(list.data[0].name, 'Renamed');
});

test('bulk upload: kind is immutable — a re-upload trying to change it fails validation at staging', () => {
  const db = freshDb();
  const businessId = insertBusiness(db);
  const first = service.startBulkUpload(db, admin(businessId), {
    file: csvFile(['external_ref,name,kind,default_metric,default_unit', 'P1,AA,product,txn_value,inr']),
    fileName: 'a.csv',
  });
  service.commitImportBatch(db, admin(businessId), first.import_batch.id, {});

  const second = service.startBulkUpload(db, admin(businessId), {
    file: csvFile(['external_ref,name,kind,default_metric,default_unit', 'P1,AA,activity,doc_submitted,boolean']),
    fileName: 'b.csv',
  });
  assert.equal(second.import_batch.failed_rows, 1);
});

test('discardImportBatch removes an uncommitted batch; is a no-op once committed', () => {
  const db = freshDb();
  const businessId = insertBusiness(db);
  const staged = service.startBulkUpload(db, admin(businessId), {
    file: csvFile(['external_ref,name,kind,default_metric,default_unit', 'P1,AA,product,txn_value,inr']),
    fileName: 'a.csv',
  });
  service.discardImportBatch(db, admin(businessId), staged.import_batch.id);
  assertApiError(() => service.getImportBatch(db, admin(businessId), staged.import_batch.id), 404);

  const staged2 = service.startBulkUpload(db, admin(businessId), {
    file: csvFile(['external_ref,name,kind,default_metric,default_unit', 'P2,BB,product,txn_value,inr']),
    fileName: 'b.csv',
  });
  service.commitImportBatch(db, admin(businessId), staged2.import_batch.id, {});
  service.discardImportBatch(db, admin(businessId), staged2.import_batch.id); // no-op, does not throw
  const stillThere = service.getImportBatch(db, admin(businessId), staged2.import_batch.id);
  assert.equal(stillThere.status, 'committed');
});

test('bulk upload: a Business Admin cannot upload against another Business', () => {
  const db = freshDb();
  const b1 = insertBusiness(db);
  const b2 = insertBusiness(db);
  assertApiError(
    () =>
      service.startBulkUpload(db, admin(b1), {
        file: csvFile(['external_ref,name,kind,default_metric,default_unit', 'P1,AA,product,txn_value,inr']),
        fileName: 'a.csv',
        businessIdField: b2,
      }),
    403
  );
});
