-- 0022_agent_insight_knowledge.sql — the Insights agent's per-CSP-per-product
-- memory. Each Insights run now works in two layers (agent/insights/):
--   1. a sub-agent per active product reviews that product's own history
--      PLUS its past entries here, and writes one evaluation;
--   2. a rule-based "main CSP agent" (synthesize.js — same style as the
--      existing CSP focus-picker, domain/slabRules.js/focusPlanner.js) ranks
--      those evaluations and decides what actually gets applied.
-- This table is what lets step 1 build on prior cycles instead of starting
-- over each time — one row per (product, run), append-only, newest-first
-- reads. Not itself an effect path: nothing here changes a Goal or sends a
-- message: it change only what the next Insights run sees.
CREATE TABLE agent_insight_knowledge (
  id                       TEXT PRIMARY KEY,
  business_id              TEXT NOT NULL REFERENCES business(id),
  micro_entrepreneur_id    TEXT NOT NULL REFERENCES micro_entrepreneur(id),
  product_activity_id      TEXT NOT NULL REFERENCES product_activity(id),
  insight_run_id           TEXT NOT NULL REFERENCES agent_insight_run(id),
  assessment               TEXT NOT NULL,   -- one short sentence: how this product is trending
  severity                 TEXT NOT NULL CHECK (severity IN ('low','medium','high')),
  recommendation_instruction TEXT,           -- NULL when the sub-agent recommended nothing this cycle
  recommendation_directive_type TEXT CHECK (recommendation_directive_type IS NULL OR recommendation_directive_type IN ('priority_change','tone')),
  created_at               INTEGER NOT NULL,
  created_by               TEXT NOT NULL
);

CREATE INDEX ix_agent_insight_knowledge_product
  ON agent_insight_knowledge (micro_entrepreneur_id, product_activity_id, created_at DESC);
