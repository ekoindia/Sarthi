'use strict';

// Shared test fixtures for the Jobs entity — same "seed with raw inserts against the
// shared migration schema" approach as entities/goals/__tests__/helpers.js.

const crypto = require('node:crypto');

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
    `INSERT INTO micro_entrepreneur (id, business_id, external_ref, full_name, phone_e164, email, status, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'seed', ?, 'seed')`
  ).run(
    id,
    businessId,
    overrides.external_ref || `ME-${id.slice(0, 8)}`,
    overrides.full_name || 'Rekha Sharma',
    overrides.phone_e164 || '+919800000000',
    overrides.email || 'rekha@example.com',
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

// A minimal active goal, with `progress_updated_at` set far enough in the past that
// the internal data source's computed `days_inactive` clears a `> 7` condition.
function seedGoal(db, businessId, meId, paId, overrides = {}) {
  const id = overrides.id || crypto.randomUUID();
  const now = Date.now();
  const staleDays = overrides.daysInactive ?? 10;
  const progressUpdatedAt = now - staleDays * 24 * 60 * 60 * 1000;
  db.prepare(
    `INSERT INTO goal (
      id, business_id, external_ref, micro_entrepreneur_id, product_activity_id, title,
      goal_type, metric, target_value, unit, direction, due_date, starts_on, status,
      current_period_start, current_period_end, progress_value, progress_pct, pace_status,
      progress_updated_at, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, ?, ?, 'one_time', 'txn_value', 100, 'inr', 'increase', '2099-01-01', ?, 'active', ?, ?, 0, 0, 'at_risk', ?, ?, 'seed', ?, 'seed')`
  ).run(
    id,
    businessId,
    overrides.external_ref || `G-${id.slice(0, 8)}`,
    meId,
    paId,
    overrides.title || 'Reach sales target',
    overrides.starts_on || '2020-01-01',
    overrides.starts_on || '2020-01-01',
    '2099-01-01',
    progressUpdatedAt,
    now - staleDays * 24 * 60 * 60 * 1000,
    now
  );
  return id;
}

module.exports = {
  seedCallDay, seedBusiness, seedMicroEntrepreneur, seedProductActivity, seedGoal };

/** A calling day the way TARA stores it now: a campaign of kind 'login_day' with one campaign_day carrying the call status. Returns the day id. */
function seedCallDay(db, { id, businessId, circle = 'Patna', loginDate = '2026-10-20', callDate = '2026-10-20', schemeText = 'x', status = 'calling', createdBy = 'op', createdAt = 1, updatedAt = 1 }) {
  const campaign = `ld-${id}`;
  db.prepare("INSERT INTO campaign (id, business_id, name, circle, dates, channels, status, created_by, created_at, kind) VALUES (?, ?, ?, ?, ?, '[\"ai_call\"]', 'active', ?, ?, 'login_day')").run(campaign, businessId, `Login Day - ${circle} ${callDate}`, circle, JSON.stringify([callDate]), createdBy, createdAt);
  db.prepare('INSERT INTO campaign_day (id, campaign_id, date, call_status, call_text, login_date, call_created_by, call_created_at, call_updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(id, campaign, callDate, status, schemeText, loginDate, createdBy, createdAt, updatedAt);
  return id;
}
