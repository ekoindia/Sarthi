-- 0040_goal_target_revision.sql — lets the planning agent actually revise a
-- Goal's target when a partner hits it very early in the period, per
-- explicit user request 2026-09-01 ("the CSP main agent can decide which
-- target is to revise... push them for the revised target"). Until now
-- planner.js#earlyAchievementFlag only ever wrote a note into the plan's
-- rationale text ("Worth raising next period's target for this partner") —
-- nothing ever changed the real number, because `goal.target_value` is a
-- Sheet-Sync-owned column (jobs/sheetSync/runner.js re-writes it on every
-- real sheet diff) and an agent write to the same column would just get
-- silently clobbered on the next sync with no defined winner.
--
-- `agent_target_value`/`agent_target_effective_period` are a separate
-- override the agent alone writes — Sheet Sync never reads or writes them,
-- and clears them itself the moment it detects a REAL new target from the
-- sheet (the human's fresh intent always wins outright). `effective_period`
-- ('YYYY-MM') is why this doesn't retroactively un-achieve the period a
-- partner just earned: domain/progress.js only applies the override once
-- the Goal's current period reaches that month, never before.
ALTER TABLE goal ADD COLUMN agent_target_value INTEGER;
ALTER TABLE goal ADD COLUMN agent_target_effective_period TEXT;

-- Real, append-only audit trail — one row per (goal, period) a revision was
-- actually decided, same shape as csp_rural_commission_action/
-- csp_focus_digest_action. The UNIQUE constraint is the real dedup: however
-- many times the same already-achieved Goal gets re-planned within the same
-- period (daily sweep), it's only ever revised once.
CREATE TABLE goal_target_revision (
  id                       TEXT PRIMARY KEY,
  business_id              TEXT NOT NULL REFERENCES business(id),
  goal_id                  TEXT NOT NULL REFERENCES goal(id),
  micro_entrepreneur_id    TEXT NOT NULL REFERENCES micro_entrepreneur(id),
  decided_period_key       TEXT NOT NULL,   -- 'YYYY-MM' of the period they achieved it early in
  previous_target          INTEGER NOT NULL,
  new_target               INTEGER NOT NULL,
  effective_period_key     TEXT NOT NULL,   -- decided_period_key's next calendar month
  reason                   TEXT NOT NULL,
  created_at               INTEGER NOT NULL,
  created_by               TEXT NOT NULL,
  UNIQUE (goal_id, decided_period_key)
);
CREATE INDEX ix_goal_target_revision_business ON goal_target_revision (business_id, created_at DESC);
