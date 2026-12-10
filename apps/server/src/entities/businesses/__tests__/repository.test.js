'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../db');
const repository = require('../repository');
const validation = require('../validation');

function freshDb() {
  return openDb(':memory:');
}

function makeBusiness(db, overrides = {}) {
  const { value } = validation.validateCreate({
    external_ref: 'AEPS',
    name: 'Eko Trading',
    ...overrides,
  });
  return repository.create(db, value, 'operator-1');
}

test('create + findById round-trips all fields', () => {
  const db = freshDb();
  const created = makeBusiness(db);
  assert.equal(created.external_ref, 'AEPS');
  assert.equal(created.status, 'active');
  assert.equal(created.default_currency, 'INR');
  assert.equal(created.default_timezone, 'Asia/Kolkata');
  assert.deepEqual(created.default_channels_allowed, ['sms', 'whatsapp', 'email', 'call']);
  assert.equal(created.created_by, 'operator-1');

  const found = repository.findById(db, created.id);
  assert.deepEqual(found, created);
});

test('findByExternalRef finds an existing business, null for unknown ref', () => {
  const db = freshDb();
  const created = makeBusiness(db);
  assert.equal(repository.findByExternalRef(db, 'AEPS').id, created.id);
  assert.equal(repository.findByExternalRef(db, 'NOPE'), null);
});

test('list filters by status and q, and paginates with a stable cursor', () => {
  const db = freshDb();
  makeBusiness(db, { external_ref: 'AAA', name: 'Aaa Corp' });
  makeBusiness(db, { external_ref: 'BBB', name: 'Bbb Corp', status: 'suspended' });
  makeBusiness(db, { external_ref: 'CCC', name: 'Ccc Corp' });

  const active = repository.list(db, { status: 'active' });
  assert.equal(active.data.length, 2);
  assert.equal(active.totalCount, 2);

  const byName = repository.list(db, { q: 'Bbb' });
  assert.equal(byName.data.length, 1);
  assert.equal(byName.data[0].external_ref, 'BBB');

  const page1 = repository.list(db, { limit: 2 });
  assert.equal(page1.data.length, 2);
  assert.equal(page1.totalCount, 3);
  assert.ok(page1.nextCursor);

  const page2 = repository.list(db, { limit: 2, cursor: page1.nextCursor });
  assert.equal(page2.data.length, 1);
  assert.equal(page2.nextCursor, null);
});

test('update merges only provided columns and bumps updated_at/by', async () => {
  const db = freshDb();
  const created = makeBusiness(db);
  await new Promise((r) => setTimeout(r, 2));
  const updated = repository.update(db, created.id, { notes: 'hello' }, 'operator-2');
  assert.equal(updated.notes, 'hello');
  assert.equal(updated.name, created.name);
  assert.equal(updated.updated_by, 'operator-2');
  assert.notEqual(updated.updated_at, created.updated_at);
});

test('archive sets status to archived', () => {
  const db = freshDb();
  const created = makeBusiness(db);
  const archived = repository.archive(db, created.id, 'operator-1');
  assert.equal(archived.status, 'archived');
});

test('countDependents counts active MEs and Goals scoped to the business', () => {
  const db = freshDb();
  const created = makeBusiness(db);
  const now = Date.now();
  db.prepare(
    `INSERT INTO micro_entrepreneur (id, business_id, external_ref, full_name, status, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, ?, ?, 'active', ?, 'op', ?, 'op')`
  ).run('me-1', created.id, 'ME-1', 'Rekha', now, now);
  db.prepare(
    `INSERT INTO product_activity (id, business_id, external_ref, name, kind, default_metric, default_unit, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, ?, ?, 'product', 'txn_value', 'inr', ?, 'op', ?, 'op')`
  ).run('pa-1', created.id, 'PA-1', 'AePS', now, now);
  db.prepare(
    `INSERT INTO goal (id, business_id, external_ref, micro_entrepreneur_id, product_activity_id, title, goal_type, metric, target_value, unit, period, starts_on, status, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, 'Goal', 'monthly_recurring', 'txn_value', 50000, 'inr', 'monthly', '2026-08-01', 'active', ?, 'op', ?, 'op')`
  ).run('g-1', created.id, 'G-1', 'me-1', 'pa-1', now, now);

  const dependents = repository.countDependents(db, created.id);
  assert.deepEqual(dependents, { micro_entrepreneurs: 1, goals: 1 });
});
