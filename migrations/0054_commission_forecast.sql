-- 0054_commission_forecast.sql — the Commission Forecast agent.
--
-- SBI posts a month's commission about a month later, so the business learns what it
-- earned in September only in October or November. This agent estimates it in the
-- meantime from what IS known day by day — the transactions each CSP actually did
-- (daily_ftd) — and keeps the estimate honest: when the real commission arrives it
-- records how far off the estimate was.
--
--   forecast_daily   one row per (month, day, level, node): transactions so far, the
--                    commission accrued so far, and the month-end projection AS OF that
--                    day — the "counted day by day" series. levels: business, rm.
--   forecast_month   each month's estimate, frozen once the month ends, and the real
--                    figure + error once SBI's commission arrives.
--   forecast_run     audit/freshness of each run (the Watchdog reads this).

CREATE TABLE forecast_daily (
  business_id    TEXT NOT NULL,
  month          TEXT NOT NULL,
  as_of          TEXT NOT NULL CHECK (as_of GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  level          TEXT NOT NULL CHECK (level IN ('business', 'rm')),
  node_key       TEXT NOT NULL,
  cum_txns       REAL NOT NULL,
  accrued_inr    REAL NOT NULL,
  projected_txns REAL NOT NULL,
  projected_inr  REAL NOT NULL,
  computed_at    INTEGER NOT NULL,
  PRIMARY KEY (business_id, month, as_of, level, node_key)
);

CREATE TABLE forecast_month (
  business_id  TEXT NOT NULL,
  month        TEXT NOT NULL,
  level        TEXT NOT NULL CHECK (level IN ('business', 'rm')),
  node_key     TEXT NOT NULL,
  estimate_inr REAL,
  estimated_at INTEGER,
  actual_inr   REAL,
  error_pct    REAL,
  actual_at    INTEGER,
  PRIMARY KEY (business_id, month, level, node_key)
);

CREATE TABLE forecast_run (
  id           TEXT PRIMARY KEY,
  business_id  TEXT NOT NULL,
  trigger      TEXT NOT NULL,
  started_at   INTEGER NOT NULL,
  finished_at  INTEGER,
  status       TEXT NOT NULL,
  detail       TEXT,
  error        TEXT
);
CREATE INDEX ix_forecast_run_biz ON forecast_run (business_id, started_at);
