'use strict';

// Boot-time SQLite connection + migration runner for this track, following the
// contract in docs/capabilities/database.md. Uses Node's built-in `node:sqlite`
// instead of `better-sqlite3` since no npm project/package.json exists yet anywhere
// in this repo (see migrations/tests/helpers.js — the db-schema track's tests use the
// same substitution for the same reason). `migrations/*.sql` is the single source of
// schema truth; this file only ever reads and applies those files, never defines DDL.

const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_DB_FILE = process.env.DATABASE_FILE || path.join(process.cwd(), 'data', 'app.db');
const MIGRATIONS_DIR = path.join(__dirname, '..', '..', '..', '..', 'migrations');

function listMigrationFiles() {
  return fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();
}

// Applies every pending migration, in filename order, each in its own transaction.
// Idempotent via the `_migrations` table — already-applied files are skipped. Never
// edit an applied migration file; add a new numbered one instead (database.md rule 4).
function migrate(db) {
  db.exec('CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)');
  const done = new Set(db.prepare('SELECT name FROM _migrations').all().map((r) => r.name));
  const applied = [];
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
      db.prepare('INSERT INTO _migrations (name, applied_at) VALUES (?, ?)').run(file, Date.now());
      db.exec('COMMIT');
      applied.push(file);
    } catch (err) {
      db.exec('ROLLBACK');
      throw new Error(`migration ${file} failed: ${err.message}`);
    } finally {
      if (fkOff) db.exec('PRAGMA foreign_keys = ON');
    }
  }
  return applied;
}

let _db = null;

// Process-wide singleton, matching getDb() in docs/capabilities/database.md. Pass an
// explicit `file` (e.g. ':memory:') to get an independent, non-cached connection —
// used by tests so each test file/run gets a clean database.
function getDb(file) {
  if (!file) {
    if (_db) return _db;
    fs.mkdirSync(path.dirname(DEFAULT_DB_FILE), { recursive: true });
    _db = openDb(DEFAULT_DB_FILE);
    return _db;
  }
  return openDb(file);
}

function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA journal_mode = WAL');
  migrate(db);
  return db;
}

function closeDb() {
  if (_db) {
    _db.close();
    _db = null;
  }
}

module.exports = { getDb, closeDb, migrate, listMigrationFiles, MIGRATIONS_DIR };
