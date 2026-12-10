-- 0004_outbox.sql — message outbox (Factory message-outbox pack).
CREATE TABLE IF NOT EXISTS outbox (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  channel    TEXT NOT NULL,                -- whatsapp | sms | email
  recipient  TEXT NOT NULL,
  template   TEXT NOT NULL,                -- otp | receipt | reminder | ...
  body       TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'queued', -- queued | sent | failed
  created_at INTEGER NOT NULL
);
