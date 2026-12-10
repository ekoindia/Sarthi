-- 0041_inactivity_checkpoints_3_5_7.sql — E.Y.E.S's checkpoint ladder,
-- drastically shortened per explicit user request 2026-09-04: from the
-- growth-inputs report's original 3/7/15/30/60/90-day ladder down to just
-- 3/5/7 days, with escalation compressed to match — 5 days -> District
-- Coordinator, 7 days -> BOTH the DC and the RM together (see
-- jobs/inactivityControl/runner.js's own header comment for the full
-- rationale). The three tables from db/migrations/0027 and 0035 each hard-code
-- the old ladder in a CHECK constraint, which SQLite can't ALTER directly —
-- each is rebuilt here (SQLite's own documented copy/drop/rename pattern).
--
-- csp_inactivity_state (the CURRENT checkpoint pointer per CSP, used only to
-- decide "has this CSP already been notified at this tier") is genuinely
-- forward-looking, so it's rebuilt with the tight new CHECK (3,5,7) — any
-- existing pointer value that predates the new ladder (7 was already a real
-- value; 15/30/60/90 could be, on a live deployment) is reset to NULL rather
-- than rejected: a CSP whose last real checkpoint doesn't correspond to
-- anything in the new ladder is correctly "start this inactivity episode's
-- ladder over" under the new rules, not an error to fail the migration on.
--
-- csp_inactivity_action and csp_inactivity_escalation are real, append-only
-- AUDIT history — a row logged under the old ladder (e.g. checkpoint_days=15)
-- is a true historical fact and must never be rejected or silently dropped
-- just because the ladder later changed shape. Both keep a real CHECK (still
-- rejects nonsense like 0 or a negative number) but no longer hard-codes one
-- specific ladder, so a future ladder change never risks the same problem.

CREATE TABLE csp_inactivity_state_new (
  micro_entrepreneur_id   TEXT PRIMARY KEY REFERENCES micro_entrepreneur(id),
  business_id              TEXT NOT NULL REFERENCES business(id),
  last_checkpoint_days     INTEGER CHECK (last_checkpoint_days IS NULL OR last_checkpoint_days IN (3,5,7)),
  updated_at                INTEGER NOT NULL
);
INSERT INTO csp_inactivity_state_new (micro_entrepreneur_id, business_id, last_checkpoint_days, updated_at)
  SELECT micro_entrepreneur_id, business_id,
         CASE WHEN last_checkpoint_days IN (3,5,7) THEN last_checkpoint_days ELSE NULL END,
         updated_at
  FROM csp_inactivity_state;
DROP TABLE csp_inactivity_state;
ALTER TABLE csp_inactivity_state_new RENAME TO csp_inactivity_state;
CREATE INDEX ix_csp_inactivity_state_business ON csp_inactivity_state (business_id);

CREATE TABLE csp_inactivity_action_new (
  id                       TEXT PRIMARY KEY,
  business_id              TEXT NOT NULL REFERENCES business(id),
  micro_entrepreneur_id    TEXT NOT NULL REFERENCES micro_entrepreneur(id),
  checkpoint_days          INTEGER NOT NULL CHECK (checkpoint_days > 0),
  days_inactive             INTEGER NOT NULL,
  action                   TEXT NOT NULL CHECK (action IN ('messaged','skipped_no_consent','skipped_no_contact','send_failed')),
  detail                   TEXT,
  escalated                 INTEGER NOT NULL DEFAULT 0 CHECK (escalated IN (0,1)),
  created_at                INTEGER NOT NULL,
  created_by                TEXT NOT NULL
);
INSERT INTO csp_inactivity_action_new SELECT * FROM csp_inactivity_action;
DROP TABLE csp_inactivity_action;
ALTER TABLE csp_inactivity_action_new RENAME TO csp_inactivity_action;
CREATE INDEX ix_csp_inactivity_action_business ON csp_inactivity_action (business_id, created_at DESC);
CREATE INDEX ix_csp_inactivity_action_me ON csp_inactivity_action (micro_entrepreneur_id, created_at DESC);

CREATE TABLE csp_inactivity_escalation_new (
  id                       TEXT PRIMARY KEY,
  business_id              TEXT NOT NULL REFERENCES business(id),
  micro_entrepreneur_id    TEXT NOT NULL REFERENCES micro_entrepreneur(id),
  checkpoint_days          INTEGER NOT NULL CHECK (checkpoint_days > 0),
  escalated_to             TEXT NOT NULL CHECK (escalated_to IN ('dc','rm')),
  contact_name             TEXT,
  contact_email            TEXT,
  action                   TEXT NOT NULL CHECK (action IN ('messaged','skipped_no_contact','send_failed')),
  detail                   TEXT,
  created_at               INTEGER NOT NULL,
  created_by               TEXT NOT NULL
);
INSERT INTO csp_inactivity_escalation_new SELECT * FROM csp_inactivity_escalation;
DROP TABLE csp_inactivity_escalation;
ALTER TABLE csp_inactivity_escalation_new RENAME TO csp_inactivity_escalation;
CREATE INDEX ix_csp_inactivity_escalation_business ON csp_inactivity_escalation (business_id, created_at DESC);
CREATE INDEX ix_csp_inactivity_escalation_me ON csp_inactivity_escalation (micro_entrepreneur_id, created_at DESC);
