-- 0062_message_hold.sql — messages stopped at the last gate (agent/messageVerifier.js) because a figure in them did not
-- match the database, or the data under them had stopped updating. The nudge itself stays 'planned' and is retried on
-- the next export; this table is the record of why it was held and how many times.
CREATE TABLE message_hold (
  nudge_id    TEXT PRIMARY KEY,
  business_id TEXT NOT NULL,
  micro_entrepreneur_id TEXT NOT NULL,
  shape       TEXT,
  problems    TEXT NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 1,
  first_held_at INTEGER NOT NULL,
  last_held_at  INTEGER NOT NULL
);
CREATE INDEX ix_message_hold_business ON message_hold (business_id, last_held_at);
