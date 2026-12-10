'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const repo = require('../repository');
const { freshDb, insertBusiness } = require('./helpers');

test('insert + findById round-trips and shapes the API response', () => {
  const db = freshDb();
  const businessId = insertBusiness(db);
  const row = repo.insert(
    db,
    {
      business_id: businessId,
      external_ref: 'AEPS',
      name: 'AePS Cash-out',
      kind: 'product',
      default_metric: 'txn_value',
      default_unit: 'inr',
      description: null,
      is_active: true,
    },
    'tester',
    1_000
  );
  const api = repo.toApiShape(row);
  assert.equal(api.business_id, businessId);
  assert.equal(api.external_ref, 'AEPS');
  assert.equal(api.is_active, true);
  assert.equal(api.created_at, new Date(1000).toISOString());

  const found = repo.findById(db, row.id);
  assert.equal(found.id, row.id);
});

test('external_ref is unique within a Business (DB-level UNIQUE constraint)', () => {
  const db = freshDb();
  const businessId = insertBusiness(db);
  repo.insert(
    db,
    { business_id: businessId, external_ref: 'DUP', name: 'AA', kind: 'product', default_metric: 'txn_value', default_unit: 'inr' },
    'tester',
    1
  );
  assert.throws(() => {
    repo.insert(
      db,
      { business_id: businessId, external_ref: 'DUP', name: 'BB', kind: 'activity', default_metric: 'txn_count', default_unit: 'count' },
      'tester',
      2
    );
  });
});

test('updateById applies only the given columns (merge patch)', () => {
  const db = freshDb();
  const businessId = insertBusiness(db);
  const row = repo.insert(
    db,
    { business_id: businessId, external_ref: 'X', name: 'Old', kind: 'product', default_metric: 'txn_value', default_unit: 'inr' },
    'tester',
    1
  );
  const updated = repo.updateById(db, row.id, { name: 'New' }, 'tester2', 2);
  assert.equal(updated.name, 'New');
  assert.equal(updated.kind, 'product'); // untouched
  assert.equal(updated.updated_by, 'tester2');
});

test('softDeleteById sets is_active=false and deleted_at, excluding it from findById/list', () => {
  const db = freshDb();
  const businessId = insertBusiness(db);
  const row = repo.insert(
    db,
    { business_id: businessId, external_ref: 'X', name: 'AA', kind: 'product', default_metric: 'txn_value', default_unit: 'inr' },
    'tester',
    1
  );
  repo.softDeleteById(db, row.id, 'tester', 2);
  assert.equal(repo.findById(db, row.id), null);
  const { data } = repo.list(db, { businessIds: [businessId] });
  assert.equal(data.length, 0);
});

test('upsert inserts when external_ref is new, updates when it already exists', () => {
  const db = freshDb();
  const businessId = insertBusiness(db);
  const first = repo.upsert(
    db,
    businessId,
    { external_ref: 'X', name: 'First', kind: 'product', default_metric: 'txn_value', default_unit: 'inr', is_active: true },
    'tester',
    1
  );
  assert.equal(first.wasInsert, true);

  const second = repo.upsert(
    db,
    businessId,
    { external_ref: 'X', name: 'Second' },
    'tester',
    2
  );
  assert.equal(second.wasInsert, false);
  assert.equal(second.row.name, 'Second');
  assert.equal(second.row.kind, 'product'); // unspecified field unchanged
  assert.equal(second.row.id, first.row.id);
});

test('list: filters by kind, is_active, q, and paginates with a stable cursor', () => {
  const db = freshDb();
  const businessId = insertBusiness(db);
  for (let i = 0; i < 5; i += 1) {
    repo.insert(
      db,
      {
        business_id: businessId,
        external_ref: `P${i}`,
        name: `Product ${i}`,
        kind: i % 2 === 0 ? 'product' : 'activity',
        default_metric: 'txn_value',
        default_unit: 'inr',
        is_active: true,
      },
      'tester',
      1000 + i
    );
  }

  const products = repo.list(db, { businessIds: [businessId], kind: 'product', limit: 50 });
  assert.equal(products.data.length, 3);
  assert.equal(products.totalCount, 3);

  const page1 = repo.list(db, { businessIds: [businessId], limit: 2 });
  assert.equal(page1.data.length, 2);
  assert.ok(page1.nextCursor);
  assert.equal(page1.totalCount, 5);

  const page2 = repo.list(db, { businessIds: [businessId], limit: 2, cursor: page1.nextCursor });
  assert.equal(page2.data.length, 2);
  assert.notEqual(page2.data[0].id, page1.data[0].id);

  const searched = repo.list(db, { businessIds: [businessId], q: 'Product 4' });
  assert.equal(searched.data.length, 1);
  assert.equal(searched.data[0].external_ref, 'P4');
});

test('list scoped to businessIds never leaks another Business’s rows', () => {
  const db = freshDb();
  const b1 = insertBusiness(db, { external_ref: 'B1' });
  const b2 = insertBusiness(db, { external_ref: 'B2' });
  repo.insert(db, { business_id: b1, external_ref: 'X', name: 'AA', kind: 'product', default_metric: 'txn_value', default_unit: 'inr' }, 'tester', 1);
  repo.insert(db, { business_id: b2, external_ref: 'X', name: 'AA', kind: 'product', default_metric: 'txn_value', default_unit: 'inr' }, 'tester', 2);

  const { data } = repo.list(db, { businessIds: [b1] });
  assert.equal(data.length, 1);
  assert.equal(data[0].business_id, b1);
});
