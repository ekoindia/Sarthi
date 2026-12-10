'use strict';

// Shared database bootstrap for the assembled app. Opens ONE node:sqlite connection
// and runs the numbered migrations in migrations/ (docs/capabilities/database.md).
// Every entity module accepts an injected db handle, so this single connection is
// passed to all of them — no per-module connection sprawl.

const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');
const { config } = require('./config');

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

function getDb() {
  if (_db) return _db;
  _db = openDb(config.databaseFile);
  return _db;
}

function closeDb() {
  if (_db) {
    _db.close();
    _db = null;
  }
}

module.exports = { getDb, openDb, closeDb, migrate };
