-- 0089_csp_month_plan.sql — the Monthly Plan agent's output: how the business's monthly commission target (Rs 1 crore) is split across CSPs on the basis of
-- their previous performance, and where each CSP stands against its share, from the dashboard database's daily figures. One row per CSP per month, rewritten
-- each day so every agent reads the same numbers (the RM plan, the CSP's own agent, and the CSP-facing message once it is switched on).
CREATE TABLE csp_month_plan (
  business_id     TEXT NOT NULL REFERENCES business(id),
  month           TEXT NOT NULL,                       -- 'YYYY-MM'
  csp_code        TEXT NOT NULL,
  rm_name         TEXT,
  usual_inr       REAL NOT NULL,                       -- previous performance: the larger of the CSP's baseline and its latest posted month
  share_inr       REAL NOT NULL,                       -- its share of the monthly target, in proportion to usual_inr, all shares adding up to the target
  rps             REAL NOT NULL,                       -- rupees of commission per transaction, from its own latest month (the business average when it has none)
  target_txns     REAL NOT NULL,                       -- share_inr / rps
  mtd_txns        INTEGER NOT NULL DEFAULT 0,          -- transactions done so far this month
  mtd_source      TEXT NOT NULL DEFAULT 'none' CHECK (mtd_source IN ('dashboard', 'growth_score', 'none')),
  days_left       INTEGER NOT NULL,                    -- working days left in the month (Sundays and holidays excluded)
  per_day_txns    INTEGER NOT NULL,                    -- (target_txns - mtd_txns) / days_left, rounded up
  basis           TEXT NOT NULL DEFAULT '{}',          -- JSON: the figures it came from, so it can be explained
  generated_at    INTEGER NOT NULL,
  PRIMARY KEY (business_id, month, csp_code)
);
CREATE INDEX ix_csp_month_plan_rm ON csp_month_plan (business_id, month, rm_name);
