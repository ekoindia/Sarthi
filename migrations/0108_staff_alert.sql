-- 0108 — messages to the people above a CSP (the District Coordinator and the RM) that must really go out.
-- E.Y.E.S told the DC/RM about a CSP that has been quiet for 5 and 7 days, but only through TARA's local outbox, which records a message and never sends it,
-- and it looked their details up in an old sheet whose columns have changed, so every one of those alerts was skipped ("no contact") and none was ever sent.
-- This table is the hand-off to the rack WhatsApp sender, the same way a nudge or an operator-fed message is: queued -> handed_off (when the sender claims it).
CREATE TABLE staff_alert (
  id              TEXT PRIMARY KEY,
  business_id     TEXT NOT NULL REFERENCES business(id),
  csp_code        TEXT NOT NULL,
  csp_name        TEXT NOT NULL,
  audience        TEXT NOT NULL CHECK (audience IN ('dc', 'rm')),
  contact_name    TEXT,
  mobile          TEXT NOT NULL,
  days_inactive   INTEGER NOT NULL,
  checkpoint_days INTEGER NOT NULL,
  day             TEXT NOT NULL,                       -- the IST day it was raised
  status          TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'handed_off', 'failed')),
  created_at      INTEGER NOT NULL,
  handed_off_at   INTEGER,
  UNIQUE (business_id, csp_code, audience, checkpoint_days, day)
);
CREATE INDEX ix_staff_alert_status ON staff_alert (business_id, status, day);
