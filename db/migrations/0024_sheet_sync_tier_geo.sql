-- 0024_sheet_sync_tier_geo.sql — two more optional field mappings for Sheet
-- Sync, same shape as full_name_field/phone_field/email_field (db/migrations/0016):
-- lets a business point at whichever of their own sheet's columns carries a
-- CSP's tier/segment and state/region, so the Micro-entrepreneur record's
-- own tier/geo_state fields get populated automatically on every sync
-- instead of staying blank forever for sheet-sourced partners.
ALTER TABLE sheet_sync ADD COLUMN tier_field TEXT;
ALTER TABLE sheet_sync ADD COLUMN geo_state_field TEXT;
