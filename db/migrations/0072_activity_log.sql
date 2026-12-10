-- 0072_activity_log.sql — who did what, and when. Append-only: rows can be added, never changed or removed.
-- Covers the actions that matter to a business owner or an auditor: approvals, calls started or cancelled, people invited or
-- removed, do-not-contact changes. business_id is empty only for platform-level actions (e.g. creating a business).
CREATE TABLE activity_log (
  id            TEXT PRIMARY KEY,
  business_id   TEXT REFERENCES business(id),
  actor_user_id TEXT NOT NULL,
  actor_role    TEXT NOT NULL,
  action        TEXT NOT NULL,
  summary       TEXT NOT NULL,
  detail        TEXT,
  created_at    INTEGER NOT NULL
);
CREATE INDEX activity_log_business_time ON activity_log (business_id, created_at DESC);

CREATE TRIGGER activity_log_no_update BEFORE UPDATE ON activity_log
BEGIN SELECT RAISE(ABORT, 'activity_log is append-only'); END;
CREATE TRIGGER activity_log_no_delete BEFORE DELETE ON activity_log
BEGIN SELECT RAISE(ABORT, 'activity_log is append-only'); END;
