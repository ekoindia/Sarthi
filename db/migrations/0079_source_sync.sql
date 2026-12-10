-- 0079 — TARA keeps its OWN copy of everything the rack's daily database holds, in tables of its own, and syncs it once a day.
-- Before this, TARA read the mirrored csp_data.db live and had no copy: partners, RMs and numbers could drift apart with nobody noticing.
-- Now one daily job (jobs/sourceSync) refreshes these tables from the daily database (and the official SBI scheme report), then makes
-- TARA's partner list agree with it, and writes down everything that did not agree (source_sync_issue).
-- Every table carries business_id, so each business only ever sees its own rows.

-- the CSP directory (who exists, their RM, where they are)
CREATE TABLE src_csp (
  business_id TEXT NOT NULL,
  code        TEXT NOT NULL,
  name        TEXT,
  category    TEXT,
  rm_name     TEXT,
  district    TEXT,
  branch_code TEXT,
  branch_name TEXT,
  state       TEXT,
  mobile      TEXT,
  circle      TEXT,
  synced_at   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (business_id, code)
);

-- what each CSP did each day
CREATE TABLE src_daily (
  business_id TEXT NOT NULL,
  code        TEXT NOT NULL,
  date        TEXT NOT NULL,
  pmjjby      INTEGER NOT NULL DEFAULT 0,
  pmsby       INTEGER NOT NULL DEFAULT 0,
  pmjdy       INTEGER NOT NULL DEFAULT 0,
  apy         INTEGER NOT NULL DEFAULT 0,
  passbook    INTEGER NOT NULL DEFAULT 0,
  txn_count   INTEGER NOT NULL DEFAULT 0,
  txn_gtv     REAL    NOT NULL DEFAULT 0,
  matm        INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (business_id, code, date)
);
CREATE INDEX ix_src_daily_date ON src_daily (business_id, date);

-- the monthly targets and month totals per CSP
CREATE TABLE src_month_target (
  business_id TEXT NOT NULL, code TEXT NOT NULL, month TEXT NOT NULL,
  pmjjby INTEGER, pmsby INTEGER, pmjdy INTEGER, apy INTEGER, passbook INTEGER, rd INTEGER, fd INTEGER, matm INTEGER, comm_target REAL,
  PRIMARY KEY (business_id, code, month)
);
CREATE TABLE src_month_actual (
  business_id TEXT NOT NULL, code TEXT NOT NULL, month TEXT NOT NULL,
  pmjjby INTEGER, pmsby INTEGER, pmjdy INTEGER, apy INTEGER, passbook INTEGER, rd INTEGER, fd INTEGER, matm INTEGER, txn_count INTEGER, txn_gtv REAL,
  PRIMARY KEY (business_id, code, month)
);

-- SBI's own commission report, by product (the real, bank-confirmed rupees) and what is payable
CREATE TABLE src_bc_product (
  business_id TEXT NOT NULL, code TEXT NOT NULL, month TEXT NOT NULL, product TEXT NOT NULL, txns INTEGER, commission REAL,
  PRIMARY KEY (business_id, code, month, product)
);
CREATE TABLE src_bc_payment (
  business_id TEXT NOT NULL, code TEXT NOT NULL, month TEXT NOT NULL, total_comm REAL, payable_to_csp REAL, csp_paid TEXT, penalty REAL, pay_issue TEXT,
  PRIMARY KEY (business_id, code, month)
);

-- SBI's official month-to-date scheme counts per CSP (from the daily SBI report), the figure the daily numbers are checked against
CREATE TABLE src_scheme_snapshot (
  business_id TEXT NOT NULL, code TEXT NOT NULL, period_from TEXT, period_to TEXT, apy INTEGER, pmjjby INTEGER, pmsby INTEGER,
  PRIMARY KEY (business_id, code)
);

-- each run of the daily sync, and what it found
CREATE TABLE source_sync_run (
  id          TEXT PRIMARY KEY,
  business_id TEXT NOT NULL,
  trigger     TEXT NOT NULL CHECK (trigger IN ('scheduled', 'manual')),
  status      TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed', 'skipped')),
  counts      TEXT,
  error       TEXT,
  started_at  INTEGER NOT NULL,
  finished_at INTEGER
);
CREATE INDEX ix_source_sync_run_biz ON source_sync_run (business_id, started_at);

CREATE TABLE source_sync_issue (
  id          TEXT PRIMARY KEY,
  run_id      TEXT NOT NULL,
  business_id TEXT NOT NULL,
  kind        TEXT NOT NULL,
  code        TEXT,
  detail      TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX ix_source_sync_issue_run ON source_sync_issue (run_id);
