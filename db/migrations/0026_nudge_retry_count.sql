-- 0026_nudge_retry_count.sql — lets the Supervisor's reconcile tick
-- (jobs/supervisor/runner.js) safely requeue a send_failed Nudge for
-- another attempt, capped, instead of it sitting failed forever until a
-- human notices. Only failures tagged PRE_DISPATCH (adapters.js —
-- credential/setup errors that happen before the real provider is ever
-- called) are requeued; a failure that happened after the provider call
-- itself is never auto-retried, since the message may have already gone
-- out and retrying risks a duplicate send to a real customer.
ALTER TABLE nudge ADD COLUMN retry_count INTEGER NOT NULL DEFAULT 0;
