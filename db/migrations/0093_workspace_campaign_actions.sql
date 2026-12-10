-- 0093 — a Workspace proposal can now also be "start a campaign", "cancel a campaign" or "tell an agent something" (said in chat; approved with one click). Same table rebuild as 0077 because SQLite cannot change a CHECK in place. Existing rows are kept as they are.
CREATE TABLE workspace_proposal_new (
  id         TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  run_id     TEXT,
  action     TEXT NOT NULL CHECK (action IN ('create_business','update_business','start_login_day','do_not_contact','schedule_rule','start_campaign','cancel_campaign','give_instruction')),
  args       TEXT NOT NULL,
  summary    TEXT NOT NULL,
  status     TEXT NOT NULL CHECK (status IN ('pending','applied','rejected','failed')),
  result     TEXT,
  decided_by TEXT,
  decided_at INTEGER,
  created_at INTEGER NOT NULL
);
INSERT INTO workspace_proposal_new (id, session_id, run_id, action, args, summary, status, result, decided_by, decided_at, created_at)
  SELECT id, session_id, run_id, action, args, summary, status, result, decided_by, decided_at, created_at FROM workspace_proposal;
DROP TABLE workspace_proposal;
ALTER TABLE workspace_proposal_new RENAME TO workspace_proposal;
CREATE INDEX ix_workspace_proposal_session ON workspace_proposal (session_id, created_at);
