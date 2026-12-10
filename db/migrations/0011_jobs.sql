-- 0011_jobs.sql — Pluggable automation "job" entity: a business-scoped rule that
-- fetches rows from a data source, filters them by structured conditions, and fans
-- out templated messages to one or more channels via the existing messaging seam
-- (apps/server/src/adapters.js). Every run is audited in job_run / job_run_alert, mirroring
-- the same shape as agent_plan/nudge for the built-in agent (see 0002_entities_goals.sql).

CREATE TABLE IF NOT EXISTS job (
  id                      TEXT PRIMARY KEY,
  business_id             TEXT NOT NULL REFERENCES business(id),
  name                    TEXT NOT NULL,
  enabled                 INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  data_source             TEXT NOT NULL,   -- JSON {type:'internal'|'google_sheet', ...}
  conditions              TEXT NOT NULL,   -- JSON array [{field, op, value}], ANDed
  recipients              TEXT NOT NULL,   -- JSON array [{label, channels:[{type, field, template}]}]
  cadence                 TEXT NOT NULL DEFAULT 'manual' CHECK (cadence IN ('daily','hourly','manual')),
  time_of_day             TEXT,            -- 'HH:MM', used when cadence = 'daily'
  last_run_started_at     INTEGER,
  created_at              INTEGER NOT NULL,
  created_by              TEXT NOT NULL,
  updated_at              INTEGER NOT NULL,
  updated_by              TEXT NOT NULL,
  deleted_at              INTEGER
);

CREATE INDEX IF NOT EXISTS ix_job_business_enabled ON job (business_id, enabled);

CREATE TABLE IF NOT EXISTS job_run (
  id                 TEXT PRIMARY KEY,
  job_id             TEXT NOT NULL REFERENCES job(id),
  business_id        TEXT NOT NULL REFERENCES business(id),
  trigger            TEXT NOT NULL CHECK (trigger IN ('scheduled','manual')),
  started_at         INTEGER NOT NULL,
  finished_at        INTEGER,
  status             TEXT NOT NULL CHECK (status IN ('running','completed','failed')),
  matched_count      INTEGER,
  error              TEXT
);

CREATE INDEX IF NOT EXISTS ix_job_run_job_started ON job_run (job_id, started_at DESC);

CREATE TABLE IF NOT EXISTS job_run_alert (
  id                 TEXT PRIMARY KEY,
  job_run_id         TEXT NOT NULL REFERENCES job_run(id),
  recipient_label    TEXT,
  channel            TEXT NOT NULL CHECK (channel IN ('whatsapp','sms','email')),
  recipient          TEXT NOT NULL,
  status             TEXT NOT NULL CHECK (status IN ('sent','failed')),
  outbox_id          TEXT,
  error              TEXT,
  created_at         INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS ix_job_run_alert_run ON job_run_alert (job_run_id);
