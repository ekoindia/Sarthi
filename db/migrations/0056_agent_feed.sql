-- 0056_agent_feed.sql — "Feed agent": the operator hands the agent a message and picks which
-- CSPs it is for (by RM hierarchy). The agent delivers it through the same WhatsApp hand-off as
-- every other message (shape 'feed'), once per CSP, and records what happened per CSP.
CREATE TABLE agent_feed (
  id          TEXT PRIMARY KEY,
  business_id TEXT NOT NULL,
  message     TEXT NOT NULL,
  created_by  TEXT,
  created_at  INTEGER NOT NULL
);
CREATE TABLE agent_feed_target (
  feed_id     TEXT NOT NULL REFERENCES agent_feed(id),
  micro_entrepreneur_id TEXT NOT NULL,
  external_ref TEXT,
  csp_name    TEXT,
  rm_name     TEXT,
  phone       TEXT,
  status      TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'handed_off', 'no_phone')),
  handed_off_at INTEGER,
  PRIMARY KEY (feed_id, micro_entrepreneur_id)
);
CREATE INDEX idx_agent_feed_target_status ON agent_feed_target (status);
