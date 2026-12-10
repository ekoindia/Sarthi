'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur } = require('../../../entities/jobs/__tests__/helpers');
const feed = require('../feed');

function fixture() {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const mk = (ref, name, rm, phone) => {
    const id = seedMicroEntrepreneur(db, businessId, { external_ref: ref, full_name: name });
    db.prepare('UPDATE micro_entrepreneur SET rm_name = ?, phone_e164 = ? WHERE id = ?').run(rm, phone, id);
    return id;
  };
  const a = mk('A', 'Asha', 'Vandana', '919000000001');
  const b = mk('B', 'Bala', 'Vandana', null);
  const c = mk('C', 'Chand', 'Shiwani', '919000000003');
  return { db, businessId, a, b, c };
}

test('the hierarchy groups CSPs under their RM and flags who has no phone', () => {
  const { db, businessId } = fixture();
  const h = feed.hierarchy(db, businessId);
  assert.deepEqual(h.rms.map((r) => [r.rm, r.csp_count]), [['Shiwani', 1], ['Vandana', 2]]);
  assert.equal(h.rms[1].csps.find((c) => c.code === 'B').has_phone, false);
});

test('a fed message is queued for the chosen CSPs only, whole-RM picks work, and no-phone CSPs are not queued', () => {
  const { db, businessId, a, c } = fixture();
  const one = feed.createFeed(db, { businessId, message: 'Meeting at 5', meIds: [a, c] });
  assert.deepEqual([one.targets, one.queued, one.no_phone], [2, 2, 0]);
  const rm = feed.createFeed(db, { businessId, message: 'Vandana team', rms: ['Vandana'] });
  assert.deepEqual([rm.targets, rm.queued, rm.no_phone], [2, 1, 1]);
  assert.ok(feed.createFeed(db, { businessId, message: '', meIds: [a] }).error);
  assert.ok(feed.createFeed(db, { businessId, message: 'x', meIds: [] }).error);
});

test('export rows are handed over once each: a second claim returns nothing', () => {
  const { db, businessId, a, c } = fixture();
  feed.createFeed(db, { businessId, message: 'Meeting at 5', meIds: [a, c] });
  const rows = feed.claimFeedRows(db, businessId);
  assert.deepEqual(rows.map((r) => [r.name, r.phone, r.shape, r.message]).sort(), [['Asha', '919000000001', 'feed', 'Meeting at 5'], ['Chand', '919000000003', 'feed', 'Meeting at 5']]);
  assert.equal(feed.claimFeedRows(db, businessId).length, 0);
  const l = feed.listFeeds(db, businessId)[0];
  assert.deepEqual([l.queued, l.handed_off], [0, 2]);
});
