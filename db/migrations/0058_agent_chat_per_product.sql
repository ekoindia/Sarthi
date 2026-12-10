-- 0058_agent_chat_per_product.sql — Goal Planner is really one agent per product (PMJDY, PMJJBY, ...),
-- so a thread belongs to (CSP, agent) where the agent key is 'planner:<product>', 'focus', 'sender'
-- or 'insights'. Keys are validated in code, so the fixed CHECK list from 0057 goes.
CREATE TABLE agent_chat_new (
  id          TEXT PRIMARY KEY,
  business_id TEXT NOT NULL,
  micro_entrepreneur_id TEXT NOT NULL,
  agent_key   TEXT NOT NULL,
  role        TEXT NOT NULL CHECK (role IN ('operator', 'agent')),
  body        TEXT NOT NULL,
  created_by  TEXT,
  created_at  INTEGER NOT NULL
);
INSERT INTO agent_chat_new SELECT * FROM agent_chat;
DROP TABLE agent_chat;
ALTER TABLE agent_chat_new RENAME TO agent_chat;
CREATE INDEX idx_agent_chat_thread ON agent_chat (micro_entrepreneur_id, agent_key, created_at);
