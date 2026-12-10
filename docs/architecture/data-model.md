# Data Model — Goal-Based Agent Builder Platform

**Owner:** Solutions Architecture, Eko Bharat Ventures
**Status:** Draft v1
**Date:** 2026-07-26
**Source of truth:** [`docs/product/prd.md`](../product/prd.md) — this document is the *logical* domain model derived from it.

---

## 0. Scope & conventions of this document

This defines the **logical domain model**: entities, their attributes and types, how
they relate, the enumerations that constrain them, the bulk-upload row contracts for
importable entities, and the canonical schema of the daily `.md` plan output.

It deliberately does **not** specify UI, screen flows, agent prompting/model
architecture, or physical database DDL. It is the contract the storage layer, the agent
planner, the dashboard, and the downstream Communication Platform all agree on.

### Type & naming conventions

- **Types** are logical: `String`, `Text` (long free text), `Int`, `Decimal`, `Bool`,
  `Enum(...)`, `Date` (calendar day, `YYYY-MM-DD`), `Timestamp` (instant, ISO-8601 UTC),
  `UUID`, `JSON`, `[]` for a list.
- **Money** is `Decimal` in **minor-unit-safe** form (store paise or a `Decimal`, never a
  float) with an accompanying ISO-4217 `currency` where relevant; default currency `INR`.
- **Identifiers**: every entity has a platform-generated `id` (`UUID`) as primary key.
  Entities that are bulk-uploaded also carry a business-supplied **`external_ref`**
  (`String`, unique within its Business + entity type) so imports are idempotent and can
  reference each other by human-known keys instead of platform UUIDs.
- **Audit fields** (present on every entity, omitted from per-entity tables for brevity):
  `created_at: Timestamp`, `created_by: UUID`, `updated_at: Timestamp`,
  `updated_by: UUID`, `deleted_at: Timestamp?` (soft delete; PRD §4 requires soft-delete
  where downstream dependents exist).
- **Tenancy**: every entity below `Business` carries `business_id` and is filtered by it
  in every query. `Business` is the tenant boundary (PRD §3).
- `?` after a type means nullable/optional.

---

## 1. Entity list

Ten logical entities. The first six are the PRD object hierarchy (§3); the rest are the
agent/planning/reporting layer (§5–§7).

| Entity | Purpose | Owns / scoped by |
|---|---|---|
| **Business** | Tenant boundary; one internal Eko business unit | root |
| **MicroEntrepreneur** | The partner being nudged (recipient, never a user) | Business |
| **ProductActivity** | What a goal is about — a sellable product or a non-sales activity | Business |
| **Goal** | A measurable target for one MicroEntrepreneur against one ProductActivity | Business → ME |
| **ProgressEvent** *(Achievement)* | A dated progress record moving a Goal toward target | Business → Goal |
| **AgentPlan** | An agent's current per-ME×Goal nudge decision + reasoning | Business → Goal |
| **Nudge** | A single planned outbound message the plan will emit today | AgentPlan |
| **AgentFeedback** | Human "nudge the agent" steering input (PRD §5.4) | AgentPlan / Goal |
| **DashboardSegment** | A named, saved filter slice of the platform-wide dashboard | Business / platform |
| **DailyPlanExport** | The finalized daily `.md` artifact handed to the Comms Platform | platform / Business |

> "Achievement" in the PRD and "**ProgressEvent**" here are the same concept. We use
> `ProgressEvent` as the entity name because each row is one *event* (a delta or a
> reading at a point in time); "Achievement" reads as a terminal state and is reserved
> for the *derived* condition `goal.status = achieved`.

---

### 1.1 Business

The top-level tenant. Every other record is scoped to exactly one Business.

| Attribute | Type | Notes |
|---|---|---|
| `id` | UUID | PK |
| `external_ref` | String | business-supplied unique code (e.g. `AEPS`, `DMT`) |
| `name` | String | display name |
| `status` | Enum(BusinessStatus) | `active` / `suspended` / `archived` |
| `default_currency` | String | ISO-4217, default `INR` |
| `default_timezone` | String | IANA tz (e.g. `Asia/Kolkata`); drives "month" boundaries for Monthly goals |
| `default_locale` | String | e.g. `en-IN`; default nudge language |
| `contact_email` | String? | admin/ops contact |
| `notes` | Text? | |

---

### 1.2 MicroEntrepreneur

An Eko partner. Recipient of nudges; carries identity, contact channels, consent, and
segmentation attributes.

| Attribute | Type | Notes |
|---|---|---|
| `id` | UUID | PK |
| `business_id` | UUID | FK → Business |
| `external_ref` | String | business's own partner/agent ID; unique within Business |
| `full_name` | String | |
| `phone_e164` | String? | for SMS / WhatsApp / Call |
| `email` | String? | for Email channel |
| `whatsapp_opt_in` | Bool | consent per channel (PRD §10 — consent is an input, not verified here) |
| `sms_opt_in` | Bool | |
| `email_opt_in` | Bool | |
| `call_opt_in` | Bool | |
| `preferred_channel` | Enum(Channel)? | ME's known preference; agent may override with reason |
| `preferred_language` | String? | falls back to Business `default_locale` |
| `status` | Enum(MEStatus) | `active` / `inactive` / `suspended` |
| `tenure_start` | Date? | onboarding date — segmentation |
| `geo_state` | String? | segmentation |
| `geo_city` | String? | segmentation |
| `tier` | String? | business-defined tier label — segmentation |
| `tags` | []String | free-form segmentation labels |
| `quiet_hours` | JSON? | `{start, end, tz}` — do-not-disturb window respected by planning |

