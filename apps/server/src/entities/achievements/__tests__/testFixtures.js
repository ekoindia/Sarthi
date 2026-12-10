'use strict';

// Self-contained fixture builders for Achievements tests. Business/MicroEntrepreneur/
// Goal CRUD are owned by other parallel tracks, so — like
// apps/server/src/entities/businesses (isolation note in its own files) — this seeds the
// shared schema directly via SQL rather than importing another track's module, keeping
// this entity buildable/testable in isolation.

const crypto = require('node:crypto');
const { openDb } = require('../db');

function freshDb() {
  return openDb(':memory:');
}

function uid(prefix) {
  return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
}

function insertBusiness(db, overrides = {}) {
  const id = overrides.id || uid('biz');
  const now = overrides.now || Date.now();
  db.prepare(
    `INSERT INTO business (
      id, external_ref, name, status, default_currency, default_timezone, default_locale,
      default_channels_allowed, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, 'active', 'INR', 'Asia/Kolkata', 'en-IN', '[]', ?, 'seed', ?, 'seed')`
  ).run(id, overrides.external_ref || id, overrides.name || 'Test Business', now, now);
  return id;
}

function insertMicroEntrepreneur(db, businessId, overrides = {}) {
  const id = overrides.id || uid('me');
  const now = overrides.now || Date.now();
  db.prepare(
    `INSERT INTO micro_entrepreneur (
      id, business_id, external_ref, full_name, status, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, 'active', ?, 'seed', ?, 'seed')`
  ).run(id, businessId, overrides.external_ref || id, overrides.full_name || 'Test ME', now, now);
  return id;
}

function insertProductActivity(db, businessId, overrides = {}) {
  const id = overrides.id || uid('pa');
  const now = overrides.now || Date.now();
  db.prepare(
    `INSERT INTO product_activity (
      id, business_id, external_ref, name, kind, default_metric, default_unit, is_active,
      created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, 'seed', ?, 'seed')`
  ).run(
    id,
    businessId,
    overrides.external_ref || id,
    overrides.name || 'Test Product',
    overrides.kind || 'product',
    overrides.default_metric || 'txn_value',
    overrides.default_unit || 'inr',
    now,
    now
  );
  return id;
}

// `opts.goal_type`: 'monthly_recurring' (default) or 'one_time'.
function insertGoal(db, businessId, microEntrepreneurId, productActivityId, overrides = {}) {
  const id = overrides.id || uid('goal');
  const now = overrides.now || Date.now();
  const goalType = overrides.goal_type || 'monthly_recurring';
  db.prepare(
    `INSERT INTO goal (
      id, business_id, external_ref, micro_entrepreneur_id, product_activity_id, title,
      goal_type, metric, target_value, unit, direction, period, due_date, starts_on,
      status, baseline_value, current_period_start, current_period_end,
      created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'seed', ?, 'seed')`
  ).run(
    id,
    businessId,
    overrides.external_ref || id,
    microEntrepreneurId,
    productActivityId,
    overrides.title || 'Test Goal',
    goalType,
    overrides.metric || 'txn_value',
    overrides.target_value ?? 1000,
    overrides.unit || 'inr',
    overrides.direction || 'increase',
    goalType === 'monthly_recurring' ? overrides.period || 'monthly' : null,
    goalType === 'one_time' ? overrides.due_date || '2099-12-31' : null,
    overrides.starts_on || '2020-01-01',
    overrides.status || 'active',
    overrides.baseline_value ?? null,
    overrides.current_period_start ?? null,
    overrides.current_period_end ?? null,
    now,
    now
  );
  return id;
}

// Full stack: business + ME + product/activity + goal, all consistent, returning ids.
function seedGoalStack(db, overrides = {}) {
  const businessId = insertBusiness(db, overrides.business);
  const microEntrepreneurId = insertMicroEntrepreneur(db, businessId, overrides.microEntrepreneur);
  const productActivityId = insertProductActivity(db, businessId, overrides.productActivity);
  const goalId = insertGoal(db, businessId, microEntrepreneurId, productActivityId, overrides.goal);
  return { businessId, microEntrepreneurId, productActivityId, goalId };
}

function insertProgressEvent(db, overrides = {}) {
  const id = overrides.id || uid('pe');
  const now = overrides.now || Date.now();
  db.prepare(
    `INSERT INTO progress_event (
      id, business_id, external_ref, goal_id, micro_entrepreneur_id, occurred_on,
      recorded_at, value, value_kind, unit, period_key, source, note, superseded_at,
      created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'seed', ?, 'seed')`
  ).run(
    id,
    overrides.business_id,
    overrides.external_ref ?? null,
    overrides.goal_id,
    overrides.micro_entrepreneur_id,
    overrides.occurred_on,
    now,
    overrides.value,
    overrides.value_kind || 'delta',
    overrides.unit || 'inr',
    overrides.period_key,
    overrides.source || 'manual',
    overrides.note ?? null,
    overrides.superseded_at ?? null,
    now,
    now
  );
  return id;
}

const OPERATOR = { role: 'operator', businessId: null, userId: 'op-tester' };
function admin(businessId) {
  return { role: 'business_admin', businessId, userId: 'admin-tester' };
}

module.exports = {
  freshDb,
  uid,
  insertBusiness,
  insertMicroEntrepreneur,
  insertProductActivity,
  insertGoal,
  seedGoalStack,
  insertProgressEvent,
  OPERATOR,
  admin,
};
