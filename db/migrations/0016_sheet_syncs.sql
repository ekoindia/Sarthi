-- 0016_sheet_syncs.sql — a business-scoped "Sheet Sync" config: reads a
-- Google Sheet (the exact same data_source shape Jobs use — see
-- db/migrations/0011_jobs.sql) and, on a schedule, upserts
-- Micro-entrepreneur/Product-Activity/Goal rows and records a daily
-- Achievement (ProgressEvent) per row, driving each Goal's own
-- progress/pace rollup. Deliberately a SEPARATE table/engine from `job` —
-- this performs a genuinely different action (entity upserts, not sending a
-- message) and must not risk the tested notify-Job runner path.

CREATE TABLE IF NOT EXISTS sheet_sync (
  id                    TEXT PRIMARY KEY,
  business_id           TEXT NOT NULL REFERENCES business(id),
  name                  TEXT NOT NULL,
  enabled               INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  data_source           TEXT NOT NULL,   -- JSON, same google_sheet shape as job.data_source
  conditions            TEXT,            -- JSON array, optional pre-filter — nullable (no filter = sync every row)
  identity_field        TEXT NOT NULL,   -- sheet field -> micro_entrepreneur.external_ref
  full_name_field       TEXT,
  phone_field           TEXT,
  email_field           TEXT,
  product_external_ref  TEXT NOT NULL,
  product_name          TEXT NOT NULL,
  metric                TEXT NOT NULL,
  unit                  TEXT NOT NULL,
  goal_type             TEXT NOT NULL DEFAULT 'monthly_recurring' CHECK (goal_type IN ('monthly_recurring','one_time')),
  period                TEXT DEFAULT 'monthly',
  target_value          INTEGER NOT NULL,
  value_field           TEXT NOT NULL,   -- sheet field -> today's absolute metric reading
  cadence               TEXT NOT NULL DEFAULT 'manual' CHECK (cadence IN ('daily','hourly','manual')),
  time_of_day           TEXT,
  last_run_started_at   INTEGER,
  created_at            INTEGER NOT NULL,
  created_by            TEXT NOT NULL,
  updated_at            INTEGER NOT NULL,
  updated_by            TEXT NOT NULL,
  deleted_at            INTEGER
);

CREATE INDEX IF NOT EXISTS ix_sheet_sync_business_enabled ON sheet_sync (business_id, enabled);

CREATE TABLE IF NOT EXISTS sheet_sync_run (
  id                 TEXT PRIMARY KEY,
  sheet_sync_id      TEXT NOT NULL REFERENCES sheet_sync(id),
  business_id        TEXT NOT NULL REFERENCES business(id),
  trigger            TEXT NOT NULL CHECK (trigger IN ('scheduled','manual')),
  started_at         INTEGER NOT NULL,
  finished_at        INTEGER,
  status             TEXT NOT NULL CHECK (status IN ('running','completed','failed')),
  matched_count      INTEGER,
  created_me_count   INTEGER,
  updated_me_count   INTEGER,
  created_goal_count INTEGER,
  recorded_count     INTEGER,
  error              TEXT
);

CREATE INDEX IF NOT EXISTS ix_sheet_sync_run_sync_started ON sheet_sync_run (sheet_sync_id, started_at DESC);

CREATE TABLE IF NOT EXISTS sheet_sync_run_detail (
  id                 TEXT PRIMARY KEY,
  sheet_sync_run_id  TEXT NOT NULL REFERENCES sheet_sync_run(id),
  recipient_label    TEXT,
  status             TEXT NOT NULL CHECK (status IN ('ok','skipped','failed')),
  error              TEXT,
  created_at         INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS ix_sheet_sync_run_detail_run ON sheet_sync_run_detail (sheet_sync_run_id);
