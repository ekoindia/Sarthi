-- 0064_workspace_invite_email.sql — invite emails waiting to be sent. TARA never sends these itself: a separate sender on the
-- rack (like the WhatsApp one) picks them up, sends them through the EKO email platform, and reports back. The email
-- platform's key lives only with that sender.
--   pending  waiting for the sender
--   sending  claimed by the sender (so two runs never send the same one)
--   sent / failed  reported by the sender
CREATE TABLE workspace_invite_email (
  id          TEXT PRIMARY KEY,
  session_id  TEXT NOT NULL,
  to_email    TEXT NOT NULL,
  name        TEXT NOT NULL,
  subject     TEXT NOT NULL,
  message     TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('pending','sending','sent','failed')),
  detail      TEXT,
  created_by  TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  claimed_at  INTEGER,
  finished_at INTEGER
);
CREATE INDEX ix_workspace_invite_email_status ON workspace_invite_email (status, created_at);
CREATE INDEX ix_workspace_invite_email_session ON workspace_invite_email (session_id, created_at);