**Constraint:** a Goal, ProgressEvent, or Nudge for this ME must share its `business_id`
(PRD §4 — no cross-business goals).

---

### 1.3 ProductActivity

What the goal is about. One entity covers both sales **Products** and non-sales
**Activities**, discriminated by `kind`.

| Attribute | Type | Notes |
|---|---|---|
| `id` | UUID | PK |
| `business_id` | UUID | FK → Business |
| `external_ref` | String | unique within Business |
| `name` | String | e.g. "AePS Cash-out", "KYC Document Submission" |
| `kind` | Enum(ProductKind) | `product` (sales) / `activity` (non-sales) |
| `default_metric` | Enum(Metric) | the metric goals against this default to (e.g. `txn_value`) |
| `default_unit` | Enum(Unit) | unit of the default metric (e.g. `INR`) |
| `description` | Text? | |
| `is_active` | Bool | inactive products can't have new goals created against them |

---

### 1.4 Goal

A measurable target for **one** MicroEntrepreneur against **one** ProductActivity. This
is the entity that most directly encodes "measurable" — it names the metric, the target,
the unit, the period, and the baseline, and distinguishes **monthly-recurring** from
**one-time**.

| Attribute | Type | Notes |
|---|---|---|
| `id` | UUID | PK |
| `business_id` | UUID | FK → Business |
| `external_ref` | String | unique within Business |
| `micro_entrepreneur_id` | UUID | FK → MicroEntrepreneur |
| `product_activity_id` | UUID | FK → ProductActivity |
| `title` | String | human label, e.g. "₹50k AePS GTV — Aug 2026" |
| `goal_type` | Enum(GoalType) | `monthly_recurring` / `one_time` — **the recurrence discriminator** |
| `metric` | Enum(Metric) | *what* is measured (e.g. `txn_value`, `txn_count`, `doc_submitted`, `balance_amount`, `earnings`) |
| `target_value` | Decimal | the number to reach |
| `unit` | Enum(Unit) | unit of `metric` / `target_value` (e.g. `INR`, `count`, `boolean`, `percent`) |
| `baseline_value` | Decimal? | starting point at goal creation — enables "movement since baseline" and MoM growth goals |
| `baseline_as_of` | Date? | when the baseline was measured |
| `direction` | Enum(Direction) | `increase` (reach ≥ target) / `decrease` / `maintain` |
| **Monthly-recurring fields** | | *populated when `goal_type = monthly_recurring`* |
| `period` | Enum(Cadence)? | recurrence granularity — `monthly` for v1 (PRD §3); field exists for future weekly/quarterly |
| `period_anchor_day` | Int? | day-of-month the period resets (default 1); uses Business `default_timezone` |
| `recurs_until` | Date? | optional end of recurrence; null = open-ended |
| **One-time fields** | | *populated when `goal_type = one_time`* |
| `due_date` | Date? | single deadline for a one-time goal |
| **Lifecycle** | | |
| `starts_on` | Date | when the goal becomes active for planning |
| `status` | Enum(GoalStatus) | `draft` / `active` / `achieved` / `missed` / `paused` / `cancelled` |
| `current_period_start` | Date? | derived: start of the period being measured now (monthly) |
| `current_period_end` | Date? | derived: end of the current period / = `due_date` for one-time |
| `progress_value` | Decimal | derived rollup: sum/last of ProgressEvents in the current period (see §2.2) |
| `progress_pct` | Decimal | derived: `progress_value` vs `target_value` clamped 0–100+ |
| `pace_status` | Enum(PaceStatus) | derived: `on_track` / `at_risk` / `achieved` / `missed` — dashboard segmentation |
| `priority` | Enum(Priority)? | business/operator hint the agent weighs |

**Monthly vs one-time — the distinction, precisely:**

- `monthly_recurring`: `progress_value` and `pace_status` are computed over the **current
  period only** and **reset** at each `period` boundary. A new period does not create a
  new Goal row — the same Goal persists; its `current_period_start/end` roll forward and
  its ProgressEvents are partitioned by `period_key` (§1.5). Achieving the target in one
  month does not close the Goal; it flips `pace_status = achieved` for that period and
  re-arms next period. This directly supports "increase earnings month-on-month" (PRD §1).
- `one_time`: measured **cumulatively** against a single `due_date`. Reaching
  `target_value` sets `status = achieved` and **closes** the Goal (no re-arm). Passing
  `due_date` unmet sets `status = missed` (PRD §3).

---

### 1.5 ProgressEvent (Achievement)

A dated progress record against a Goal — the signal agents read to know where a partner
stands (PRD §3, §5.1). Achievements accumulate; monthly goals partition them by period.

