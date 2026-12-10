-- 0070 — what the voice AI can know about the CSP it is phoning, and how it can ask.
--   lookup_token   an unguessable per-call secret. The voice platform may use it to ask TARA questions about THIS CSP during the call
--                  (GET/POST /api/v1/voxbot/lookup). It resolves to exactly one CSP, expires after 12 hours, and nothing else is
--                  reachable through it (same idea as voice_call_token, migration 0045).
--   briefing       a plain-text picture of the CSP prepared before the call (earnings, this month's transactions, scheme progress,
--                  logins, terminal) — what the AI would be asked for, readable by a person on the Login Day screen.
--   login_day_call_question   every question asked during a call and the answer given, so a person can check what was said.
ALTER TABLE login_day_call ADD COLUMN lookup_token TEXT;
ALTER TABLE login_day_call ADD COLUMN lookup_expires_at INTEGER;
ALTER TABLE login_day_call ADD COLUMN briefing TEXT;
ALTER TABLE login_day_call ADD COLUMN briefing_at INTEGER;
CREATE UNIQUE INDEX ux_login_day_call_token ON login_day_call (lookup_token) WHERE lookup_token IS NOT NULL;

CREATE TABLE login_day_call_question (
  id          TEXT PRIMARY KEY,
  call_row_id TEXT NOT NULL,
  asked_at    INTEGER NOT NULL,
  question    TEXT NOT NULL,
  understood  INTEGER NOT NULL,
  answer      TEXT NOT NULL
);
CREATE INDEX ix_login_day_call_question ON login_day_call_question (call_row_id, asked_at);
