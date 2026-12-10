-- 0080 — what only the Calling Sheet knows, as proper tables of TARA's own (filled from csp_sheet_snapshot by sourceSync/sheetMap).
-- The daily SBI database has no RM/AO/DC/circle contacts, branch emails, infrastructure status or calling log; the sheet does.
-- Every table carries business_id.

CREATE TABLE sheet_csp (
  business_id TEXT NOT NULL, code TEXT NOT NULL,
  email TEXT, mobile TEXT, alt_mobile TEXT, gender TEXT, category TEXT, population TEXT, terminal_status TEXT, full_address TEXT,
  rm_name TEXT, rm_email TEXT, rm_mobile TEXT,
  dc_name TEXT, dc_email TEXT, dc_mobile TEXT,
  ao_name TEXT, ao_email TEXT,
  branch_code TEXT, branch_name TEXT, branch_email TEXT,
  rbo TEXT, rbo_email TEXT, circle TEXT, lho_email TEXT, circle_head_email TEXT, district TEXT, state TEXT,
  matm_status TEXT, passbook_printer_status TEXT, gps_dongle_status TEXT,
  total_accounts INTEGER, total_balance REAL, avg_balance REAL, amount_to_deposit REAL,
  message TEXT, priority TEXT, status TEXT, remarks TEXT, terminal_remarks TEXT,
  last_login_date TEXT, synced_at INTEGER NOT NULL,
  PRIMARY KEY (business_id, code)
);
CREATE INDEX ix_sheet_csp_rm ON sheet_csp (business_id, rm_name);

-- the calling log: one row per CSP per call day
CREATE TABLE sheet_call_log (
  business_id TEXT NOT NULL, code TEXT NOT NULL, call_date TEXT NOT NULL,
  status TEXT, call_type TEXT, call_count INTEGER, owner TEXT, remarks TEXT,
  PRIMARY KEY (business_id, code, call_date)
);
CREATE INDEX ix_sheet_call_log_date ON sheet_call_log (business_id, call_date);

-- who is who: every RM, DC, AO, branch, RBO and circle head with their contact, and how many CSPs sit under them
CREATE TABLE sheet_person (
  business_id TEXT NOT NULL, role TEXT NOT NULL, name TEXT NOT NULL, email TEXT, mobile TEXT, csp_count INTEGER NOT NULL DEFAULT 0, synced_at INTEGER NOT NULL,
  PRIMARY KEY (business_id, role, name)
);
