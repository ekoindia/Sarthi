-- 0053_rm_plan_decisions.sql — the RM Planner agent's decisions, kept.
--
-- The RM daily plan is decided by an agent (jobs/rmPlan): for every CSP of
-- every RM it decides "call today" or "leave today" and why. Until now only
-- the chosen calls were stored, so "why wasn't X on the list?" had no answer.
--
--   rm_plan_decision  one row per (day, CSP): called / skipped, the kind of
--                     decision (on_pace, recent_call, recent_done, over_capacity,
--                     called) and the plain-language reason.
--   rm_day_target.decisions  that RM's counts for the day, as JSON.

CREATE TABLE rm_plan_decision (
  business_id     TEXT NOT NULL,
  plan_date       TEXT NOT NULL,
  external_ref    TEXT NOT NULL,
  rm_name         TEXT NOT NULL,
  decision        TEXT NOT NULL CHECK (decision IN ('called', 'skipped')),
  kind            TEXT NOT NULL,
  reason          TEXT NOT NULL,
  recoverable_inr REAL NOT NULL,
  decided_at      INTEGER NOT NULL,
  PRIMARY KEY (business_id, plan_date, external_ref)
);
CREATE INDEX ix_rm_plan_decision_rm ON rm_plan_decision (business_id, plan_date, rm_name);

ALTER TABLE rm_day_target ADD COLUMN decisions TEXT;
