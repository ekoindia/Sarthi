// Test-only migration runner. Mirrors the contract in docs/architecture/capabilities/database.md
// (apply pending *.sql files in filename order, each in a transaction, record in
// `_migrations`, idempotent) but uses node's built-in node:sqlite instead of
// better-sqlite3, since this app has no npm project / dependency graph yet.
'use strict';

const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');

const MIGRATIONS_DIR = path.join(__dirname, '..');

function listMigrationFiles() {
  return fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();
}

function migrate(db) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)'
  );
  const done = new Set(
    db.prepare('SELECT name FROM _migrations').all().map((r) => r.name)
  );
  const applied = [];
  for (const file of listMigrationFiles()) {
    if (done.has(file)) continue;
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
    db.exec('BEGIN');
    try {
      db.exec(sql);
      db.prepare('INSERT INTO _migrations (name, applied_at) VALUES (?, ?)').run(
        file,
        1
      );
      db.exec('COMMIT');
      applied.push(file);
    } catch (err) {
      db.exec('ROLLBACK');
      throw new Error(`migration ${file} failed: ${err.message}`);
    }
  }
  return applied;
}

// Fresh in-memory DB with every migration applied, FKs on (matches getDb() in
// docs/architecture/capabilities/database.md).
function freshDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db);
  return db;
}

function tableColumns(db, table) {
  return db
    .prepare(`PRAGMA table_info(${table})`)
    .all()
    .map((r) => r.name);
}

let seq = 0;
function id(prefix) {
  seq += 1;
  return `${prefix}_${seq}`;
}

function insertBusiness(db, overrides = {}) {
  const bid = overrides.id || id('biz');
  db.prepare(
    `INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, ?, 1, 'test', 1, 'test')`
  ).run(bid, overrides.external_ref || bid, overrides.name || 'Test Business');
  return bid;
}

function insertMe(db, businessId, overrides = {}) {
  const meId = overrides.id || id('me');
  db.prepare(
    `INSERT INTO micro_entrepreneur
       (id, business_id, external_ref, full_name, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, ?, ?, 1, 'test', 1, 'test')`
  ).run(meId, businessId, overrides.external_ref || meId, overrides.full_name || 'Test ME');
  return meId;
}

function insertProduct(db, businessId, overrides = {}) {
  const pid = overrides.id || id('prod');
  db.prepare(
    `INSERT INTO product_activity
       (id, business_id, external_ref, name, kind, default_metric, default_unit,
        created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'test', 1, 'test')`
  ).run(
    pid,
    businessId,
    overrides.external_ref || pid,
    overrides.name || 'Test Product',
    overrides.kind || 'product',
    overrides.default_metric || 'txn_value',
    overrides.default_unit || 'inr'
  );
  return pid;
}

function baseGoalRow(businessId, meId, productId, overrides = {}) {
  return Object.assign(
    {
      id: id('goal'),
      business_id: businessId,
      external_ref: id('goalref'),
      micro_entrepreneur_id: meId,
      product_activity_id: productId,
      title: 'Test Goal',
      goal_type: 'monthly_recurring',
      metric: 'txn_value',
      target_value: 1000,
      unit: 'inr',
      direction: 'increase',
      period: 'monthly',
      due_date: null,
      starts_on: '2026-07-01',
      status: 'active',
    },
    overrides
  );
}

function insertGoal(db, row) {
  db.prepare(
    `INSERT INTO goal
       (id, business_id, external_ref, micro_entrepreneur_id, product_activity_id, title,
        goal_type, metric, target_value, unit, direction, period, due_date, starts_on,
        status, created_at, created_by, updated_at, updated_by)
     VALUES (@id, @business_id, @external_ref, @micro_entrepreneur_id, @product_activity_id,
        @title, @goal_type, @metric, @target_value, @unit, @direction, @period, @due_date,
        @starts_on, @status, 1, 'test', 1, 'test')`
  ).run(row);
  return row.id;
}

module.exports = {
  MIGRATIONS_DIR,
  listMigrationFiles,
  migrate,
  freshDb,
  tableColumns,
  id,
  insertBusiness,
  insertMe,
  insertProduct,
  baseGoalRow,
  insertGoal,
};
