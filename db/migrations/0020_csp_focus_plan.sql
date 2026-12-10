-- 0020_csp_focus_plan.sql — a CSP-level aggregation layer above the existing
-- per-Goal AgentPlan. Today every (CSP, product) Goal gets an independent
-- AgentPlan/Nudge from the same sweep — a CSP with 6 Focus Products can get
-- 6 uncoordinated nudges. `csp_focus_plan` records, once per
-- Micro-entrepreneur per sweep, WHICH single product they should actually
-- be nudged about this period (and why — DFS Incentive Slab unlock, or
-- furthest-behind-pace fallback — see agent/domain/slabRules.js), so
-- agent/focusPlanner.js can withhold every sibling Nudge and leave only the
-- chosen one eligible to send. Same versioning shape as `agent_plan`
-- (db/migrations/0002:209-230) but keyed on the Micro-entrepreneur instead of
-- a Goal — nothing existing could be reused since agent_plan's own
-- uniqueness/superseding is hard-wired to goal_id.

CREATE TABLE csp_focus_plan (
  id                       TEXT PRIMARY KEY,
  business_id              TEXT NOT NULL REFERENCES business(id),
  micro_entrepreneur_id    TEXT NOT NULL REFERENCES micro_entrepreneur(id),
  version                  INTEGER NOT NULL,
  status                   TEXT NOT NULL CHECK (status IN ('verified','running','parked','failed')),
  planned_for              TEXT NOT NULL CHECK (planned_for GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND COALESCE(strftime('%Y-%m-%d', planned_for), '') = planned_for),
  focus_goal_id            TEXT REFERENCES goal(id),
  focus_reason             TEXT CHECK (focus_reason IS NULL OR focus_reason IN ('slab_unlock','furthest_behind')),
  rationale                TEXT NOT NULL,
  considered               TEXT NOT NULL,  -- JSON: every sibling goal's {goal_id, product, pace_status, gap} — audit trail
  acknowledged_by          TEXT,
  acknowledged_at          INTEGER,
  acknowledged_version     INTEGER,
  superseded_by            TEXT REFERENCES csp_focus_plan(id),
  last_planned_at          INTEGER NOT NULL,
  created_at               INTEGER NOT NULL,
  created_by               TEXT NOT NULL,
  updated_at               INTEGER NOT NULL,
  updated_by               TEXT NOT NULL,
  UNIQUE (micro_entrepreneur_id, version)
);

-- Exactly one current (non-superseded) version per Micro-entrepreneur.
CREATE UNIQUE INDEX ux_csp_focus_plan_current_per_me
  ON csp_focus_plan (micro_entrepreneur_id)
  WHERE superseded_by IS NULL;

CREATE INDEX ix_csp_focus_plan_business ON csp_focus_plan (business_id, planned_for);

-- `nudge.withheld_reason` gains 'not_focus_this_period' — the accurate reason
-- a sibling Nudge got suppressed by the new focus agent, distinct from the
-- existing 'operator_suppressed' (a human decision, not this). Table rebuild
-- (node:sqlite can't ALTER a CHECK constraint in place) — faithful copy of
-- db/migrations/0019's nudge shape, only that one CHECK widened.
CREATE TABLE nudge_new (
  id                       TEXT PRIMARY KEY,
  business_id              TEXT NOT NULL REFERENCES business(id),
  agent_plan_id            TEXT NOT NULL REFERENCES agent_plan(id),
  goal_id                  TEXT NOT NULL REFERENCES goal(id),
  micro_entrepreneur_id    TEXT NOT NULL REFERENCES micro_entrepreneur(id),
  channel                  TEXT NOT NULL CHECK (channel IN ('sms','whatsapp','email','call')),
  what                     TEXT NOT NULL,
  why                      TEXT NOT NULL,
  why_progress_event_id    TEXT REFERENCES progress_event(id),
  cta                      TEXT NOT NULL,
  cta_link                 TEXT,
  scheduled_for            TEXT NOT NULL CHECK (scheduled_for GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND COALESCE(strftime('%Y-%m-%d', scheduled_for), '') = scheduled_for),
  send_window              TEXT,
  priority                 TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')),
  language                 TEXT NOT NULL,
  status                   TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','included_in_export','withheld','sent','send_failed')),
  withheld_reason          TEXT CHECK (withheld_reason IS NULL OR withheld_reason IN
                             ('fatigue_cap','no_consent','quiet_hours','goal_already_achieved','operator_suppressed','missing_contact','not_focus_this_period')),
  sent_at                  INTEGER,
  send_error               TEXT,
  created_at               INTEGER NOT NULL,
  created_by               TEXT NOT NULL,
  updated_at               INTEGER NOT NULL,
  updated_by               TEXT NOT NULL,
  cited_signal             TEXT
);

INSERT INTO nudge_new (
  id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why,
  why_progress_event_id, cta, cta_link, scheduled_for, send_window, priority, language,
  status, withheld_reason, sent_at, send_error, created_at, created_by, updated_at,
  updated_by, cited_signal
)
SELECT
  id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why,
  why_progress_event_id, cta, cta_link, scheduled_for, send_window, priority, language,
  status, withheld_reason, sent_at, send_error, created_at, created_by, updated_at,
  updated_by, cited_signal
FROM nudge;

DROP TABLE nudge;
ALTER TABLE nudge_new RENAME TO nudge;

CREATE INDEX ix_nudge_business_channel_scheduled
  ON nudge (business_id, channel, scheduled_for);
CREATE INDEX ix_nudge_business_status_scheduled
  ON nudge (business_id, status, scheduled_for);
CREATE INDEX ix_nudge_plan ON nudge (agent_plan_id);
