'use strict';

// Self-contained DB bootstrap for the Products/Activities CRUD track.
//
// This app has no root package.json / app-shell yet (each track ships self-contained,
// same pattern as web/src/features/entities and migrations/tests): rather than assume a
// shared `config`/`db` module that doesn't exist, this mirrors the runner contract in
// docs/capabilities/database.md using node's built-in `node:sqlite` (no npm install
// required — matches migrations/tests/helpers.js's precedent) instead of better-sqlite3.
// When the app-shell lands, this should be replaced by requiring the shared db module;
// until then every entity track's own db.js applies the exact same migrations/ files
// against the exact same data/app.db, and the `_migrations` ledger keeps that idempotent
// no matter which track's boot code runs first.

const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.join(__dirname, '..', '..', '..', '..');
const MIGRATIONS_DIR = path.join(REPO_ROOT, 'migrations');
const DEFAULT_DB_FILE = process.env.DATABASE_FILE || path.join(REPO_ROOT, 'data', 'app.db');

let _db = null;

function listMigrationFiles() {
  return fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();
}

function migrate(db) {
  db.exec('CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)');
  const done = new Set(db.prepare('SELECT name FROM _migrations').all().map((r) => r.name));
  const record = db.prepare('INSERT INTO _migrations (name, applied_at) VALUES (?, ?)');
  for (const file of listMigrationFiles()) {
    if (done.has(file)) continue;
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
    // a migration that rebuilds tables other tables point at runs with foreign keys off (SQLite's documented way); it is checked before it commits
    const fkOff = /^--\s*foreign_keys:\s*off/im.test(sql);
    if (fkOff) db.exec('PRAGMA foreign_keys = OFF');
    db.exec('BEGIN');
    try {
      db.exec(sql);
      if (fkOff) {
        const bad = db.prepare('PRAGMA foreign_key_check').all();
        if (bad.length) throw new Error(`${bad.length} row(s) point at something that does not exist, e.g. ${JSON.stringify(bad.slice(0, 3))}`);
      }
      record.run(file, Date.now());
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw new Error(`migration ${file} failed: ${err.message}`);
    } finally {
      if (fkOff) db.exec('PRAGMA foreign_keys = ON');
    }
  }
}

// dbFile: pass ':memory:' (or omit and set DATABASE_FILE) for tests; defaults to the
// shared on-disk app database used at runtime.
function openDb(dbFile) {
  const target = dbFile || DEFAULT_DB_FILE;
  if (target !== ':memory:') fs.mkdirSync(path.dirname(target), { recursive: true });
  const db = new DatabaseSync(target);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db);
  return db;
}

// Singleton accessor for runtime use; call once on boot (or let the first request
// lazily open it). Tests should use openDb(':memory:') directly instead, so each test
// gets an isolated database.
function getDb() {
  if (!_db) _db = openDb();
  return _db;
}

function closeDb() {
  if (_db) {
    _db.close();
    _db = null;
  }
}

module.exports = { getDb, openDb, closeDb, MIGRATIONS_DIR, DEFAULT_DB_FILE };
