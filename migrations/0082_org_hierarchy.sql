-- 0082 — the hierarchy, an agent for every part of it, and the tables the CSP focus agent reads and writes.
-- See docs/architecture/HOW_IT_WORKS.md. Every table carries business_id, so one business never sees another.

-- ---- every part of the bank and of Eko's field team ----------------------------------------------------------------
CREATE TABLE org_node (
  id          TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  level       TEXT NOT NULL CHECK (level IN ('co', 'circle', 'ao', 'rbo', 'branch', 'rm', 'dc', 'district', 'state', 'sub_ko')),
  key         TEXT NOT NULL,                               -- unique inside (business, level): e.g. 'Patna', 'Patna|SAHARSA', '7115', 'Vandana|Anil Sharma'
  name        TEXT NOT NULL,
  parent_id   TEXT REFERENCES org_node(id),
  status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'unassigned', 'unknown', 'retired')),
  csp_count   INTEGER NOT NULL DEFAULT 0,
  active_count INTEGER NOT NULL DEFAULT 0,
  synced_at   INTEGER NOT NULL DEFAULT 0,
  UNIQUE (business_id, level, key),
  CHECK (parent_id IS NULL OR parent_id <> id)
);
CREATE INDEX ix_org_node_parent ON org_node (parent_id);
CREATE INDEX ix_org_node_level ON org_node (business_id, level);

-- the agent that looks after one part (LHO agent, RBO agent, branch agent, RM agent, DC agent ...)
CREATE TABLE node_agent (
  node_id     TEXT PRIMARY KEY REFERENCES org_node(id),
  business_id TEXT NOT NULL REFERENCES business(id),
  name        TEXT NOT NULL,
  knowledge   TEXT,                                        -- JSON: what this agent knows about its own area
  status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused')),
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

-- "everything above this part" (and itself, depth 0): one lookup answers "all parts under X" and "all agents above this CSP"
CREATE TABLE org_path (
  business_id TEXT NOT NULL REFERENCES business(id),
  node_id     TEXT NOT NULL REFERENCES org_node(id),
  ancestor_id TEXT NOT NULL REFERENCES org_node(id),
  depth       INTEGER NOT NULL CHECK (depth >= 0),
  PRIMARY KEY (node_id, ancestor_id)
);
CREATE INDEX ix_org_path_ancestor ON org_path (ancestor_id);

CREATE TABLE org_contact (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id TEXT NOT NULL REFERENCES business(id),
  node_id     TEXT NOT NULL REFERENCES org_node(id),
  role        TEXT NOT NULL,
  name        TEXT,
  email       TEXT,
  mobile      TEXT,
  source      TEXT NOT NULL DEFAULT 'sheet',
  UNIQUE (node_id, role)
);

-- where each CSP sits in every chain (one row per CSP)
CREATE TABLE csp_org (
  business_id TEXT NOT NULL REFERENCES business(id),
  csp_code    TEXT NOT NULL,
  micro_entrepreneur_id TEXT,
  circle_id   TEXT REFERENCES org_node(id),
  rbo_id      TEXT REFERENCES org_node(id),
  branch_id   TEXT REFERENCES org_node(id),
  ao_id       TEXT REFERENCES org_node(id),
  rm_id       TEXT REFERENCES org_node(id),
  dc_id       TEXT REFERENCES org_node(id),
  district_id TEXT REFERENCES org_node(id),
  state_id    TEXT REFERENCES org_node(id),
  rbo_source  TEXT NOT NULL DEFAULT 'unknown' CHECK (rbo_source IN ('branch_master', 'sheet_number', 'unknown')),
  synced_at   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (business_id, csp_code)
);
CREATE INDEX ix_csp_org_circle ON csp_org (circle_id);
CREATE INDEX ix_csp_org_rbo ON csp_org (rbo_id);
CREATE INDEX ix_csp_org_branch ON csp_org (branch_id);
CREATE INDEX ix_csp_org_ao ON csp_org (ao_id);
CREATE INDEX ix_csp_org_rm ON csp_org (rm_id);
CREATE INDEX ix_csp_org_dc ON csp_org (dc_id);

-- what did not map cleanly, per run
CREATE TABLE org_issue (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id TEXT NOT NULL REFERENCES business(id),
  kind        TEXT NOT NULL,                               -- circle_name_conflict, rbo_unknown, branch_missing, ao_conflict, dc_unassigned, csp_not_in_sheet
  code        TEXT,
  detail      TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX ix_org_issue_biz ON org_issue (business_id, kind);

-- ---- what any agent or feed wants the CSP focus agent to know -------------------------------------------------------
-- Saved ONCE, at the part it is meant for (a CSP, a branch, an LHO ...). Every CSP under that part reads it through org_path.
CREATE TABLE context_item (
  id           TEXT PRIMARY KEY,
  business_id  TEXT NOT NULL REFERENCES business(id),
  scope_node_id TEXT REFERENCES org_node(id),
  csp_code     TEXT,
  source_agent TEXT NOT NULL,                              -- feed, eyes, eric, sara, growth, opportunities, rm_outcome, sheet_call, reply, area_agent
  kind         TEXT NOT NULL,
  payload      TEXT NOT NULL DEFAULT '{}',                 -- JSON
  priority     TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('operator_verbatim', 'must_notify', 'normal')),
  must_notify  TEXT,                                       -- JSON list of audiences that cannot be dropped (csp, rm, dc)
  valid_from   INTEGER NOT NULL,
  valid_until  INTEGER,
  feed_id      TEXT REFERENCES agent_feed(id),
  created_by   TEXT,
  created_at   INTEGER NOT NULL,
  CHECK ((scope_node_id IS NOT NULL) + (csp_code IS NOT NULL) = 1)   -- meant for exactly one thing: a part of the bank, or one CSP
);
CREATE INDEX ix_context_item_node ON context_item (scope_node_id, valid_until);
CREATE INDEX ix_context_item_csp ON context_item (business_id, csp_code, valid_until);
CREATE INDEX ix_context_item_feed ON context_item (feed_id);

-- what the CSP focus agent decided, one row per audience and channel (the CSP, its RM, its DC)
CREATE TABLE csp_focus_output (
  id          TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  plan_id     TEXT REFERENCES csp_focus_plan(id),
  csp_code    TEXT NOT NULL,
  audience    TEXT NOT NULL CHECK (audience IN ('csp', 'rm', 'dc', 'branch_contact', 'rbo_contact', 'lho_contact')),
  channel     TEXT NOT NULL CHECK (channel IN ('whatsapp', 'email', 'sms', 'ai_call', 'app', 'rm_call', 'dc_task')),
  recipient   TEXT,
  template_id TEXT,
  send_at     INTEGER,
  status      TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'queued', 'sent', 'blocked', 'failed', 'dropped')),
  nudge_id    TEXT,
  logic       TEXT NOT NULL,                               -- eyes, eric, sara, feed, planner, rm_outcome, reply
  because     TEXT NOT NULL,                               -- the fact behind it, in words
  context_item_ids TEXT,                                   -- JSON list
  feed_id     TEXT REFERENCES agent_feed(id),
  operator    TEXT,
  created_at  INTEGER NOT NULL
);
CREATE INDEX ix_focus_output_csp ON csp_focus_output (business_id, csp_code, created_at);
CREATE INDEX ix_focus_output_logic ON csp_focus_output (business_id, logic, created_at);

