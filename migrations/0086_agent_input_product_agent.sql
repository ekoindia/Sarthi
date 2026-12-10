-- What each agent in the hierarchy received, from whom, and what it passes down, so information visibly narrows on its way to the CSP.
-- One row per (instruction or fed information, agent that received it). The chain is the hierarchy: a part receives from its parent.
CREATE TABLE agent_input (
  id                    TEXT PRIMARY KEY,
  business_id           TEXT NOT NULL REFERENCES business(id),
  context_item_id       TEXT NOT NULL REFERENCES context_item(id),
  node_id               TEXT NOT NULL REFERENCES org_node(id),          -- the agent that received it
  received_from_node_id TEXT REFERENCES org_node(id),                   -- the agent above it (null = the operator gave it here)
  depth                 INTEGER NOT NULL CHECK (depth >= 0),            -- 0 = where it was given, then 1, 2, 3 ... down
  csp_count             INTEGER NOT NULL DEFAULT 0 CHECK (csp_count >= 0), -- how many CSPs it now reaches from this agent
  note                  TEXT NOT NULL,                                  -- in words: what this agent does with it
  created_at            INTEGER NOT NULL,
  UNIQUE (context_item_id, node_id)
);
CREATE INDEX ix_agent_input_node ON agent_input (business_id, node_id);

-- One agent per CSP per product: its plan and insight, which the CSP focus agent reads when it chooses.
CREATE TABLE csp_product_agent (
  business_id TEXT NOT NULL REFERENCES business(id),
  csp_code    TEXT NOT NULL,
  goal_id     TEXT NOT NULL REFERENCES goal(id),
  product     TEXT NOT NULL,
  pace_status TEXT,
  progress    REAL,
  target      REAL,
  gap         REAL,
  plan        TEXT,                                                      -- the reason the planner gave for this product reminder
  insight     TEXT NOT NULL,                                             -- one plain sentence
  is_focus    INTEGER NOT NULL DEFAULT 0 CHECK (is_focus IN (0, 1)),
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (business_id, csp_code, goal_id)
);
