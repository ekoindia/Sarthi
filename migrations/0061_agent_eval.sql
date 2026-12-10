-- 0061_agent_eval.sql — evals and telemetry for agent effectiveness, rolled up through the mapping
-- LHO > RBO > Branch > RM > CSP (migrations 0059/0060).
--
-- Eval: a message "worked" if the CSP recorded any progress within 7 days after it was sent. That is judged
-- only on MATURED messages (sent 7+ days ago), so a message from yesterday is never counted as a failure.
-- To tell the agents' effect from normal activity, each node also carries a BASELINE: how often the same
-- CSPs recorded progress in 7-day windows that were NOT preceded by any message. lift = message rate - baseline.
--
--   agent_eval_run     telemetry of each evaluation run (when, how long, how many CSPs/messages)
--   agent_eval_node    the snapshot per day and mapping node (history = the effectiveness trend)
--   agent_eval_version the same judgement per message version (template), so a wording change can be compared
CREATE TABLE agent_eval_run (
  id          TEXT PRIMARY KEY,
  business_id TEXT NOT NULL,
  as_of       TEXT NOT NULL,
  trigger     TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed')),
  started_at  INTEGER NOT NULL,
  finished_at INTEGER,
  duration_ms INTEGER,
  csps        INTEGER,
  messages    INTEGER,
  error       TEXT
);
CREATE INDEX ix_agent_eval_run_biz ON agent_eval_run (business_id, started_at);

CREATE TABLE agent_eval_node (
  business_id TEXT NOT NULL,
  as_of       TEXT NOT NULL,
  level       TEXT NOT NULL CHECK (level IN ('business', 'lho', 'rbo', 'branch', 'rm', 'csp')),
  node_key    TEXT NOT NULL,
  node_name   TEXT NOT NULL,
  parent_key  TEXT,
  csps        INTEGER NOT NULL,
  sent        INTEGER NOT NULL,
  failed      INTEGER NOT NULL,
  matured     INTEGER NOT NULL,
  acted       INTEGER NOT NULL,
  base_windows INTEGER NOT NULL,
  base_acted  INTEGER NOT NULL,
  PRIMARY KEY (business_id, as_of, level, node_key)
);
CREATE INDEX ix_agent_eval_node_parent ON agent_eval_node (business_id, as_of, level, parent_key);

CREATE TABLE agent_eval_version (
  business_id TEXT NOT NULL,
  as_of       TEXT NOT NULL,
  template    TEXT NOT NULL,
  sent        INTEGER NOT NULL,
  failed      INTEGER NOT NULL,
  matured     INTEGER NOT NULL,
  acted       INTEGER NOT NULL,
  PRIMARY KEY (business_id, as_of, template)
);
