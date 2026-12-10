'use strict';

// Achievements (C2, ProgressEvent) entity module — self-contained DB bootstrap.
//
// This module owns only src/server/entities/achievements/** (parallel tracks own the
// rest of the repo, including any future shared `config`/`db` module). Until a
// shared bootstrap lands, this file implements the same migration-runner contract
// described in docs/capabilities/database.md itself, using Node's built-in
// `node:sqlite` (no external dependency available in this workspace — no root
// package.json/node_modules exists yet to npm-install better-sqlite3 into). This is
// the same pattern used by src/server/entities/businesses/db.js and
// src/server/entities/microEntrepreneurs/db.js — multiple entity modules
// independently running this same runner against the same DATABASE_FILE is safe:
// every migration file is idempotently recorded in `_migrations`, so whichever
// module boots first applies them and the rest no-op.

const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_DB_FILE = process.env.DATABASE_FILE || path.join('data', 'app.db');
const MIGRATIONS_DIR = path.join(process.cwd(), 'migrations');

let _db = null;

function migrate(db) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)'
  );
  const done = new Set(
    db.prepare('SELECT name FROM _migrations').all().map((r) => r.name)
  );
  const files = fs.existsSync(MIGRATIONS_DIR)
    ? fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()
    : [];
  const record = db.prepare('INSERT INTO _migrations (name, applied_at) VALUES (?, ?)');
  for (const file of files) {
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
        if (bad.length) throw new Error(`${file}: ${bad.length} row(s) point at something that does not exist, e.g. ${JSON.stringify(bad.slice(0, 3))}`);
      }
      record.run(file, Date.now());
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    } finally {
      if (fkOff) db.exec('PRAGMA foreign_keys = ON');
    }
  }
}

// Opens (and migrates) a fresh, independent connection to `file`. Used by tests to
// get an isolated database per test run; production code should use getDb().
function openDb(file) {
  if (file !== ':memory:') {
    fs.mkdirSync(path.dirname(file), { recursive: true });
  }
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db);
  return db;
}

// Process-wide singleton connection to the app's configured database file.
function getDb() {
  if (_db) return _db;
  _db = openDb(DEFAULT_DB_FILE);
  return _db;
}

function closeDb() {
  if (_db) {
    _db.close();
    _db = null;
  }
}

module.exports = { getDb, openDb, closeDb, DEFAULT_DB_FILE };
