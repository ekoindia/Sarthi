-- 0032_job_run_outcome.sql — real, persisted run-outcome tracking for every
-- System Job, not just a start timestamp. Found live 2026-08-27: SARA's
-- (focusDigest) first automatic daily run recorded `last_run_started_at`
-- but wrote ZERO real csp_focus_digest_action rows despite 356 real CSPs
-- qualifying — and there was no way to find out WHY, since the only trace
-- was `console.error` inside the running container, gone the moment that
-- container got recycled by the next deploy. `last_run_started_at` alone
-- can't distinguish "ran and genuinely had nothing to do" from "ran and
-- silently failed" — this fixes that blind spot for every job going
-- forward, not just this one.
ALTER TABLE job_schedule_state ADD COLUMN last_run_ok INTEGER; -- NULL = never run, 1 = last run succeeded, 0 = last run errored/anomalous
ALTER TABLE job_schedule_state ADD COLUMN last_run_error TEXT; -- the real error message (or anomaly description), NULL when last_run_ok = 1
ALTER TABLE job_schedule_state ADD COLUMN last_run_finished_at INTEGER; -- when the outcome above was recorded
