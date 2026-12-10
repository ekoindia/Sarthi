-- 0088_product_agent_input.sql — the product agents sit under each CSP. This records what each of them received from the CSP's agent
-- above it: the operator's instructions that apply to its product (given at the CSP or passed down by any agent above), and the CSP's
-- own precise readings. The CSP focus agent reads the product agents last, so everything reaches it by going down the hierarchy.
-- E.Y.E.S, Eric and SARA are not in this chain: they act on the CSP directly and are recorded in csp_focus_output.
CREATE TABLE product_agent_input (
  id              TEXT PRIMARY KEY,
  business_id     TEXT NOT NULL REFERENCES business(id),
  csp_code        TEXT NOT NULL,
  goal_id         TEXT NOT NULL REFERENCES goal(id),                  -- the product agent (one per CSP per product goal)
  context_item_id TEXT NOT NULL REFERENCES context_item(id),
  from_node_id    TEXT REFERENCES org_node(id),                       -- the agent that gave it, when it came down from a part of the hierarchy
  note            TEXT NOT NULL,
  created_at      INTEGER NOT NULL,
  UNIQUE (goal_id, context_item_id)
);
CREATE INDEX ix_product_agent_input_csp ON product_agent_input (business_id, csp_code);
