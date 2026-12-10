-- 0096 — declare the links between tables as real foreign keys (63 of them, in 53 tables).
-- Until now many columns such as business_id or micro_entrepreneur_id were only a convention: nothing stopped a row from pointing at a business or a CSP that does not exist.
-- A table that is dropped and recreated while other tables point at it would trip the check halfway, so enforcement is off during the rebuild and checked once at the end.
-- Left out on purpose: audit logs (a row must outlive what it mentions), and columns that are not links to one table (target_entity_id, call_id, batch_id, template_id, owner_id, user_id, actor_user_id), the shared-agent chat (filed under a marker, not a CSP) and job alerts (their outbox row is pruned later).
-- foreign_keys: off
-- (the migration runner turns foreign key enforcement off for this file, rebuilds the tables, and checks every key before it commits; the checks are the point of the file)

-- the only rows in production that point at nothing: two leftovers of a manual test (session_id 'manual-test', no such session). Checked on the live data before this was written.
DELETE FROM workspace_invite_email WHERE session_id NOT IN (SELECT id FROM workspace_session);

-- agent_chat: business_id -> business
CREATE TABLE agent_chat__fk (
  id          TEXT PRIMARY KEY,
  business_id TEXT NOT NULL,
  micro_entrepreneur_id TEXT NOT NULL,
  agent_key   TEXT NOT NULL,
  role        TEXT NOT NULL CHECK (role IN ('operator', 'agent')),
  body        TEXT NOT NULL,
  created_by  TEXT,
  created_at  INTEGER NOT NULL

  , FOREIGN KEY (business_id) REFERENCES business (id)
);
INSERT INTO agent_chat__fk SELECT * FROM agent_chat;
DROP TABLE agent_chat;
ALTER TABLE agent_chat__fk RENAME TO agent_chat;
CREATE INDEX idx_agent_chat_thread ON agent_chat (micro_entrepreneur_id, agent_key, created_at);

-- agent_eval_node: business_id -> business
CREATE TABLE agent_eval_node__fk (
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

  , FOREIGN KEY (business_id) REFERENCES business (id)
);
INSERT INTO agent_eval_node__fk SELECT * FROM agent_eval_node;
DROP TABLE agent_eval_node;
ALTER TABLE agent_eval_node__fk RENAME TO agent_eval_node;
CREATE INDEX ix_agent_eval_node_parent ON agent_eval_node (business_id, as_of, level, parent_key);

-- agent_eval_run: business_id -> business
CREATE TABLE agent_eval_run__fk (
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

  , FOREIGN KEY (business_id) REFERENCES business (id)
);
INSERT INTO agent_eval_run__fk SELECT * FROM agent_eval_run;
DROP TABLE agent_eval_run;
ALTER TABLE agent_eval_run__fk RENAME TO agent_eval_run;
CREATE INDEX ix_agent_eval_run_biz ON agent_eval_run (business_id, started_at);

-- agent_eval_version: business_id -> business
CREATE TABLE agent_eval_version__fk (
  business_id TEXT NOT NULL,
  as_of       TEXT NOT NULL,
  template    TEXT NOT NULL,
  sent        INTEGER NOT NULL,
  failed      INTEGER NOT NULL,
  matured     INTEGER NOT NULL,
  acted       INTEGER NOT NULL,
  PRIMARY KEY (business_id, as_of, template)

  , FOREIGN KEY (business_id) REFERENCES business (id)
);
INSERT INTO agent_eval_version__fk SELECT * FROM agent_eval_version;
DROP TABLE agent_eval_version;
ALTER TABLE agent_eval_version__fk RENAME TO agent_eval_version;

-- agent_feed: business_id -> business
CREATE TABLE agent_feed__fk (
  id          TEXT PRIMARY KEY,
  business_id TEXT NOT NULL,
  message     TEXT NOT NULL,
  created_by  TEXT,
  created_at  INTEGER NOT NULL
, content_type TEXT NOT NULL DEFAULT 'text', media_ref TEXT, verbatim INTEGER NOT NULL DEFAULT 1, send_together INTEGER NOT NULL DEFAULT 0, mode TEXT NOT NULL DEFAULT 'message' CHECK (mode IN ('message', 'context'))
  , FOREIGN KEY (business_id) REFERENCES business (id)
);
INSERT INTO agent_feed__fk SELECT * FROM agent_feed;
DROP TABLE agent_feed;
ALTER TABLE agent_feed__fk RENAME TO agent_feed;

-- agent_feed_target: micro_entrepreneur_id -> micro_entrepreneur
CREATE TABLE agent_feed_target__fk (
  feed_id     TEXT NOT NULL REFERENCES agent_feed(id),
  micro_entrepreneur_id TEXT NOT NULL,
  external_ref TEXT,
  csp_name    TEXT,
  rm_name     TEXT,
  phone       TEXT,
  status      TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'handed_off', 'no_phone')),
  handed_off_at INTEGER,
  PRIMARY KEY (feed_id, micro_entrepreneur_id)

  , FOREIGN KEY (micro_entrepreneur_id) REFERENCES micro_entrepreneur (id)
);
INSERT INTO agent_feed_target__fk SELECT * FROM agent_feed_target;
DROP TABLE agent_feed_target;
ALTER TABLE agent_feed_target__fk RENAME TO agent_feed_target;
CREATE INDEX idx_agent_feed_target_status ON agent_feed_target (status);

