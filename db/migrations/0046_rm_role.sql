-- 0046_rm_role.sql — add an 'rm' role to `user`, for Relationship Managers who log
-- in to see their own daily call list (which CSPs to call, and why).
--
--   - New role value: 'rm' — business-scoped, same tenancy pin as 'business_admin'/
--     'standard_user' (business_id NOT NULL). No user-management capability, same as
--     'standard_user' (enforced in application code, not here).
--   - New column: rm_name (nullable TEXT). Only meaningful for role='rm' — it's the
--     exact string that must match micro_entrepreneur.rm_name (added by
--     db/migrations/0044_rm_dc_assignment.sql, synced from the business's own Calling
--     Sheet) so an RM's login scopes to the CSPs assigned to them there. Free-text
--     match, not a foreign key, because the sheet's RM column is itself free text.
--   - SQLite cannot ADD a table-level CHECK via ALTER TABLE, so this rebuilds the
--     table (same pattern as db/migrations/0007_user_roles_status.sql). No other table
--     is touched.

CREATE TABLE user_new (
  id            TEXT PRIMARY KEY,
  business_id   TEXT,
  role          TEXT NOT NULL,
  email         TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'active',
  rm_name       TEXT,
  created_at    INTEGER NOT NULL,
  created_by    TEXT NOT NULL,
  updated_at    INTEGER NOT NULL,
  updated_by    TEXT NOT NULL,
  FOREIGN KEY (business_id) REFERENCES business(id),
  CHECK (role IN ('operator', 'business_admin', 'standard_user', 'rm')),
  CHECK (status IN ('active', 'deactivated')),
  CHECK (
    (role = 'operator' AND business_id IS NULL)
    OR
    (role IN ('business_admin', 'standard_user', 'rm') AND business_id IS NOT NULL)
  ),
  CHECK (role != 'rm' OR rm_name IS NOT NULL)
);

INSERT INTO user_new (id, business_id, role, email, password_hash, status, rm_name,
                       created_at, created_by, updated_at, updated_by)
SELECT id, business_id, role, email, password_hash, status, NULL,
       created_at, created_by, updated_at, updated_by
FROM user;

DROP TABLE user;
ALTER TABLE user_new RENAME TO user;

CREATE UNIQUE INDEX idx_user_email ON user(lower(email));
CREATE INDEX idx_user_business_id ON user(business_id);
CREATE INDEX idx_user_business_id_role ON user(business_id, role);
CREATE INDEX idx_user_business_id_rm_name ON user(business_id, rm_name);