| Attribute | Type | Notes |
|---|---|---|
| `id` | UUID | PK |
| `business_id` | UUID | FK → Business |
| `external_ref` | String? | optional; unique within Business when supplied (idempotent import) |
| `goal_id` | UUID | FK → Goal |
| `micro_entrepreneur_id` | UUID | FK → ME (denormalized for query; must match Goal's ME) |
| `occurred_on` | Date | the day the progress happened (partner-time) |
| `recorded_at` | Timestamp | when it entered the platform |
| `value` | Decimal | the measured amount for this event |
| `value_kind` | Enum(ValueKind) | `delta` (add to running total) / `absolute` (a reading that replaces the running total) |
| `unit` | Enum(Unit) | must be compatible with the Goal's `unit` |
| `period_key` | String | derived bucket, e.g. `2026-08` for monthly goals; `lifetime` for one-time |
| `source` | Enum(EventSource) | `manual` / `bulk_upload` / `system_feed` (PRD §4, §11 Q6) |
| `note` | Text? | |

**Rollup rule (how Achievements roll into Goal progress):** see §2.2.

---

### 1.6 AgentPlan

The agent's current nudge decision + reasoning for one ME × Goal (PRD §5.1–5.2). One
**active** plan per Goal at a time; re-planning supersedes the prior plan (history kept
via `version` / soft-supersede, not overwrite).

| Attribute | Type | Notes |
|---|---|---|
| `id` | UUID | PK |
| `business_id` | UUID | FK → Business |
| `goal_id` | UUID | FK → Goal |
| `micro_entrepreneur_id` | UUID | FK → ME (denormalized) |
| `version` | Int | increments each re-plan; highest active = current |
| `status` | Enum(PlanStatus) | `verified` / `running` / `parked` / `failed` — **maps to design tokens** (§3) |
| `planned_for` | Date | the plan day this version targets (aligns to daily export) |
| `rationale` | Text | agent's overall reasoning for this ME×Goal — the "why" surfaced for review |
| `recommended_channel` | Enum(Channel) | the plan's headline channel choice |
| `nudge_count_in_window` | Int | derived fatigue counter used to suppress over-messaging (PRD §5.2) |
| `is_new_since_review` | Bool | derived: changed since last human acknowledgment (PRD §5.3) |
| `acknowledged_by` | UUID? | operator/admin who acknowledged (PRD §5.3) |
| `acknowledged_at` | Timestamp? | |
| `superseded_by` | UUID? | FK → AgentPlan (the version that replaced this one) |
| `last_planned_at` | Timestamp | when the agent last ran for this goal |

A plan **has many** Nudges (§1.7) — usually 0 or 1 for a given day, but the model allows
several (e.g. a staged SMS-then-Call sequence) all tied to one plan.

---

### 1.7 Nudge

A single planned outbound message. This is the unit the daily `.md` export emits (PRD
§5.1, §7). Carries the **what / how / why / CTA** the PRD mandates.

| Attribute | Type | Notes |
|---|---|---|
| `id` | UUID | PK |
| `business_id` | UUID | FK → Business |
| `agent_plan_id` | UUID | FK → AgentPlan |
| `goal_id` | UUID | FK → Goal (denormalized for export grouping) |
| `micro_entrepreneur_id` | UUID | FK → ME (denormalized) |
| `channel` | Enum(Channel) | **how** — `sms` / `whatsapp` / `email` / `call` |
| `what` | Text | the substance/body of the nudge (message intent) |
| `why` | Text | reasoning tied to actual ProgressEvent data (PRD §5.1 — makes it reviewable) |
| `cta` | String | the specific next action the partner should take |
| `cta_link` | String? | optional deep link / URL for the CTA |
| `scheduled_for` | Date | the plan day this nudge belongs to |
| `send_window` | JSON? | optional `{earliest, latest, tz}` honoring quiet hours |
| `priority` | Enum(Priority) | ordering hint for the Comms Platform |
| `language` | String | resolved from ME preference / Business locale |
| `status` | Enum(NudgeStatus) | `planned` / `included_in_export` / `withheld` (fatigue/consent/ack) |
| `withheld_reason` | Enum(WithheldReason)? | why a planned nudge was not exported |

> The Nudge does **not** carry delivery outcome (delivered/read/answered). Outcome
> ingestion is out of scope (PRD §9.2, §11 Q2); if added later it becomes a separate
> `NudgeOutcome` entity, not a column here.

---

### 1.8 AgentFeedback

Human "nudge the agent" steering (PRD §5.4) — distinct from a Nudge to a partner.

| Attribute | Type | Notes |
|---|---|---|
| `id` | UUID | PK |
| `business_id` | UUID | FK → Business |
| `scope` | Enum(FeedbackScope) | `plan` / `goal` / `micro_entrepreneur` / `segment` / `global` |
| `agent_plan_id` | UUID? | set when `scope = plan` |
| `goal_id` | UUID? | set when `scope = goal` |
| `micro_entrepreneur_id` | UUID? | set when `scope = micro_entrepreneur` |
| `segment_id` | UUID? | set when `scope = segment` |
| `instruction` | Text | e.g. "don't use Call for this segment"; "pause this ME this week" |
| `directive_type` | Enum(DirectiveType) | `channel_restriction` / `suppress_contact` / `priority_change` / `tone` / `other` |
| `effective_from` | Date | |
| `effective_until` | Date? | null = until revoked |
| `status` | Enum(FeedbackStatus) | `active` / `revoked` / `expired` |
| `applied_in_plan_ids` | []UUID | derived: plans that incorporated this feedback (PRD §5.4 — visible that it was applied) |

---

### 1.9 DashboardSegment

A named, saved slice of the platform-wide dashboard (PRD §6) — persisted so operators
and admins reopen the same view and drive the same segmentation into the daily export.

| Attribute | Type | Notes |
|---|---|---|
| `id` | UUID | PK |
| `business_id` | UUID? | null = platform-wide (Operator); set = scoped to one Business |
| `name` | String | e.g. "AePS one-time KYC — at risk" |
| `owner_id` | UUID | who saved it |
| `visibility` | Enum(SegmentVisibility) | `private` / `business` / `platform` |
| **Filter facets** (all optional; AND-combined) | | matches PRD §6 required segmentation axes |
| `filter_business_ids` | []UUID? | |
| `filter_goal_types` | []Enum(GoalType)? | Monthly vs One-time |
| `filter_channels` | []Enum(Channel)? | |
| `filter_pace_status` | []Enum(PaceStatus)? | on-track / at-risk / achieved / missed |
| `filter_plan_status` | []Enum(PlanStatus)? | verified / running / parked / failed |
| `filter_tags` | []String? | ME tags/tiers/geo |
| `filter_date_range` | JSON? | `{from, to}` for trend views |
| `sort` | String? | default ordering for the slice |

DashboardSegment is a **saved query**, not a data partition — it references, never copies,
the underlying entities.

---

### 1.10 DailyPlanExport

The finalized daily `.md` artifact record (PRD §7). One per plan day (optionally one per
Business per day). The `.md` body is the contract in §5.

| Attribute | Type | Notes |
|---|---|---|
| `id` | UUID | PK |
| `business_id` | UUID? | null = combined all-business export; set = single-business export |
| `plan_date` | Date | the day the plan is for |
| `generated_at` | Timestamp | when finalized (after the review window, PRD §5.3/§7) |
| `status` | Enum(ExportStatus) | `draft` / `finalized` / `handed_off` |
| `nudge_ids` | []UUID | the Nudges included (status `included_in_export`) |
| `nudge_count` | Int | derived count |
| `channel_breakdown` | JSON | derived `{sms, whatsapp, email, call}` counts |
| `md_document` | Text | the rendered `.md` content — the canonical schema in §5 |
| `md_schema_version` | String | e.g. `daily-plan.v1` — lets the Comms Platform parse safely |
| `checksum` | String | integrity check (PRD §7 — correctness-critical artifact) |

---

## 2. Entity relationships

### 2.1 Narrative

Everything hangs off **Business**, the tenant boundary. A Business has many
**MicroEntrepreneurs** and many **ProductActivities**; neither is shared across
Businesses. A **Goal** is the join that makes a target measurable: it belongs to exactly
one MicroEntrepreneur **and** references exactly one ProductActivity, and all three share
the same `business_id` (enforced — no cross-business goals, PRD §4).

Each Goal accumulates many **ProgressEvents** (Achievements). ProgressEvents are the
factual signal; the Goal's `progress_value`, `progress_pct`, and `pace_status` are
**derived** from them (§2.2) rather than stored independently — this is the "Achievements
roll up into Goal progress" mechanism the PRD calls for.

For each active Goal, an agent maintains one current **AgentPlan** (re-planned on a daily
cadence; old versions superseded, not deleted). A plan reads the Goal's rolled-up
progress and produces one or more **Nudges**, each carrying channel + what/why/CTA. Humans
steer the agent via **AgentFeedback** attached at plan/goal/ME/segment/global scope; the
plan records which feedback it applied.

The **daily `.md` export** (`DailyPlanExport`) selects the Nudges finalized for a plan
date and renders them into the canonical document (§5) the Communication Platform
executes. **DashboardSegment** is an orthogonal saved-filter entity over Goals/Plans/
Nudges — it drives the segmented dashboard (PRD §6) and can scope an export.

**Roll-up chain:** `ProgressEvent → (aggregate) → Goal.progress → AgentPlan.decision →
Nudge → DailyPlanExport.md_document → Communication Platform`.

### 2.2 Achievement → Goal progress roll-up (the rule)

Given a Goal `G` and the set of its ProgressEvents:

1. **Select the period window.**
   - `one_time`: all events with `period_key = 'lifetime'`, up to `due_date`.
   - `monthly_recurring`: only events whose `period_key` equals the current period
     (e.g. `2026-08`), bounded by `current_period_start/end`.
2. **Aggregate to `progress_value`.**
   - If events are `value_kind = delta`: `progress_value = baseline_value (if any) + Σ value`.
   - If events are `value_kind = absolute`: `progress_value = value` of the latest event
     by `occurred_on` (a reading, not a sum).
   - (A Goal uses one `value_kind` convention consistently; mixing is a validation error.)
3. **Derive `progress_pct`** = `progress_value / target_value × 100` (respecting
   `direction`).
4. **Derive `pace_status`** from progress vs. elapsed time in the window:
   `achieved` if target met; else `on_track` / `at_risk` by comparing `progress_pct` to
   expected pace (elapsed fraction of the window); `missed` once the window closes unmet.
5. **Set Goal `status`:** `one_time` → `achieved` (closes) or `missed` at `due_date`;
   `monthly_recurring` → stays `active`, re-arming each period, with per-period
   `pace_status`.

This rule is the single source of truth for both the dashboard's status segmentation and
the agent's planning input.

### 2.3 Cardinality summary

| From | To | Cardinality |
|---|---|---|
| Business | MicroEntrepreneur | 1 → N |
| Business | ProductActivity | 1 → N |
| MicroEntrepreneur | Goal | 1 → N |
| ProductActivity | Goal | 1 → N |
| Goal | ProgressEvent | 1 → N |
| Goal | AgentPlan | 1 → N (1 active) |
| AgentPlan | Nudge | 1 → N (0..N per day) |
| AgentPlan / Goal / ME / Segment | AgentFeedback | 1 → N |
| DailyPlanExport | Nudge | 1 → N (by inclusion) |
| DashboardSegment | (Goals/Plans/Nudges) | saved query, no ownership |

### 2.4 Mermaid ER diagram

```mermaid
erDiagram
    BUSINESS ||--o{ MICRO_ENTREPRENEUR : "employs"
    BUSINESS ||--o{ PRODUCT_ACTIVITY : "offers"
    BUSINESS ||--o{ GOAL : "scopes"
    BUSINESS ||--o{ DASHBOARD_SEGMENT : "scopes (or platform-wide)"
    BUSINESS ||--o{ DAILY_PLAN_EXPORT : "produces"

    MICRO_ENTREPRENEUR ||--o{ GOAL : "is assigned"
    PRODUCT_ACTIVITY   ||--o{ GOAL : "is measured by"

    GOAL ||--o{ PROGRESS_EVENT : "accumulates (rolls up to progress)"
    GOAL ||--o{ AGENT_PLAN : "is planned by (1 active)"

    AGENT_PLAN ||--o{ NUDGE : "emits"
    AGENT_PLAN ||--o{ AGENT_FEEDBACK : "is steered by"
    GOAL       ||--o{ AGENT_FEEDBACK : "is steered by"
    MICRO_ENTREPRENEUR ||--o{ AGENT_FEEDBACK : "is steered by"

    DAILY_PLAN_EXPORT }o--o{ NUDGE : "includes"

    BUSINESS {
        uuid   id PK
        string external_ref
        string name
        enum   status
        string default_currency
        string default_timezone
    }
    MICRO_ENTREPRENEUR {
        uuid   id PK
        uuid   business_id FK
        string external_ref
        string full_name
        string phone_e164
        string email
        enum   preferred_channel
        enum   status
    }
    PRODUCT_ACTIVITY {
        uuid   id PK
        uuid   business_id FK
        string external_ref
        string name
        enum   kind
        enum   default_metric
        enum   default_unit
    }
    GOAL {
        uuid    id PK
        uuid    business_id FK
        uuid    micro_entrepreneur_id FK
        uuid    product_activity_id FK
        enum    goal_type
        enum    metric
        decimal target_value
        enum    unit
        decimal baseline_value
        enum    period
        date    due_date
        enum    status
        enum    pace_status
    }
    PROGRESS_EVENT {
        uuid    id PK
        uuid    business_id FK
        uuid    goal_id FK
        date    occurred_on
        decimal value
        enum    value_kind
        enum    unit
        string  period_key
        enum    source
    }
    AGENT_PLAN {
        uuid   id PK
        uuid   business_id FK
        uuid   goal_id FK
        int    version
        enum   status
        date   planned_for
        text   rationale
        enum   recommended_channel
        bool   is_new_since_review
    }
    NUDGE {
        uuid   id PK
        uuid   business_id FK
        uuid   agent_plan_id FK
        enum   channel
        text   what
        text   why
        string cta
        date   scheduled_for
        enum   status
    }
    AGENT_FEEDBACK {
        uuid   id PK
        uuid   business_id FK
        enum   scope
        uuid   agent_plan_id FK
        text   instruction
        enum   directive_type
        enum   status
    }
    DASHBOARD_SEGMENT {
        uuid   id PK
        uuid   business_id FK
        string name
        enum   visibility
    }
    DAILY_PLAN_EXPORT {
        uuid   id PK
        uuid   business_id FK
        date   plan_date
        enum   status
        string md_schema_version
        string checksum
    }
```

---

## 3. Enumerations

All enum values are lowercase snake_case tokens (stable wire values). Where a set maps to
the **Eko Factory Design Language** semantic tokens, the mapping is given so UI status
color is derived from data, not hard-coded.

### 3.1 GoalType
| Value | Meaning |
|---|---|
| `monthly_recurring` | Resets & re-measures each period (default `monthly`). Never auto-closes. |
| `one_time` | Single cumulative target against a `due_date`; closes on achievement. |

### 3.2 GoalStatus
`draft` · `active` · `achieved` · `missed` · `paused` · `cancelled`

### 3.3 PaceStatus (derived; drives dashboard status segmentation, PRD §6)
`on_track` · `at_risk` · `achieved` · `missed`

### 3.4 PlanStatus — **maps to design-language semantic tokens**
The PRD/design language names four verified/running/parked/failed states; AgentPlan
adopts them directly.

| Value | Meaning | Design token (`semantic.*`) |
|---|---|---|
| `verified` | Plan reviewed & acknowledged by a human; trusted (PRD §5.3) | `verified` (fg `#127a38`) |
| `running` | Agent is actively planning/re-planning this goal | `running` (fg `#2452c0`) |
| `parked` | Intentionally held — feedback suppressed it, quiet hours, or awaiting data | `parked` (fg `#8a6410`) |
| `failed` | Agent could not produce a valid plan (missing data, conflicting constraints) | `failed` (fg `#c0392b`) |

### 3.5 Channel (nudge channel — PRD §5.1)
`sms` · `whatsapp` · `email` · `call`

### 3.6 Cadence
`daily` · `weekly` · `monthly` · `quarterly` · `one_time`
*(v1 uses `monthly` for recurring goals and `daily` for the planning/export cadence; the
rest are reserved so the model doesn't need widening later.)*

### 3.7 Metric (what a Goal measures)
`txn_value` · `txn_count` · `earnings` · `balance_amount` · `doc_submitted` ·
`training_completed` · `custom`

### 3.8 Unit
`inr` · `count` · `percent` · `boolean` · `days`

### 3.9 ProductKind
`product` (sales) · `activity` (non-sales)

### 3.10 Direction
`increase` · `decrease` · `maintain`

### 3.11 ValueKind (ProgressEvent aggregation semantics)
`delta` (summed) · `absolute` (latest reading wins)

### 3.12 EventSource
`manual` · `bulk_upload` · `system_feed`

### 3.13 NudgeStatus
`planned` · `included_in_export` · `withheld`

### 3.14 WithheldReason
`fatigue_cap` · `no_consent` · `quiet_hours` · `goal_already_achieved` ·
`operator_suppressed` · `missing_contact`

### 3.15 Supporting enums
- **BusinessStatus**: `active` · `suspended` · `archived`
- **MEStatus**: `active` · `inactive` · `suspended`
- **Priority**: `low` · `normal` · `high` · `urgent`
- **FeedbackScope**: `plan` · `goal` · `micro_entrepreneur` · `segment` · `global`
- **DirectiveType**: `channel_restriction` · `suppress_contact` · `priority_change` · `tone` · `other`
- **FeedbackStatus**: `active` · `revoked` · `expired`
- **SegmentVisibility**: `private` · `business` · `platform`
- **ExportStatus**: `draft` · `finalized` · `handed_off`

---

## 4. Bulk-upload row contracts

One contract per importable entity (PRD §4 — the five management capabilities plus
ProgressEvents). Rules common to all:

- **Format:** CSV/XLSX; header row = column names below (case-insensitive, snake_case).
- **Idempotency key:** `external_ref` within the target Business. Re-uploading the same
  `external_ref` **updates** the existing record (upsert); new `external_ref` inserts.
- **Referencing across entities** uses the human `external_ref`, never platform UUIDs
  (e.g. a Goal row names its ME and Product by their `external_ref`).
- **Per-row validation:** failures are reported per row, not all-or-nothing (PRD §4); a
  row that fails is skipped and returned with an error reason; valid rows still commit.
- **`business_ref`** is required on every non-Business import when the uploader is a
  Platform Operator acting across businesses; it is implicit (locked to the admin's
  Business) for a Business Admin upload.
- Columns marked **(req)** are required; **(opt)** optional; **(enum)** must be a value
  from §3.

### 4.1 Business (`businesses.csv`) — Platform Operator only
| Column | Req/Opt | Type / enum |
|---|---|---|
| `external_ref` | req | String (unique) |
| `name` | req | String |
| `status` | opt | enum BusinessStatus (default `active`) |
| `default_currency` | opt | ISO-4217 (default `INR`) |
| `default_timezone` | opt | IANA tz (default `Asia/Kolkata`) |
| `default_locale` | opt | e.g. `en-IN` |
| `contact_email` | opt | Email |

### 4.2 MicroEntrepreneur (`micro_entrepreneurs.csv`)
| Column | Req/Opt | Type / enum |
|---|---|---|
| `business_ref` | req* | String → Business.external_ref (*implicit for Business Admin) |
| `external_ref` | req | String (unique in Business) |
| `full_name` | req | String |
| `phone_e164` | opt† | String E.164 (†required if any phone channel opted in) |
| `email` | opt† | Email (†required if `email_opt_in`) |
| `sms_opt_in` | opt | Bool (default false) |
| `whatsapp_opt_in` | opt | Bool (default false) |
| `email_opt_in` | opt | Bool (default false) |
| `call_opt_in` | opt | Bool (default false) |
| `preferred_channel` | opt | enum Channel |
| `preferred_language` | opt | String |
| `status` | opt | enum MEStatus (default `active`) |
| `tenure_start` | opt | Date |
| `geo_state` | opt | String |
| `geo_city` | opt | String |
| `tier` | opt | String |
| `tags` | opt | `;`-separated list |

### 4.3 ProductActivity (`products_activities.csv`)
| Column | Req/Opt | Type / enum |
|---|---|---|
| `business_ref` | req* | → Business.external_ref |
| `external_ref` | req | String (unique in Business) |
| `name` | req | String |
| `kind` | req | enum ProductKind |
| `default_metric` | req | enum Metric |
| `default_unit` | req | enum Unit |
| `description` | opt | Text |
| `is_active` | opt | Bool (default true) |

### 4.4 Goal (`goals.csv`)
| Column | Req/Opt | Type / enum |
|---|---|---|
| `business_ref` | req* | → Business.external_ref |
| `external_ref` | req | String (unique in Business) |
| `micro_entrepreneur_ref` | req | → ME.external_ref (same Business) |
| `product_activity_ref` | req | → ProductActivity.external_ref (same Business) |
| `title` | req | String |
| `goal_type` | req | enum GoalType |
| `metric` | req | enum Metric |
| `target_value` | req | Decimal |
| `unit` | req | enum Unit |
| `direction` | opt | enum Direction (default `increase`) |
| `baseline_value` | opt | Decimal |
| `baseline_as_of` | opt | Date |
| `period` | req if `monthly_recurring` | enum Cadence (`monthly`) |
| `period_anchor_day` | opt | Int 1–28 (default 1) |
| `recurs_until` | opt | Date (monthly only) |
| `due_date` | req if `one_time` | Date |
| `starts_on` | opt | Date (default today) |
| `priority` | opt | enum Priority |
| `status` | opt | enum GoalStatus (default `active`) |

**Cross-field validation:** `goal_type = monthly_recurring` ⇒ `period` required,
`due_date` must be empty; `goal_type = one_time` ⇒ `due_date` required, `period` must be
empty. `unit` must be consistent with `metric` (e.g. `doc_submitted` ⇒ `boolean`/`count`).

### 4.5 ProgressEvent / Achievement (`achievements.csv`)
| Column | Req/Opt | Type / enum |
|---|---|---|
| `business_ref` | req* | → Business.external_ref |
| `external_ref` | opt | String (unique in Business if given → idempotent) |
| `goal_ref` | req | → Goal.external_ref (same Business) |
| `occurred_on` | req | Date |
| `value` | req | Decimal |
| `value_kind` | opt | enum ValueKind (default `delta`) |
| `unit` | opt | enum Unit (defaults to Goal.unit; must be compatible) |
| `note` | opt | Text |

`source` is set by the system to `bulk_upload`; `period_key` is derived from
`occurred_on` + the Goal's period. The ME is inferred from the Goal (not a column).

> AgentPlan, Nudge, AgentFeedback, DashboardSegment, and DailyPlanExport are **not**
> bulk-importable — they are produced by the platform (agents/operators/export job), not
> onboarded. AgentFeedback and DashboardSegment are created through the UI/API only.

---

## 5. Canonical daily `.md` plan output contract

This is the **stable, versioned contract** the Communication Platform consumes (PRD §7).
It is the `md_document` of a `DailyPlanExport`. The Comms Platform must be able to parse
it deterministically; therefore structure, headings, and per-nudge fields are fixed, and
the version is declared in front-matter.

**Schema version:** `daily-plan.v1`

### 5.1 Document rules
- UTF-8, LF line endings. One document = one `plan_date`.
- Begins with a YAML front-matter block (machine-parsable header).
- Body is GitHub-flavored Markdown with a **fixed section order** (§5.3).
- Each nudge is a fixed **per-nudge block** (§5.4) with labeled fields — a parser keys off
  the bold field labels and the `### Nudge` heading, not off prose.
- Entrepreneurs are grouped; within an entrepreneur, one block per nudge.
- Nothing outside these sections is emitted (no free commentary), so the file is
  self-sufficient for execution (PRD §7).

### 5.2 Front-matter (required keys)
```yaml
---
schema: daily-plan.v1
export_id: <uuid>
plan_date: 2026-08-14
generated_at: 2026-08-14T04:30:00Z
scope: platform            # platform | business
business_ref: null         # set when scope = business
totals:
  entrepreneurs: 128
  nudges: 143
  by_channel: { sms: 60, whatsapp: 55, email: 20, call: 8 }
checksum: sha256:<hex>
---
```

### 5.3 Section order (fixed)
1. `# Daily Nudge Plan — {plan_date}` — H1 title.
2. `## Summary` — one paragraph + the totals table (mirrors front-matter `totals`).
3. `## Nudges by Entrepreneur` — the payload; one `### {full_name} ({external_ref})`
   subsection per entrepreneur, each containing one or more per-nudge blocks (§5.4).
4. `## Withheld` *(optional)* — table of planned-but-not-sent nudges with
   `withheld_reason` (transparency for the operator; the Comms Platform ignores this
   section for execution).
5. `## Notes` *(optional)* — operator/export-job annotations. Non-executable.

### 5.4 Per-entrepreneur plan block + per-nudge fields
Under each `### {full_name} ({external_ref})`:

```markdown
### Rekha Sharma (ME-AEPS-10293)
- business: AEPS
- preferred_language: hi-IN
- goals_referenced: [G-AEPS-88 (monthly_recurring), G-KYC-5 (one_time)]

#### Nudge N-2026-08-14-0417
- **goal_ref:** G-AEPS-88
- **plan_status:** verified
- **channel:** whatsapp
- **priority:** high
- **language:** hi-IN
- **what:** You're ₹2,000 short of this month's ₹50,000 AePS target with 4 days left.
- **why:** Aug GTV is ₹48,000 (96% of target); pace slipped below track after a flat week (last progress 2026-08-11).
- **cta:** Do 3 more AePS cash-outs today to close the gap.
- **cta_link:** https://app.eko/aeps/quick    # optional; omit if none
- **send_window:** { earliest: "10:00", latest: "19:00", tz: "Asia/Kolkata" }   # optional
```

**Per-nudge required fields** (every nudge block must carry these — they are the PRD §5.1
what/how/why/CTA plus routing): `goal_ref`, `plan_status` (enum PlanStatus), `channel`
(enum Channel = the **how**), `language`, `what`, `why`, `cta`.
**Optional fields:** `priority`, `cta_link`, `send_window`.

**Per-entrepreneur header fields** (once per `###` block): `business`,
`preferred_language`, `goals_referenced` (list of `goal_ref (goal_type)`), plus the
`full_name` + `external_ref` in the heading itself for addressing.

### 5.5 Stability guarantees (the contract)
- Field **labels and enum wire-values never change** within a `schema` version; additive
  changes ship as `daily-plan.v2` and are announced to the Comms Platform.
- A consumer may ignore unknown optional fields but must reject a document whose `schema`
  it does not support (fail safe — do not partial-execute an unrecognized plan).
- `export_id` + `checksum` let the Comms Platform de-duplicate re-sends and detect
  corruption (PRD §7 — completeness/correctness is correctness-critical).
- The document is **execution-sufficient**: every field the Comms Platform needs to send
  (who, channel, message intent, CTA, language, timing) is present; it never calls back
  into this platform for reasoning (PRD §7).

---

## 6. Traceability to PRD

| PRD requirement | Where satisfied here |
|---|---|
| Business-scoped hierarchy (§3) | §1.1–1.5, §2.1, ER diagram |
| Monthly vs one-time goals w/ metric/target/unit/period/baseline (§3) | §1.4, §3.1, §4.4 |
| Achievements inform progress (§3, §5.1) | §1.5, §2.2 roll-up rule |
| Agent plan: what/how/why/CTA (§5.1) | §1.6 AgentPlan, §1.7 Nudge |
| verified/running/parked/failed states (design language) | §3.4 PlanStatus + token mapping |
| Nudge the agent (§5.4) | §1.8 AgentFeedback |
| Review: new-since-review, acknowledge (§5.3) | §1.6 `is_new_since_review`, `acknowledged_*` |
| Segmented dashboard (§6) | §1.9 DashboardSegment + facets |
| Bulk upload, per-row (§4) | §4 row contracts |
| Daily `.md` hand-off (§7) | §1.10 DailyPlanExport + §5 canonical schema |

---

**STATUS**
- **Proven:** Read `docs/product/prd.md` in full plus the six `docs/architecture/capabilities/*.md`, the
  `db/migrations/*.sql` (found to be placeholder/scaffold only, no prior schema to conflict
  with), `data/`, and `docs/specs/upstream/` before writing. Authored `docs/architecture/data-model.md`
  covering all five deliverables the brief asked for: (1) entity list with typed
  attributes for every named entity, (2) ER narrative + Mermaid `erDiagram`, (3)
  enumerations including the verified/running/parked/failed PlanStatus mapped to the
  design-language semantic tokens, (4) per-entity bulk-upload row contracts, and (5) the
  canonical `daily-plan.v1` `.md` output schema (front-matter, section order, per-ME
  block, per-nudge fields). No UI/feature flows specified, per instruction.
- **Unproven:** The Mermaid diagram's rendering was not visually verified in a renderer;
  syntax was hand-checked but not executed. No code, migration, or schema was generated
  or run — this is a logical model document only. Enum value sets (e.g. Metric, Unit) are
  proposed defaults, not confirmed against real per-business data.
- **Open questions:** Inherits the PRD §11.2 open items that touch the model —
  specifically whether a `NudgeOutcome` entity is needed in v1 (delivery-feedback loop,
  Q2), whether DailyPlanExport is one-per-day-platform-wide or one-per-business-per-day
  (§1.10 supports both; business to confirm), whether Achievement is manual/bulk/
  system-fed per business (Q6, affects `EventSource` usage and freshness), and whether any
  PlanStatus needs a hard pre-export approval gate beyond `verified` acknowledgment (Q1).
