'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { registerProductRoutes } = require('../routes');
const { createFakeRouter } = require('./fakeHttp');
const { freshDb, insertBusiness } = require('./helpers');

function admin(businessId) {
  return { role: 'business_admin', businessId, userId: 'admin-1' };
}

function setup() {
  const db = freshDb();
  const router = createFakeRouter();
  registerProductRoutes(router, { getDb: () => db });
  return { db, router };
}

test('POST /products-activities → 201, then GET /products-activities/:id → 200', async () => {
  const { router, db } = setup();
  const businessId = insertBusiness(db);

  const created = await router.request('post', '/products-activities', {
    auth: admin(businessId),
    body: { external_ref: 'X', name: 'AA', kind: 'product', default_metric: 'txn_value', default_unit: 'inr' },
  });
  assert.equal(created.statusCode, 201);
  assert.equal(created.body.external_ref, 'X');

  const fetched = await router.request('get', `/products-activities/${created.body.id}`, { auth: admin(businessId) });
  assert.equal(fetched.statusCode, 200);
  assert.equal(fetched.body.id, created.body.id);
});

test('GET /products-activities/:id for another Business → 404 (not 403)', async () => {
  const { router, db } = setup();
  const b1 = insertBusiness(db);
  const b2 = insertBusiness(db);
  const created = await router.request('post', '/products-activities', {
    auth: admin(b1),
    body: { external_ref: 'X', name: 'AA', kind: 'product', default_metric: 'txn_value', default_unit: 'inr' },
  });
  const res = await router.request('get', `/products-activities/${created.body.id}`, { auth: admin(b2) });
  assert.equal(res.statusCode, 404);
  assert.equal(res.body.error.code, 'not_found');
});

test('POST /products-activities with bad payload → 422 with field_errors', async () => {
  const { router, db } = setup();
  const businessId = insertBusiness(db);
  const res = await router.request('post', '/products-activities', { auth: admin(businessId), body: { name: 'AA' } });
  assert.equal(res.statusCode, 422);
  assert.ok(res.body.error.field_errors.length > 0);
});

test('PATCH then DELETE flow', async () => {
  const { router, db } = setup();
  const businessId = insertBusiness(db);
  const created = await router.request('post', '/products-activities', {
    auth: admin(businessId),
    body: { external_ref: 'X', name: 'Old', kind: 'product', default_metric: 'txn_value', default_unit: 'inr' },
  });

  const patched = await router.request('patch', `/products-activities/${created.body.id}`, {
    auth: admin(businessId),
    body: { name: 'New' },
  });
  assert.equal(patched.statusCode, 200);
  assert.equal(patched.body.name, 'New');

  const deleted = await router.request('delete', `/products-activities/${created.body.id}`, { auth: admin(businessId) });
  assert.equal(deleted.statusCode, 200);
  assert.equal(deleted.body.is_active, false);

  const afterDelete = await router.request('get', `/products-activities/${created.body.id}`, { auth: admin(businessId) });
  assert.equal(afterDelete.statusCode, 404);
});

test('GET /products-activities/by-ref/:external_ref', async () => {
  const { router, db } = setup();
  const businessId = insertBusiness(db);
  await router.request('post', '/products-activities', {
    auth: admin(businessId),
    body: { external_ref: 'REF-1', name: 'AA', kind: 'product', default_metric: 'txn_value', default_unit: 'inr' },
  });
  const res = await router.request('get', '/products-activities/by-ref/REF-1', { auth: admin(businessId) });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.external_ref, 'REF-1');
});

test('bulk-upload → stage, list rows, commit — full route-level flow', async () => {
  const { router, db } = setup();
  const businessId = insertBusiness(db);
  const csv = Buffer.from(
    ['external_ref,name,kind,default_metric,default_unit', 'P1,AA,product,txn_value,inr', 'P2,BB,bad-kind,txn_value,inr'].join('\n'),
    'utf8'
  );

  const staged = await router.request('post', '/products-activities/bulk-upload', {
    auth: admin(businessId),
    file: { originalname: 'products.csv', buffer: csv },
  });
  assert.equal(staged.statusCode, 202);
  assert.ok(staged.headers.Location.startsWith('/api/v1/imports/'));
  const batchId = staged.body.import_batch.id;
  assert.equal(staged.body.import_batch.valid_rows, 1);
  assert.equal(staged.body.import_batch.failed_rows, 1);

  const rows = await router.request('get', `/imports/${batchId}/rows`, { auth: admin(businessId) });
  assert.equal(rows.statusCode, 200);
  assert.equal(rows.body.data.length, 2);

  const committed = await router.request('post', `/imports/${batchId}/commit`, { auth: admin(businessId), body: {} });
  assert.equal(committed.statusCode, 202);
  assert.equal(committed.body.job.result.committed, 1);
  assert.equal(committed.body.job.result.batch_status, 'committed');

  const list = await router.request('get', '/products-activities', { auth: admin(businessId) });
  assert.equal(list.statusCode, 200);
  assert.equal(list.body.data.length, 1);
});

test('DELETE /imports/:batchId discards an uncommitted batch', async () => {
  const { router, db } = setup();
  const businessId = insertBusiness(db);
  const csv = Buffer.from(['external_ref,name,kind,default_metric,default_unit', 'P1,AA,product,txn_value,inr'].join('\n'), 'utf8');
  const staged = await router.request('post', '/products-activities/bulk-upload', {
    auth: admin(businessId),
    file: { originalname: 'p.csv', buffer: csv },
  });
  const batchId = staged.body.import_batch.id;

  const discarded = await router.request('delete', `/imports/${batchId}`, { auth: admin(businessId) });
  assert.equal(discarded.statusCode, 204);

  const afterDiscard = await router.request('get', `/imports/${batchId}`, { auth: admin(businessId) });
  assert.equal(afterDiscard.statusCode, 404);
});

test('bulk-upload without a file → 400', async () => {
  const { router, db } = setup();
  const businessId = insertBusiness(db);
  const res = await router.request('post', '/products-activities/bulk-upload', { auth: admin(businessId), body: {} });
  assert.equal(res.statusCode, 400);
});
