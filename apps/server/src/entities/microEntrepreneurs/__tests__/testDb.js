'use strict';

const { getDb } = require('../db');

let seq = 0;
function id(prefix) {
  seq += 1;
  return `${prefix}_${seq}`;
}

function freshDb() {
  return getDb(':memory:');
}

function insertBusiness(db, overrides = {}) {
  const bid = overrides.id || id('biz');
  db.prepare(
    `INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, ?, 1, 'test', 1, 'test')`
  ).run(bid, overrides.external_ref || bid, overrides.name || 'Test Business');
  return bid;
}

// Minimal ProductActivity, needed only as a Goal FK target (this track does not own
// Products/Activities — see testFixtures.js precedent in the achievements track).
function insertProductActivity(db, businessId, overrides = {}) {
  const paId = overrides.id || id('pa');
  db.prepare(
    `INSERT INTO product_activity
       (id, business_id, external_ref, name, kind, default_metric, default_unit, is_active,
        created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, ?, ?, 'product', 'txn_value', 'inr', 1, 1, 'test', 1, 'test')`
  ).run(paId, businessId, overrides.external_ref || paId, overrides.name || 'Test Product');
  return paId;
}

// Minimal Goal referencing a given Micro-entrepreneur, needed only to exercise
// `activeGoalCountFor` (this track does not own Goals CRUD — dependent-count data only).
function insertGoal(db, businessId, meId, overrides = {}) {
  const goalId = overrides.id || id('goal');
  const productActivityId = insertProductActivity(db, businessId);
  db.prepare(
    `INSERT INTO goal
       (id, business_id, external_ref, micro_entrepreneur_id, product_activity_id, title,
        goal_type, metric, target_value, unit, direction, period, starts_on, status,
        created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, 'monthly_recurring', 'txn_value', 1000, 'inr', 'increase',
             'monthly', '2020-01-01', ?, 1, 'test', 1, 'test')`
  ).run(goalId, businessId, overrides.external_ref || goalId, meId, productActivityId, overrides.title || 'Test Goal', overrides.status || 'active');
  return goalId;
}

module.exports = { freshDb, insertBusiness, insertProductActivity, insertGoal, id };
