-- 0052_rm_daily_plan.sql — the RM's daily plan: who to call, what to tell them,
-- and a per-day earning target, counted on working days only (no Sundays, no
-- holidays).
--
-- The business goal is Rs 1 crore of commission a month. Commission posts in
-- arrears, so the daily target is expressed in transactions per working day
-- (what an RM can actually move today) with its rupee equivalent beside it.
--
--   working_holiday  holidays the business has declared. Sundays are always
--                    off and a few fixed-date national holidays are built in
--                    (jobs/rmPlan/calendar.js); festival dates change every
--                    year, so they are entered here, not guessed.
--   rm_day_target    one row per (day, RM): is it a working day, the month's
--                    target, what is done so far, and today's target.
--   rm_daily_plan    one row per (day, CSP) the RM should call: why, the
--                    talking points, the CSP's own daily target, and the
--                    outcome the RM records.
--   rm_plan_run      audit/freshness of each plan generation (Watchdog reads it).

CREATE TABLE working_holiday (
  business_id TEXT NOT NULL,
  date        TEXT NOT NULL CHECK (date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  name        TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  created_by  TEXT NOT NULL,
  PRIMARY KEY (business_id, date)
);

CREATE TABLE rm_day_target (
  business_id           TEXT NOT NULL,
  plan_date             TEXT NOT NULL,
  rm_name               TEXT NOT NULL,
  is_working_day        INTEGER NOT NULL,
  day_note              TEXT,
  working_days_in_month INTEGER NOT NULL,
  working_days_left     INTEGER NOT NULL,
  monthly_target_inr    REAL NOT NULL,
  monthly_target_txns   REAL NOT NULL,
  mtd_txns              REAL NOT NULL,
  est_mtd_inr           REAL NOT NULL,
  daily_target_txns     REAL NOT NULL,
  daily_target_inr      REAL NOT NULL,
  csp_count             INTEGER NOT NULL,
  calls_planned         INTEGER NOT NULL,
  potential_inr         REAL NOT NULL,
  generated_at          INTEGER NOT NULL,
  PRIMARY KEY (business_id, plan_date, rm_name)
);

CREATE TABLE rm_daily_plan (
  id                    TEXT PRIMARY KEY,
  business_id           TEXT NOT NULL,
  plan_date             TEXT NOT NULL,
  rm_name               TEXT NOT NULL,
  external_ref          TEXT NOT NULL,
  micro_entrepreneur_id TEXT,
  csp_name              TEXT NOT NULL,
  phone                 TEXT,
  rank                  INTEGER NOT NULL,
  priority              TEXT NOT NULL CHECK (priority IN ('urgent', 'high', 'normal')),
  daily_target_txns     REAL NOT NULL,
  daily_target_inr      REAL NOT NULL,
  recoverable_inr       REAL NOT NULL,
  reasons               TEXT NOT NULL,
  talk_points           TEXT NOT NULL,
  opening_line          TEXT NOT NULL,
  status                TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'unreachable', 'promised')),
  note                  TEXT,
  outcome_at            INTEGER,
  generated_at          INTEGER NOT NULL,
  UNIQUE (business_id, plan_date, external_ref)
);
CREATE INDEX ix_rm_daily_plan_rm ON rm_daily_plan (business_id, plan_date, rm_name);
CREATE INDEX ix_rm_daily_plan_csp ON rm_daily_plan (business_id, external_ref, plan_date);

CREATE TABLE rm_plan_run (
  id          TEXT PRIMARY KEY,
  business_id TEXT NOT NULL,
  plan_date   TEXT NOT NULL,
  trigger     TEXT NOT NULL,
  started_at  INTEGER NOT NULL,
  finished_at INTEGER,
  status      TEXT NOT NULL,
  rms         INTEGER,
  calls       INTEGER,
  error       TEXT
);
CREATE INDEX ix_rm_plan_run_biz ON rm_plan_run (business_id, started_at);
