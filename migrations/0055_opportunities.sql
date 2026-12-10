-- 0055_opportunities.sql — the Opportunity Engine: every lever in the data that could move
-- the business toward Rs 1 crore a month, with a rupee value and the evidence for it.
--
-- Until now the RM plan chased two things (CSPs earning below their usual, and CSPs behind this
-- month's pace). The data holds more: SBI's own sheet tells each CSP what they could earn on the
-- average-balance slab (about Rs 17 lakh a month across ~300 CSPs — as big as the whole gap),
-- PMJJBY enrolments pay Rs 30 each, the rural bonus slips away from some CSPs every month, and
-- some CSPs have no mATM or passbook printer. This engine finds them all, values them, and the
-- RM planner takes the per-CSP ones into the daily call lists.
--
--   opportunity      one row per (day, lever): the CEILING (everything on the table) AND the REALISTIC
--                    amount (what history says is actually captured), how many CSPs, and HOW
--                    SURE that number is (basis: sheet = SBI's own figures, data = computed from
--                    posted/daily data, indicative = an average-based ceiling).
--   opportunity_csp  the per-CSP detail of a lever, so the planner can tell an RM exactly what
--                    to ask which CSP for.

CREATE TABLE opportunity (
  business_id TEXT NOT NULL,
  as_of       TEXT NOT NULL CHECK (as_of GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  lever_key   TEXT NOT NULL,
  title       TEXT NOT NULL,
  monthly_inr REAL NOT NULL,
  realistic_inr REAL NOT NULL DEFAULT 0,
  realistic_note TEXT,
  csp_count   INTEGER NOT NULL,
  basis       TEXT NOT NULL CHECK (basis IN ('sheet', 'data', 'indicative', 'diagnosis')),
  how         TEXT NOT NULL,
  detail      TEXT,
  computed_at INTEGER NOT NULL,
  PRIMARY KEY (business_id, as_of, lever_key)
);

CREATE TABLE opportunity_csp (
  business_id  TEXT NOT NULL,
  as_of        TEXT NOT NULL,
  lever_key    TEXT NOT NULL,
  external_ref TEXT NOT NULL,
  monthly_inr  REAL NOT NULL,
  detail       TEXT,
  PRIMARY KEY (business_id, as_of, lever_key, external_ref)
);
CREATE INDEX ix_opportunity_csp_ref ON opportunity_csp (business_id, external_ref, as_of);

CREATE TABLE opportunity_run (
  id          TEXT PRIMARY KEY,
  business_id TEXT NOT NULL,
  trigger     TEXT NOT NULL,
  started_at  INTEGER NOT NULL,
  finished_at INTEGER,
  status      TEXT NOT NULL,
  levers      INTEGER,
  error       TEXT
);
CREATE INDEX ix_opportunity_run_biz ON opportunity_run (business_id, started_at);
