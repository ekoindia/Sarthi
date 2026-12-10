-- 0100 — an AI-calling day is not a table of its own: it is a DAY OF A CAMPAIGN. The tables are now
--     campaign (the push)  ->  campaign_day (one day of it; carries the AI-calling status when the campaign calls that day)  ->  campaign_call (one call per CSP)
-- login_day is gone (its circle is the campaign's circle, its call date is the day's date, its status is the day's call_status);
-- login_day_call is now campaign_call (day_id -> campaign_day) and login_day_call_question is now campaign_call_question.
-- A Login Day made on its own is a campaign of kind 'login_day' with one day. Every id of a calling day is kept (it becomes the id of the campaign day).

CREATE TABLE campaign_day_new (
  id                TEXT PRIMARY KEY,
  campaign_id       TEXT NOT NULL REFERENCES campaign (id) ON DELETE CASCADE,
  date              TEXT NOT NULL,
  -- how the day went against the campaign's targets (rewritten each morning from the bank data)
  data_ready        INTEGER NOT NULL DEFAULT 0,
  csps              INTEGER NOT NULL DEFAULT 0,
  met_all           INTEGER NOT NULL DEFAULT 0,
  apy_done          INTEGER NOT NULL DEFAULT 0,
  pmjjby_done       INTEGER NOT NULL DEFAULT 0,
  pmsby_done        INTEGER NOT NULL DEFAULT 0,
  apy_target        INTEGER NOT NULL DEFAULT 0,
  pmjjby_target     INTEGER NOT NULL DEFAULT 0,
  pmsby_target      INTEGER NOT NULL DEFAULT 0,
  messaged          INTEGER NOT NULL DEFAULT 0,
  called            INTEGER NOT NULL DEFAULT 0,
  computed_at       INTEGER NOT NULL DEFAULT 0,
  -- the AI calls of this day; all empty when the campaign makes no calls on it
  call_status       TEXT CHECK (call_status IN ('scheduled', 'calling', 'done', 'cancelled')),
  call_text         TEXT,
  login_date        TEXT,
  call_created_by   TEXT,
  call_created_at   INTEGER,
  call_updated_at   INTEGER,
  call_cancelled_at INTEGER,
  UNIQUE (campaign_id, date)
);

-- 1. every calling day becomes the day of its campaign (same id)
INSERT INTO campaign_day_new (id, campaign_id, date, call_status, call_text, login_date, call_created_by, call_created_at, call_updated_at, call_cancelled_at)
  SELECT id, campaign_id, call_date, status, scheme_text, login_date, created_by, created_at, updated_at, cancelled_at FROM login_day;

-- 2. the progress figures already kept for a day go onto the same row; days with no calling day keep their own row
UPDATE campaign_day_new SET
  data_ready = (SELECT o.data_ready FROM campaign_day o WHERE o.campaign_id = campaign_day_new.campaign_id AND o.date = campaign_day_new.date),
  csps = (SELECT o.csps FROM campaign_day o WHERE o.campaign_id = campaign_day_new.campaign_id AND o.date = campaign_day_new.date),
  met_all = (SELECT o.met_all FROM campaign_day o WHERE o.campaign_id = campaign_day_new.campaign_id AND o.date = campaign_day_new.date),
  apy_done = (SELECT o.apy_done FROM campaign_day o WHERE o.campaign_id = campaign_day_new.campaign_id AND o.date = campaign_day_new.date),
  pmjjby_done = (SELECT o.pmjjby_done FROM campaign_day o WHERE o.campaign_id = campaign_day_new.campaign_id AND o.date = campaign_day_new.date),
  pmsby_done = (SELECT o.pmsby_done FROM campaign_day o WHERE o.campaign_id = campaign_day_new.campaign_id AND o.date = campaign_day_new.date),
  apy_target = (SELECT o.apy_target FROM campaign_day o WHERE o.campaign_id = campaign_day_new.campaign_id AND o.date = campaign_day_new.date),
  pmjjby_target = (SELECT o.pmjjby_target FROM campaign_day o WHERE o.campaign_id = campaign_day_new.campaign_id AND o.date = campaign_day_new.date),
  pmsby_target = (SELECT o.pmsby_target FROM campaign_day o WHERE o.campaign_id = campaign_day_new.campaign_id AND o.date = campaign_day_new.date),
  messaged = (SELECT o.messaged FROM campaign_day o WHERE o.campaign_id = campaign_day_new.campaign_id AND o.date = campaign_day_new.date),
  called = (SELECT o.called FROM campaign_day o WHERE o.campaign_id = campaign_day_new.campaign_id AND o.date = campaign_day_new.date),
  computed_at = (SELECT o.computed_at FROM campaign_day o WHERE o.campaign_id = campaign_day_new.campaign_id AND o.date = campaign_day_new.date)
WHERE EXISTS (SELECT 1 FROM campaign_day o WHERE o.campaign_id = campaign_day_new.campaign_id AND o.date = campaign_day_new.date);

INSERT INTO campaign_day_new (id, campaign_id, date, data_ready, csps, met_all, apy_done, pmjjby_done, pmsby_done, apy_target, pmjjby_target, pmsby_target, messaged, called, computed_at)
  SELECT lower(hex(randomblob(16))), o.campaign_id, o.date, o.data_ready, o.csps, o.met_all, o.apy_done, o.pmjjby_done, o.pmsby_done, o.apy_target, o.pmjjby_target, o.pmsby_target, o.messaged, o.called, o.computed_at
    FROM campaign_day o WHERE NOT EXISTS (SELECT 1 FROM campaign_day_new n WHERE n.campaign_id = o.campaign_id AND n.date = o.date);

-- park the calls while the tables are rebuilt, so the new tables are created only when the table they point at exists
CREATE TABLE tmp_calls AS SELECT * FROM login_day_call;
CREATE TABLE tmp_questions AS SELECT * FROM login_day_call_question;

DROP TABLE login_day_call_question;
DROP TABLE login_day_call;
DROP TABLE login_day;
DROP TABLE campaign_day;
ALTER TABLE campaign_day_new RENAME TO campaign_day;

CREATE TABLE campaign_call (
  id                    TEXT PRIMARY KEY,
  day_id                TEXT NOT NULL REFERENCES campaign_day (id) ON DELETE CASCADE,
  business_id           TEXT NOT NULL REFERENCES business (id),
  micro_entrepreneur_id TEXT NOT NULL REFERENCES micro_entrepreneur (id),
  csp_code              TEXT NOT NULL,
  name                  TEXT NOT NULL,
  mobile                TEXT,                 -- 10 digits
  branch_name           TEXT,
  scheme_name           TEXT NOT NULL,
  call_id               TEXT NOT NULL UNIQUE, -- OUR tracking id: the voice platform sends it back in its callbacks
  status                TEXT NOT NULL CHECK (status IN ('planned','claimed','queued','failed','skipped')),
  detail                TEXT,
  batch_id              TEXT,                 -- the voice platform's batch id once it accepted the call
  planned_at            INTEGER NOT NULL,
  claimed_at            INTEGER,
  handed_at             INTEGER,
  result                TEXT,                 -- what the platform later reports about the call (webhook), raw JSON
  result_at             INTEGER,
  lookup_token          TEXT,
  lookup_expires_at     INTEGER,
  briefing              TEXT,
  briefing_at           INTEGER,
  UNIQUE (day_id, micro_entrepreneur_id)
);
INSERT INTO campaign_call (id, day_id, business_id, micro_entrepreneur_id, csp_code, name, mobile, branch_name, scheme_name, call_id, status, detail, batch_id, planned_at, claimed_at, handed_at, result, result_at, lookup_token, lookup_expires_at, briefing, briefing_at)
  SELECT id, login_day_id, business_id, micro_entrepreneur_id, csp_code, name, mobile, branch_name, scheme_name, call_id, status, detail, batch_id, planned_at, claimed_at, handed_at, result, result_at, lookup_token, lookup_expires_at, briefing, briefing_at FROM tmp_calls;

CREATE TABLE campaign_call_question (
  id          TEXT PRIMARY KEY,
  call_row_id TEXT NOT NULL REFERENCES campaign_call (id) ON DELETE CASCADE,
  asked_at    INTEGER NOT NULL,
  question    TEXT NOT NULL,
  understood  INTEGER NOT NULL,
  answer      TEXT NOT NULL
);
INSERT INTO campaign_call_question (id, call_row_id, asked_at, question, understood, answer) SELECT id, call_row_id, asked_at, question, understood, answer FROM tmp_questions;

DROP TABLE tmp_calls;
DROP TABLE tmp_questions;

CREATE INDEX ix_campaign_day_call ON campaign_day (call_status, date);
CREATE INDEX ix_campaign_call_status ON campaign_call (day_id, status);
CREATE UNIQUE INDEX ux_campaign_call_token ON campaign_call (lookup_token) WHERE lookup_token IS NOT NULL;
CREATE INDEX ix_campaign_call_business ON campaign_call (business_id);
CREATE INDEX ix_campaign_call_csp ON campaign_call (micro_entrepreneur_id);
CREATE INDEX ix_campaign_call_question ON campaign_call_question (call_row_id, asked_at);
