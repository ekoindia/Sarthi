'use strict';

// Shared test fixtures. `business`, `micro_entrepreneur`, and `product_activity` are
// owned by other parallel tracks — this module only *reads* them (foreign-key
// references from `goal`), so tests seed them with raw inserts against the shared
// migration schema rather than importing another track's code.

const crypto = require('node:crypto');

function freshDb(openDb) {
  return openDb(':memory:');
}

function seedBusiness(db, overrides = {}) {
  const id = overrides.id || crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO business (id, external_ref, name, status, default_currency, default_timezone, default_locale, default_channels_allowed, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, ?, 'active', 'INR', 'Asia/Kolkata', 'en-IN', '["sms","whatsapp","email","call"]', ?, 'seed', ?, 'seed')`
  ).run(id, overrides.external_ref || `BIZ-${id.slice(0, 8)}`, overrides.name || 'Test Business', now, now);
  return id;
}

function seedMicroEntrepreneur(db, businessId, overrides = {}) {
  const id = overrides.id || crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO micro_entrepreneur (id, business_id, external_ref, full_name, status, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, 'seed', ?, 'seed')`
  ).run(
    id,
    businessId,
    overrides.external_ref || `ME-${id.slice(0, 8)}`,
    overrides.full_name || 'Rekha Sharma',
    overrides.status || 'active',
    now,
    now
  );
  return id;
}

function seedProductActivity(db, businessId, overrides = {}) {
  const id = overrides.id || crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO product_activity (id, business_id, external_ref, name, kind, default_metric, default_unit, is_active, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'seed', ?, 'seed')`
  ).run(
    id,
    businessId,
    overrides.external_ref || `PA-${id.slice(0, 8)}`,
    overrides.name || 'AePS Cash-out',
    overrides.kind || 'product',
    overrides.default_metric || 'txn_value',
    overrides.default_unit || 'inr',
    overrides.is_active === undefined ? 1 : overrides.is_active,
    now,
    now
  );
  return id;
}

module.exports = { freshDb, seedBusiness, seedMicroEntrepreneur, seedProductActivity };
