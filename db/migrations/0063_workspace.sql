-- 0063_workspace.sql — the Workspace: a Claude-style place to open a business, ask anything about it, and have an
-- agent work in the background. Every step the agent takes is stored so the screen can show what it is doing.
--   workspace_session   one conversation (about one business, or about a business that does not exist yet)
--   workspace_message   what the person and the agent said
--   workspace_run       one background piece of work started by a message
--   workspace_step      the broken-down steps of a run (thinking, looking something up, proposing a change)
--   workspace_proposal  a change to a business that waits for a person to approve it before anything is changed
--   workspace_artifact  a document / page the agent made
--   workspace_member    people invited into a session
CREATE TABLE workspace_session (
  id          TEXT PRIMARY KEY,
  business_id TEXT,
  title       TEXT NOT NULL,
  created_by  TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX ix_workspace_session_business ON workspace_session (business_id, updated_at);

CREATE TABLE workspace_message (
  id         TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  role       TEXT NOT NULL CHECK (role IN ('user','assistant')),
  user_id    TEXT,
  text       TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX ix_workspace_message_session ON workspace_message (session_id, created_at);

CREATE TABLE workspace_run (
  id          TEXT PRIMARY KEY,
  session_id  TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('running','done','failed')),
  started_by  TEXT NOT NULL,
  started_at  INTEGER NOT NULL,
  finished_at INTEGER,
  error       TEXT
);
CREATE INDEX ix_workspace_run_session ON workspace_run (session_id, started_at);

CREATE TABLE workspace_step (
  id         TEXT PRIMARY KEY,
  run_id     TEXT NOT NULL,
  seq        INTEGER NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('note','lookup','proposal','artifact','error')),
  title      TEXT NOT NULL,
  detail     TEXT,
  status     TEXT NOT NULL CHECK (status IN ('running','done','failed')),
  started_at INTEGER NOT NULL,
  ended_at   INTEGER
);
CREATE INDEX ix_workspace_step_run ON workspace_step (run_id, seq);

CREATE TABLE workspace_proposal (
  id         TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  run_id     TEXT,
  action     TEXT NOT NULL CHECK (action IN ('create_business','update_business')),
  args       TEXT NOT NULL,
  summary    TEXT NOT NULL,
  status     TEXT NOT NULL CHECK (status IN ('pending','applied','rejected','failed')),
  result     TEXT,
  decided_by TEXT,
  decided_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX ix_workspace_proposal_session ON workspace_proposal (session_id, created_at);

CREATE TABLE workspace_artifact (
  id         TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  business_id TEXT,
  title      TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('markdown','html')),
  content    TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX ix_workspace_artifact_session ON workspace_artifact (session_id, created_at);

CREATE TABLE workspace_member (
  session_id TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  added_by   TEXT NOT NULL,
  added_at   INTEGER NOT NULL,
  PRIMARY KEY (session_id, user_id)
);
