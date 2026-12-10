-- 0115 — the Watchdog's check of every report before it goes to the leaders (7 Dec 2026, promised to Abhishek after the 11.25% inactivity mistake).
-- Each time the leader report is fetched for sending, the Watchdog recalculates its headline figures on its own (CSP count, inactivity, the day's data,
-- the forecast) from the Calling Sheet and the dashboard database, and compares. One row per check: 'passed' lets the report go; 'held' stops it and
-- Sumit gets the reasons instead. The figures of the last passed check are what tomorrow's check compares a sharp move against.
CREATE TABLE report_check (
  id           TEXT PRIMARY KEY,
  business_id  TEXT NOT NULL REFERENCES business(id),
  report       TEXT NOT NULL,                                   -- 'leader_daily'
  day          TEXT NOT NULL,                                   -- the report's date (IST)
  status       TEXT NOT NULL CHECK (status IN ('passed', 'held')),
  reasons      TEXT,                                            -- JSON array of plain-words reasons it was held
  figures      TEXT NOT NULL,                                   -- JSON: what was checked, both ways, and the basis
  checked_at   INTEGER NOT NULL
);
CREATE INDEX ix_report_check_biz ON report_check (business_id, report, checked_at DESC);
