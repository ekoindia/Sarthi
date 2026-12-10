-- 0048_csp_sheet_snapshot.sql — the WHOLE Calling Sheet, one row per CSP.
--
-- Until now TARA read ~16 of the sheet's ~445 columns: each Sheet Sync maps one
-- product's MTD + target into one Goal (db/migrations/0016), and nothing else in
-- the sheet ever reached TARA. That left real, decision-relevant data on the
-- floor — monthly CSP commission (the actual revenue number behind the 1 crore
-- target), growth streak / CSP score / income bracket, infrastructure
-- (mATM, passbook printer, handheld, GPS dongle, eligibility), account
-- balance and the sheet's own "amount to be deposited" + Message + Priority,
-- loan-lead counts, Re-KYC / inoperative / DRA activity, and above all the
-- daily CALLING LOG (status / type / count / owner / remarks per date) that
-- shows who an RM already called.
--
-- Deliberately NOT turned into Goals: every extra column becoming a Goal
-- would multiply nudges per CSP. This is a plain, read-only reference
-- snapshot that planners, RM views and message builders can consult.
--
--   - one row per (business_id, external_ref) — the latest sync overwrites it;
--     history already lives in the sheet's own month-by-month columns.
--   - `data` is a JSON object of every NON-EMPTY cell, keyed by header (a
--     header repeated across blocks is also keyed "<category> :: <header>",
--     the same disambiguation googleSheetSource.js already applies).
--   - micro_entrepreneur_id is filled when the CSP already exists in TARA.

CREATE TABLE csp_sheet_snapshot (
  business_id           TEXT NOT NULL,
  external_ref          TEXT NOT NULL,
  micro_entrepreneur_id TEXT,
  data                  TEXT NOT NULL,
  field_count           INTEGER NOT NULL,
  synced_at             INTEGER NOT NULL,
  PRIMARY KEY (business_id, external_ref),
  FOREIGN KEY (business_id) REFERENCES business(id)
);

CREATE INDEX ix_csp_sheet_snapshot_me ON csp_sheet_snapshot (micro_entrepreneur_id);

CREATE TABLE csp_sheet_snapshot_run (
  id           TEXT PRIMARY KEY,
  business_id  TEXT NOT NULL,
  trigger      TEXT NOT NULL,
  started_at   INTEGER NOT NULL,
  finished_at  INTEGER,
  status       TEXT NOT NULL,
  row_count    INTEGER,
  column_count INTEGER,
  error        TEXT
);

CREATE INDEX ix_csp_sheet_snapshot_run_biz ON csp_sheet_snapshot_run (business_id, started_at);
