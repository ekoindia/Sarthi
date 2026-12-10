-- 0019_nudge_send_status.sql — lets a Nudge record that it was actually
-- DELIVERED (not just decided/exported). db/migrations/0002 designed `nudge` for
-- a human-curated daily .md export only (status IN
-- ('planned','included_in_export','withheld')) — there was no path for this
-- app's own real messaging adapters (adapters.js#resolveMessageSender,
-- already used by the Jobs engine for real SMTP/WhatsApp sends) to mark a
-- Nudge as actually sent once its AgentPlan is acknowledged. Adds 'sent' and
-- 'send_failed', plus `sent_at`/`send_error` for the audit trail.
--
-- Table rebuild (node:sqlite can't ALTER a CHECK constraint in place) — same
-- pattern already used for job_run_alert.status and sheet_sync.target_value.

-- Faithful copy of db/migrations/0002's nudge table (plus the later
-- ALTER-added `cited_signal` column) — every original NOT NULL/CHECK/DEFAULT
-- preserved exactly, with ONLY the two changes this migration is actually
-- for: `status`'s CHECK gains 'sent'/'send_failed', and two new nullable
-- audit columns (`sent_at`, `send_error`) are added.
CREATE TABLE nudge_new (
  id                       TEXT PRIMARY KEY,
  business_id              TEXT NOT NULL REFERENCES business(id),
  agent_plan_id            TEXT NOT NULL REFERENCES agent_plan(id),
  goal_id                  TEXT NOT NULL REFERENCES goal(id),
  micro_entrepreneur_id    TEXT NOT NULL REFERENCES micro_entrepreneur(id),
  channel                  TEXT NOT NULL CHECK (channel IN ('sms','whatsapp','email','call')),
  what                     TEXT NOT NULL,
  why                      TEXT NOT NULL,
  why_progress_event_id    TEXT REFERENCES progress_event(id),
  cta                      TEXT NOT NULL,
  cta_link                 TEXT,
  scheduled_for            TEXT NOT NULL CHECK (scheduled_for GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND COALESCE(strftime('%Y-%m-%d', scheduled_for), '') = scheduled_for),
  send_window              TEXT,
  priority                 TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')),
  language                 TEXT NOT NULL,
  status                   TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','included_in_export','withheld','sent','send_failed')),
  withheld_reason          TEXT CHECK (withheld_reason IS NULL OR withheld_reason IN
                             ('fatigue_cap','no_consent','quiet_hours','goal_already_achieved','operator_suppressed','missing_contact')),
  sent_at                  INTEGER,
  send_error               TEXT,
  created_at               INTEGER NOT NULL,
  created_by               TEXT NOT NULL,
  updated_at               INTEGER NOT NULL,
  updated_by               TEXT NOT NULL,
  cited_signal             TEXT
);

INSERT INTO nudge_new (
  id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why,
  why_progress_event_id, cta, cta_link, scheduled_for, send_window, priority, language,
  status, withheld_reason, sent_at, send_error, created_at, created_by, updated_at,
  updated_by, cited_signal
)
SELECT
  id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why,
  why_progress_event_id, cta, cta_link, scheduled_for, send_window, priority, language,
  status, withheld_reason, NULL, NULL, created_at, created_by, updated_at,
  updated_by, cited_signal
FROM nudge;

DROP TABLE nudge;
ALTER TABLE nudge_new RENAME TO nudge;

CREATE INDEX ix_nudge_business_channel_scheduled
  ON nudge (business_id, channel, scheduled_for);
CREATE INDEX ix_nudge_business_status_scheduled
  ON nudge (business_id, status, scheduled_for);
CREATE INDEX ix_nudge_plan ON nudge (agent_plan_id);
