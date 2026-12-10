-- 0084 — every step a fed message takes down the hierarchy, for every single CSP: who fed it, which agent received it, which agents
-- passed it down, when the CSP's focus agent got it, and what happened next (sent, blocked and why, replied).
CREATE TABLE feed_hop (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id TEXT NOT NULL REFERENCES business(id),
  feed_id     TEXT NOT NULL REFERENCES agent_feed(id),
  csp_code    TEXT NOT NULL,
  step        INTEGER NOT NULL CHECK (step >= 0),            -- 0 = fed by the operator, then 1, 2, 3 ... down the hierarchy
  event       TEXT NOT NULL CHECK (event IN ('fed', 'received', 'passed_down', 'reached_focus_agent', 'sent', 'blocked', 'replied')),
  level       TEXT NOT NULL,                                 -- operator, co, circle, rbo, branch, ao, rm, dc, csp
  node_id     TEXT REFERENCES org_node(id),                  -- the part of the hierarchy this step happened at (null for the operator and the CSP)
  agent_name  TEXT,
  detail      TEXT,                                          -- in words; for blocked: the reason
  at          INTEGER NOT NULL
);
CREATE INDEX ix_feed_hop_feed ON feed_hop (feed_id, csp_code, step);
CREATE INDEX ix_feed_hop_csp ON feed_hop (business_id, csp_code, at);