-- campaign_login_day: login_day_id -> login_day
CREATE TABLE campaign_login_day__fk (
  campaign_id   TEXT NOT NULL REFERENCES campaign(id),
  login_day_id  TEXT NOT NULL,
  date          TEXT NOT NULL,
  PRIMARY KEY (campaign_id, date)

  , FOREIGN KEY (login_day_id) REFERENCES login_day (id)
);
INSERT INTO campaign_login_day__fk SELECT * FROM campaign_login_day;
DROP TABLE campaign_login_day;
ALTER TABLE campaign_login_day__fk RENAME TO campaign_login_day;

-- csp_focus_output: nudge_id -> nudge
CREATE TABLE csp_focus_output__fk (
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

  , FOREIGN KEY (nudge_id) REFERENCES nudge (id)
);
INSERT INTO csp_focus_output__fk SELECT * FROM csp_focus_output;
DROP TABLE csp_focus_output;
ALTER TABLE csp_focus_output__fk RENAME TO csp_focus_output;
CREATE INDEX ix_focus_output_csp ON csp_focus_output (business_id, csp_code, created_at);
CREATE INDEX ix_focus_output_logic ON csp_focus_output (business_id, logic, created_at);
CREATE UNIQUE INDEX ux_focus_output_nudge ON csp_focus_output (nudge_id) WHERE nudge_id IS NOT NULL;

-- csp_org: micro_entrepreneur_id -> micro_entrepreneur
CREATE TABLE csp_org__fk (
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

  , FOREIGN KEY (micro_entrepreneur_id) REFERENCES micro_entrepreneur (id)
);
INSERT INTO csp_org__fk SELECT * FROM csp_org;
DROP TABLE csp_org;
ALTER TABLE csp_org__fk RENAME TO csp_org;
CREATE INDEX ix_csp_org_circle ON csp_org (circle_id);
CREATE INDEX ix_csp_org_rbo ON csp_org (rbo_id);
CREATE INDEX ix_csp_org_branch ON csp_org (branch_id);
CREATE INDEX ix_csp_org_ao ON csp_org (ao_id);
CREATE INDEX ix_csp_org_rm ON csp_org (rm_id);
CREATE INDEX ix_csp_org_dc ON csp_org (dc_id);

-- csp_sheet_snapshot: micro_entrepreneur_id -> micro_entrepreneur
CREATE TABLE csp_sheet_snapshot__fk (
  business_id           TEXT NOT NULL,
  external_ref          TEXT NOT NULL,
  micro_entrepreneur_id TEXT,
  data                  TEXT NOT NULL,
  field_count           INTEGER NOT NULL,
  synced_at             INTEGER NOT NULL,
  PRIMARY KEY (business_id, external_ref),
  FOREIGN KEY (business_id) REFERENCES business(id)

  , FOREIGN KEY (micro_entrepreneur_id) REFERENCES micro_entrepreneur (id)
);
INSERT INTO csp_sheet_snapshot__fk SELECT * FROM csp_sheet_snapshot;
DROP TABLE csp_sheet_snapshot;
ALTER TABLE csp_sheet_snapshot__fk RENAME TO csp_sheet_snapshot;
CREATE INDEX ix_csp_sheet_snapshot_me ON csp_sheet_snapshot (micro_entrepreneur_id);

-- csp_sheet_snapshot_run: business_id -> business
CREATE TABLE csp_sheet_snapshot_run__fk (
  id           TEXT PRIMARY KEY,
  business_id  TEXT NOT NULL,
  trigger      TEXT NOT NULL,
  started_at   INTEGER NOT NULL,
  finished_at  INTEGER,
  status       TEXT NOT NULL,
  row_count    INTEGER,
  column_count INTEGER,
  error        TEXT

  , FOREIGN KEY (business_id) REFERENCES business (id)
);
INSERT INTO csp_sheet_snapshot_run__fk SELECT * FROM csp_sheet_snapshot_run;
DROP TABLE csp_sheet_snapshot_run;
ALTER TABLE csp_sheet_snapshot_run__fk RENAME TO csp_sheet_snapshot_run;
CREATE INDEX ix_csp_sheet_snapshot_run_biz ON csp_sheet_snapshot_run (business_id, started_at);

-- external_send_run: business_id -> business
CREATE TABLE external_send_run__fk (
  id           TEXT PRIMARY KEY,
  business_id  TEXT NOT NULL,
  channel      TEXT NOT NULL CHECK (channel IN ('whatsapp', 'email')),
  run_date     TEXT NOT NULL,
  status       TEXT NOT NULL CHECK (status IN ('running', 'completed', 'aborted')),
  claimed      INTEGER,
  sent         INTEGER,
  failed       INTEGER,
  unclassified INTEGER,
  detail       TEXT,
  started_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  finished_at  INTEGER

  , FOREIGN KEY (business_id) REFERENCES business (id)
);
INSERT INTO external_send_run__fk SELECT * FROM external_send_run;
DROP TABLE external_send_run;
ALTER TABLE external_send_run__fk RENAME TO external_send_run;
CREATE INDEX ix_external_send_run_day ON external_send_run (business_id, channel, run_date);

