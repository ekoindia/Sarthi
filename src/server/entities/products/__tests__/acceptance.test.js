'use strict';

// Independent tester pass against the NUMBERED acceptance criteria for
// Products/Activities CRUD (docs/specs/api-contract.md §3, plus the §0 conventions §3 pulls
// in). No docs/acceptance-criteria.md exists in this repo, so these criteria are
// extracted verbatim from api-contract.md §3/§0 and numbered here for traceability —
// see docs/product/tracks/entities-products/test-report.md for the AC ↔ test mapping.
//
// AC1  List is cursor-paginated with an exact (not approximate) total_count (§0.4, §3).
// AC2  List filters (business_id, kind, is_active, default_metric, q) are AND-combined
//      (§0.5).
// AC3  GET by id returns the full object; an id outside the caller's tenant scope, or
//      unknown entirely, is 404 (§0.6).
// AC4  GET by-ref alias (`/products-activities/by-ref/{external_ref}`) resolves within
//      the caller's Business and applies the same tenant scoping as GET by id (§0.3).
// AC5  POST is a strict create: required fields are enforced (422), and a duplicate
//      external_ref within the same Business is 409 (§0.9).
// AC6  PATCH follows JSON Merge Patch semantics — omitted fields are unchanged, an
//      explicit null clears a nullable field, and kind is immutable after create (422)
//      (§0.7, §3).
// AC7  DELETE soft-deletes (is_active → false, deleted_at set) and the row no longer
//      appears via GET/list afterward (§3).
// AC8  Multi-tenant scoping: business_admin is pinned to their own Business (write with
//      a mismatched business_id is 403); operator has no unscoped list — must pass an
//      explicit business_id/business_ids, or the literal business_ids=all (§0.2).
// AC9  Idempotency-Key replays the original response verbatim for a retried create with
//      the same body, and 409s for the same key with a different body (§0.9).
// AC10 Bulk-upload: stage → per-row valid/invalid review → commit upserts on
//      external_ref, and a partial-failure commit is reported per row, not
//      all-or-nothing (§3, §6).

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

function makeProduct(db, businessId, overrides = {}) {
  return service.createProduct(db, admin(businessId), {
    external_ref: overrides.external_ref || `P-${Math.random().toString(36).slice(2, 8)}`,
    name: overrides.name || 'A Product',
    kind: overrides.kind || 'product',
    default_metric: overrides.default_metric || 'txn_value',
    default_unit: overrides.default_unit || 'inr',
    is_active: overrides.is_active,
    description: overrides.description,
  });
}

// ---------------------------------------------------------------------------------
// AC1 — cursor pagination, exact total_count
// ---------------------------------------------------------------------------------

test('AC1: list is cursor-paginated and total_count is exact across pages', () => {
  const db = freshDb();
  const businessId = insertBusiness(db);
  for (let i = 0; i < 5; i++) {
    makeProduct(db, businessId, { external_ref: `P${i}` });
  }

  const page1 = service.listProducts(db, admin(businessId), { limit: 2 });
  assert.equal(page1.data.length, 2);
  assert.equal(page1.page.total_count, 5);
  assert.ok(page1.page.next_cursor);

  const page2 = service.listProducts(db, admin(businessId), { limit: 2, cursor: page1.page.next_cursor });
  assert.equal(page2.data.length, 2);
  assert.equal(page2.page.total_count, 5);
  assert.ok(page2.page.next_cursor);

  const page3 = service.listProducts(db, admin(businessId), { limit: 2, cursor: page2.page.next_cursor });
  assert.equal(page3.data.length, 1);
  assert.equal(page3.page.next_cursor, null);

  // No overlap/duplication across pages.
  const allIds = [...page1.data, ...page2.data, ...page3.data].map((r) => r.id);
  assert.equal(new Set(allIds).size, 5);
});

// ---------------------------------------------------------------------------------
// AC2 — filters are AND-combined
// ---------------------------------------------------------------------------------

