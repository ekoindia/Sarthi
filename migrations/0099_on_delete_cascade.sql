-- 0099 — rows that only exist as part of a parent now go with it (ON DELETE CASCADE): 22 links in 19 tables.
-- Used only for owned detail rows (the steps of a run, the messages of a conversation, the days of a campaign, the calls of a call day, what an agent received).
-- Things that stand on their own (a CSP, a goal, a plan, a node of the hierarchy) keep the default: they cannot be deleted while others still point at them.
-- foreign_keys: off
-- (the migration runner turns foreign key enforcement off for this file, rebuilds the tables, and checks every key before it commits)

-- workspace_artifact: session_id
CREATE TABLE workspace_artifact__cc (
  id         TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  business_id TEXT,
  title      TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('markdown','html')),
  content    TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL

  , FOREIGN KEY (session_id) REFERENCES workspace_session (id) ON DELETE CASCADE
  , FOREIGN KEY (business_id) REFERENCES business (id)
);
INSERT INTO workspace_artifact__cc SELECT * FROM workspace_artifact;
DROP TABLE workspace_artifact;
ALTER TABLE workspace_artifact__cc RENAME TO workspace_artifact;
CREATE INDEX ix_workspace_artifact_session ON workspace_artifact (session_id, created_at);
CREATE INDEX ix_fk_workspace_artifact_business_id ON workspace_artifact (business_id);

-- workspace_attachment: session_id, message_id
CREATE TABLE workspace_attachment__cc (
  id          TEXT PRIMARY KEY,
  session_id  TEXT NOT NULL,
  message_id  TEXT NOT NULL,
  name        TEXT NOT NULL,
  mime        TEXT NOT NULL,
  size        INTEGER NOT NULL,
  data        BLOB NOT NULL,
  created_by  TEXT,
  created_at  INTEGER NOT NULL

  , FOREIGN KEY (session_id) REFERENCES workspace_session (id) ON DELETE CASCADE
  , FOREIGN KEY (message_id) REFERENCES workspace_message (id) ON DELETE CASCADE
);
INSERT INTO workspace_attachment__cc SELECT * FROM workspace_attachment;
DROP TABLE workspace_attachment;
ALTER TABLE workspace_attachment__cc RENAME TO workspace_attachment;
CREATE INDEX ix_workspace_attachment_session ON workspace_attachment (session_id, created_at);
CREATE INDEX ix_workspace_attachment_message ON workspace_attachment (message_id);

-- workspace_guest_invite: session_id
CREATE TABLE workspace_guest_invite__cc (
  id           TEXT PRIMARY KEY,
  session_id   TEXT NOT NULL,
  business_id  TEXT NOT NULL,
  email        TEXT NOT NULL,
  access       TEXT NOT NULL DEFAULT 'ask' CHECK (access IN ('view','ask','suggest')),
  token_hash   TEXT NOT NULL UNIQUE,
  created_by   TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL,
  revoked_at   INTEGER,
  last_used_at INTEGER

  , FOREIGN KEY (session_id) REFERENCES workspace_session (id) ON DELETE CASCADE
  , FOREIGN KEY (business_id) REFERENCES business (id)
);
INSERT INTO workspace_guest_invite__cc SELECT * FROM workspace_guest_invite;
DROP TABLE workspace_guest_invite;
ALTER TABLE workspace_guest_invite__cc RENAME TO workspace_guest_invite;
CREATE INDEX ix_workspace_guest_invite_session ON workspace_guest_invite (session_id, email);
CREATE INDEX ix_workspace_guest_invite_email ON workspace_guest_invite (email, revoked_at);
CREATE INDEX ix_fk_workspace_guest_invite_business_id ON workspace_guest_invite (business_id);

-- workspace_invite_email: session_id
CREATE TABLE workspace_invite_email__cc (
  id          TEXT PRIMARY KEY,
  session_id  TEXT NOT NULL,
  to_email    TEXT NOT NULL,
  name        TEXT NOT NULL,
  subject     TEXT NOT NULL,
  message     TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('pending','sending','sent','failed')),
  detail      TEXT,
  created_by  TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  claimed_at  INTEGER,
  finished_at INTEGER