-- forecast_daily: business_id -> business
CREATE TABLE forecast_daily__fk (
  business_id    TEXT NOT NULL,
  month          TEXT NOT NULL,
  as_of          TEXT NOT NULL CHECK (as_of GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  level          TEXT NOT NULL CHECK (level IN ('business', 'rm')),
  node_key       TEXT NOT NULL,
  cum_txns       REAL NOT NULL,
  accrued_inr    REAL NOT NULL,
  projected_txns REAL NOT NULL,
  projected_inr  REAL NOT NULL,
  computed_at    INTEGER NOT NULL,
  PRIMARY KEY (business_id, month, as_of, level, node_key)

  , FOREIGN KEY (business_id) REFERENCES business (id)
);
INSERT INTO forecast_daily__fk SELECT * FROM forecast_daily;
DROP TABLE forecast_daily;
ALTER TABLE forecast_daily__fk RENAME TO forecast_daily;

-- forecast_month: business_id -> business
CREATE TABLE forecast_month__fk (
  business_id  TEXT NOT NULL,
  month        TEXT NOT NULL,
  level        TEXT NOT NULL CHECK (level IN ('business', 'rm')),
  node_key     TEXT NOT NULL,
  estimate_inr REAL,
  estimated_at INTEGER,
  actual_inr   REAL,
  error_pct    REAL,
  actual_at    INTEGER,
  PRIMARY KEY (business_id, month, level, node_key)

  , FOREIGN KEY (business_id) REFERENCES business (id)
);
INSERT INTO forecast_month__fk SELECT * FROM forecast_month;
DROP TABLE forecast_month;
ALTER TABLE forecast_month__fk RENAME TO forecast_month;

-- forecast_run: business_id -> business
CREATE TABLE forecast_run__fk (
  id           TEXT PRIMARY KEY,
  business_id  TEXT NOT NULL,
  trigger      TEXT NOT NULL,
  started_at   INTEGER NOT NULL,
  finished_at  INTEGER,
  status       TEXT NOT NULL,
  detail       TEXT,
  error        TEXT

  , FOREIGN KEY (business_id) REFERENCES business (id)
);
INSERT INTO forecast_run__fk SELECT * FROM forecast_run;
DROP TABLE forecast_run;
ALTER TABLE forecast_run__fk RENAME TO forecast_run;
CREATE INDEX ix_forecast_run_biz ON forecast_run (business_id, started_at);

-- growth_escalation: business_id -> business
CREATE TABLE growth_escalation__fk (
  id           TEXT PRIMARY KEY,
  business_id  TEXT NOT NULL,
  metric       TEXT NOT NULL,
  level        TEXT NOT NULL,
  node_key     TEXT NOT NULL,
  node_name    TEXT NOT NULL,
  rm_name      TEXT,
  ledger       TEXT NOT NULL,
  opened_at    INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  resolved_at  INTEGER

  , FOREIGN KEY (business_id) REFERENCES business (id)
);
INSERT INTO growth_escalation__fk SELECT * FROM growth_escalation;
DROP TABLE growth_escalation;
ALTER TABLE growth_escalation__fk RENAME TO growth_escalation;
CREATE INDEX ix_growth_escalation_open ON growth_escalation (business_id, resolved_at);

-- growth_run: business_id -> business
CREATE TABLE growth_run__fk (
  id           TEXT PRIMARY KEY,
  business_id  TEXT NOT NULL,
  trigger      TEXT NOT NULL,
  started_at   INTEGER NOT NULL,
  finished_at  INTEGER,
  status       TEXT NOT NULL,
  month        TEXT,
  rows_written INTEGER,
  source_mtime INTEGER,
  error        TEXT

  , FOREIGN KEY (business_id) REFERENCES business (id)
);
INSERT INTO growth_run__fk SELECT * FROM growth_run;
DROP TABLE growth_run;
ALTER TABLE growth_run__fk RENAME TO growth_run;
CREATE INDEX ix_growth_run_biz ON growth_run (business_id, started_at);

-- growth_score: business_id -> business
CREATE TABLE growth_score__fk (
  business_id    TEXT NOT NULL,
  metric         TEXT NOT NULL CHECK (metric IN ('commission', 'activity')),
  month          TEXT NOT NULL,
  level          TEXT NOT NULL CHECK (level IN ('business', 'circle', 'district', 'csp', 'rm')),
  node_key       TEXT NOT NULL,
  node_name      TEXT NOT NULL,
  parent_key     TEXT,
  rm_name        TEXT,
  revenue        REAL NOT NULL,
  baseline       REAL NOT NULL,
  comparator     REAL NOT NULL,
  growth_pct     REAL,
  delta          REAL NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('grow', 'stable', 'degrow')),
  provisional    INTEGER NOT NULL,
  rank_in_parent INTEGER,
  sibling_count  INTEGER,
  child_count    INTEGER NOT NULL DEFAULT 0,
  computed_at    INTEGER NOT NULL,
  PRIMARY KEY (business_id, metric, month, level, node_key)

  , FOREIGN KEY (business_id) REFERENCES business (id)
);
INSERT INTO growth_score__fk SELECT * FROM growth_score;
DROP TABLE growth_score;
ALTER TABLE growth_score__fk RENAME TO growth_score;
CREATE INDEX ix_growth_score_parent ON growth_score (business_id, metric, month, level, parent_key);
CREATE INDEX ix_growth_score_rm ON growth_score (business_id, metric, month, rm_name);

-- login_day: business_id -> business
CREATE TABLE login_day__fk (
  id           TEXT PRIMARY KEY,
  business_id  TEXT NOT NULL,
  circle       TEXT NOT NULL,                -- the Calling Sheet's "Circle (LHO)", e.g. 'Patna' (= csp_branch.lho)
  login_date   TEXT NOT NULL,                -- the circle's login day (YYYY-MM-DD)
  call_date    TEXT NOT NULL,                -- the day the calls are placed (YYYY-MM-DD); on or before login_date
  scheme_text  TEXT NOT NULL,                -- what the AI says is the target scheme, e.g. 'PMJJBY aur PMSBY'
  status       TEXT NOT NULL CHECK (status IN ('scheduled','calling','done','cancelled')),
  created_by   TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  cancelled_at INTEGER

  , FOREIGN KEY (business_id) REFERENCES business (id)
);
INSERT INTO login_day__fk SELECT * FROM login_day;
DROP TABLE login_day;
ALTER TABLE login_day__fk RENAME TO login_day;
CREATE INDEX ix_login_day_due ON login_day (status, call_date);

