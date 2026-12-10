'use strict';

// Non-secret app-level settings persistence (docs/architecture/llm-provider-architecture.md §5) —
// the LLM provider *selection* and the OpenRouter *model* are configuration, not
// secrets, and must be auditable, so they live in SQLite (`app_setting`,
// db/migrations/0005_app_settings.sql) rather than the encrypted secret store.

function get(db, key) {
  const row = db.prepare('SELECT value FROM app_setting WHERE key = ?').get(key);
  return row ? row.value : null;
}

function set(db, key, value, updatedBy) {
  const now = Date.now();
  db.prepare(
    `INSERT INTO app_setting (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`
  ).run(key, value === undefined || value === null ? null : String(value), now, updatedBy || null);
}

module.exports = { get, set };
