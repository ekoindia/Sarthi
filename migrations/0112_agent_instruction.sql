-- 0112 — instructions a person gives an agent from the TARA screen ("RM planner: call every Godda CSP this week").
-- A view-only leader login can read everything and write ONLY here. An instruction never changes an agent by itself:
-- it is 'new' until an admin or operator accepts it (and makes the change) or declines it, with a short answer the leader sees.
CREATE TABLE agent_instruction (
  id          TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  user_id     TEXT NOT NULL REFERENCES user(id),
  author      TEXT NOT NULL,                       -- the writer's email, kept so the list reads without a join
  agent       TEXT NOT NULL CHECK (agent IN ('rm_planner', 'nudger', 'sara', 'product_agents', 'monthly_plan', 'report', 'other')),
  text        TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'accepted', 'done', 'declined')),
  answer      TEXT,
  answered_by TEXT,
  -- TARA's own work on it once its AI writer is on: a drafted plan an admin reads before anything changes. Never applied by itself.
  ai_status   TEXT NOT NULL DEFAULT 'waiting_for_ai' CHECK (ai_status IN ('waiting_for_ai', 'drafted', 'failed')),
  ai_draft    TEXT,
  ai_at       INTEGER,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX ix_agent_instruction_biz ON agent_instruction (business_id, created_at DESC);
CREATE INDEX ix_agent_instruction_user ON agent_instruction (user_id);

-- which welcome suggestions a person has already been shown, so the next visit shows different ones
CREATE TABLE welcome_seen (
  user_id     TEXT NOT NULL REFERENCES user(id),
  business_id TEXT NOT NULL REFERENCES business(id),
  tip_key     TEXT NOT NULL,
  seen_at     INTEGER NOT NULL,
  PRIMARY KEY (user_id, tip_key)
);
CREATE INDEX ix_welcome_seen_biz ON welcome_seen (business_id);
