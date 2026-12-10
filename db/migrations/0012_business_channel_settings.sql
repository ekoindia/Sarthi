-- 0012_business_channel_settings.sql — per-business messaging-channel credentials
-- (Email/WhatsApp/SMS), one row per (business, channel). Mirrors the LLM-provider
-- settings split in 0005_app_settings.sql: non-secret config lives here in
-- `config_json`; the actual secret (SMTP password, provider API token, etc.) is
-- never stored in SQLite — `secret_key` only points at a record in the existing
-- AES-256-GCM store (apps/server/src/settings/secrets.js).

CREATE TABLE IF NOT EXISTS business_channel_setting (
  business_id   TEXT NOT NULL REFERENCES business(id),
  channel       TEXT NOT NULL CHECK (channel IN ('email','whatsapp','sms')),
  provider      TEXT NOT NULL,
  config_json   TEXT NOT NULL,
  secret_key    TEXT NOT NULL,
  updated_at    INTEGER NOT NULL,
  updated_by    TEXT NOT NULL,
  PRIMARY KEY (business_id, channel)
);
