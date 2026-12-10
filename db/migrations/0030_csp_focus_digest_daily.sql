-- 0030_csp_focus_digest_daily.sql — SARA's focus digest (db/migrations/0029)
-- moves from once-a-week to a real automatic DAILY send, per explicit user
-- request 2026-08-27: "the agent should learn and send different messages
-- daily with same template ... this should happen automatically." The
-- content already changes every real run (it reads live goal/focus-plan
-- state fresh each time) — this migration just widens the dedup grain from
-- one real ISO week to one real UTC calendar day.
--
-- csp_focus_digest_action had zero real rows in production (the weekly
-- job never actually fired live before this change — it only ever ticked
-- on a real Monday, and today wasn't one), so this is a clean rebuild, not
-- a data migration: `week_key` becomes `day_key` ('YYYY-MM-DD' instead of
-- 'YYYY-Www').
DROP TABLE csp_focus_digest_action;

CREATE TABLE csp_focus_digest_action (
  id                       TEXT PRIMARY KEY,
  business_id              TEXT NOT NULL REFERENCES business(id),
  micro_entrepreneur_id    TEXT NOT NULL REFERENCES micro_entrepreneur(id),
  day_key                  TEXT NOT NULL, -- 'YYYY-MM-DD', UTC
  focus_product            TEXT NOT NULL,
  action                   TEXT NOT NULL CHECK (action IN ('messaged','skipped_no_consent','skipped_no_contact','send_failed')),
  detail                   TEXT,
  created_at               INTEGER NOT NULL,
  created_by               TEXT NOT NULL,
  UNIQUE (micro_entrepreneur_id, day_key)
);
CREATE INDEX ix_csp_focus_digest_action_business ON csp_focus_digest_action (business_id, created_at DESC);
CREATE INDEX ix_csp_focus_digest_action_me ON csp_focus_digest_action (micro_entrepreneur_id, created_at DESC);