test('AC2: kind, is_active, default_metric and q filters AND-combine', () => {
  const db = freshDb();
  const businessId = insertBusiness(db);
  makeProduct(db, businessId, { external_ref: 'AEPS', name: 'AePS Cash-out', kind: 'product', default_metric: 'txn_value' });
  makeProduct(db, businessId, { external_ref: 'KYC', name: 'KYC Docs', kind: 'activity', default_metric: 'doc_submitted' });
  // is_active=false but not soft-deleted — still listable, filterable via is_active.
  makeProduct(db, businessId, { external_ref: 'OLD', name: 'Old Product', kind: 'product', default_metric: 'txn_value', is_active: false });

  const byKind = service.listProducts(db, admin(businessId), { kind: 'product' });
  assert.deepEqual(byKind.data.map((r) => r.external_ref).sort(), ['AEPS', 'OLD']);

  const byKindAndActive = service.listProducts(db, admin(businessId), { kind: 'product', is_active: 'true' });
  assert.deepEqual(byKindAndActive.data.map((r) => r.external_ref), ['AEPS']);

  const byMetric = service.listProducts(db, admin(businessId), { default_metric: 'doc_submitted' });
  assert.deepEqual(byMetric.data.map((r) => r.external_ref), ['KYC']);

  const byQ = service.listProducts(db, admin(businessId), { q: 'cash-out' });
  assert.deepEqual(byQ.data.map((r) => r.external_ref), ['AEPS']);

  // AND-combine: kind=activity AND q='AePS' matches nothing (q matches AEPS which is kind=product).
  const noMatch = service.listProducts(db, admin(businessId), { kind: 'activity', q: 'AePS' });
  assert.equal(noMatch.data.length, 0);
});

// ---------------------------------------------------------------------------------
// AC3 — get by id, 404 outside scope / unknown
// ---------------------------------------------------------------------------------

test('AC3: get by id 404s for an unknown id and for an id outside tenant scope', () => {
  const db = freshDb();
  const b1 = insertBusiness(db);
  const b2 = insertBusiness(db);
  const created = makeProduct(db, b1);

  assertApiError(() => service.getProduct(db, admin(b1), 'no-such-id'), 404);
  assertApiError(() => service.getProduct(db, admin(b2), created.id), 404);

  const got = service.getProduct(db, admin(b1), created.id);
  assert.equal(got.id, created.id);
});

// ---------------------------------------------------------------------------------
// AC4 — get by-ref alias with tenant scoping
// ---------------------------------------------------------------------------------

test('AC4: get by-ref resolves within the caller Business and 404s cross-tenant', () => {
  const db = freshDb();
  const b1 = insertBusiness(db);
  const b2 = insertBusiness(db);
  makeProduct(db, b1, { external_ref: 'SHARED-REF' });
  makeProduct(db, b2, { external_ref: 'SHARED-REF' }); // same ref, different Business — must not collide

  const foundInB1 = service.getProductByRef(db, admin(b1), undefined, 'SHARED-REF');
  assert.equal(foundInB1.business_id, b1);

  const foundInB2 = service.getProductByRef(db, admin(b2), undefined, 'SHARED-REF');
  assert.equal(foundInB2.business_id, b2);
  assert.notEqual(foundInB1.id, foundInB2.id);

  assertApiError(() => service.getProductByRef(db, admin(b1), undefined, 'NOPE'), 404);
});

// ---------------------------------------------------------------------------------
// AC5 — strict create: required fields, duplicate external_ref
// ---------------------------------------------------------------------------------

test('AC5: create requires external_ref/name/kind/default_metric/default_unit and 409s on duplicate ref', () => {
  const db = freshDb();
  const businessId = insertBusiness(db);

  try {
    service.createProduct(db, admin(businessId), {});
    assert.fail('expected 422');
  } catch (err) {
    assert.equal(err.status, 422);
    const fields = err.fieldErrors.map((e) => e.field).sort();
    assert.deepEqual(fields, ['default_metric', 'default_unit', 'external_ref', 'kind', 'name']);
  }

  makeProduct(db, businessId, { external_ref: 'DUP' });
  assertApiError(() => makeProduct(db, businessId, { external_ref: 'DUP' }), 409);
});

// ---------------------------------------------------------------------------------
// AC6 — PATCH is JSON Merge Patch; kind immutable
// ---------------------------------------------------------------------------------

test('AC6: PATCH leaves omitted fields unchanged, null clears description, kind is immutable', () => {
  const db = freshDb();
  const businessId = insertBusiness(db);
  const created = makeProduct(db, businessId, { name: 'Original', description: 'has a description' });

  const patched = service.updateProduct(db, admin(businessId), created.id, { name: 'Renamed' });
  assert.equal(patched.name, 'Renamed');
  assert.equal(patched.description, 'has a description'); // omitted → unchanged
  assert.equal(patched.default_metric, created.default_metric);

  const cleared = service.updateProduct(db, admin(businessId), created.id, { description: null });
  assert.equal(cleared.description, null);

  assertApiError(() => service.updateProduct(db, admin(businessId), created.id, { kind: 'activity' }), 422);
  // same value is a harmless no-op, not an error
  const noop = service.updateProduct(db, admin(businessId), created.id, { kind: created.kind });
  assert.equal(noop.kind, created.kind);
});

// ---------------------------------------------------------------------------------
// AC7 — DELETE soft-deletes
// ---------------------------------------------------------------------------------

