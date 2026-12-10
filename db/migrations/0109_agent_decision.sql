-- 0109 — what the product agents have thought through and decided.
-- Each product agent (PMJJBY, PMSBY, APY, PMJDY, the lever agent, the pace agent) looks at the data every day, weighs its options and writes ONE decision here,
-- with the reasons, the audience and what it expects. A chief step then ranks them against each other (one themed message a day, limited RM call capacity).
-- Nothing is sent from here: a decision stays 'proposed' until the owner approves it. Later the agent measures what happened and learns from it.
CREATE TABLE agent_decision (
  id             TEXT PRIMARY KEY,
  business_id    TEXT NOT NULL REFERENCES business(id),
  agent_key      TEXT NOT NULL,
  day            TEXT NOT NULL,                       -- the IST day it was decided
  kind           TEXT NOT NULL,                       -- whatsapp_push | rm_calls | ai_calls | hold | escalate
  title          TEXT NOT NULL,
  audience_size  INTEGER NOT NULL DEFAULT 0,
  expected_units REAL NOT NULL DEFAULT 0,             -- how many sales it expects to add
  score          REAL NOT NULL DEFAULT 0,
  reasoning      TEXT NOT NULL,                       -- JSON list of plain sentences: what it saw, what it weighed, why this
  action         TEXT NOT NULL,                       -- JSON: channel, scheme, theme, audience count
  status         TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'deferred', 'approved', 'rejected', 'executed', 'measured')),
  baseline       TEXT,                                -- JSON: progress of the audience when decided, to measure against later
  outcome        TEXT,                                -- JSON: what actually happened
  created_at     INTEGER NOT NULL,
  decided_at     INTEGER,
  UNIQUE (business_id, agent_key, day)
);
CREATE INDEX ix_agent_decision_day ON agent_decision (business_id, day, status);
