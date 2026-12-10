-- 0045_voice_call_token.sql — per explicit user request 2026-09-23: their own
-- AI voice-calling platform needs to connect to TARA to answer a partner's
-- real questions mid-call. Deliberate design: the platform is handed a
-- narrow, single-purpose, short-lived token scoped to exactly ONE real
-- nudge (one partner, one call) — not open database/API access. Even if
-- the calling platform's own AI is tricked or bugged mid-call, there is
-- structurally nothing else reachable through this token to leak; a
-- compromised token only ever exposes the one partner it was issued for,
-- and only until it expires.
CREATE TABLE voice_call_token (
  token             TEXT PRIMARY KEY,
  business_id       TEXT NOT NULL REFERENCES business(id),
  nudge_id          TEXT NOT NULL REFERENCES nudge(id),
  micro_entrepreneur_id TEXT NOT NULL REFERENCES micro_entrepreneur(id),
  expires_at        INTEGER NOT NULL,
  created_at        INTEGER NOT NULL,
  created_by        TEXT NOT NULL
);
CREATE INDEX ix_voice_call_token_expires ON voice_call_token (expires_at);