-- login_day_call: login_day_id -> login_day, business_id -> business, micro_entrepreneur_id -> micro_entrepreneur
CREATE TABLE login_day_call__fk (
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

  , FOREIGN KEY (login_day_id) REFERENCES login_day (id)
  , FOREIGN KEY (business_id) REFERENCES business (id)
  , FOREIGN KEY (micro_entrepreneur_id) REFERENCES micro_entrepreneur (id)
);
INSERT INTO login_day_call__fk SELECT * FROM login_day_call;
DROP TABLE login_day_call;
ALTER TABLE login_day_call__fk RENAME TO login_day_call;
CREATE INDEX ix_login_day_call_status ON login_day_call (login_day_id, status);
CREATE UNIQUE INDEX ux_login_day_call_token ON login_day_call (lookup_token) WHERE lookup_token IS NOT NULL;

-- login_day_call_question: call_row_id -> login_day_call
CREATE TABLE login_day_call_question__fk (
  id          TEXT PRIMARY KEY,
  call_row_id TEXT NOT NULL,
  asked_at    INTEGER NOT NULL,
  question    TEXT NOT NULL,
  understood  INTEGER NOT NULL,
  answer      TEXT NOT NULL

  , FOREIGN KEY (call_row_id) REFERENCES login_day_call (id)
);
INSERT INTO login_day_call_question__fk SELECT * FROM login_day_call_question;
DROP TABLE login_day_call_question;
ALTER TABLE login_day_call_question__fk RENAME TO login_day_call_question;
CREATE INDEX ix_login_day_call_question ON login_day_call_question (call_row_id, asked_at);

-- message_hold: nudge_id -> nudge, business_id -> business, micro_entrepreneur_id -> micro_entrepreneur
CREATE TABLE message_hold__fk (
  nudge_id    TEXT PRIMARY KEY,
  business_id TEXT NOT NULL,
  micro_entrepreneur_id TEXT NOT NULL,
  shape       TEXT,
  problems    TEXT NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 1,
  first_held_at INTEGER NOT NULL,
  last_held_at  INTEGER NOT NULL

  , FOREIGN KEY (nudge_id) REFERENCES nudge (id)
  , FOREIGN KEY (business_id) REFERENCES business (id)
  , FOREIGN KEY (micro_entrepreneur_id) REFERENCES micro_entrepreneur (id)
);
INSERT INTO message_hold__fk SELECT * FROM message_hold;
DROP TABLE message_hold;
ALTER TABLE message_hold__fk RENAME TO message_hold;
CREATE INDEX ix_message_hold_business ON message_hold (business_id, last_held_at);

-- opportunity: business_id -> business
CREATE TABLE opportunity__fk (
  business_id TEXT NOT NULL,
  as_of       TEXT NOT NULL CHECK (as_of GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  lever_key   TEXT NOT NULL,
  title       TEXT NOT NULL,
  monthly_inr REAL NOT NULL,
  realistic_inr REAL NOT NULL DEFAULT 0,
  realistic_note TEXT,
  csp_count   INTEGER NOT NULL,
  basis       TEXT NOT NULL CHECK (basis IN ('sheet', 'data', 'indicative', 'diagnosis')),
  how         TEXT NOT NULL,
  detail      TEXT,
  computed_at INTEGER NOT NULL,
  PRIMARY KEY (business_id, as_of, lever_key)

  , FOREIGN KEY (business_id) REFERENCES business (id)
);
INSERT INTO opportunity__fk SELECT * FROM opportunity;
DROP TABLE opportunity;
ALTER TABLE opportunity__fk RENAME TO opportunity;

-- opportunity_csp: business_id -> business
CREATE TABLE opportunity_csp__fk (
  business_id  TEXT NOT NULL,
  as_of        TEXT NOT NULL,
  lever_key    TEXT NOT NULL,
  external_ref TEXT NOT NULL,
  monthly_inr  REAL NOT NULL,
  detail       TEXT,
  PRIMARY KEY (business_id, as_of, lever_key, external_ref)

  , FOREIGN KEY (business_id) REFERENCES business (id)
);
INSERT INTO opportunity_csp__fk SELECT * FROM opportunity_csp;
DROP TABLE opportunity_csp;
ALTER TABLE opportunity_csp__fk RENAME TO opportunity_csp;
CREATE INDEX ix_opportunity_csp_ref ON opportunity_csp (business_id, external_ref, as_of);

-- opportunity_run: business_id -> business
CREATE TABLE opportunity_run__fk (
  id          TEXT PRIMARY KEY,
  business_id TEXT NOT NULL,
  trigger     TEXT NOT NULL,
  started_at  INTEGER NOT NULL,
  finished_at INTEGER,
  status      TEXT NOT NULL,
  levers      INTEGER,
  error       TEXT

  , FOREIGN KEY (business_id) REFERENCES business (id)
);
INSERT INTO opportunity_run__fk SELECT * FROM opportunity_run;
DROP TABLE opportunity_run;
ALTER TABLE opportunity_run__fk RENAME TO opportunity_run;
CREATE INDEX ix_opportunity_run_biz ON opportunity_run (business_id, started_at);

-- ops_finding: business_id -> business
CREATE TABLE ops_finding__fk (
  id            TEXT PRIMARY KEY,
  business_id   TEXT,
  check_key     TEXT NOT NULL,
  severity      TEXT NOT NULL CHECK (severity IN ('info', 'warn', 'crit')),
  title         TEXT NOT NULL,
  detail        TEXT,
  first_seen_at INTEGER NOT NULL,
  last_seen_at  INTEGER NOT NULL,
  resolved_at   INTEGER

  , FOREIGN KEY (business_id) REFERENCES business (id)
);
INSERT INTO ops_finding__fk SELECT * FROM ops_finding;
DROP TABLE ops_finding;
ALTER TABLE ops_finding__fk RENAME TO ops_finding;
CREATE INDEX ix_ops_finding_open ON ops_finding (check_key) WHERE resolved_at IS NULL;
CREATE INDEX ix_ops_finding_seen ON ops_finding (last_seen_at);

-- rm_daily_plan: business_id -> business, micro_entrepreneur_id -> micro_entrepreneur
CREATE TABLE rm_daily_plan__fk (
  id                    TEXT PRIMARY KEY,
  business_id           TEXT NOT NULL,
  plan_date             TEXT NOT NULL,
  rm_name               TEXT NOT NULL,
  external_ref          TEXT NOT NULL,
  micro_entrepreneur_id TEXT,
  csp_name              TEXT NOT NULL,
  phone                 TEXT,
  rank                  INTEGER NOT NULL,
  priority              TEXT NOT NULL CHECK (priority IN ('urgent', 'high', 'normal')),
  daily_target_txns     REAL NOT NULL,
  daily_target_inr      REAL NOT NULL,
  recoverable_inr       REAL NOT NULL,
  reasons               TEXT NOT NULL,
  talk_points           TEXT NOT NULL,
  opening_line          TEXT NOT NULL,
  status                TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'unreachable', 'promised')),
  note                  TEXT,
  outcome_at            INTEGER,
  generated_at          INTEGER NOT NULL,
  UNIQUE (business_id, plan_date, external_ref)

  , FOREIGN KEY (business_id) REFERENCES business (id)
  , FOREIGN KEY (micro_entrepreneur_id) REFERENCES micro_entrepreneur (id)
);
INSERT INTO rm_daily_plan__fk SELECT * FROM rm_daily_plan;
DROP TABLE rm_daily_plan;
ALTER TABLE rm_daily_plan__fk RENAME TO rm_daily_plan;
CREATE INDEX ix_rm_daily_plan_rm ON rm_daily_plan (business_id, plan_date, rm_name);
CREATE INDEX ix_rm_daily_plan_csp ON rm_daily_plan (business_id, external_ref, plan_date);

