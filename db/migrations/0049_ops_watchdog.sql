-- 0049_ops_watchdog.sql — the Ops Watchdog agent's own records.
--
-- A TARA agent (jobs/opsWatchdog) that continuously checks the whole
-- pipeline end to end: source data freshness, Sheet Sync / Agent Sweep /
-- snapshot health, TARA-vs-source accuracy, and whether the external
-- WhatsApp send actually ran and finished. Built after a week of failures
-- that were each only noticed by a human days later (stale scheme numbers,
-- two silently-dead send runs, claimed-but-never-sent batches, a dead email
-- credential).
--
--   - ops_finding: one row per distinct problem (check_key). Re-seen every
--     tick (last_seen_at moves), cleared by resolved_at when the check
--     passes again; a problem that returns after being resolved opens a new
--     row, so history shows how often it recurs.
--   - ops_watchdog_run: one row per tick — what ran, how many findings.
--   - external_send_run: the missing delivery confirmation. The external
--     sender (outside TARA) reports each run's start and result here, so
--     "claimed for export" is no longer mistaken for "sent".

CREATE TABLE ops_finding (
  id            TEXT PRIMARY KEY,
  business_id   TEXT,
  check_key     TEXT NOT NULL,
  severity      TEXT NOT NULL CHECK (severity IN ('info', 'warn', 'crit')),
  title         TEXT NOT NULL,
  detail        TEXT,
  first_seen_at INTEGER NOT NULL,
  last_seen_at  INTEGER NOT NULL,
  resolved_at   INTEGER
);

CREATE INDEX ix_ops_finding_open ON ops_finding (check_key) WHERE resolved_at IS NULL;
CREATE INDEX ix_ops_finding_seen ON ops_finding (last_seen_at);

CREATE TABLE ops_watchdog_run (
  id              TEXT PRIMARY KEY,
  started_at      INTEGER NOT NULL,
  finished_at     INTEGER,
  checks_run      INTEGER,
  open_critical   INTEGER,
  open_warning    INTEGER,
  source_db_state TEXT,
  error           TEXT
);

CREATE INDEX ix_ops_watchdog_run_started ON ops_watchdog_run (started_at);

CREATE TABLE external_send_run (
  id           TEXT PRIMARY KEY,
  business_id  TEXT NOT NULL,
  channel      TEXT NOT NULL CHECK (channel IN ('whatsapp', 'email')),
  run_date     TEXT NOT NULL,
  status       TEXT NOT NULL CHECK (status IN ('running', 'completed', 'aborted')),
  claimed      INTEGER,
  sent         INTEGER,
  failed       INTEGER,
  unclassified INTEGER,
  detail       TEXT,
  started_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  finished_at  INTEGER
);

CREATE INDEX ix_external_send_run_day ON external_send_run (business_id, channel, run_date);
