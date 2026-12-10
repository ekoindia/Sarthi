-- 0067_workspace_guest.sql — who can do what in a Workspace conversation, and people invited WITHOUT a TARA login.
--
-- Access levels (chosen by whoever invites, changeable later):
--   view     read the conversation, the agent's steps and its documents
--   ask      view + ask questions (the agent answers from this business's real data)
--   suggest  ask + the agent may PROPOSE changes for them (a person with a login must still approve each one)
--   full     suggest + approve / reject changes + invite others   (needs a TARA login — never given to a guest)
--
-- A guest is invited by email. The email carries a link with a one-time secret; opening it signs the person in as a
-- "workspace_guest" who can reach THAT conversation only. Only a hash of the secret is stored. Revoking the invite ends their access
-- at once, even if their browser cookie is still valid.
CREATE TABLE workspace_guest_invite (
  id           TEXT PRIMARY KEY,
  session_id   TEXT NOT NULL,
  business_id  TEXT NOT NULL,
  email        TEXT NOT NULL,
  access       TEXT NOT NULL DEFAULT 'ask' CHECK (access IN ('view','ask','suggest')),
  token_hash   TEXT NOT NULL UNIQUE,
  created_by   TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL,
  revoked_at   INTEGER,
  last_used_at INTEGER
);
CREATE INDEX ix_workspace_guest_invite_session ON workspace_guest_invite (session_id, email);
CREATE INDEX ix_workspace_guest_invite_email ON workspace_guest_invite (email, revoked_at);

-- people WITH a login who were invited into a conversation get a level too (operators always have full access)
ALTER TABLE workspace_member ADD COLUMN access TEXT NOT NULL DEFAULT 'full';
