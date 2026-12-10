-- 0091_campaign.sql — a time-boxed push on named schemes for one circle's CSPs, worked through AI calls and messages, with its progress tracked every day against the
-- dashboard database. A campaign is made as a draft, looked at, and only an operator's activation schedules the calls and starts the messages.
CREATE TABLE campaign (
  id              TEXT PRIMARY KEY,
  business_id     TEXT NOT NULL REFERENCES business(id),
  name            TEXT NOT NULL,
  circle          TEXT NOT NULL,                         -- the Calling Sheet's circle (LHO), e.g. 'Delhi'
  dates           TEXT NOT NULL,                         -- JSON array of the campaign days, 'YYYY-MM-DD'
  apy_per_day     INTEGER NOT NULL DEFAULT 0,            -- the target for every CSP, every campaign day
  pmjjby_per_day  INTEGER NOT NULL DEFAULT 0,
  pmsby_per_day   INTEGER NOT NULL DEFAULT 0,
  channels        TEXT NOT NULL DEFAULT '["whatsapp","ai_call"]',   -- JSON array: whatsapp, ai_call
  status          TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'done', 'cancelled')),
  note            TEXT,
  created_by      TEXT NOT NULL,
  created_at      INTEGER NOT NULL,
  activated_at    INTEGER,
  cancelled_at    INTEGER
);
CREATE INDEX ix_campaign_business ON campaign (business_id, status);

-- the AI-call days a campaign made (one Login Day per campaign day), so each call can be traced back to the campaign
CREATE TABLE campaign_login_day (
  campaign_id   TEXT NOT NULL REFERENCES campaign(id),
  login_day_id  TEXT NOT NULL,
  date          TEXT NOT NULL,
  PRIMARY KEY (campaign_id, date)
);

-- one row per campaign day, rewritten each day from the dashboard database: how many CSPs there were, how many met every target, and what was done against each target
CREATE TABLE campaign_day (
  campaign_id   TEXT NOT NULL REFERENCES campaign(id),
  date          TEXT NOT NULL,
  data_ready    INTEGER NOT NULL DEFAULT 0,              -- 1 once the dashboard database has that day
  csps          INTEGER NOT NULL,
  met_all       INTEGER NOT NULL DEFAULT 0,
  apy_done      INTEGER NOT NULL DEFAULT 0,
  pmjjby_done   INTEGER NOT NULL DEFAULT 0,
  pmsby_done    INTEGER NOT NULL DEFAULT 0,
  apy_target    INTEGER NOT NULL DEFAULT 0,
  pmjjby_target INTEGER NOT NULL DEFAULT 0,
  pmsby_target  INTEGER NOT NULL DEFAULT 0,
  messaged      INTEGER NOT NULL DEFAULT 0,              -- CSPs sent a message that day
  called        INTEGER NOT NULL DEFAULT 0,              -- CSPs handed to the AI caller that day
  computed_at   INTEGER NOT NULL,
  PRIMARY KEY (campaign_id, date)
);
