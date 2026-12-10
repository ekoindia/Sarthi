-- 0051_growth_metric.sql — growth scoring gets a `metric` dimension.
--
-- 0050 scored one thing: monthly_achievements.commission. The first real run
-- showed that column is not usable (Sep-26 equals the commission TARGET total
-- to the rupee, Jun-Aug are zero). The real earned commission is the sum of
-- bc_products per CSP per month (~Rs 80 lakh/month), and it posts in arrears
-- — the newest posted month is a month or more old. So two metrics:
--   commission  earned commission, from bc_products — final, lagging
--   activity    transactions, from daily_ftd — live, so the CURRENT month can
--               be judged (pro-rata) while commission is still posting
--
-- 0050 shipped minutes earlier and its tables hold only a single smoke-test
-- run, so they are rebuilt here with `metric` in the key rather than migrated.

DROP TABLE growth_score;
DROP TABLE growth_escalation;

CREATE TABLE growth_score (
  business_id    TEXT NOT NULL,
  metric         TEXT NOT NULL CHECK (metric IN ('commission', 'activity')),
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
  PRIMARY KEY (business_id, metric, month, level, node_key)
);
CREATE INDEX ix_growth_score_parent ON growth_score (business_id, metric, month, level, parent_key);
CREATE INDEX ix_growth_score_rm ON growth_score (business_id, metric, month, rm_name);

CREATE TABLE growth_escalation (
  id           TEXT PRIMARY KEY,
  business_id  TEXT NOT NULL,
  metric       TEXT NOT NULL,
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
