-- Real production latency fix (2026-09-10): the Home dashboard's fatigue-cap
-- calculation and the Agent Activity per-CSP table both run a correlated
-- scalar subquery against `nudge` filtered by `micro_entrepreneur_id` — once
-- per real CSP (500+). `nudge` had no index on that column at all (only
-- business_id-first composites), so each of those subqueries did a full
-- table scan of the whole `nudge` table (11,900+ rows and growing daily).
-- Measured live: GET /dashboard/summary took 3.4-4.3s, GET
-- /dashboard/agent-activity took 1.0-1.5s, both dominated by this pattern
-- (confirmed via EXPLAIN QUERY PLAN: "CORRELATED SCALAR SUBQUERY" -> "SCAN
-- n"). This index lets both queries seek straight to one CSP's own rows
-- instead of scanning the whole table per CSP.
CREATE INDEX ix_nudge_me_status_scheduled
  ON nudge (micro_entrepreneur_id, status, scheduled_for);