-- rm_day_target: business_id -> business
CREATE TABLE rm_day_target__fk (
  business_id           TEXT NOT NULL,
  plan_date             TEXT NOT NULL,
  rm_name               TEXT NOT NULL,
  is_working_day        INTEGER NOT NULL,
  day_note              TEXT,
  working_days_in_month INTEGER NOT NULL,
  working_days_left     INTEGER NOT NULL,
  monthly_target_inr    REAL NOT NULL,
  monthly_target_txns   REAL NOT NULL,
  mtd_txns              REAL NOT NULL,
  est_mtd_inr           REAL NOT NULL,
  daily_target_txns     REAL NOT NULL,
  daily_target_inr      REAL NOT NULL,
  csp_count             INTEGER NOT NULL,
  calls_planned         INTEGER NOT NULL,
  potential_inr         REAL NOT NULL,
  generated_at          INTEGER NOT NULL, decisions TEXT,
  PRIMARY KEY (business_id, plan_date, rm_name)

  , FOREIGN KEY (business_id) REFERENCES business (id)
);
INSERT INTO rm_day_target__fk SELECT * FROM rm_day_target;
DROP TABLE rm_day_target;
ALTER TABLE rm_day_target__fk RENAME TO rm_day_target;

-- rm_plan_decision: business_id -> business
CREATE TABLE rm_plan_decision__fk (
  business_id     TEXT NOT NULL,
  plan_date       TEXT NOT NULL,
  external_ref    TEXT NOT NULL,
  rm_name         TEXT NOT NULL,
  decision        TEXT NOT NULL CHECK (decision IN ('called', 'skipped')),
  kind            TEXT NOT NULL,
  reason          TEXT NOT NULL,
  recoverable_inr REAL NOT NULL,
  decided_at      INTEGER NOT NULL,
  PRIMARY KEY (business_id, plan_date, external_ref)

  , FOREIGN KEY (business_id) REFERENCES business (id)
);
INSERT INTO rm_plan_decision__fk SELECT * FROM rm_plan_decision;
DROP TABLE rm_plan_decision;
ALTER TABLE rm_plan_decision__fk RENAME TO rm_plan_decision;
CREATE INDEX ix_rm_plan_decision_rm ON rm_plan_decision (business_id, plan_date, rm_name);

-- rm_plan_run: business_id -> business
CREATE TABLE rm_plan_run__fk (
  id          TEXT PRIMARY KEY,
  business_id TEXT NOT NULL,
  plan_date   TEXT NOT NULL,
  trigger     TEXT NOT NULL,
  started_at  INTEGER NOT NULL,
  finished_at INTEGER,
  status      TEXT NOT NULL,
  rms         INTEGER,
  calls       INTEGER,
  error       TEXT

  , FOREIGN KEY (business_id) REFERENCES business (id)
);
INSERT INTO rm_plan_run__fk SELECT * FROM rm_plan_run;
DROP TABLE rm_plan_run;
ALTER TABLE rm_plan_run__fk RENAME TO rm_plan_run;
CREATE INDEX ix_rm_plan_run_biz ON rm_plan_run (business_id, started_at);

