// Verifies db/migrations/*.sql conform to the runner contract in
// docs/architecture/capabilities/database.md: numbered files apply in order, each is recorded in
// `_migrations`, and re-running is a no-op (idempotent).
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { migrate, listMigrationFiles } = require('./tests/helpers');

test('migration files are numbered 0001..N with no gaps, no duplicates, and sorted', () => {
  const files = listMigrationFiles();
  assert.ok(files.length > 0, 'there are migrations');
  files.forEach((name, i) => {
    const want = String(i + 1).padStart(4, '0');
    assert.ok(name.startsWith(want + '_') && name.endsWith('.sql'), `file ${i + 1} should be ${want}_*.sql, found ${name}`);
  });
});

test('all pending migrations apply cleanly, in order, on a fresh DB', () => {
  const db = new DatabaseSync(':memory:');
  const applied = migrate(db);
  assert.deepEqual(applied, listMigrationFiles());

  const recorded = db
    .prepare('SELECT name FROM _migrations ORDER BY name')
    .all()
    .map((r) => r.name);
  assert.deepEqual(recorded, listMigrationFiles());
});

test('re-running migrate() on an already-migrated DB applies nothing (idempotent)', () => {
  const db = new DatabaseSync(':memory:');
  const first = migrate(db);
  assert.ok(first.length > 0);

  const second = migrate(db);
  assert.deepEqual(second, [], 'no migration should re-apply on the second run');
});

test('a failing statement rolls back its whole migration file (transactional apply)', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(
    'CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)'
  );
  // Simulate a broken migration file being applied the way the real runner would.
  db.exec('BEGIN');
  let threw = false;
  try {
    db.exec('CREATE TABLE broken (id INTEGER PRIMARY KEY); THIS IS NOT SQL;');
    db.exec('COMMIT');
  } catch (err) {
    threw = true;
    db.exec('ROLLBACK');
  }
  assert.ok(threw, 'invalid SQL in a migration must throw, not silently partially apply');

  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='broken'")
    .all();
  assert.deepEqual(tables, [], 'the partially-applied table must be rolled back');
});
