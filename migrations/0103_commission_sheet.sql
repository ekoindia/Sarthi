-- 0103 - the monthly commission sheet SBI sends (the real figure), kept so TARA can set it against its own estimate.
--   commission_sheet      one row per uploaded sheet: which month, who uploaded it, when, what it added up to
--   commission_sheet_row  one row per CSP per product in the sheet
-- A newer sheet for the same month replaces the older one (the older one is marked replaced, its rows are kept out of the comparison).
CREATE TABLE commission_sheet (
  id          TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business (id) ON DELETE CASCADE,
  month       TEXT NOT NULL,
  filename    TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('active', 'replaced')),
  rows        INTEGER NOT NULL DEFAULT 0,
  csps        INTEGER NOT NULL DEFAULT 0,
  total_inr   REAL NOT NULL DEFAULT 0,
  mapping     TEXT,
  uploaded_by TEXT NOT NULL,
  uploaded_at INTEGER NOT NULL
);
CREATE INDEX ix_commission_sheet_biz ON commission_sheet (business_id, month);

CREATE TABLE commission_sheet_row (
  sheet_id       TEXT NOT NULL REFERENCES commission_sheet (id) ON DELETE CASCADE,
  code           TEXT NOT NULL,
  product        TEXT NOT NULL,
  commission_inr REAL NOT NULL,
  PRIMARY KEY (sheet_id, code, product)
);
