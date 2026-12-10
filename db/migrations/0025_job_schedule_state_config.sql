-- 0025_job_schedule_state_config.sql — turns job_schedule_state (db/migrations/0023)
-- from pure run-state into a small config+state table for the two schedulers that
-- actually produce/adjust Agent Plans (agentSweep, insights). Previously both were
-- hardcoded `enabled: true` with a fixed timeOfDay in each job's config.js, started
-- unconditionally at server boot with no way to pause, reschedule, or run on demand
-- from the UI — see entities/systemJobs for the surface this backs.
ALTER TABLE job_schedule_state ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1));
ALTER TABLE job_schedule_state ADD COLUMN cadence TEXT NOT NULL DEFAULT 'daily' CHECK (cadence IN ('daily', 'manual'));
ALTER TABLE job_schedule_state ADD COLUMN time_of_day TEXT;
ALTER TABLE job_schedule_state ADD COLUMN updated_at INTEGER;
ALTER TABLE job_schedule_state ADD COLUMN updated_by TEXT;

-- Seed rows so both jobs are visible/controllable immediately, without waiting for
-- their first tick. Values match agentSweep/config.js and insights/config.js's
-- existing timeOfDay defaults (05:00 UTC = 10:30 IST, 05:30 UTC = 11:00 IST) so
-- behavior is unchanged until someone actually edits something.
INSERT INTO job_schedule_state (job_name, last_run_started_at, enabled, cadence, time_of_day)
  VALUES ('agentSweep', 0, 1, 'daily', '05:00')
  ON CONFLICT(job_name) DO NOTHING;
INSERT INTO job_schedule_state (job_name, last_run_started_at, enabled, cadence, time_of_day)
  VALUES ('insights', 0, 1, 'daily', '05:30')
  ON CONFLICT(job_name) DO NOTHING;