-- every message that goes out says which logic sent it and why
ALTER TABLE nudge ADD COLUMN logic TEXT;
ALTER TABLE nudge ADD COLUMN because TEXT;

-- ---- the feed: a message you write, for any part of the bank --------------------------------------------------------
ALTER TABLE agent_feed ADD COLUMN content_type TEXT NOT NULL DEFAULT 'text';
ALTER TABLE agent_feed ADD COLUMN media_ref TEXT;
ALTER TABLE agent_feed ADD COLUMN verbatim INTEGER NOT NULL DEFAULT 1;       -- always 1: the words are never changed
ALTER TABLE agent_feed ADD COLUMN send_together INTEGER NOT NULL DEFAULT 0;

CREATE TABLE agent_feed_scope (
  feed_id     TEXT NOT NULL REFERENCES agent_feed(id),
  business_id TEXT NOT NULL REFERENCES business(id),
  node_id     TEXT NOT NULL REFERENCES org_node(id),
  mode        TEXT NOT NULL DEFAULT 'include' CHECK (mode IN ('include', 'exclude')),
  PRIMARY KEY (feed_id, node_id)
);

CREATE TABLE agent_feed_audience (
  feed_id     TEXT NOT NULL REFERENCES agent_feed(id),
  business_id TEXT NOT NULL REFERENCES business(id),
  audience    TEXT NOT NULL CHECK (audience IN ('csp', 'rm', 'dc', 'branch_contact', 'rbo_contact', 'lho_contact')),
  channel     TEXT NOT NULL,
  template_id TEXT,
  PRIMARY KEY (feed_id, audience, channel)
);

-- who got it, or exactly why not (one row per CSP, audience and channel)
CREATE TABLE feed_delivery (
  feed_id     TEXT NOT NULL REFERENCES agent_feed(id),
  business_id TEXT NOT NULL REFERENCES business(id),
  csp_code    TEXT NOT NULL,
  audience    TEXT NOT NULL,
  channel     TEXT NOT NULL,
  recipient   TEXT,
  state       TEXT NOT NULL DEFAULT 'planned' CHECK (state IN ('planned', 'queued', 'sent', 'blocked', 'failed')),
  blocked_reason TEXT CHECK (blocked_reason IS NULL OR blocked_reason IN ('no_consent', 'do_not_contact', 'no_contact', 'inactive', 'channel_off', 'needs_template')),
  output_id   TEXT REFERENCES csp_focus_output(id),
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (feed_id, csp_code, audience, channel),
  CHECK ((state = 'blocked') = (blocked_reason IS NOT NULL))          -- a blocked message always says why; nothing else carries a reason
);

CREATE TABLE feed_reply (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id TEXT NOT NULL REFERENCES business(id),
  feed_id     TEXT REFERENCES agent_feed(id),
  csp_code    TEXT NOT NULL,
  channel     TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  text        TEXT NOT NULL
);
CREATE INDEX ix_feed_reply_feed ON feed_reply (feed_id);

-- ---- spam control ------------------------------------------------------------------------------------------------------
CREATE TABLE contact_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id TEXT NOT NULL REFERENCES business(id),
  recipient   TEXT NOT NULL,
  channel     TEXT NOT NULL,
  day         TEXT NOT NULL CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  output_id   TEXT REFERENCES csp_focus_output(id),
  created_at  INTEGER NOT NULL
);
CREATE INDEX ix_contact_log_recipient ON contact_log (business_id, recipient, channel, day);

CREATE TABLE contact_limit (
  business_id TEXT NOT NULL REFERENCES business(id),
  channel     TEXT NOT NULL,
  audience    TEXT NOT NULL,
  max_per_day INTEGER NOT NULL CHECK (max_per_day >= 0),
  max_per_week INTEGER CHECK (max_per_week IS NULL OR max_per_week >= max_per_day),
  PRIMARY KEY (business_id, channel, audience)
);
