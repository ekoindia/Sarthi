-- 0034_rural_commission_via_nudges.sql — Eric's commission email now sends
-- through the REAL per-Goal Nudge/AgentPlan pipeline (Agent Sweep → human
-- Acknowledge → Nudge Sender), anchored to the CSP's real
-- 'total-transactions' Goal Nudge — not a separate standalone daily
-- scheduler. Same "everything should be interconnected" request
-- (2026-08-27) that moved SARA over. apps/server/src/index.js no longer starts
-- jobs/ruralCommission/scheduler.js's automatic daily tick; disabling it
-- here too keeps the System Jobs panel honest about that (still listed —
-- "Run now" works as a manual batch fallback — but autopilot is off).
UPDATE job_schedule_state SET enabled = 0, cadence = 'manual' WHERE job_name = 'ruralCommissionAssurance';
