-- 0014_data_source_credentials.sql — per-business named credentials a Job's
-- `data_source.secretKey` field points at (today: a Google service-account
-- JSON key for the google_sheet data source). Same split as
-- 0012_business_channel_settings.sql: this table holds only non-secret
-- metadata (the key name, a human label); the actual JSON never touches
-- SQLite — `secret_key` only points at a record in the existing AES-256-GCM
-- store (apps/server/src/settings/secrets.js).

CREATE TABLE IF NOT EXISTS data_source_credential (
  business_id   TEXT NOT NULL REFERENCES business(id),
  key           TEXT NOT NULL,   -- the name a Job's data_source.secretKey references
  label         TEXT NOT NULL,
  secret_key    TEXT NOT NULL,   -- the actual settings/secrets.js store key
  updated_at    INTEGER NOT NULL,
  updated_by    TEXT NOT NULL,
  PRIMARY KEY (business_id, key)
);