, cta_url TEXT, cta_text TEXT
  , FOREIGN KEY (session_id) REFERENCES workspace_session (id) ON DELETE CASCADE
);
INSERT INTO workspace_invite_email__cc SELECT * FROM workspace_invite_email;
DROP TABLE workspace_invite_email;
ALTER TABLE workspace_invite_email__cc RENAME TO workspace_invite_email;
CREATE INDEX ix_workspace_invite_email_status ON workspace_invite_email (status, created_at);
CREATE INDEX ix_workspace_invite_email_session ON workspace_invite_email (session_id, created_at);

-- workspace_member: session_id
CREATE TABLE workspace_member__cc (
  session_id TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  added_by   TEXT NOT NULL,
  added_at   INTEGER NOT NULL, access TEXT NOT NULL DEFAULT 'full',
  PRIMARY KEY (session_id, user_id)

  , FOREIGN KEY (session_id) REFERENCES workspace_session (id) ON DELETE CASCADE
);
INSERT INTO workspace_member__cc SELECT * FROM workspace_member;
DROP TABLE workspace_member;
ALTER TABLE workspace_member__cc RENAME TO workspace_member;

-- workspace_message: session_id
CREATE TABLE workspace_message__cc (
  id         TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  role       TEXT NOT NULL CHECK (role IN ('user','assistant')),
  user_id    TEXT,
  text       TEXT NOT NULL,
  created_at INTEGER NOT NULL

  , FOREIGN KEY (session_id) REFERENCES workspace_session (id) ON DELETE CASCADE
);
INSERT INTO workspace_message__cc SELECT * FROM workspace_message;
DROP TABLE workspace_message;
ALTER TABLE workspace_message__cc RENAME TO workspace_message;
CREATE INDEX ix_workspace_message_session ON workspace_message (session_id, created_at);

-- workspace_proposal: session_id, run_id
CREATE TABLE workspace_proposal__cc (
  id         TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  run_id     TEXT,
  action     TEXT NOT NULL CHECK (action IN ('create_business','update_business','start_login_day','do_not_contact','schedule_rule','start_campaign','cancel_campaign','give_instruction','run_fix')),
  args       TEXT NOT NULL,
  summary    TEXT NOT NULL,
  status     TEXT NOT NULL CHECK (status IN ('pending','applied','rejected','failed')),
  result     TEXT,
  decided_by TEXT,
  decided_at INTEGER,
  created_at INTEGER NOT NULL

  , FOREIGN KEY (session_id) REFERENCES workspace_session (id) ON DELETE CASCADE
  , FOREIGN KEY (run_id) REFERENCES workspace_run (id) ON DELETE CASCADE
);
INSERT INTO workspace_proposal__cc SELECT * FROM workspace_proposal;
DROP TABLE workspace_proposal;
ALTER TABLE workspace_proposal__cc RENAME TO workspace_proposal;
CREATE INDEX ix_workspace_proposal_session ON workspace_proposal (session_id, created_at);
CREATE INDEX ix_fk_workspace_proposal_run_id ON workspace_proposal (run_id);

-- workspace_run: session_id
CREATE TABLE workspace_run__cc (
  id          TEXT PRIMARY KEY,
  session_id  TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('running','done','failed')),
  started_by  TEXT NOT NULL,
  started_at  INTEGER NOT NULL,
  finished_at INTEGER,
  error       TEXT

  , FOREIGN KEY (session_id) REFERENCES workspace_session (id) ON DELETE CASCADE
);
INSERT INTO workspace_run__cc SELECT * FROM workspace_run;
DROP TABLE workspace_run;
ALTER TABLE workspace_run__cc RENAME TO workspace_run;
CREATE INDEX ix_workspace_run_session ON workspace_run (session_id, started_at);

-- workspace_step: run_id
CREATE TABLE workspace_step__cc (
  id         TEXT PRIMARY KEY,
  run_id     TEXT NOT NULL,
  seq        INTEGER NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('note','lookup','proposal','artifact','error')),
  title      TEXT NOT NULL,
  detail     TEXT,
  status     TEXT NOT NULL CHECK (status IN ('running','done','failed')),
  started_at INTEGER NOT NULL,
  ended_at   INTEGER

  , FOREIGN KEY (run_id) REFERENCES workspace_run (id) ON DELETE CASCADE
);
INSERT INTO workspace_step__cc SELECT * FROM workspace_step;
DROP TABLE workspace_step;
ALTER TABLE workspace_step__cc RENAME TO workspace_step;
CREATE INDEX ix_workspace_step_run ON workspace_step (run_id, seq);