-- sheet_call_log: business_id -> business
CREATE TABLE sheet_call_log__fk (
  business_id TEXT NOT NULL, code TEXT NOT NULL, call_date TEXT NOT NULL,
  status TEXT, call_type TEXT, call_count INTEGER, owner TEXT, remarks TEXT,
  PRIMARY KEY (business_id, code, call_date)

  , FOREIGN KEY (business_id) REFERENCES business (id)
);
INSERT INTO sheet_call_log__fk SELECT * FROM sheet_call_log;
DROP TABLE sheet_call_log;
ALTER TABLE sheet_call_log__fk RENAME TO sheet_call_log;
CREATE INDEX ix_sheet_call_log_date ON sheet_call_log (business_id, call_date);

-- sheet_csp: business_id -> business
CREATE TABLE sheet_csp__fk (
  business_id TEXT NOT NULL, code TEXT NOT NULL,
  email TEXT, mobile TEXT, alt_mobile TEXT, gender TEXT, category TEXT, population TEXT, terminal_status TEXT, full_address TEXT,
  rm_name TEXT, rm_email TEXT, rm_mobile TEXT,
  dc_name TEXT, dc_email TEXT, dc_mobile TEXT,
  ao_name TEXT, ao_email TEXT,
  branch_code TEXT, branch_name TEXT, branch_email TEXT,
  rbo TEXT, rbo_email TEXT, circle TEXT, lho_email TEXT, circle_head_email TEXT, district TEXT, state TEXT,
  matm_status TEXT, passbook_printer_status TEXT, gps_dongle_status TEXT,
  total_accounts INTEGER, total_balance REAL, avg_balance REAL, amount_to_deposit REAL,
  message TEXT, priority TEXT, status TEXT, remarks TEXT, terminal_remarks TEXT,
  last_login_date TEXT, synced_at INTEGER NOT NULL, csp_name TEXT, extra TEXT,
  PRIMARY KEY (business_id, code)

  , FOREIGN KEY (business_id) REFERENCES business (id)
);
INSERT INTO sheet_csp__fk SELECT * FROM sheet_csp;
DROP TABLE sheet_csp;
ALTER TABLE sheet_csp__fk RENAME TO sheet_csp;
CREATE INDEX ix_sheet_csp_rm ON sheet_csp (business_id, rm_name);

-- sheet_person: business_id -> business
CREATE TABLE sheet_person__fk (
  business_id TEXT NOT NULL, role TEXT NOT NULL, name TEXT NOT NULL, email TEXT, mobile TEXT, csp_count INTEGER NOT NULL DEFAULT 0, synced_at INTEGER NOT NULL,
  PRIMARY KEY (business_id, role, name)

  , FOREIGN KEY (business_id) REFERENCES business (id)
);
INSERT INTO sheet_person__fk SELECT * FROM sheet_person;
DROP TABLE sheet_person;
ALTER TABLE sheet_person__fk RENAME TO sheet_person;

-- source_sync_issue: run_id -> source_sync_run, business_id -> business
CREATE TABLE source_sync_issue__fk (
  id          TEXT PRIMARY KEY,
  run_id      TEXT NOT NULL,
  business_id TEXT NOT NULL,
  kind        TEXT NOT NULL,
  code        TEXT,
  detail      TEXT NOT NULL,
  created_at  INTEGER NOT NULL

  , FOREIGN KEY (run_id) REFERENCES source_sync_run (id)
  , FOREIGN KEY (business_id) REFERENCES business (id)
);
INSERT INTO source_sync_issue__fk SELECT * FROM source_sync_issue;
DROP TABLE source_sync_issue;
ALTER TABLE source_sync_issue__fk RENAME TO source_sync_issue;
CREATE INDEX ix_source_sync_issue_run ON source_sync_issue (run_id);

-- source_sync_run: business_id -> business
CREATE TABLE source_sync_run__fk (
  id          TEXT PRIMARY KEY,
  business_id TEXT NOT NULL,
  trigger     TEXT NOT NULL CHECK (trigger IN ('scheduled', 'manual')),
  status      TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed', 'skipped')),
  counts      TEXT,
  error       TEXT,
  started_at  INTEGER NOT NULL,
  finished_at INTEGER

  , FOREIGN KEY (business_id) REFERENCES business (id)
);
INSERT INTO source_sync_run__fk SELECT * FROM source_sync_run;
DROP TABLE source_sync_run;
ALTER TABLE source_sync_run__fk RENAME TO source_sync_run;
CREATE INDEX ix_source_sync_run_biz ON source_sync_run (business_id, started_at);

-- src_bc_payment: business_id -> business
CREATE TABLE src_bc_payment__fk (
  business_id TEXT NOT NULL, code TEXT NOT NULL, month TEXT NOT NULL, total_comm REAL, payable_to_csp REAL, csp_paid TEXT, penalty REAL, pay_issue TEXT,
  PRIMARY KEY (business_id, code, month)

  , FOREIGN KEY (business_id) REFERENCES business (id)
);
INSERT INTO src_bc_payment__fk SELECT * FROM src_bc_payment;
DROP TABLE src_bc_payment;
ALTER TABLE src_bc_payment__fk RENAME TO src_bc_payment;

-- src_bc_product: business_id -> business
CREATE TABLE src_bc_product__fk (
  business_id TEXT NOT NULL, code TEXT NOT NULL, month TEXT NOT NULL, product TEXT NOT NULL, txns INTEGER, commission REAL,
  PRIMARY KEY (business_id, code, month, product)

  , FOREIGN KEY (business_id) REFERENCES business (id)
);
INSERT INTO src_bc_product__fk SELECT * FROM src_bc_product;
DROP TABLE src_bc_product;
ALTER TABLE src_bc_product__fk RENAME TO src_bc_product;

