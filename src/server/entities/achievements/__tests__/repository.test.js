'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const repository = require('../repository');
const { freshDb, seedGoalStack, insertProgressEvent } = require('./testFixtures');

function goalRow(db, goalId) {
  return db.prepare('SELECT * FROM goal WHERE id = ?').get(goalId);
}

test('upsert: creates a new row on a fresh (goal_id, occurred_on) and recomputes the Goal rollup', () => {
  const db = freshDb();
  const now = Date.parse('2026-08-14T00:00:00Z');
  const { goalId } = seedGoalStack(db, { goal: { target_value: 1000, now } });
  const goal = goalRow(db, goalId);

  const { achievement, wasUpdate } = repository.upsert(
    db,
    goal,
    { occurred_on: '2026-08-10', value: 300, value_kind: 'delta', unit: 'inr', source: 'manual', period_key: '2026-08' },
    'op-1',
    now
  );

  assert.equal(wasUpdate, false);
  assert.equal(achievement.value, 300);
  assert.equal(goalRow(db, goalId).progress_value, 300);
});

test('upsert: re-posting the same (goal_id, occurred_on) updates in place, does not sum', () => {
  const db = freshDb();
  const now = Date.parse('2026-08-14T00:00:00Z');
  const { goalId } = seedGoalStack(db, { goal: { target_value: 1000, now } });
  const goal = goalRow(db, goalId);

  const first = repository.upsert(
    db,
    goal,
    { occurred_on: '2026-08-10', value: 300, value_kind: 'delta', unit: 'inr', source: 'manual', period_key: '2026-08' },
    'op-1',
    now
  );
  const second = repository.upsert(
    db,
    goal,
    { occurred_on: '2026-08-10', value: 500, value_kind: 'delta', unit: 'inr', source: 'manual', period_key: '2026-08' },
    'op-1',
    now + 1000
  );

  assert.equal(second.wasUpdate, true);
  assert.equal(second.achievement.id, first.achievement.id);
  assert.equal(second.achievement.value, 500);

  const all = db.prepare('SELECT COUNT(*) AS n FROM progress_event WHERE goal_id = ?').get(goalId);
  assert.equal(all.n, 1, 'no duplicate row is created for the same natural key');
  assert.equal(goalRow(db, goalId).progress_value, 500, 'rollup reflects the replaced value, not a sum');
});

test('patch: edits fields in place and recomputes the rollup', () => {
  const db = freshDb();
  const now = Date.parse('2026-08-14T00:00:00Z');
  const { goalId, businessId, microEntrepreneurId } = seedGoalStack(db, { goal: { target_value: 1000, now } });
  const id = insertProgressEvent(db, {
    business_id: businessId,
    goal_id: goalId,
    micro_entrepreneur_id: microEntrepreneurId,
    occurred_on: '2026-08-10',
    value: 300,
    period_key: '2026-08',
    now,
  });
  const existing = repository.findById(db, id);

  const updated = repository.patch(db, existing, { value: 450, note: 'adjusted' }, 'op-1', now + 1000);
  assert.equal(updated.value, 450);
  assert.equal(updated.note, 'adjusted');
  assert.equal(goalRow(db, goalId).progress_value, 450);
});

test('correct: supersedes the old row, inserts a new corrected row, and writes an audit log entry', () => {
  const db = freshDb();
  const now = Date.parse('2026-08-14T00:00:00Z');
  const { goalId, businessId, microEntrepreneurId } = seedGoalStack(db, { goal: { target_value: 1000, now } });
  const id = insertProgressEvent(db, {
    business_id: businessId,
    goal_id: goalId,
    micro_entrepreneur_id: microEntrepreneurId,
    occurred_on: '2026-06-10',
    value: 300,
    period_key: '2026-06',
    now,
  });
  const existing = repository.findById(db, id);

  const result = repository.correct(db, existing, 450, 'reconciliation', 'op-1', now + 1000);

  assert.equal(result.supersededEvent.id, id);
  assert.ok(result.supersededEvent.superseded_at);
  assert.notEqual(result.newEvent.id, id);
  assert.equal(result.newEvent.value, 450);
  assert.match(result.newEvent.note, /^\[correction:op-1\] reconciliation$/);

  const logRow = db.prepare('SELECT * FROM progress_event_correction_log WHERE id = ?').get(result.correctionLogId);
  assert.equal(logRow.superseded_event_id, id);
  assert.equal(logRow.new_event_id, result.newEvent.id);
  assert.equal(logRow.reason, 'reconciliation');
  // AC5 ("every correction is separately audit-logged with a mandatory reason") + §10
  // CC1 ("records who performed it and when") both depend on corrected_by/corrected_at
  // being populated on the log row itself, not just the reason — previously untested.
  assert.equal(logRow.corrected_by, 'op-1');
  assert.equal(logRow.corrected_at, now + 1000);

  // A correction on a closed period does not disturb the (unrelated, current-period)
  // Goal rollup columns — data-architecture §1.5.1's closing note.
  const before = goalRow(db, goalId);
  assert.equal(before.progress_value, 0);
});

