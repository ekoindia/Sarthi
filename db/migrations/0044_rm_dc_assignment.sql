-- 0044_rm_dc_assignment.sql — per explicit user request 2026-09-17 ("csp are
-- assigned to rm and dc accordingly you can check it in calling sheet"): the
-- real Calling Sheet already has this (columns "Relationship Manager" and
-- "District Coordinator", confirmed live — e.g. partner 1A850247 is assigned
-- RM "Vandana", DC "Balram") but TARA's own micro_entrepreneur record never
-- carried it. Same shape as db/migrations/0024's tier_field/geo_state_field —
-- two more optional Sheet Sync field mappings, plus the two base columns on
-- micro_entrepreneur they populate.
ALTER TABLE micro_entrepreneur ADD COLUMN rm_name TEXT;
ALTER TABLE micro_entrepreneur ADD COLUMN dc_name TEXT;
ALTER TABLE sheet_sync ADD COLUMN rm_name_field TEXT;
ALTER TABLE sheet_sync ADD COLUMN dc_name_field TEXT;
