-- 0017_sheet_sync_target_field.sql — lets a Sheet Sync read each row's target
-- from the sheet itself (target_field) instead of one fixed number for every
-- Micro-entrepreneur (target_value). Real sheets like SBI Kiosk's Calling
-- Sheet already carry a per-CSP target column (e.g. "Aug'26 Target") that
-- varies row to row — target_value alone can't express that.
--
-- `target_value` NOT NULL -> nullable (node:sqlite can't ALTER a column's
-- NOT NULL/CHECK in place, so this is the standard rebuild: create the new
-- shape, copy, drop, rename — same pattern db/migrations/000X used for
-- job_run_alert.status). Exactly one of target_value/target_field must be
-- set — enforced in entities/sheetSyncs/validation.js, not a DB CHECK,
-- matching how this table already handles the cadence/time_of_day rule.

CREATE TABLE sheet_sync_new (
  id                    TEXT PRIMARY KEY,
  business_id           TEXT NOT NULL REFERENCES business(id),
  name                  TEXT NOT NULL,
  enabled               INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  data_source           TEXT NOT NULL,
  conditions            TEXT,
  identity_field        TEXT NOT NULL,
  full_name_field       TEXT,
  phone_field           TEXT,
  email_field           TEXT,
  product_external_ref  TEXT NOT NULL,
  product_name          TEXT NOT NULL,
  metric                TEXT NOT NULL,
  unit                  TEXT NOT NULL,
  goal_type             TEXT NOT NULL DEFAULT 'monthly_recurring' CHECK (goal_type IN ('monthly_recurring','one_time')),
  period                TEXT DEFAULT 'monthly',
  target_value          INTEGER,
  target_field          TEXT,
  value_field           TEXT NOT NULL,
  cadence               TEXT NOT NULL DEFAULT 'manual' CHECK (cadence IN ('daily','hourly','manual')),
  time_of_day           TEXT,
  last_run_started_at   INTEGER,
  created_at            INTEGER NOT NULL,
  created_by            TEXT NOT NULL,
  updated_at            INTEGER NOT NULL,
  updated_by            TEXT NOT NULL,
  deleted_at            INTEGER
);

INSERT INTO sheet_sync_new (
  id, business_id, name, enabled, data_source, conditions, identity_field,
  full_name_field, phone_field, email_field, product_external_ref, product_name,
  metric, unit, goal_type, period, target_value, target_field, value_field,
  cadence, time_of_day, last_run_started_at, created_at, created_by, updated_at,
  updated_by, deleted_at
)
SELECT
  id, business_id, name, enabled, data_source, conditions, identity_field,
  full_name_field, phone_field, email_field, product_external_ref, product_name,
  metric, unit, goal_type, period, target_value, NULL, value_field,
  cadence, time_of_day, last_run_started_at, created_at, created_by, updated_at,
  updated_by, deleted_at
FROM sheet_sync;

DROP TABLE sheet_sync;
ALTER TABLE sheet_sync_new RENAME TO sheet_sync;

CREATE INDEX IF NOT EXISTS ix_sheet_sync_business_enabled ON sheet_sync (business_id, enabled);
