'use strict';

// Shared test fixtures for the audit module. Opens a real in-memory SQLite db with the
// actual numbered migrations applied (so tests run against the real 0008_user_audit_log
// schema, triggers, and CHECK constraints — not a hand-rolled table) and foreign keys ON,
// then seeds the minimum business rows the audit table's business_id FK needs.

const { DatabaseSync } = require('node:sqlite');
const { migrate } = require('../../db');

function seedBusiness(db, id, externalRef) {
  const now = 1_700_000_000_000;
  db.prepare(
    `INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(id, externalRef, `Business ${id}`, now, 'system:test', now, 'system:test');
}

// Opens a migrated in-memory db and seeds two businesses (biz_a, biz_b) so audit rows for
// either satisfy the FK. Tests that need more can call seedBusiness themselves.
function openTestDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db);
  seedBusiness(db, 'biz_a', 'BIZ_A');
  seedBusiness(db, 'biz_b', 'BIZ_B');
  return db;
}

// A valid append record for `businessId`, overridable per call.
function auditRecord(businessId, overrides = {}) {
  return {
    businessId,
    actorUserId: 'u_admin_1',
    actorRole: 'business_admin',
    entityId: 'u_target_1',
    entityType: 'user',
    action: 'create',
    changes: { role: { old: null, new: 'standard_user' }, status: { old: null, new: 'active' } },
    ...overrides,
  };
}

module.exports = { openTestDb, seedBusiness, auditRecord };
