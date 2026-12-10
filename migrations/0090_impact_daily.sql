-- 0090_impact_daily.sql — who is moving the numbers: TARA alone (messages and AI calls), TARA with an RM call on top, an RM alone, or nothing. One row per
-- lane per day, rewritten daily from the dashboard database's daily figures and what was sent and planned, so the verdict and the reason behind it can be read
-- today and looked back at. The reasons are kept as the sentences that were shown, with the figures they rest on.
CREATE TABLE impact_daily (
  business_id   TEXT NOT NULL REFERENCES business(id),
  as_of         TEXT NOT NULL,                       -- the last day of daily data the judgement rests on, 'YYYY-MM-DD'
  lane          TEXT NOT NULL CHECK (lane IN ('tara_only', 'tara_rm', 'rm_only', 'neither', 'network')),
  csps          INTEGER NOT NULL,
  txns_pre      INTEGER NOT NULL,                    -- transactions in the 14 days before the judged 14 days
  txns_post     INTEGER NOT NULL,                    -- transactions in the judged 14 days
  enrol_pre     INTEGER NOT NULL,
  enrol_post    INTEGER NOT NULL,
  adv_txn_pts   REAL,                                -- change in transactions minus the whole network's change, in percentage points
  adv_enrol_pts REAL,
  verdict       TEXT NOT NULL CHECK (verdict IN ('helping', 'no_effect', 'against', 'unknown')),
  confidence    TEXT NOT NULL CHECK (confidence IN ('high', 'medium', 'low')),
  headline      TEXT NOT NULL,                       -- the one sentence shown on the card
  detail        TEXT NOT NULL DEFAULT '{}',          -- JSON: every reason and figure shown when the card is opened
  computed_at   INTEGER NOT NULL,
  PRIMARY KEY (business_id, as_of, lane)
);
CREATE INDEX ix_impact_daily_lane ON impact_daily (business_id, lane, as_of);
