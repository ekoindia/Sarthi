'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { openDb } = require('../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur } = require('../../entities/jobs/__tests__/helpers');
const dashboard = require('..');

function seedAction(
  db,
  {
    businessId,
    meId,
    checkpointDays = 7,
    daysInactive = 7,
    escalated = 0,
    action = 'messaged',
    detail = null,
    createdAt,
  }
) {
  const id = crypto.randomUUID();
  const now = createdAt || Date.now();
  db.prepare(
    `INSERT INTO csp_inactivity_action (
      id, business_id, micro_entrepreneur_id, checkpoint_days, days_inactive, action, detail, escalated, created_at, created_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'seed')`
  ).run(id, businessId, meId, checkpointDays, daysInactive, action, detail, escalated ? 1 : 0, now);
  return id;
}

function setup(db) {
  const businessId = seedBusiness(db);
  const actor = { role: 'business_admin', userId: 'admin-1', businessId };
  const meId = seedMicroEntrepreneur(db, businessId, { full_name: 'Abhimanyu Kumar Singh' });
  return { businessId, actor, meId };
}

const DAY = '2026-08-27';
const DAY_MS = Date.parse(`${DAY}T12:00:00.000Z`);

test('getEyesInactivitySummary counts real rows for the given day, split by real outcome, plus escalated count', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId } = setup(db);
  const meId2 = seedMicroEntrepreneur(db, businessId, { full_name: 'Second CSP' });
  const meId3 = seedMicroEntrepreneur(db, businessId, { full_name: 'Third CSP' });
  const meId4 = seedMicroEntrepreneur(db, businessId, { full_name: 'Fourth CSP' });

  seedAction(db, { businessId, meId, action: 'messaged', createdAt: DAY_MS });
  seedAction(db, { businessId, meId: meId2, action: 'messaged', escalated: 1, checkpointDays: 30, createdAt: DAY_MS });
  seedAction(db, { businessId, meId: meId3, action: 'skipped_no_consent', createdAt: DAY_MS });
  seedAction(db, { businessId, meId: meId4, action: 'send_failed', createdAt: DAY_MS });

  const result = dashboard.getEyesInactivitySummary(db, actor, { date: DAY });
  assert.equal(result.dispatched, 4);
  assert.equal(result.messaged, 2);
  assert.equal(result.skipped, 1);
  assert.equal(result.failed, 1);
  assert.equal(result.escalated, 1);
  assert.equal(result.date, DAY);
});

test('getEyesInactivitySummary only counts the requested day, not other days', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId } = setup(db);
  seedAction(db, { businessId, meId, action: 'messaged', createdAt: Date.parse('2026-08-26T12:00:00.000Z') });
  seedAction(db, { businessId, meId, action: 'send_failed', createdAt: DAY_MS });

  const result = dashboard.getEyesInactivitySummary(db, actor, { date: DAY });
  assert.equal(result.dispatched, 1);
  assert.equal(result.failed, 1);
  assert.equal(result.messaged, 0);
});

test('getEyesInactivityLog returns real per-CSP rows with recipient, checkpoint/days-inactive figures and escalation flag', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId } = setup(db);
  seedAction(db, { businessId, meId, checkpointDays: 15, daysInactive: 16, escalated: 0, action: 'messaged', createdAt: DAY_MS });

  const result = dashboard.getEyesInactivityLog(db, actor, { date: DAY });
  assert.equal(result.data.length, 1);
  const row = result.data[0];
  assert.equal(row.checkpoint_days, 15);
  assert.equal(row.days_inactive, 16);
  assert.equal(row.escalated, false);
  assert.equal(row.action, 'messaged');
  assert.equal(row.recipient.name, 'Abhimanyu Kumar Singh');
  assert.ok(row.dispatched_at);
});

test('getEyesInactivityLog filters by status and by checkpoint', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId } = setup(db);
  seedAction(db, { businessId, meId, checkpointDays: 3, action: 'messaged', createdAt: DAY_MS });
  const meId2 = seedMicroEntrepreneur(db, businessId, { full_name: 'Failed CSP' });
  seedAction(db, { businessId, meId: meId2, checkpointDays: 90, action: 'send_failed', detail: 'smtp timeout', createdAt: DAY_MS });

  const byStatus = dashboard.getEyesInactivityLog(db, actor, { date: DAY, status: 'send_failed' });
  assert.equal(byStatus.data.length, 1);
  assert.equal(byStatus.data[0].recipient.name, 'Failed CSP');
  assert.equal(byStatus.data[0].detail, 'smtp timeout');

  const byCheckpoint = dashboard.getEyesInactivityLog(db, actor, { date: DAY, checkpoint: 3 });
  assert.equal(byCheckpoint.data.length, 1);
  assert.equal(byCheckpoint.data[0].recipient.name, 'Abhimanyu Kumar Singh');
});

test('getEyesInactivityLog searches by real CSP name', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId } = setup(db);
  seedAction(db, { businessId, meId, action: 'messaged', createdAt: DAY_MS });

  const found = dashboard.getEyesInactivityLog(db, actor, { date: DAY, q: 'Abhimanyu' });
  assert.equal(found.data.length, 1);
  const notFound = dashboard.getEyesInactivityLog(db, actor, { date: DAY, q: 'Nobody' });
  assert.equal(notFound.data.length, 0);
});

test('a business_admin never sees another Business\'s E.Y.E.S inactivity activity', () => {
  const db = openDb(':memory:');
  const businessA = seedBusiness(db);
  const businessB = seedBusiness(db);
  const meA = seedMicroEntrepreneur(db, businessA, { full_name: 'InBusinessA' });
  const meB = seedMicroEntrepreneur(db, businessB, { full_name: 'InBusinessB' });
  seedAction(db, { businessId: businessA, meId: meA, action: 'messaged', createdAt: DAY_MS });
  seedAction(db, { businessId: businessB, meId: meB, action: 'messaged', createdAt: DAY_MS });

  const summary = dashboard.getEyesInactivitySummary(db, { role: 'business_admin', userId: 'admin-a', businessId: businessA }, { date: DAY });
  assert.equal(summary.dispatched, 1);

  const log = dashboard.getEyesInactivityLog(db, { role: 'business_admin', userId: 'admin-a', businessId: businessA }, { date: DAY });
  assert.equal(log.data.length, 1);
  assert.equal(log.data[0].recipient.name, 'InBusinessA');
});

test('an operator without a business_id gets a scope error, same as every other dashboard endpoint', () => {
  const db = openDb(':memory:');
  try {
    dashboard.getEyesInactivitySummary(db, { role: 'operator', userId: 'op-1' }, {});
    assert.fail('expected a scope error to throw');
  } catch (err) {
    assert.equal(err.code, 'business_scope_required');
  }
});
