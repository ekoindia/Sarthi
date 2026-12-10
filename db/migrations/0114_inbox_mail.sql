-- 0114 — TARA's own inbox (tara@eko.co.in), read every two hours by the rack's inbox watcher (apps/senders/jobs/inbox_watch.py) and kept here, so a reply to a
-- TARA mail is never lost and is answered. Every mail is stored once (by its Gmail id). A person's mail is acknowledged once, at once ("received,
-- checking it against the Calling Sheet and the dashboard database"); once TARA's AI writer is on, TARA writes the full answer from checked figures
-- and sends it to everyone on the mail. System mail (delivery failures, security alerts) is stored and never answered.
CREATE TABLE inbox_mail (
  id           TEXT PRIMARY KEY,                    -- Gmail message id
  business_id  TEXT NOT NULL REFERENCES business(id),
  gmail_thread TEXT,                                -- Gmail thread id (not a TARA table)
  from_addr    TEXT NOT NULL,
  to_addrs     TEXT,
  cc_addrs     TEXT,
  subject      TEXT,
  sent_date    TEXT,                                -- the mail's own Date header
  body         TEXT,
  kind         TEXT NOT NULL CHECK (kind IN ('person', 'system')),
  flagged      INTEGER NOT NULL DEFAULT 0 CHECK (flagged IN (0, 1)), -- says a figure is wrong, asks to review, complains: shown first
  status       TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'acknowledged', 'answered', 'ignored', 'failed')),
  ack_at       INTEGER,
  answer       TEXT,                                -- the full answer TARA wrote (AI writer on)
  answered_at  INTEGER,
  detail       TEXT,
  received_at  INTEGER NOT NULL,                    -- when TARA stored it
  updated_at   INTEGER NOT NULL
);
CREATE INDEX ix_inbox_mail_biz ON inbox_mail (business_id, received_at DESC);
CREATE INDEX ix_inbox_mail_status ON inbox_mail (status);
