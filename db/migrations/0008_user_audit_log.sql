-- 0008_user_audit_log.sql — append-only audit trail for user/role/permission changes.
-- See docs/architecture/audit-log-migration.md (this file's design doc), docs/architecture/audit-data-model.md
-- (original schema draft), and docs/product/audit-trail-prd.md (product requirements). Adds ONE
-- new table; no existing table is touched.
--
--   - One row per successful create/deactivate/reactivate on `user`
--     (docs/product/audit-trail-prd.md §0.2, §3). Capture wiring into
--     entities/users/{adminController,repository}.js is downstream build work, not this
--     file — see docs/architecture/audit-trail-architecture.md.
--   - Append-only by construction: the (downstream) repository module for this table
--     exposes an insert/append function only, and the two triggers below reject any
--     UPDATE/DELETE attempt at the engine layer regardless of which code path tries it.
--   - `business_id` carries an FK to business(id) (business is soft-deleted, never
--     hard-deleted, so this FK can never orphan). `actor_user_id`/`target_entity_id` are
--     captured by value, no FK to user(id) — same convention as user.created_by/updated_by
--     (docs/architecture/data-model-users.md §1.4), so deactivating a user never orphans a reference to
--     them here.

CREATE TABLE user_audit_log (
  id                 TEXT PRIMARY KEY,
  business_id        TEXT NOT NULL,
  actor_user_id      TEXT NOT NULL,
  actor_role         TEXT NOT NULL,
  target_entity_type TEXT NOT NULL DEFAULT 'user',
  target_entity_id   TEXT NOT NULL,
  action             TEXT NOT NULL,
  changes            TEXT NOT NULL,             -- JSON: {field: {old, new}}
  created_at         INTEGER NOT NULL,
  FOREIGN KEY (business_id) REFERENCES business(id),
  CHECK (actor_role IN ('operator', 'business_admin', 'standard_user')),
  CHECK (target_entity_type IN ('user')),
  CHECK (action IN ('create', 'deactivate', 'reactivate'))
);

CREATE INDEX idx_user_audit_log_business_created
  ON user_audit_log(business_id, created_at, id);
CREATE INDEX idx_user_audit_log_business_target
  ON user_audit_log(business_id, target_entity_id, created_at);
CREATE INDEX idx_user_audit_log_business_actor
  ON user_audit_log(business_id, actor_user_id, created_at);
CREATE INDEX idx_user_audit_log_business_action
  ON user_audit_log(business_id, action, created_at);
CREATE INDEX idx_user_audit_log_created
  ON user_audit_log(created_at, id);

CREATE TRIGGER trg_user_audit_log_no_update
BEFORE UPDATE ON user_audit_log
BEGIN
  SELECT RAISE(ABORT, 'user_audit_log is append-only: rows are never updated');
END;

CREATE TRIGGER trg_user_audit_log_no_delete
BEFORE DELETE ON user_audit_log
BEGIN
  SELECT RAISE(ABORT, 'user_audit_log is append-only: rows are never deleted');
END;
