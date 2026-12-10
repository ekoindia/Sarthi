-- 0092_insight_scenarios.sql — the Insights agent now names the situation it found (a scenario) and keeps the evidence it was judged on, so what it concluded about a
-- CSP's scheme can be read, counted across all CSPs, and checked. Rows written before this have neither.
ALTER TABLE agent_insight_knowledge ADD COLUMN scenario TEXT;
ALTER TABLE agent_insight_knowledge ADD COLUMN evidence TEXT;          -- JSON array of short sentences with the numbers
ALTER TABLE agent_insight_knowledge ADD COLUMN also_json TEXT;         -- JSON array: other scenarios that also applied
CREATE INDEX ix_agent_insight_knowledge_scenario ON agent_insight_knowledge (business_id, scenario, created_at);
