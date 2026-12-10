-- 0037_schedule_from_10am_ist.sql — per explicit user request 2026-08-27
-- ("it should start from 10 am" — confirmed 10:00 AM IST, the business's
-- real local time, Asia/Kolkata = UTC+5:30): shifts the whole 1-hour-apart
-- daily System Jobs schedule (db/migrations/0036) to start there instead of
-- 05:00 UTC (which was 10:30 IST). Same real dependency order, same 1-hour
-- spacing, just re-anchored:
--
--   04:30 UTC (10:00 IST) — Agent Sweep
--   05:30 UTC (11:00 IST) — Insights
--   06:30 UTC (12:00 IST) — E.Y.E.S
--   07:30 UTC (13:00 IST) — Eric   (manual-only, kept in sequence)
--   08:30 UTC (14:00 IST) — SARA   (manual-only, kept in sequence)
UPDATE job_schedule_state SET time_of_day = '04:30' WHERE job_name = 'agentSweep';
UPDATE job_schedule_state SET time_of_day = '05:30' WHERE job_name = 'insights';
UPDATE job_schedule_state SET time_of_day = '06:30' WHERE job_name = 'inactivityControl';
UPDATE job_schedule_state SET time_of_day = '07:30' WHERE job_name = 'ruralCommissionAssurance';
UPDATE job_schedule_state SET time_of_day = '08:30' WHERE job_name = 'focusDigest';
