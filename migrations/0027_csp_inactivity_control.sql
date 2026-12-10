-- 0027_csp_inactivity_control.sql — real data for the "E.Y.E.S" (inactivity
-- control) agent described in the customer's own growth-inputs report:
-- "Tracks inactive CSPs daily with memory checkpoints at 3, 7, 15, 30, 60
-- and 90 days; messages the CSP ... and escalates ... if no change is
-- observed." Two tables, matching the codebase's existing dedup+audit-log
-- pattern (e.g. job_schedule_state for dedup, an append-only run table for
-- the trail):
--
-- csp_inactivity_state — one row per CSP, the current checkpoint pointer
--   (which tier they've already been notified at for THIS inactivity
--   episode) — cleared back to NULL the moment real activity resumes, so
--   the next inactive episode starts fresh instead of being silently
--   suppressed forever by a stale high-water mark.
-- csp_inactivity_action — append-only log of every real action the agent
--   took, so a dashboard can show "every action the agent took and its
--   result" exactly as the report describes, not just current state.

CREATE TABLE csp_inactivity_state (
  micro_entrepreneur_id   TEXT PRIMARY KEY REFERENCES micro_entrepreneur(id),
  business_id              TEXT NOT NULL REFERENCES business(id),
  last_checkpoint_days     INTEGER CHECK (last_checkpoint_days IS NULL OR last_checkpoint_days IN (3,7,15,30,60,90)),
  updated_at                INTEGER NOT NULL
);
CREATE INDEX ix_csp_inactivity_state_business ON csp_inactivity_state (business_id);

CREATE TABLE csp_inactivity_action (
  id                       TEXT PRIMARY KEY,
  business_id              TEXT NOT NULL REFERENCES business(id),
  micro_entrepreneur_id    TEXT NOT NULL REFERENCES micro_entrepreneur(id),
  checkpoint_days          INTEGER NOT NULL CHECK (checkpoint_days IN (3,7,15,30,60,90)),
  days_inactive             INTEGER NOT NULL,
  action                   TEXT NOT NULL CHECK (action IN ('messaged','skipped_no_consent','skipped_no_contact','send_failed')),
  detail                   TEXT,
  escalated                 INTEGER NOT NULL DEFAULT 0 CHECK (escalated IN (0,1)),
  created_at                INTEGER NOT NULL,
  created_by                TEXT NOT NULL
);
CREATE INDEX ix_csp_inactivity_action_business ON csp_inactivity_action (business_id, created_at DESC);
CREATE INDEX ix_csp_inactivity_action_me ON csp_inactivity_action (micro_entrepreneur_id, created_at DESC);

-- Seeds this job into the same System Jobs control panel (Agent Sweep,
-- Insights) migration 0025 already set up — 07:00 UTC = 12:30 IST, after
-- both of those have run for the day so "days inactive" reflects the
-- freshest real progress_updated_at.
INSERT INTO job_schedule_state (job_name, last_run_started_at, enabled, cadence, time_of_day)
  VALUES ('inactivityControl', 0, 1, 'daily', '07:00')
  ON CONFLICT(job_name) DO NOTHING;
