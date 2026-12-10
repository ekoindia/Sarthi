-- 0023_job_schedule_state.sql — durable "last ran" state for the daily-cadence
-- schedulers (agentSweep, insights, ...). Previously each scheduler only kept
-- `lastRunStartedAt` in an in-memory closure variable — correct for the
-- process's own lifetime, but every deploy restart (or crash) forgot it had
-- already run today, so the scheduler saw its scheduled time as still due and
-- replayed a full sweep across every real goal immediately on startup. On a
-- large real dataset (thousands of goals) that meant several minutes of heavy
-- CPU load right after every restart, competing with real traffic. A tiny
-- durable table fixes this at the root: the scheduler reads/writes here
-- instead of a variable that a restart wipes.
CREATE TABLE job_schedule_state (
  job_name          TEXT PRIMARY KEY,
  last_run_started_at INTEGER NOT NULL
);
