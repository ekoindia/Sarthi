-- 0028_csp_rural_commission.sql — real data for "Eric" (Rural Commission
-- Assurance), described in the customer's own growth-inputs report: "Every
-- CSP category has a target for logins and transactions to become eligible
-- for a fixed ₹2,000 rural commission. Analyses performance, identifies
-- each CSP's gap, and autonomously decides what to send by email and
-- WhatsApp at month-start and month-end."
--
-- Real data path (confirmed live 2026-08-27, no new schema needed for the
-- inputs): two existing Sheet-Sync-fed Goals per CSP — product_activity
-- external_ref 'login-days' (target 21, fixed) and 'total-transactions'
-- (target per-CSP, from the sheet's own target column). Eligibility is
-- simply both goals' real progress_value reaching their own real
-- target_value — no hardcoded "100" anywhere; whatever the sheet says a
-- CSP's real transaction target is, is what's checked against.
--
-- csp_rural_commission_action — append-only audit log, one row per CSP per
-- (calendar month, phase) the agent actually acted on. The UNIQUE
-- constraint is the real dedup: a daily-ticking job must still only ever
-- message a CSP once per month-start window and once per month-end window,
-- however many times it happens to run inside that window.
CREATE TABLE csp_rural_commission_action (
  id                       TEXT PRIMARY KEY,
  business_id              TEXT NOT NULL REFERENCES business(id),
  micro_entrepreneur_id    TEXT NOT NULL REFERENCES micro_entrepreneur(id),
  month_key                TEXT NOT NULL, -- 'YYYY-MM', UTC calendar month
  phase                    TEXT NOT NULL CHECK (phase IN ('month_start','month_end')),
  login_days               INTEGER NOT NULL,
  login_target             INTEGER NOT NULL,
  txn_count                INTEGER NOT NULL,
  txn_target               INTEGER NOT NULL,
  eligible                 INTEGER NOT NULL CHECK (eligible IN (0,1)),
  action                   TEXT NOT NULL CHECK (action IN ('messaged','skipped_no_consent','skipped_no_contact','send_failed')),
  detail                   TEXT,
  created_at               INTEGER NOT NULL,
  created_by               TEXT NOT NULL,
  UNIQUE (micro_entrepreneur_id, month_key, phase)
);
CREATE INDEX ix_csp_rural_commission_action_business ON csp_rural_commission_action (business_id, created_at DESC);
CREATE INDEX ix_csp_rural_commission_action_me ON csp_rural_commission_action (micro_entrepreneur_id, created_at DESC);

-- Seeds this job into the same System Jobs control panel (Agent Sweep,
-- Insights, Inactivity Control) migration 0025 set up. 07:30 UTC = 13:00
-- IST, after Login Days / Total Transactions sheet syncs have run for the
-- day so the gap it reports is against fresh numbers. Runs daily; the
-- UNIQUE constraint above is what actually limits real sends to the two
-- real monthly windows, not the cadence.
INSERT INTO job_schedule_state (job_name, last_run_started_at, enabled, cadence, time_of_day)
  VALUES ('ruralCommissionAssurance', 0, 1, 'daily', '07:30')
  ON CONFLICT(job_name) DO NOTHING;
