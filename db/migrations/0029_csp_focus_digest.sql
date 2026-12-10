-- 0029_csp_focus_digest.sql — real data for the weekly WhatsApp "scheme
-- status + this week's focus" digest (the customer's own real, Meta-
-- approved template, registered under entities/whatsappTemplates as
-- 'focus_product_weekly': "Hi !! Namaste *{{1}}* ji !! Aapke aaj ke fayde
-- kii baat, *{{2}}* Aasha krte ha..."). {{1}} is the CSP's name, {{2}} is a
-- real, per-CSP rendering of their live DFS scheme status (PMJJBY/PMSBY/
-- APY/PMJDY target/achieved/remaining) plus whichever ONE of those schemes
-- agent/focusPlanner.js has already chosen as their current focus — the
-- same real "SARA" (scheme achievement) decision the Plans screen shows,
-- just delivered as a real WhatsApp push instead of requiring the CSP to
-- open the app.
--
-- Same append-only audit + UNIQUE-dedup shape as csp_rural_commission_action
-- (db/migrations/0028): one row per CSP per real calendar week, so however
-- often this job ticks, a CSP is only ever sent one digest per week.
CREATE TABLE csp_focus_digest_action (
  id                       TEXT PRIMARY KEY,
  business_id              TEXT NOT NULL REFERENCES business(id),
  micro_entrepreneur_id    TEXT NOT NULL REFERENCES micro_entrepreneur(id),
  week_key                 TEXT NOT NULL, -- ISO week, 'YYYY-Www', UTC
  focus_product            TEXT NOT NULL,
  action                   TEXT NOT NULL CHECK (action IN ('messaged','skipped_no_consent','skipped_no_contact','send_failed')),
  detail                   TEXT,
  created_at               INTEGER NOT NULL,
  created_by               TEXT NOT NULL,
  UNIQUE (micro_entrepreneur_id, week_key)
);
CREATE INDEX ix_csp_focus_digest_action_business ON csp_focus_digest_action (business_id, created_at DESC);
CREATE INDEX ix_csp_focus_digest_action_me ON csp_focus_digest_action (micro_entrepreneur_id, created_at DESC);

-- Seeds this job into the System Jobs control panel. 08:00 UTC = 13:30 IST,
-- after Agent Sweep (05:00) has re-run focusPlanner for the day so the
-- digest reflects a fresh focus decision. Ticks daily like every other
-- System Job; runner.js itself only ever ACTS on a real UTC Monday — the
-- UNIQUE constraint above is what actually limits real sends to once per
-- real calendar week, not the cadence.
INSERT INTO job_schedule_state (job_name, last_run_started_at, enabled, cadence, time_of_day)
  VALUES ('focusDigest', 0, 1, 'daily', '08:00')
  ON CONFLICT(job_name) DO NOTHING;
