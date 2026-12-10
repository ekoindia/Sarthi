-- 0057_agent_chat.sql — talk to an agent about ONE CSP. The operator opens a CSP, sees the four agents
-- working for it (Goal Planner, CSP Focus Agent, Nudge Sender, Insights Agent), clicks one and
-- writes to it. Messages are stored per (CSP, agent) as a thread. Agent replies will be added to the
-- same thread once an AI key is connected (role = 'agent'); until then only operator notes exist.
CREATE TABLE agent_chat (
  id          TEXT PRIMARY KEY,
  business_id TEXT NOT NULL,
  micro_entrepreneur_id TEXT NOT NULL,
  agent_key   TEXT NOT NULL CHECK (agent_key IN ('planner', 'focus', 'sender', 'insights')),
  role        TEXT NOT NULL CHECK (role IN ('operator', 'agent')),
  body        TEXT NOT NULL,
  created_by  TEXT,
  created_at  INTEGER NOT NULL
);
CREATE INDEX idx_agent_chat_thread ON agent_chat (micro_entrepreneur_id, agent_key, created_at);
