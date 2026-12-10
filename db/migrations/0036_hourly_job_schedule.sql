-- 0036_hourly_job_schedule.sql — per explicit user request 2026-08-27
-- ("everything should be done on a daily basis on 1 hour timestamp"): the
-- System Jobs panel's daily jobs now run at a clean, predictable schedule,
-- each exactly 1 hour apart, in real dependency order (a job that reads
-- data another job produces runs strictly after it):
--
--   05:00 UTC — Agent Sweep      (replans every Goal off the freshest synced data)
--   06:00 UTC — Insights         (reviews outcomes from that sweep)
--   07:00 UTC — E.Y.E.S          (checks inactivity off the day's real activity)
--   08:00 UTC — Eric             (manual-only now, kept in sequence for consistency)
--   09:00 UTC — SARA             (manual-only now, kept in sequence for consistency)
--
-- Sheet Sync's own per-sync schedule (db/migrations/0016 onward) is a separate,
-- more granular set of rows (one per real Google Sheet range) already
-- running earlier (04:30 UTC) and is untouched here — this migration only
-- touches the single-row System Jobs panel entries.
UPDATE job_schedule_state SET time_of_day = '05:00' WHERE job_name = 'agentSweep';
UPDATE job_schedule_state SET time_of_day = '06:00' WHERE job_name = 'insights';
UPDATE job_schedule_state SET time_of_day = '07:00' WHERE job_name = 'inactivityControl';
UPDATE job_schedule_state SET time_of_day = '08:00' WHERE job_name = 'ruralCommissionAssurance';
UPDATE job_schedule_state SET time_of_day = '09:00' WHERE job_name = 'focusDigest';
