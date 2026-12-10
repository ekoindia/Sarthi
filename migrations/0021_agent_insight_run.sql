-- 0021_agent_insight_run.sql — audit trail for the Insights agent
-- (agent/insights/). Routine per-Goal planning no longer calls an LLM at
-- all (Settings → LLM Provider = 'offline', a pure template engine over the
-- same Calling-Sheet-sourced facts every provider always used) — the only
-- place AI still runs is this periodic, per-CSP retrospective: it reviews a
-- CSP's own send/outcome history and writes ordinary AgentFeedback rows
-- (the same 'nudge the agent' mechanism an operator already uses) so its
-- conclusions flow into the next sweep through the existing, already-
-- reviewed pipeline — no new effect path, no schema change to planning.
-- This table exists only so an autonomous run (no human review before its
-- feedback applies) is still fully auditable: what was fed in, what the
-- model said, and exactly which AgentFeedback rows it produced.
CREATE TABLE agent_insight_run (
  id                       TEXT PRIMARY KEY,
  business_id              TEXT NOT NULL REFERENCES business(id),
  micro_entrepreneur_id    TEXT NOT NULL REFERENCES micro_entrepreneur(id),
  run_at                   INTEGER NOT NULL,
  status                   TEXT NOT NULL CHECK (status IN ('applied','no_recommendation','failed')),
  summary_json             TEXT NOT NULL,   -- the aggregated history handed to the model
  raw_output               TEXT,             -- the model's raw reply, for audit
  recommendations_json     TEXT,             -- validated recommendations actually applied
  feedback_ids_json        TEXT,             -- agent_feedback.id's this run created
  error                    TEXT,
  created_at               INTEGER NOT NULL,
  created_by               TEXT NOT NULL
);

CREATE INDEX ix_agent_insight_run_me ON agent_insight_run (micro_entrepreneur_id, run_at DESC);
CREATE INDEX ix_agent_insight_run_business ON agent_insight_run (business_id, run_at DESC);
