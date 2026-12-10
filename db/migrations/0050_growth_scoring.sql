-- 0050_growth_scoring.sql — deterministic month-on-month growth scoring.
--
-- Adopted from the Kiosk OS design (its spec §5), which TARA lacked: TARA
-- knew each CSP's per-product pace inside the month but had no notion of "is
-- this CSP / RM / district earning MORE than it normally does", which is the
-- success metric the business actually cares about (Rs 1 crore/month, growing
-- month on month). Pure arithmetic over the rack server's csp_data.db
-- (monthly commission per CSP) — no LLM computes or edits any score here.
--
--   growth_score      one row per (business, month, level, node): the month's
--                     revenue, the baseline it is judged against, the
--                     Grow/Stable/Degrow status and the rank among siblings.
--                     levels: csp -> district -> circle -> business, plus rm.
--   growth_escalation a node in Degrow two closed months running (the
--                     "two-decline tripwire"), with the ledger that proves it.
--   growth_run        audit + freshness of each scoring run (the Watchdog
--                     reads this).

CREATE TABLE growth_score (
  business_id    TEXT NOT NULL,
  month          TEXT NOT NULL,
  level          TEXT NOT NULL CHECK (level IN ('business', 'circle', 'district', 'csp', 'rm')),
  node_key       TEXT NOT NULL,
  node_name      TEXT NOT NULL,
  parent_key     TEXT,
  rm_name        TEXT,
  revenue        REAL NOT NULL,
  baseline       REAL NOT NULL,
  comparator     REAL NOT NULL,
  growth_pct     REAL,
  delta          REAL NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('grow', 'stable', 'degrow')),
  provisional    INTEGER NOT NULL,
  rank_in_parent INTEGER,
  sibling_count  INTEGER,
  child_count    INTEGER NOT NULL DEFAULT 0,
  computed_at    INTEGER NOT NULL,
  PRIMARY KEY (business_id, month, level, node_key)
);
CREATE INDEX ix_growth_score_parent ON growth_score (business_id, month, level, parent_key);
CREATE INDEX ix_growth_score_rm ON growth_score (business_id, month, rm_name);

CREATE TABLE growth_escalation (
  id           TEXT PRIMARY KEY,
  business_id  TEXT NOT NULL,
  level        TEXT NOT NULL,
  node_key     TEXT NOT NULL,
  node_name    TEXT NOT NULL,
  rm_name      TEXT,
  ledger       TEXT NOT NULL,
  opened_at    INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  resolved_at  INTEGER
);
CREATE INDEX ix_growth_escalation_open ON growth_escalation (business_id, resolved_at);

CREATE TABLE growth_run (
  id           TEXT PRIMARY KEY,
  business_id  TEXT NOT NULL,
  trigger      TEXT NOT NULL,
  started_at   INTEGER NOT NULL,
  finished_at  INTEGER,
  status       TEXT NOT NULL,
  month        TEXT,
  rows_written INTEGER,
  source_mtime INTEGER,
  error        TEXT
);
CREATE INDEX ix_growth_run_biz ON growth_run (business_id, started_at);