-- campaign_day: campaign_id
CREATE TABLE campaign_day__cc (
  campaign_id   TEXT NOT NULL REFERENCES campaign(id) ON DELETE CASCADE,
  date          TEXT NOT NULL,
  data_ready    INTEGER NOT NULL DEFAULT 0,              -- 1 once the dashboard database has that day
  csps          INTEGER NOT NULL,
  met_all       INTEGER NOT NULL DEFAULT 0,
  apy_done      INTEGER NOT NULL DEFAULT 0,
  pmjjby_done   INTEGER NOT NULL DEFAULT 0,
  pmsby_done    INTEGER NOT NULL DEFAULT 0,
  apy_target    INTEGER NOT NULL DEFAULT 0,
  pmjjby_target INTEGER NOT NULL DEFAULT 0,
  pmsby_target  INTEGER NOT NULL DEFAULT 0,
  messaged      INTEGER NOT NULL DEFAULT 0,              -- CSPs sent a message that day
  called        INTEGER NOT NULL DEFAULT 0,              -- CSPs handed to the AI caller that day
  computed_at   INTEGER NOT NULL,
  PRIMARY KEY (campaign_id, date)
);
INSERT INTO campaign_day__cc SELECT * FROM campaign_day;
DROP TABLE campaign_day;
ALTER TABLE campaign_day__cc RENAME TO campaign_day;

-- login_day_call: login_day_id
CREATE TABLE login_day_call__cc (
  id                    TEXT PRIMARY KEY,
  login_day_id          TEXT NOT NULL,
  business_id           TEXT NOT NULL,
  micro_entrepreneur_id TEXT NOT NULL,
  csp_code              TEXT NOT NULL,
  name                  TEXT NOT NULL,
  mobile                TEXT,                 -- 10 digits
  branch_name           TEXT,
  scheme_name           TEXT NOT NULL,
  call_id               TEXT NOT NULL UNIQUE,
  status                TEXT NOT NULL CHECK (status IN ('planned','claimed','queued','failed','skipped')),
  detail                TEXT,
  batch_id              TEXT,                 -- Voxbot's batch id once it accepted the call
  planned_at            INTEGER NOT NULL,
  claimed_at            INTEGER,
  handed_at             INTEGER,
  result                TEXT,                 -- what Voxbot later reports about the call (webhook), raw JSON
  result_at             INTEGER, lookup_token TEXT, lookup_expires_at INTEGER, briefing TEXT, briefing_at INTEGER,
  UNIQUE (login_day_id, micro_entrepreneur_id)

  , FOREIGN KEY (login_day_id) REFERENCES login_day (id) ON DELETE CASCADE
  , FOREIGN KEY (business_id) REFERENCES business (id)
  , FOREIGN KEY (micro_entrepreneur_id) REFERENCES micro_entrepreneur (id)
);
INSERT INTO login_day_call__cc SELECT * FROM login_day_call;
DROP TABLE login_day_call;
ALTER TABLE login_day_call__cc RENAME TO login_day_call;
CREATE INDEX ix_login_day_call_status ON login_day_call (login_day_id, status);
CREATE UNIQUE INDEX ux_login_day_call_token ON login_day_call (lookup_token) WHERE lookup_token IS NOT NULL;
CREATE INDEX ix_fk_login_day_call_micro_entrepreneur_id ON login_day_call (micro_entrepreneur_id);
CREATE INDEX ix_fk_login_day_call_business_id ON login_day_call (business_id);

-- login_day_call_question: call_row_id
CREATE TABLE login_day_call_question__cc (
  id          TEXT PRIMARY KEY,
  call_row_id TEXT NOT NULL,
  asked_at    INTEGER NOT NULL,
  question    TEXT NOT NULL,
  understood  INTEGER NOT NULL,
  answer      TEXT NOT NULL

  , FOREIGN KEY (call_row_id) REFERENCES login_day_call (id) ON DELETE CASCADE
);
INSERT INTO login_day_call_question__cc SELECT * FROM login_day_call_question;
DROP TABLE login_day_call_question;
ALTER TABLE login_day_call_question__cc RENAME TO login_day_call_question;
CREATE INDEX ix_login_day_call_question ON login_day_call_question (call_row_id, asked_at);

