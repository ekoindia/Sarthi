-- 0035_inactivity_escalation.sql — real escalation contacts for E.Y.E.S
-- (Inactivity Control), per explicit user request 2026-08-27: "it checks
-- inactivity and send messages accordingly to them then dc and then to rm
-- if they are not doing [anything about it]" — the exact escalation chain
-- the customer's own growth-inputs report describes ("intimates the link
-- branch and RM... escalates to higher authority if no change is
-- observed"), previously only flagged `escalated=1` in the audit log with
-- no real send anywhere, since this schema had no RM/DC contact field.
--
-- Real DC/RM contact data ALREADY exists in the Calling Sheet (District
-- Coordinator / Mobile Number DC / Email ID DC, and Relationship Manager /
-- Email of RM / Mobile No Of RM columns) — inactivityControl/runner.js now
-- fetches it live at escalation time (not a synced copy — an RM/DC
-- assignment can change, so a fresh read at the moment of escalation is
-- more correct than a stale one). This table is the real, append-only
-- audit trail of every escalation attempt, mirroring csp_inactivity_action's
-- shape.
CREATE TABLE csp_inactivity_escalation (
  id                       TEXT PRIMARY KEY,
  business_id              TEXT NOT NULL REFERENCES business(id),
  micro_entrepreneur_id    TEXT NOT NULL REFERENCES micro_entrepreneur(id),
  checkpoint_days          INTEGER NOT NULL CHECK (checkpoint_days IN (30,60,90)),
  escalated_to             TEXT NOT NULL CHECK (escalated_to IN ('dc','rm')),
  contact_name             TEXT,
  contact_email            TEXT,
  action                   TEXT NOT NULL CHECK (action IN ('messaged','skipped_no_contact','send_failed')),
  detail                   TEXT,
  created_at               INTEGER NOT NULL,
  created_by               TEXT NOT NULL
);
CREATE INDEX ix_csp_inactivity_escalation_business ON csp_inactivity_escalation (business_id, created_at DESC);
CREATE INDEX ix_csp_inactivity_escalation_me ON csp_inactivity_escalation (micro_entrepreneur_id, created_at DESC);
