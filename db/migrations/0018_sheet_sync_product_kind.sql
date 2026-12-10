-- 0018_sheet_sync_product_kind.sql — lets a Sheet Sync say whether the
-- Product/Activity it upserts is a sellable Product or a non-sales Activity
-- (product_activity.kind, db/migrations/0002). Previously the runner hardcoded
-- 'activity' for every Sheet Sync regardless of what it actually tracked
-- (e.g. "Total Transactions" landing under Activities instead of Products).
-- A plain ADD COLUMN is safe here — DEFAULT 'activity' preserves every
-- existing sheet_sync row's current (if wrong) behavior; no rebuild needed
-- since this isn't tightening an existing NOT NULL/CHECK.

ALTER TABLE sheet_sync ADD COLUMN product_kind TEXT NOT NULL DEFAULT 'activity' CHECK (product_kind IN ('product','activity'));
