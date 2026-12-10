-- 0101 - the weekly tidy-up of old agent history (apps/server/src/retention) keeps a record of every run: what it found, what it deleted, and why it stopped if it did.
CREATE TABLE retention_run (
  id          TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business (id) ON DELETE CASCADE,
  trigger     TEXT NOT NULL CHECK (trigger IN ('scheduled', 'manual')),
  started_at  INTEGER NOT NULL,
  finished_at INTEGER,
  status      TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed', 'skipped')),
  plans       INTEGER NOT NULL DEFAULT 0,
  snapshots   INTEGER NOT NULL DEFAULT 0,
  error       TEXT
);
CREATE INDEX ix_retention_run_biz ON retention_run (business_id, started_at);
