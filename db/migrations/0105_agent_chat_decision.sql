-- 0105 - what an operator wrote to a shared agent (LHO, RBO, branch, RM), what the AI decided it meant, and the instruction that came of it (apps/server/src/jobs/agentFeed/reply.js).
-- Telemetry reads it to show how each message worked out: who decided (the AI or the plain word rules), how long it took, what was passed down, and how the instruction was applied.
CREATE TABLE agent_chat_decision (
  id             TEXT PRIMARY KEY,
  business_id    TEXT NOT NULL REFERENCES business (id) ON DELETE CASCADE,
  agent_key      TEXT NOT NULL,
  node_name      TEXT,
  message        TEXT NOT NULL,
  source         TEXT NOT NULL CHECK (source IN ('ai', 'rules', 'ai_unusable', 'ai_failed', 'ai_not_set_up')),
  action         TEXT,
  product        TEXT,
  until_date     TEXT,
  reason         TEXT,
  latency_ms     INTEGER,
  error          TEXT,
  instruction_id TEXT REFERENCES context_item (id) ON DELETE SET NULL,
  created_by     TEXT,
  created_at     INTEGER NOT NULL
);
CREATE INDEX agent_chat_decision_recent ON agent_chat_decision (business_id, created_at DESC);
CREATE INDEX agent_chat_decision_instruction ON agent_chat_decision (instruction_id);