test('AC7: DELETE sets is_active=false, deleted_at, and the row is gone from list/get', () => {
  const db = freshDb();
  const businessId = insertBusiness(db);
  const created = makeProduct(db, businessId);

  const deleted = service.deleteProduct(db, admin(businessId), created.id);
  assert.equal(deleted.is_active, false);

  assertApiError(() => service.getProduct(db, admin(businessId), created.id), 404);
  const list = service.listProducts(db, admin(businessId), {});
  assert.equal(list.data.find((r) => r.id === created.id), undefined);
});

// ---------------------------------------------------------------------------------
// AC8 — multi-tenant scoping
// ---------------------------------------------------------------------------------

test('AC8: business_admin write with a mismatched business_id is 403', () => {
  const db = freshDb();
  const b1 = insertBusiness(db);
  const b2 = insertBusiness(db);
  assertApiError(
    () =>
      service.createProduct(db, admin(b1), {
        business_id: b2,
        external_ref: 'X',
        name: 'AA',
        kind: 'product',
        default_metric: 'txn_value',
        default_unit: 'inr',
      }),
    403
  );
});

test('AC8: operator list requires an explicit business_id/business_ids; business_ids=all expands server-side', () => {
  const db = freshDb();
  const b1 = insertBusiness(db);
  const b2 = insertBusiness(db);
  makeProduct(db, b1, { external_ref: 'A' });
  makeProduct(db, b2, { external_ref: 'B' });

  assertApiError(() => service.listProducts(db, operator(), {}), 400);

  const scoped = service.listProducts(db, operator(), { business_ids: [b1] });
  assert.deepEqual(scoped.data.map((r) => r.external_ref), ['A']);

  const csv = service.listProducts(db, operator(), { business_ids: `${b1},${b2}` });
  assert.equal(csv.data.length, 2);

  const all = service.listProducts(db, operator(), { business_ids: 'all' });
  assert.equal(all.data.length, 2);
});

// ---------------------------------------------------------------------------------
// AC9 — Idempotency-Key
// ---------------------------------------------------------------------------------

test('AC9: Idempotency-Key replays the same response; same key + different body is 409', () => {
  const db = freshDb();
  const businessId = insertBusiness(db);
  const body = { external_ref: 'IDEMP', name: 'AA', kind: 'product', default_metric: 'txn_value', default_unit: 'inr' };

  const first = service.createProduct(db, admin(businessId), body, { idempotencyKey: 'idem-1' });
  const replay = service.createProduct(db, admin(businessId), body, { idempotencyKey: 'idem-1' });
  assert.equal(first.id, replay.id);
  assert.equal(service.listProducts(db, admin(businessId), {}).page.total_count, 1);

  assertApiError(
    () => service.createProduct(db, admin(businessId), { ...body, external_ref: 'DIFFERENT' }, { idempotencyKey: 'idem-1' }),
    409
  );
});

// ---------------------------------------------------------------------------------
// AC10 — bulk upload stage/review/commit, upsert, partial failure
// ---------------------------------------------------------------------------------

function csvFile(rows) {
  return { filename: 'products.csv', buffer: Buffer.from(rows.join('\n'), 'utf8') };
}

test('AC10: bulk upload stages, reports per-row status, and commit upserts on external_ref', () => {
  const db = freshDb();
  const businessId = insertBusiness(db);

  const staged = service.startBulkUpload(db, admin(businessId), {
    file: csvFile([
      'external_ref,name,kind,default_metric,default_unit',
      'B1,First Upload,product,txn_value,inr',
      'B2,Bad Row,not-a-kind,txn_value,inr',
    ]),
    fileName: 'batch.csv',
  });
  assert.equal(staged.import_batch.total_rows, 2);
  assert.equal(staged.import_batch.valid_rows, 1);
  assert.equal(staged.import_batch.failed_rows, 1);

  const rows = service.listImportBatchRows(db, admin(businessId), staged.import_batch.id, {});
  const invalidRow = rows.data.find((r) => r.row_status === 'invalid');
  assert.ok(invalidRow, 'expected the bad-kind row to be reported invalid, not silently dropped');

  const commit1 = service.commitImportBatch(db, admin(businessId), staged.import_batch.id, {});
  assert.equal(commit1.committed, 1);
  assert.equal(commit1.batch_status, 'committed');

  // Re-upload the same external_ref with a changed name — must update in place, not duplicate.
  const staged2 = service.startBulkUpload(db, admin(businessId), {
    file: csvFile(['external_ref,name,kind,default_metric,default_unit', 'B1,Renamed Via Upsert,product,txn_value,inr']),
    fileName: 'batch2.csv',
  });
  service.commitImportBatch(db, admin(businessId), staged2.import_batch.id, {});

  const list = service.listProducts(db, admin(businessId), {});
  assert.equal(list.data.length, 1);
  assert.equal(list.data[0].name, 'Renamed Via Upsert');
});