-- src_csp: business_id -> business
CREATE TABLE src_csp__fk (
  business_id TEXT NOT NULL,
  code        TEXT NOT NULL,
  name        TEXT,
  category    TEXT,
  rm_name     TEXT,
  district    TEXT,
  branch_code TEXT,
  branch_name TEXT,
  state       TEXT,
  mobile      TEXT,
  circle      TEXT,
  synced_at   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (business_id, code)

  , FOREIGN KEY (business_id) REFERENCES business (id)
);
INSERT INTO src_csp__fk SELECT * FROM src_csp;
DROP TABLE src_csp;
ALTER TABLE src_csp__fk RENAME TO src_csp;

-- src_daily: business_id -> business
CREATE TABLE src_daily__fk (
  business_id TEXT NOT NULL,
  code        TEXT NOT NULL,
  date        TEXT NOT NULL,
  pmjjby      INTEGER NOT NULL DEFAULT 0,
  pmsby       INTEGER NOT NULL DEFAULT 0,
  pmjdy       INTEGER NOT NULL DEFAULT 0,
  apy         INTEGER NOT NULL DEFAULT 0,
  passbook    INTEGER NOT NULL DEFAULT 0,
  txn_count   INTEGER NOT NULL DEFAULT 0,
  txn_gtv     REAL    NOT NULL DEFAULT 0,
  matm        INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (business_id, code, date)

  , FOREIGN KEY (business_id) REFERENCES business (id)
);
INSERT INTO src_daily__fk SELECT * FROM src_daily;
DROP TABLE src_daily;
ALTER TABLE src_daily__fk RENAME TO src_daily;
CREATE INDEX ix_src_daily_date ON src_daily (business_id, date);

-- src_month_actual: business_id -> business
CREATE TABLE src_month_actual__fk (
  business_id TEXT NOT NULL, code TEXT NOT NULL, month TEXT NOT NULL,
  pmjjby INTEGER, pmsby INTEGER, pmjdy INTEGER, apy INTEGER, passbook INTEGER, rd INTEGER, fd INTEGER, matm INTEGER, txn_count INTEGER, txn_gtv REAL,
  PRIMARY KEY (business_id, code, month)

  , FOREIGN KEY (business_id) REFERENCES business (id)
);
INSERT INTO src_month_actual__fk SELECT * FROM src_month_actual;
DROP TABLE src_month_actual;
ALTER TABLE src_month_actual__fk RENAME TO src_month_actual;

-- src_month_target: business_id -> business
CREATE TABLE src_month_target__fk (
  business_id TEXT NOT NULL, code TEXT NOT NULL, month TEXT NOT NULL,
  pmjjby INTEGER, pmsby INTEGER, pmjdy INTEGER, apy INTEGER, passbook INTEGER, rd INTEGER, fd INTEGER, matm INTEGER, comm_target REAL,
  PRIMARY KEY (business_id, code, month)

  , FOREIGN KEY (business_id) REFERENCES business (id)
);
INSERT INTO src_month_target__fk SELECT * FROM src_month_target;
DROP TABLE src_month_target;
ALTER TABLE src_month_target__fk RENAME TO src_month_target;

-- src_scheme_snapshot: business_id -> business
CREATE TABLE src_scheme_snapshot__fk (
  business_id TEXT NOT NULL, code TEXT NOT NULL, period_from TEXT, period_to TEXT, apy INTEGER, pmjjby INTEGER, pmsby INTEGER,
  PRIMARY KEY (business_id, code)

  , FOREIGN KEY (business_id) REFERENCES business (id)
);
INSERT INTO src_scheme_snapshot__fk SELECT * FROM src_scheme_snapshot;
DROP TABLE src_scheme_snapshot;
ALTER TABLE src_scheme_snapshot__fk RENAME TO src_scheme_snapshot;

-- working_holiday: business_id -> business
CREATE TABLE working_holiday__fk (
  business_id TEXT NOT NULL,
  date        TEXT NOT NULL CHECK (date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  name        TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  created_by  TEXT NOT NULL,
  PRIMARY KEY (business_id, date)

  , FOREIGN KEY (business_id) REFERENCES business (id)
);
INSERT INTO working_holiday__fk SELECT * FROM working_holiday;
DROP TABLE working_holiday;
ALTER TABLE working_holiday__fk RENAME TO working_holiday;

-- workspace_artifact: session_id -> workspace_session, business_id -> business
CREATE TABLE workspace_artifact__fk (
  id         TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  business_id TEXT,
  title      TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('markdown','html')),
  content    TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL

  , FOREIGN KEY (session_id) REFERENCES workspace_session (id)
  , FOREIGN KEY (business_id) REFERENCES business (id)
);
INSERT INTO workspace_artifact__fk SELECT * FROM workspace_artifact;
DROP TABLE workspace_artifact;
ALTER TABLE workspace_artifact__fk RENAME TO workspace_artifact;
CREATE INDEX ix_workspace_artifact_session ON workspace_artifact (session_id, created_at);

-- workspace_attachment: session_id -> workspace_session, message_id -> workspace_message
CREATE TABLE workspace_attachment__fk (
  id          TEXT PRIMARY KEY,
  session_id  TEXT NOT NULL,
  message_id  TEXT NOT NULL,
  name        TEXT NOT NULL,
  mime        TEXT NOT NULL,
  size        INTEGER NOT NULL,
  data        BLOB NOT NULL,
  created_by  TEXT,
  created_at  INTEGER NOT NULL

  , FOREIGN KEY (session_id) REFERENCES workspace_session (id)
  , FOREIGN KEY (message_id) REFERENCES workspace_message (id)
);
INSERT INTO workspace_attachment__fk SELECT * FROM workspace_attachment;
DROP TABLE workspace_attachment;
ALTER TABLE workspace_attachment__fk RENAME TO workspace_attachment;
CREATE INDEX ix_workspace_attachment_session ON workspace_attachment (session_id, created_at);
CREATE INDEX ix_workspace_attachment_message ON workspace_attachment (message_id);

