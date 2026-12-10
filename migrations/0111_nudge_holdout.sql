-- The nudger's learning loop: a small, fixed share of CSPs is deliberately NOT sent the monthly-progress message for a whole week (a hold-out group),
-- so TARA can compare them with the CSPs who were sent it and learn what the message really changes. One row per held-back message.
CREATE TABLE nudge_holdout (
  nudge_id              TEXT PRIMARY KEY REFERENCES nudge(id),
  business_id           TEXT NOT NULL REFERENCES business(id),
  micro_entrepreneur_id TEXT NOT NULL REFERENCES micro_entrepreneur(id),
  goal_id               TEXT REFERENCES goal(id),
  shape                 TEXT NOT NULL,
  week                  TEXT NOT NULL,   -- the Monday (YYYY-MM-DD) of the week the CSP was held out
  held_at               INTEGER NOT NULL
);
CREATE INDEX ix_nudge_holdout_biz ON nudge_holdout (business_id, held_at);
CREATE INDEX ix_nudge_holdout_me ON nudge_holdout (micro_entrepreneur_id);
CREATE INDEX ix_nudge_holdout_goal ON nudge_holdout (goal_id);
