-- 0013_job_recipient_state.sql — per-(job, recipient, channel) guardrail state:
-- cooldown-based resend cadence, a nudge cap, and suppression-by-reply. Makes
-- the Jobs engine stateful across runs — without this, a Job would re-notify
-- everyone who still matches its conditions on every single run, with no cap
-- or cooldown (see the approved plan: "Jobs engine: guardrail state +
-- text-field parsing"). `recipient_key` is the value of the Job's own
-- `guardrails.identityField` for that row — stable across runs even if row
-- order in the source sheet/table changes.

-- Optional per-Job guardrail config: { identityField, cooldownDays?, maxNudges? }
-- (JSON, nullable — a plain ADD COLUMN is safe here, no CHECK to rebuild for).
-- Omitted entirely = today's exact stateless behavior, zero regression for
-- Jobs already created before this migration.
ALTER TABLE job ADD COLUMN guardrails TEXT;

CREATE TABLE IF NOT EXISTS job_recipient_state (
  job_id            TEXT NOT NULL REFERENCES job(id),
  recipient_key     TEXT NOT NULL,
  channel           TEXT NOT NULL CHECK (channel IN ('whatsapp','sms','email')),
  nudge_count       INTEGER NOT NULL DEFAULT 0,
  last_notified_at  INTEGER,
  suppressed_reason TEXT,
  updated_at        INTEGER NOT NULL,
  PRIMARY KEY (job_id, recipient_key, channel)
);

-- Every `job_run_alert` outcome that was deliberately withheld (not sent) now
-- has a machine-readable reason, mirroring this app's own `nudge.withheld_reason`
-- precedent (db/migrations/0002_entities_goals.sql) for "didn't send, and why."
-- SQLite can't ALTER a CHECK constraint in place, so this recreates
-- `job_run_alert` with the widened `status` enum + the new `skip_reason`
-- column, copying existing rows over (the standard SQLite table-rebuild
-- pattern: create new, copy, drop old, rename).
CREATE TABLE job_run_alert_new (
  id                 TEXT PRIMARY KEY,
  job_run_id         TEXT NOT NULL REFERENCES job_run(id),
  recipient_label    TEXT,
  channel            TEXT NOT NULL CHECK (channel IN ('whatsapp','sms','email')),
  recipient          TEXT NOT NULL,
  status             TEXT NOT NULL CHECK (status IN ('sent','failed','skipped')),
  outbox_id          TEXT,
  error              TEXT,
  skip_reason        TEXT CHECK (skip_reason IS NULL OR skip_reason IN ('suppressed','cooldown','nudge_cap')),
  created_at         INTEGER NOT NULL
);

INSERT INTO job_run_alert_new (id, job_run_id, recipient_label, channel, recipient, status, outbox_id, error, created_at)
  SELECT id, job_run_id, recipient_label, channel, recipient, status, outbox_id, error, created_at FROM job_run_alert;

DROP TABLE job_run_alert;
ALTER TABLE job_run_alert_new RENAME TO job_run_alert;

CREATE INDEX IF NOT EXISTS ix_job_run_alert_run ON job_run_alert (job_run_id);
