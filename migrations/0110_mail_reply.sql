-- 0110 — replies that come back to TARA from the mails it sends to RMs and leaders.
-- The mail platform can only send, so a reply cannot be read from an inbox. Each mail carries a "Reply to TARA" button that opens a small page
-- (signed link, no login); what the person writes is kept here and shown in the daily leadership report and on the Today page.
-- source 'web' = written on the reply page. source 'email' is reserved for the day TARA is given a mailbox it can read.
CREATE TABLE mail_reply (
  id          TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  audience    TEXT NOT NULL CHECK (audience IN ('rm', 'leader', 'owner')),
  who         TEXT NOT NULL,                       -- the RM's or product owner's name, or the leader's address
  kind        TEXT NOT NULL,                       -- rm_morning | rm_noon | owner_morning | owner_noon | leader_report
  day         TEXT NOT NULL,                       -- the IST day the mail was about
  topic       TEXT,                                -- what the answer is about, e.g. "calls not marked"
  text        TEXT NOT NULL,
  source      TEXT NOT NULL DEFAULT 'web' CHECK (source IN ('web', 'email')),
  created_at  INTEGER NOT NULL
);
CREATE INDEX ix_mail_reply_time ON mail_reply (business_id, created_at DESC);