-- workspace_guest_invite: session_id -> workspace_session, business_id -> business
CREATE TABLE workspace_guest_invite__fk (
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

  , FOREIGN KEY (session_id) REFERENCES workspace_session (id)
  , FOREIGN KEY (business_id) REFERENCES business (id)
);
INSERT INTO workspace_guest_invite__fk SELECT * FROM workspace_guest_invite;
DROP TABLE workspace_guest_invite;
ALTER TABLE workspace_guest_invite__fk RENAME TO workspace_guest_invite;
CREATE INDEX ix_workspace_guest_invite_session ON workspace_guest_invite (session_id, email);
CREATE INDEX ix_workspace_guest_invite_email ON workspace_guest_invite (email, revoked_at);

-- workspace_invite_email: session_id -> workspace_session
CREATE TABLE workspace_invite_email__fk (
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
  , FOREIGN KEY (session_id) REFERENCES workspace_session (id)
);
INSERT INTO workspace_invite_email__fk SELECT * FROM workspace_invite_email;
DROP TABLE workspace_invite_email;
ALTER TABLE workspace_invite_email__fk RENAME TO workspace_invite_email;
CREATE INDEX ix_workspace_invite_email_status ON workspace_invite_email (status, created_at);
CREATE INDEX ix_workspace_invite_email_session ON workspace_invite_email (session_id, created_at);

-- workspace_member: session_id -> workspace_session
CREATE TABLE workspace_member__fk (
  session_id TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  added_by   TEXT NOT NULL,
  added_at   INTEGER NOT NULL, access TEXT NOT NULL DEFAULT 'full',
  PRIMARY KEY (session_id, user_id)

  , FOREIGN KEY (session_id) REFERENCES workspace_session (id)
);
INSERT INTO workspace_member__fk SELECT * FROM workspace_member;
DROP TABLE workspace_member;
ALTER TABLE workspace_member__fk RENAME TO workspace_member;

-- workspace_message: session_id -> workspace_session
CREATE TABLE workspace_message__fk (
  id         TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  role       TEXT NOT NULL CHECK (role IN ('user','assistant')),
  user_id    TEXT,
  text       TEXT NOT NULL,
  created_at INTEGER NOT NULL

  , FOREIGN KEY (session_id) REFERENCES workspace_session (id)
);
INSERT INTO workspace_message__fk SELECT * FROM workspace_message;
DROP TABLE workspace_message;
ALTER TABLE workspace_message__fk RENAME TO workspace_message;
CREATE INDEX ix_workspace_message_session ON workspace_message (session_id, created_at);

-- workspace_proposal: session_id -> workspace_session, run_id -> workspace_run
CREATE TABLE workspace_proposal__fk (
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

  , FOREIGN KEY (session_id) REFERENCES workspace_session (id)
  , FOREIGN KEY (run_id) REFERENCES workspace_run (id)
);
INSERT INTO workspace_proposal__fk SELECT * FROM workspace_proposal;
DROP TABLE workspace_proposal;
ALTER TABLE workspace_proposal__fk RENAME TO workspace_proposal;
CREATE INDEX ix_workspace_proposal_session ON workspace_proposal (session_id, created_at);

-- workspace_run: session_id -> workspace_session
CREATE TABLE workspace_run__fk (
  id          TEXT PRIMARY KEY,
  session_id  TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('running','done','failed')),
  started_by  TEXT NOT NULL,
  started_at  INTEGER NOT NULL,
  finished_at INTEGER,
  error       TEXT

  , FOREIGN KEY (session_id) REFERENCES workspace_session (id)
);
INSERT INTO workspace_run__fk SELECT * FROM workspace_run;
DROP TABLE workspace_run;
ALTER TABLE workspace_run__fk RENAME TO workspace_run;
CREATE INDEX ix_workspace_run_session ON workspace_run (session_id, started_at);

-- workspace_session: business_id -> business
CREATE TABLE workspace_session__fk (
  id          TEXT PRIMARY KEY,
  business_id TEXT,
  title       TEXT NOT NULL,
  created_by  TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL

  , FOREIGN KEY (business_id) REFERENCES business (id)
);
INSERT INTO workspace_session__fk SELECT * FROM workspace_session;
DROP TABLE workspace_session;
ALTER TABLE workspace_session__fk RENAME TO workspace_session;
CREATE INDEX ix_workspace_session_business ON workspace_session (business_id, updated_at);

-- workspace_step: run_id -> workspace_run
CREATE TABLE workspace_step__fk (
  id         TEXT PRIMARY KEY,
  run_id     TEXT NOT NULL,
  seq        INTEGER NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('note','lookup','proposal','artifact','error')),
  title      TEXT NOT NULL,
  detail     TEXT,
  status     TEXT NOT NULL CHECK (status IN ('running','done','failed')),
  started_at INTEGER NOT NULL,
  ended_at   INTEGER

  , FOREIGN KEY (run_id) REFERENCES workspace_run (id)
);
INSERT INTO workspace_step__fk SELECT * FROM workspace_step;
DROP TABLE workspace_step;
ALTER TABLE workspace_step__fk RENAME TO workspace_step;
CREATE INDEX ix_workspace_step_run ON workspace_step (run_id, seq);