-- agent_input: context_item_id, node_id
CREATE TABLE agent_input__cc (
  id                    TEXT PRIMARY KEY,
  business_id           TEXT NOT NULL REFERENCES business(id),
  context_item_id       TEXT NOT NULL REFERENCES context_item(id) ON DELETE CASCADE,
  node_id               TEXT NOT NULL REFERENCES org_node(id) ON DELETE CASCADE,          -- the agent that received it
  received_from_node_id TEXT REFERENCES org_node(id),                   -- the agent above it (null = the operator gave it here)
  depth                 INTEGER NOT NULL CHECK (depth >= 0),            -- 0 = where it was given, then 1, 2, 3 ... down
  csp_count             INTEGER NOT NULL DEFAULT 0 CHECK (csp_count >= 0), -- how many CSPs it now reaches from this agent
  note                  TEXT NOT NULL,                                  -- in words: what this agent does with it
  created_at            INTEGER NOT NULL,
  UNIQUE (context_item_id, node_id)
);
INSERT INTO agent_input__cc SELECT * FROM agent_input;
DROP TABLE agent_input;
ALTER TABLE agent_input__cc RENAME TO agent_input;
CREATE INDEX ix_agent_input_node ON agent_input (business_id, node_id);
CREATE INDEX ix_fk_agent_input_received_from_node_id ON agent_input (received_from_node_id);
CREATE INDEX ix_fk_agent_input_node_id ON agent_input (node_id);

-- product_agent_input: context_item_id
CREATE TABLE product_agent_input__cc (
  id              TEXT PRIMARY KEY,
  business_id     TEXT NOT NULL REFERENCES business(id),
  csp_code        TEXT NOT NULL,
  goal_id         TEXT NOT NULL REFERENCES goal(id),                  -- the product agent (one per CSP per product goal)
  context_item_id TEXT NOT NULL REFERENCES context_item(id) ON DELETE CASCADE,
  from_node_id    TEXT REFERENCES org_node(id),                       -- the agent that gave it, when it came down from a part of the hierarchy
  note            TEXT NOT NULL,
  created_at      INTEGER NOT NULL,
  UNIQUE (goal_id, context_item_id)
);
INSERT INTO product_agent_input__cc SELECT * FROM product_agent_input;
DROP TABLE product_agent_input;
ALTER TABLE product_agent_input__cc RENAME TO product_agent_input;
CREATE INDEX ix_product_agent_input_csp ON product_agent_input (business_id, csp_code);
CREATE INDEX ix_fk_product_agent_input_from_node_id ON product_agent_input (from_node_id);
CREATE INDEX ix_fk_product_agent_input_context_item_id ON product_agent_input (context_item_id);

-- source_sync_issue: run_id
CREATE TABLE source_sync_issue__cc (
  id          TEXT PRIMARY KEY,
  run_id      TEXT NOT NULL,
  business_id TEXT NOT NULL,
  kind        TEXT NOT NULL,
  code        TEXT,
  detail      TEXT NOT NULL,
  created_at  INTEGER NOT NULL

  , FOREIGN KEY (run_id) REFERENCES source_sync_run (id) ON DELETE CASCADE
  , FOREIGN KEY (business_id) REFERENCES business (id)
);
INSERT INTO source_sync_issue__cc SELECT * FROM source_sync_issue;
DROP TABLE source_sync_issue;
ALTER TABLE source_sync_issue__cc RENAME TO source_sync_issue;
CREATE INDEX ix_source_sync_issue_run ON source_sync_issue (run_id);
CREATE INDEX ix_fk_source_sync_issue_business_id ON source_sync_issue (business_id);

