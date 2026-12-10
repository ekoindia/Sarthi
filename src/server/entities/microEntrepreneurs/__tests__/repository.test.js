'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { freshDb, insertBusiness } = require('./testDb');
const repo = require('../repository');
const { validateCreate } = require('../domain/validation');

function makeRow(overrides = {}) {
  const { normalized } = validateCreate({ external_ref: 'ME-1', full_name: 'Rekha Sharma', ...overrides });
  return normalized;
}

test('create + findById round-trips all fields, including tags', () => {
  const db = freshDb();
  const bizId = insertBusiness(db);
  const normalized = makeRow({ tags: ['gold', 'vip'], phone_e164: '+919876543210', sms_opt_in: true });

  const created = repo.create(db, { businessId: bizId, normalized, actorId: 'tester' });
  assert.equal(created.external_ref, 'ME-1');
  assert.equal(created.full_name, 'Rekha Sharma');
  assert.equal(created.sms_opt_in, 1);
  assert.deepEqual(repo.tagsFor(db, created.id).sort(), ['gold', 'vip']);

  const fetched = repo.findById(db, created.id);
  assert.equal(fetched.id, created.id);
});

// functional-spec §2.5 AC5.
test('external_ref uniqueness is scoped per Business, not global', () => {
  const db = freshDb();
  const bizA = insertBusiness(db, { external_ref: 'A' });
  const bizB = insertBusiness(db, { external_ref: 'B' });
  const normalized = makeRow();

  repo.create(db, { businessId: bizA, normalized, actorId: 'tester' });
  assert.equal(repo.findByExternalRef(db, bizA, 'ME-1') !== null, true);
  assert.equal(repo.findByExternalRef(db, bizB, 'ME-1'), null);

  // Same external_ref, different business: must succeed (no unique-index collision).
  const created2 = repo.create(db, { businessId: bizB, normalized: makeRow(), actorId: 'tester' });
  assert.equal(created2.business_id, bizB);
});

test('update applies a partial patch and leaves other columns untouched', () => {
  const db = freshDb();
  const bizId = insertBusiness(db);
  const created = repo.create(db, { businessId: bizId, normalized: makeRow({ tier: 'Silver' }), actorId: 'tester' });

  const updated = repo.update(db, { existing: created, patch: { tier: 'Gold' }, actorId: 'tester2' });
  assert.equal(updated.tier, 'Gold');
  assert.equal(updated.full_name, 'Rekha Sharma');
  assert.equal(updated.updated_by, 'tester2');
});

test('update replaces tags only when tags is present in the patch', () => {
  const db = freshDb();
  const bizId = insertBusiness(db);
  const created = repo.create(db, { businessId: bizId, normalized: makeRow({ tags: ['a', 'b'] }), actorId: 'tester' });

  repo.update(db, { existing: created, patch: { tier: 'Gold' }, actorId: 'tester' });
  assert.deepEqual(repo.tagsFor(db, created.id).sort(), ['a', 'b']);

  repo.update(db, { existing: created, patch: { tags: ['c'] }, actorId: 'tester' });
  assert.deepEqual(repo.tagsFor(db, created.id), ['c']);
});

// functional-spec §2.5 AC4.
test('softDelete sets status=inactive and deleted_at, but the row remains readable', () => {
  const db = freshDb();
  const bizId = insertBusiness(db);
  const created = repo.create(db, { businessId: bizId, normalized: makeRow(), actorId: 'tester' });

  const deleted = repo.softDelete(db, { existing: created, actorId: 'tester' });
  assert.equal(deleted.status, 'inactive');
  assert.notEqual(deleted.deleted_at, null);
  assert.equal(repo.findById(db, created.id).id, created.id);
});

test('list: filters by business, status, tier, tags and paginates with a stable cursor', () => {
  const db = freshDb();
  const bizId = insertBusiness(db);
  const otherBiz = insertBusiness(db, { external_ref: 'OTHER' });

  for (let i = 0; i < 5; i++) {
    repo.create(db, {
      businessId: bizId,
      normalized: makeRow({ external_ref: `ME-${i}`, tier: i < 2 ? 'Gold' : 'Silver', tags: i === 0 ? ['vip'] : [] }),
      actorId: 'tester',
    });
  }
  repo.create(db, { businessId: otherBiz, normalized: makeRow({ external_ref: 'ME-OTHER' }), actorId: 'tester' });

  const page1 = repo.list(db, { businessIds: [bizId], limit: 2 });
  assert.equal(page1.rows.length, 2);
  assert.equal(page1.totalCount, 5);
  assert.notEqual(page1.nextCursor, null);

  const page2 = repo.list(db, { businessIds: [bizId], limit: 2, cursor: page1.nextCursor });
  assert.equal(page2.rows.length, 2);
  const seenIds = new Set([...page1.rows, ...page2.rows].map((r) => r.id));
  assert.equal(seenIds.size, 4); // no overlap between pages

  const goldOnly = repo.list(db, { businessIds: [bizId], tier: 'Gold' });
  assert.equal(goldOnly.totalCount, 2);

  const vipOnly = repo.list(db, { businessIds: [bizId], tags: ['vip'] });
  assert.equal(vipOnly.totalCount, 1);

  const otherOnly = repo.list(db, { businessIds: [otherBiz] });
  assert.equal(otherOnly.totalCount, 1);
});