test('list: filters by business/goal/micro_entrepreneur/date range and paginates with a stable cursor', () => {
  const db = freshDb();
  const now = Date.parse('2026-08-14T00:00:00Z');
  const stack = seedGoalStack(db, { goal: { target_value: 1000, now } });

  insertProgressEvent(db, { business_id: stack.businessId, goal_id: stack.goalId, micro_entrepreneur_id: stack.microEntrepreneurId, occurred_on: '2026-08-01', value: 10, period_key: '2026-08', now });
  insertProgressEvent(db, { business_id: stack.businessId, goal_id: stack.goalId, micro_entrepreneur_id: stack.microEntrepreneurId, occurred_on: '2026-08-05', value: 20, period_key: '2026-08', now: now + 10 });
  insertProgressEvent(db, { business_id: stack.businessId, goal_id: stack.goalId, micro_entrepreneur_id: stack.microEntrepreneurId, occurred_on: '2026-08-09', value: 30, period_key: '2026-08', now: now + 20 });

  const byBusiness = repository.list(db, { businessId: stack.businessId });
  assert.equal(byBusiness.totalCount, 3);

  const byRange = repository.list(db, { businessId: stack.businessId, occurredOnFrom: '2026-08-05', occurredOnTo: '2026-08-05' });
  assert.equal(byRange.data.length, 1);
  assert.equal(byRange.data[0].occurred_on, '2026-08-05');

  const page1 = repository.list(db, { businessId: stack.businessId, limit: 2 });
  assert.equal(page1.data.length, 2);
  assert.ok(page1.nextCursor);
  const page2 = repository.list(db, { businessId: stack.businessId, limit: 2, cursor: page1.nextCursor });
  assert.equal(page2.data.length, 1);
  assert.equal(page2.nextCursor, null);
});

test('list: excludes superseded rows by default', () => {
  const db = freshDb();
  const now = Date.parse('2026-08-14T00:00:00Z');
  const stack = seedGoalStack(db, { goal: { target_value: 1000, now } });
  insertProgressEvent(db, { business_id: stack.businessId, goal_id: stack.goalId, micro_entrepreneur_id: stack.microEntrepreneurId, occurred_on: '2026-06-01', value: 10, period_key: '2026-06', superseded_at: now, now });
  insertProgressEvent(db, { business_id: stack.businessId, goal_id: stack.goalId, micro_entrepreneur_id: stack.microEntrepreneurId, occurred_on: '2026-06-02', value: 20, period_key: '2026-06', now });

  const live = repository.list(db, { businessId: stack.businessId });
  assert.equal(live.totalCount, 1);
});

test('findByExternalRef and findLiveByNaturalKey resolve correctly', () => {
  const db = freshDb();
  const now = Date.parse('2026-08-14T00:00:00Z');
  const stack = seedGoalStack(db, { goal: { target_value: 1000, now } });
  const id = insertProgressEvent(db, {
    business_id: stack.businessId,
    goal_id: stack.goalId,
    micro_entrepreneur_id: stack.microEntrepreneurId,
    occurred_on: '2026-08-01',
    value: 10,
    period_key: '2026-08',
    external_ref: 'EXT-1',
    now,
  });

  assert.equal(repository.findByExternalRef(db, stack.businessId, 'EXT-1').id, id);
  assert.equal(repository.findByExternalRef(db, stack.businessId, 'NOPE'), null);
  assert.equal(repository.findLiveByNaturalKey(db, stack.goalId, '2026-08-01').id, id);
  assert.equal(repository.findLiveByNaturalKey(db, stack.goalId, '2026-09-01'), null);
});

test('findLaterLowerValue surfaces a backward-progress warning candidate', () => {
  const db = freshDb();
  const now = Date.parse('2026-08-14T00:00:00Z');
  const stack = seedGoalStack(db, { goal: { target_value: 1000, now } });
  insertProgressEvent(db, { business_id: stack.businessId, goal_id: stack.goalId, micro_entrepreneur_id: stack.microEntrepreneurId, occurred_on: '2026-08-10', value: 200, period_key: '2026-08', now });

  const later = repository.findLaterLowerValue(db, stack.goalId, '2026-08-05', 500);
  assert.equal(later.occurred_on, '2026-08-10');
  assert.equal(later.value, 200);

  assert.equal(repository.findLaterLowerValue(db, stack.goalId, '2026-08-05', 100), undefined);
});
