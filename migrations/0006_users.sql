-- 0006_users.sql — credential table for real, verified login sessions.
--
-- Backs POST /api/v1/login (docs/specs/auth-session-contract.md §2, docs/architecture/server-auth-design.md
-- §3, T-AUTH-01). A row here is the ONLY source of a session's role/businessId: the login
-- handler mints the actor from this row, never from request input, so a client can never
-- declare its own tenancy. business_id is NULL only for role='operator'
-- ("member of nothing", not "member of everything"); the admin-with-null-business_id
-- invariant is enforced at session-mint time by auth.createSession, not by a CHECK here,
-- so a bad seed row surfaces as a 500 rather than a silently widened scope.

CREATE TABLE IF NOT EXISTS user (
  id            TEXT PRIMARY KEY,
  business_id   TEXT,                       -- NULL only for role='operator'
  role          TEXT NOT NULL,              -- 'operator' | 'business_admin'
  email         TEXT NOT NULL,
  password_hash TEXT NOT NULL,              -- scrypt, salted (never plaintext)
  created_at    INTEGER NOT NULL,
  created_by    TEXT NOT NULL,
  updated_at    INTEGER NOT NULL,
  updated_by    TEXT NOT NULL,
  FOREIGN KEY (business_id) REFERENCES business(id)
);

-- Uniqueness on lower(email): login lower-cases before lookup (contract §2), so
-- Admin@x and admin@x must not become two accounts.
CREATE UNIQUE INDEX IF NOT EXISTS idx_user_email ON user(lower(email));
