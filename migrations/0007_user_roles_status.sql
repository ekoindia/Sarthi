-- 0007_user_roles_status.sql — add the 'standard_user' role and an active/deactivated
-- status flag to `user`; turn the existing comment-only (role, business_id) invariant
-- into a real CHECK constraint. See docs/architecture/data-model-users.md §1-3.
--
--   - New role value: 'standard_user' — business-scoped, same tenancy pin as
--     'business_admin', no user-management capability (enforced in application code,
--     not here; this migration only widens the allowed value set).
--   - New column: status ('active' | 'deactivated', default 'active'). A deactivated
--     user's login is rejected by the application layer, same 401 invalid_credentials
--     as wrong-password (unchanged by this file).
--   - Existing rows: every row gets status='active'; role carried through unchanged.
--   - SQLite cannot ADD a table-level CHECK via ALTER TABLE, so this rebuilds the table
--     (create user_new -> copy -> drop -> rename). This is the ONLY schema change in
--     this file; no other table is touched.

CREATE TABLE user_new (
  id            TEXT PRIMARY KEY,
  business_id   TEXT,
  role          TEXT NOT NULL,
  email         TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'active',
  created_at    INTEGER NOT NULL,
  created_by    TEXT NOT NULL,
  updated_at    INTEGER NOT NULL,
  updated_by    TEXT NOT NULL,
  FOREIGN KEY (business_id) REFERENCES business(id),
  CHECK (role IN ('operator', 'business_admin', 'standard_user')),
  CHECK (status IN ('active', 'deactivated')),
  CHECK (
    (role = 'operator' AND business_id IS NULL)
    OR
    (role IN ('business_admin', 'standard_user') AND business_id IS NOT NULL)
  )
);

INSERT INTO user_new (id, business_id, role, email, password_hash, status,
                       created_at, created_by, updated_at, updated_by)
SELECT id, business_id, role, email, password_hash, 'active',
       created_at, created_by, updated_at, updated_by
FROM user;

DROP TABLE user;
ALTER TABLE user_new RENAME TO user;

CREATE UNIQUE INDEX idx_user_email ON user(lower(email));
CREATE INDEX idx_user_business_id ON user(business_id);
CREATE INDEX idx_user_business_id_role ON user(business_id, role);