-- job_run_alert: job_run_id
CREATE TABLE job_run_alert__cc (
  id                 TEXT PRIMARY KEY,
  job_run_id         TEXT NOT NULL REFERENCES job_run(id) ON DELETE CASCADE,
  recipient_label    TEXT,
  channel            TEXT NOT NULL CHECK (channel IN ('whatsapp','sms','email')),
  recipient          TEXT NOT NULL,
  status             TEXT NOT NULL CHECK (status IN ('sent','failed','skipped')),
  outbox_id          TEXT,
  error              TEXT,
  skip_reason        TEXT CHECK (skip_reason IS NULL OR skip_reason IN ('suppressed','cooldown','nudge_cap')),
  created_at         INTEGER NOT NULL
);
INSERT INTO job_run_alert__cc SELECT * FROM job_run_alert;
DROP TABLE job_run_alert;
ALTER TABLE job_run_alert__cc RENAME TO job_run_alert;
CREATE INDEX ix_job_run_alert_run ON job_run_alert (job_run_id);

-- agent_insight_knowledge: insight_run_id
CREATE TABLE agent_insight_knowledge__cc (
  id                       TEXT PRIMARY KEY,
  business_id              TEXT NOT NULL REFERENCES business(id),
  micro_entrepreneur_id    TEXT NOT NULL REFERENCES micro_entrepreneur(id),
  product_activity_id      TEXT NOT NULL REFERENCES product_activity(id),
  insight_run_id           TEXT NOT NULL REFERENCES agent_insight_run(id) ON DELETE CASCADE,
  assessment               TEXT NOT NULL,   -- one short sentence: how this product is trending
  severity                 TEXT NOT NULL CHECK (severity IN ('low','medium','high')),
  recommendation_instruction TEXT,           -- NULL when the sub-agent recommended nothing this cycle
  recommendation_directive_type TEXT CHECK (recommendation_directive_type IS NULL OR recommendation_directive_type IN ('priority_change','tone')),
  created_at               INTEGER NOT NULL,
  created_by               TEXT NOT NULL
, scenario TEXT, evidence TEXT, also_json TEXT);
INSERT INTO agent_insight_knowledge__cc SELECT * FROM agent_insight_knowledge;
DROP TABLE agent_insight_knowledge;
ALTER TABLE agent_insight_knowledge__cc RENAME TO agent_insight_knowledge;
CREATE INDEX ix_agent_insight_knowledge_product
  ON agent_insight_knowledge (micro_entrepreneur_id, product_activity_id, created_at DESC);
CREATE INDEX ix_agent_insight_knowledge_scenario ON agent_insight_knowledge (business_id, scenario, created_at);
CREATE INDEX ix_fk_agent_insight_knowledge_insight_run_id ON agent_insight_knowledge (insight_run_id);
CREATE INDEX ix_fk_agent_insight_knowledge_product_activity_id ON agent_insight_knowledge (product_activity_id);

-- agent_feedback_applied_plan: agent_feedback_id
CREATE TABLE agent_feedback_applied_plan__cc (
  agent_feedback_id TEXT NOT NULL REFERENCES agent_feedback(id) ON DELETE CASCADE,
  agent_plan_id     TEXT NOT NULL REFERENCES agent_plan(id),
  applied_at        INTEGER NOT NULL,
  PRIMARY KEY (agent_feedback_id, agent_plan_id)
);
INSERT INTO agent_feedback_applied_plan__cc SELECT * FROM agent_feedback_applied_plan;
DROP TABLE agent_feedback_applied_plan;
ALTER TABLE agent_feedback_applied_plan__cc RENAME TO agent_feedback_applied_plan;
CREATE INDEX ix_fk_agent_feedback_applied_plan_agent_plan_id ON agent_feedback_applied_plan (agent_plan_id);

-- import_batch_row: import_batch_id
CREATE TABLE import_batch_row__cc (
  id                    TEXT PRIMARY KEY,
  import_batch_id       TEXT NOT NULL REFERENCES import_batch(id) ON DELETE CASCADE,
  row_number            INTEGER NOT NULL,
  raw_row               TEXT NOT NULL,
  row_status            TEXT NOT NULL CHECK (row_status IN ('pending','valid','invalid','committed')),
  error_reason          TEXT,
  diff_preview          TEXT,
  target_external_ref   TEXT NOT NULL,
  target_entity_id      TEXT,
  UNIQUE (import_batch_id, row_number)
);
INSERT INTO import_batch_row__cc SELECT * FROM import_batch_row;
DROP TABLE import_batch_row;
ALTER TABLE import_batch_row__cc RENAME TO import_batch_row;
CREATE INDEX ix_import_batch_row_batch_status ON import_batch_row (import_batch_id, row_status);
