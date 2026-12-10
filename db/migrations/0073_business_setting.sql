-- 0073_business_setting.sql — per-business settings (a customer's own monthly goal, the word they use for a partner, ...).
-- One row per (business, key). Allowed keys and their checks live in apps/server/src/businessSettings/store.js; a business with no row uses the default.
CREATE TABLE business_setting (
  business_id TEXT NOT NULL REFERENCES business(id),
  key         TEXT NOT NULL,
  value       TEXT NOT NULL,
  updated_at  INTEGER NOT NULL,
  updated_by  TEXT NOT NULL,
  PRIMARY KEY (business_id, key)
);
