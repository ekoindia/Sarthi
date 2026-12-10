# System Architecture — Goal-Based Agent Builder Platform

**Owner:** System Architecture, Eko Bharat Ventures
**Status:** Draft v1
**Date:** 2026-07-26
**Relationship to other docs:**
[`docs/product/prd.md`](../product/prd.md) sets the product requirements; [`docs/specs/functional-spec.md`](../specs/functional-spec.md)
defines features/flows/acceptance criteria; [`docs/specs/agent-planning-spec.md`](../specs/agent-planning-spec.md)
defines the agent's decision procedure and the daily `.md` mapping; [`docs/architecture/data-model.md`](data-model.md)
is the logical domain model and the **source of truth for the `.md` contract** (§5 there);
[`docs/architecture/data-architecture.md`](data-architecture.md) is the physical storage design (tables,
indexes, tenancy). **This document is the component/service decomposition**: it says *which
runtime pieces exist, what each owns, how data flows between them, where this platform ends
and the external Communication Platform begins, and how the whole thing is deployed.* Where
this document and the data/agent docs could drift, those documents win on their own subject
(schema, agent behavior, `.md` field labels); this document wins on component boundaries,
triggering, and topology.

**Scope note:** Architecture only — no endpoint-by-endpoint API design, no screen layout,
no schema (that is [`docs/architecture/data-architecture.md`](data-architecture.md)). Code shown is
**illustrative interface shape**, not an implementation. All schema lives in numbered
`db/migrations/` per the database capability pack; all config through the `config` module per
the config pack (§9).

---

## 0. Architectural stance in one paragraph

This platform is a **decision-and-planning layer**, not a delivery system (PRD §1, §7). It
ingests a business's partners/products/goals/achievements, lets AI agents plan one nudge
per active `(MicroEntrepreneur × Goal)`, lets humans review and steer those plans, and once
per day emits a single `.md` file — the finalized plan — that a **separate, downstream
Communication Platform** executes over SMS/WhatsApp/Email/Call. This platform never sends a
message or places a call itself. The architecture is a **modular monolith**: the components
below are real, separately-reasoned modules with explicit seams, but they deploy as one
Node.js process over one `better-sqlite3` database, because that is what the capability packs
mandate and what a first-phase, few-Business pilot needs (§9, and mirrors
`docs/architecture/data-architecture.md` §7's SQLite-now/Postgres-later posture). Every seam is drawn so
that when a §10 scale trigger fires, a component can be extracted to its own process/worker
without redesign.

---

## 1. System context — this platform vs. the outside world

```mermaid
flowchart TB
    subgraph EXT_IN["Upstream / Inputs"]
        BA["Business Admin<br/>(browser)"]
        OP["Platform Operator<br/>(browser)"]
        FEED["(future) upstream business<br/>system feed — out of scope"]
    end

    subgraph PLAT["Goal-Based Agent Builder Platform  (THIS platform — decides what/how/why/CTA)"]
        APP["Modular monolith<br/>(Node.js/TypeScript, single process)"]
        DB[("SQLite / better-sqlite3<br/>data/app.db")]
        FILES[("data/uploads/ &amp; data/exports/<br/>local disk")]
        APP --- DB
        APP --- FILES
    end

    subgraph EXT_OUT["Downstream — separate systems (NOT this platform)"]
        COMMS["Communication Platform<br/>(SMS / WhatsApp / Mail / Call)<br/>EXECUTES the plan"]
        PARTNER["Micro-entrepreneur<br/>(recipient, never logs in)"]
    end

    BA -->|CRUD, bulk upload, review, steer| APP
    OP -->|cross-business review, steer, export trigger| APP
    FEED -.->|"achievements (same ingest contract)"| APP
    APP ==>|"daily plan .md file<br/>(daily-plan.v1 contract)"| COMMS
    COMMS -->|sends / calls| PARTNER
    COMMS -.->|"delivery outcomes (PRD §11 open question, not built)"| APP
```

**The boundary is the `.md` file.** Everything left of `COMMS` is this platform's
responsibility: deciding *whether, what, how, why, and the CTA* for each nudge, and producing
a complete, correct daily plan. Everything at `COMMS` and right of it is out of scope (PRD
§9.2): message rendering per channel, actual dispatch, retries, delivery receipts. The hand-off
is **one-directional for execution**; the dotted return arrow (delivery outcomes feeding back
as a planning signal) is PRD §11.2 Q2 and is explicitly **not designed here**.

---

## 2. Component decomposition (the services)

Nine logical components. The first six are the ones the brief names; the last three are the
shared substrate they all sit on. "Service" here means a **module with a single owner and a
narrow interface**, not necessarily a separate process (§9 explains why one process today).

| # | Component | One-line responsibility | Trigger | Primary tables it owns/writes (per `data-architecture.md`) |
|---|---|---|---|---|
| C1 | **Ingestion / Bulk-Upload Service** | Parse uploaded CSVs into a staged, validated, reviewable batch; commit valid rows through the shared upsert functions | HTTP (file upload) + operator "commit" action | `import_batch`, `import_batch_row` (writes canonical tables only via C2's upserts) |
| C2 | **Entity CRUD / Admin Service** | The single write path for Business/ME/Product-Activity/Goal/Achievement — one `upsertX()` per entity, shared by manual edit *and* bulk commit | HTTP (forms) + called by C1 | `business`, `micro_entrepreneur`, `product_activity`, `goal`, `progress_event`, `me_tag`, `business_picklist_value`, `progress_event_correction_log` |
| C3 | **Agent Planning Engine** | For each active `(ME × Goal)`, run the 12-step decision pipeline → produce a versioned `AgentPlan` + its `Nudge`(s) | Scheduled daily sweep **and** event-driven per dirty goal (§5) | `agent_plan`, `nudge`, denormalized rollups on `goal` |
| C4 | **Nudge Orchestration & Review Layer** | Human-in-the-loop: acknowledge plans, submit "nudge-the-agent" feedback, enforce guardrails/frequency caps, resolve per-day nudge set per ME | HTTP (review actions) + invoked inside C3's pipeline | `agent_feedback`, `agent_feedback_applied_plan`, ack fields on `agent_plan`, `nudge.status`/`withheld_reason` |
| C5 | **Dashboard / Read-Model Service** | Serve segmented, platform-wide and business-scoped read views from denormalized rollups / summary tables (never live aggregation on hot paths) | HTTP (dashboard/queue reads) | reads everything; owns/refreshes `read_*` summary tables (§7) |
| C6 | **Daily Plan Exporter** | At cutoff, snapshot current export-eligible nudges, render the `daily-plan.v1` `.md`, persist + hand off | Scheduler (cutoff) + operator manual re-trigger | `daily_plan_export`, `daily_plan_export_nudge`; writes `.md` to `data/exports/` |
| S1 | **Identity, Auth & Tenancy** | Authenticate users, pin a Business Admin session to one `business_id`, enforce the §9-of-functional-spec role matrix | every request (middleware) | sessions (signed via `SESSION_SECRET`); no business table of its own in v1 |
| S2 | **Scheduler / Job Runner** | In-process cron: daily planning sweep, export at cutoff, `agent_feedback` expiry housekeeping, read-model refresh, period rollover | time | none directly (invokes C3/C6/C5) |
| S3 | **Platform Foundation** | `config` module, migration runner (`getDb()`), shared **data-access layer** (every fn takes `businessId`), local file storage, outbox/notification seam | boot / library calls | `_migrations`; storage under `data/` |

**The two invariants that make this decomposition safe** (both inherited from
`data-architecture.md` §4/§6):

1. **One write path per entity.** C1 (bulk) and C2 (manual) never both contain write logic;
   C1 stages and validates, then calls exactly the same `upsertBusiness()/upsertMicroEntrepreneur()/…`
   functions C2 exposes. This is why "bulk upload and manual edit converge on one table" is a
   structural guarantee, not a discipline.
2. **One data-access seam, every function takes `businessId`.** No component issues raw SQL;
   all reads/writes go through S3's data-access layer whose signatures require a tenant scope
   (or, for the Operator's explicit cross-business views, `businessIds: string[]`). A missing
   tenant filter shows up as a missing required argument, not a silent `WHERE` omission.

---

## 3. Component diagram

```mermaid
flowchart TB
    subgraph UI["UI-facing surface (React SPA — consumes design tokens, §8)"]
        ADMINUI["Admin / CRUD screens"]
        UPUI["Bulk-upload review screens"]
        REVUI["Plan Review &amp; Nudge-the-Agent queue"]
        DASHUI["Segmented Dashboard"]
        OUTBOXUI["Outbox / Export history view"]
    end

    subgraph API["Application layer (one Node.js process)"]
        S1["S1 Auth &amp; Tenancy<br/>(middleware, session→business_id)"]
        C1["C1 Ingestion / Bulk-Upload"]
        C2["C2 Entity CRUD / Admin"]
        C3["C3 Agent Planning Engine"]
        C4["C4 Nudge Orchestration &amp; Review"]
        C5["C5 Dashboard / Read-Model"]
        C6["C6 Daily Plan Exporter"]
        S2["S2 Scheduler / Job Runner"]
    end

    subgraph FND["S3 Platform Foundation"]
        DAL["Data-access layer<br/>(businessId-scoped, only writer)"]
        CFG["config module"]
        MIG["migration runner getDb()"]
        STO["local file storage"]
        NOTE["outbox / notification seam"]
    end

    DB[("SQLite (WAL)")]
    EXPORTS[("data/exports/*.md")]
    COMMS["Communication Platform (external)"]

    ADMINUI --> S1
    UPUI --> S1
    REVUI --> S1
    DASHUI --> S1
    OUTBOXUI --> S1

    S1 --> C1 & C2 & C3 & C4 & C5 & C6

    C1 -->|"stages rows, then calls"| C2
    C2 -->|"writes progress/goal → marks goal dirty"| C3
    C3 -->|"applies active feedback + guardrails"| C4
    C4 -->|"acknowledge / steer / withhold"| C3
    C3 -->|"current plans + nudges"| C6
    C2 & C3 & C4 -->|"denormalized rollups"| C5
    C6 ==>|".md file"| EXPORTS
    EXPORTS ==>|"hand-off"| COMMS

    S2 -->|"daily sweep, cutoff export, housekeeping, rollover"| C3 & C6 & C4 & C5

    C1 & C2 & C3 & C4 & C5 & C6 --> DAL
    DAL --> DB
    C6 --> STO
    C1 --> STO
    C4 -.->|"export-ready / failed alerts"| NOTE
    DAL --- MIG
    API --- CFG
```

---

## 4. Primary data flow — input entities → plan → daily `.md`

The end-to-end pipeline the brief asks for, as a sequence:

```mermaid
sequenceDiagram
    autonumber
    participant Admin as Business Admin / Operator
    participant C1 as C1 Ingestion
    participant C2 as C2 Entity CRUD
    participant C3 as C3 Planning Engine
    participant C4 as C4 Review / Steering
    participant C6 as C6 Exporter
    participant Comms as Communication Platform

    Note over Admin,C2: 1 — Input entities enter (bulk or manual, same upsert path)
    Admin->>C1: upload achievements_upload.csv
    C1->>C1: stage → validate rows → pre-commit diff
    Admin->>C1: confirm commit (partial-by-row)
    C1->>C2: upsertProgressEvent(row) per valid row
    C2->>C2: write progress_event → recompute rollup → mark goal DIRTY

    Note over C3: 2 — Agent planning (event-driven now, + daily sweep)
    C3->>C3: for each dirty/active goal: 12-step pipeline
    C3->>C4: read active AgentFeedback, apply guardrails/frequency cap
    C4-->>C3: directives + park/withhold decisions
    C3->>C3: write AgentPlan (new version) + Nudge(s), set status verified/running/parked/failed

    Note over Admin,C4: 3 — Human review / nudge-the-agent adjustments
    Admin->>C4: review queue (new/changed first)
    Admin->>C4: Acknowledge (trust signal) OR Nudge-the-Agent (steering)
    C4->>C4: write agent_feedback (scope, directive, duration)
    C4->>C3: next cycle re-plans affected goals → traceable diff

    Note over C6,Comms: 4 — Approved plan → daily .md export
    C6->>C6: at cutoff, snapshot current plans; include verified+running; exclude parked/failed/guardrail-held
    C6->>C6: group by ME (then Business), render daily-plan.v1, checksum
    C6->>Comms: hand off plan_{scope}_{date}.md
    Comms->>Comms: execute sends/calls (out of scope)
```

Notes that make this flow correct rather than merely plausible:

- **"Approved" is a soft gate, not a hard one.** Acknowledgment is a trust signal; a
  `running` (unacknowledged) plan is still exported (PRD §10; functional-spec §8 AC5). The
  *only* hard pre-export gate is a per-Business "Call requires approval" guardrail
  (agent-planning-spec §4.4) — an unapproved Call nudge is withheld from the file until
  approved. So step 4's "approved plan" means **export-eligible** (`verified`/`running`, not
  guardrail-held), not "acknowledged."
- **Steering changes the *next* cycle, never the current file retroactively.** Feedback
  submitted during the review window is applied at the next planning cycle before cutoff, so
  the exported file reflects it; feedback submitted after cutoff affects tomorrow (or an
  operator manual re-trigger, §6.5).

---

## 5. Agent triggering — scheduled vs. event-driven

The Planning Engine (C3) runs against `active` goals on **two triggers that share one
pipeline** (agent-planning-spec §1.2):

**(a) Scheduled daily sweep** — the floor guarantee. S2 fires once per day per Business,
ahead of that Business's export cutoff (§6). It enumerates every `active` goal and runs the
12-step pipeline, so guardrail state that is *time-dependent* (a fatigue window elapsing,
quiet hours, a feedback item expiring) is re-evaluated even when goal data is unchanged. This
is what lets a plan move from `parked` back to eligible purely because time passed.

**(b) Event-driven, ahead of the next sweep** — freshness. Certain writes mark a goal
**dirty** and enqueue it for immediate (or near-term, batched) re-planning:

| Event (who writes it) | Why it invalidates the plan |
|---|---|
| new/updated `progress_event` (C2, from manual or bulk) | the "why" and `pace_status` changed (functional-spec §5.2, §5.5) |
| `agent_feedback` becomes `active` or `revoked` (C4) | a directive now applies/stops applying to this scope |
| goal `status` change, e.g. `paused → active` (C2) | goal enters/leaves the planning set |
| Monthly period rollover (S2 at `period_anchor_day`) | new period window + possibly recomputed target |

**Implementation shape (the seam, not a mandate):** C2/C4 do not call C3 synchronously inside
the user's request. They append a lightweight **dirty-marker** for the affected `(business_id,
goal_id)` (a `plan_queue` row, or reuse `goal.progress_updated_at` as a watermark), and C3
drains markers on a short interval (and always fully at the daily sweep). Rationale:

- Keeps the write request fast (a bulk upload of thousands of `progress_event` rows must not
  block on planning thousands of goals inline).
- Naturally **debounces**: ten achievements uploaded for one goal in one batch collapse to
  one re-plan, not ten.
- Respects SQLite's single-writer model (`data-architecture.md` §7.2) — planning writes are
  serialized behind ingestion writes rather than contending mid-request.
- The queue *is* the extraction seam: when §10's volume trigger fires, C3 becomes a separate
  worker process draining the same queue, no interface change.

A dirty goal that turns out to need no new nudge still produces an outcome (a `parked`/`failed`
plan or an explicit "no applicable change") — nothing is silently skipped (agent-planning-spec
§3.3, §6).

---

## 6. Human nudge / override — how operators steer and gate

Two distinct human actions (agent-planning-spec §3.4), both owned by C4:

1. **Acknowledge** — passive: "I've seen version N and it's fine." Records
   `acknowledged_by/at/version` on `agent_plan`. Does **not** change future planning. A later
   version bump auto-un-acknowledges (a plan that changed after ack re-enters the queue,
   functional-spec §6.6).
2. **Nudge-the-Agent** — active steering: writes an `agent_feedback` row with `scope`
   (`plan`/`goal`/`micro_entrepreneur`/`segment`/`global`), `directive_type`
   (`channel_restriction`/`suppress_contact`/`priority_change`/`tone`/`other`), and a
   `duration`. This becomes a **planning input** matched at step 1 of C3's pipeline and applied
   at step 9, *after* the agent has drafted its own data-driven reasoning — so the plan can
   distinguish "what the data says" from "what the operator asked."

**Override is bounded, and the boundary is enforced in the pipeline, not by convention**
(agent-planning-spec §3.2): a directive can change channel, timing, tone, priority, or force a
`park`, but it **cannot fabricate or suppress the factual `why`** — it cannot make the agent
claim progress that didn't happen or hide a real at-risk status. This is a hard constraint C3
applies; C4 has no path to write nudge content directly.

**Closing the loop (visibility):** every `agent_feedback` accumulates `applied_in_plan_ids`
(via the `agent_feedback_applied_plan` join). At the next cycle, the resulting plan's rationale
carries a visible back-reference ("Reflects operator feedback from …"), and if the directive
had *no* applicable effect this cycle, C4 surfaces that explicitly as a first-class outcome —
never silence (functional-spec §6.3 step 7; agent-planning-spec §3.3).

**Guardrails C4 enforces (hard, before any copy is finalized)** — frequency cap (per-ME across
all that ME's goals, not per-goal), quiet hours, per-channel consent, `default_channels_allowed`
ceiling, the Call higher-scrutiny gate, and financial-tone/compliance constraints
(agent-planning-spec §4). Guardrails are distinct from steering: steering is optional operator
input; guardrails always run.

---

## 7. Dashboard read models / materialized views (C5)

The segmented dashboard filters and sorts on Business × Goal-type × Channel × Plan-status ×
Achievement/pace-status × time, composably, across every Business an Operator can see
(functional-spec §7). Rendering that with live `SUM()/MAX()` over `progress_event` per goal at
dashboard scale is the wrong shape. The read model is built in **two layers**:

**Layer 1 — denormalized rollups on the operational tables (already specified in
`data-architecture.md` §1.4.1).** `goal.progress_value/progress_pct/pace_status` and
`agent_plan`/`nudge` status columns are maintained **transactionally on write** (in the same
transaction as the `progress_event` insert or the plan write). So a per-plan or per-goal
dashboard row is a plain indexed column scan, not an aggregation. The `business_id`-leading
composite/partial indexes in `data-architecture.md` §5 exist for exactly these queries.

**Layer 2 — maintained summary tables for aggregate/trend widgets** (`read_*`). "Materialized
view" on SQLite = a summary table this platform maintains itself (SQLite has no `REFRESH
MATERIALIZED VIEW`). C5 owns them; they hold pre-aggregated counts/trends the top-level view
needs without scanning detail tables:

| Read model (illustrative) | Grain | Feeds | Refresh |
|---|---|---|---|
| `read_business_daily_kpi` | business × date | partners nudged, coverage %, channel mix, plans generated, plans pending ack, export status | incrementally on plan/export write + a nightly reconcile by S2 |
| `read_goal_achievement_trend` | business × goal_type × month | achievement-rate and MoM earnings-movement series (PRD §6 "trend, not snapshot") | at period rollover + nightly |
| `read_fatigue_watch` | business × rolling-window | % partners over frequency cap (health alert) | on nudge write + nightly |

Refresh strategy: **write-through where cheap, scheduled reconcile as the safety net.** A plan
or export write updates the relevant `read_*` counters in the same transaction; S2 runs a
nightly full recompute to correct any drift (e.g. from a historical correction that changed a
closed period). This keeps the dashboard fast and its "plans pending acknowledgment" count
consistent with the review queue for the same filter scope (functional-spec §7.5 AC4) because
both read the same maintained state. On Postgres (§10), Layer 2 becomes real materialized views
or a read replica; the C5 interface does not change.

Every C5 query goes through the `businessId`-scoped data-access layer: a Business Admin's
dashboard is structurally pinned to its own `business_id`; an Operator "all businesses" view is
`business_id IN (…)` or a per-Business fan-out, never an unscoped scan (functional-spec §7.5
AC1; `data-architecture.md` §6).

---

## 8. The platform boundary and the `.md` file contract

### 8.1 Where this platform stops

| Concern | THIS platform (decides & plans) | Communication Platform (executes) |
|---|---|---|
| Whether to nudge a partner today | ✅ (C3 park/proceed gate) | — |
| **What** / **Why** / **CTA** copy | ✅ (C3 steps 5–8) | — reads it verbatim |
| **How** — channel selection | ✅ (C3 step 6, guardrailed) | dispatches on that channel |
| Timing (`send_window`) | ✅ (respects quiet hours) | schedules the actual send inside the window |
| Per-channel message templating/rendering, localization to the wire | provides `language` + intent | ✅ owns final rendering |
| Actual send / call / retries / delivery receipts | ❌ out of scope (PRD §9.2) | ✅ |
| Contact value to reach the partner | ✅ emits phone/email in the file | ✅ uses it |

The contract between the two is **one artifact: the daily `.md` file.** It must be
*execution-sufficient* — the Comms Platform never calls back into this platform for reasoning
or contact details (PRD §7; data-model §5.5).

### 8.2 The `.md` contract, structurally (`daily-plan.v1`)

The exact, versioned field labels and enum wire-values are owned by
[`docs/architecture/data-model.md`](data-model.md) §5 (the stable contract) and mapped from
`AgentPlan`/`Nudge` in [`docs/specs/agent-planning-spec.md`](../specs/agent-planning-spec.md) §5.1. At the
**structural** level this document is responsible for, the file is:

- **One YAML front-matter block** (machine header): `schema: daily-plan.v1`, `export_id`,
  `plan_date`, `generated_at`, `scope` (`platform` | `business`), `business_ref`, `totals`
  (`entrepreneurs`, `nudges`, `by_channel: {sms, whatsapp, email, call}`), `checksum`.
- **Fixed section order:** `# Daily Nudge Plan — {date}` → `## Summary` → `## Nudges by
  Entrepreneur` → `## Withheld` *(optional)* → `## Notes` *(optional)*.
- **Grouping:** one `### {full_name} ({external_ref})` block per entrepreneur (per-Business
  sub-heading when `scope = platform`), each carrying header fields `business`,
  `preferred_language`, `goals_referenced`, and **one `#### Nudge {id}` block per nudge** — so a
  partner with multiple goals gets one heading and multiple nudge blocks (per-goal reasoning
  stays distinct even when delivery is consolidated, PRD §5.2).
- **Per-nudge block = the boundary payload.** Required labeled fields: `goal_ref`,
  `plan_status`, `channel` *(the **how**)*, `language`, `what`, `why`, `cta`, plus the contact
  value needed to execute. Optional: `priority`, `cta_link`, `send_window` *(the **timing**:
  `{earliest, latest, tz}`)*. A parser keys off the bold labels and `#### Nudge` heading, not
  prose.
- **`## Withheld`** lists planned-but-not-sent nudges with `withheld_reason` — transparency for
  the operator; the Comms Platform ignores it for execution.
- **Stability guarantees:** labels/enum values never change within `v1`; additive changes ship
  as `v2` and are announced. `export_id + checksum` let the consumer de-dupe re-sends and detect
  corruption. A day with **zero** eligible nudges still emits a valid file with zero totals, so
  "nothing to send" is distinguishable from "export failed" (functional-spec §8.5 AC4).

### 8.3 Who assembles it (C6) and the eligibility rule

At the Business's configured cutoff (per-Business or platform default, in the Business timezone),
S2 triggers C6, which:
1. snapshots every goal's **current** `AgentPlan` version (`superseded_by IS NULL`);
2. includes a `Nudge` iff its plan is `verified` **or** `running` **and** it is not held by a
   pending channel-approval guardrail; `parked`/`failed` contribute only to `## Withheld`;
3. groups by ME (then Business), renders `daily-plan.v1`, computes `totals` + `checksum` over
   the **final included set**;
4. writes the file to `data/exports/plan_{business_code|all}_{YYYY-MM-DD}.md`, records a
   `daily_plan_export` row (append-only; a re-trigger inserts a new row and supersedes, never
   overwrites), and hands off.

**Delivery mechanism of the file itself** (push to the Comms Platform vs. pull from a shared
location) is an integration decision left open by PRD §7 / functional-spec §8.2. Architecturally
the seam is the outbox/notification module (S3): the same `MessageSender`-style adapter seam the
messaging capability pack defines can carry a "plan ready at `<path/uri>`" hand-off event, with
the local outbox as the default no-op recorder until a real Comms Platform endpoint is wired.
The `.md` *content* is fixed regardless of transport.

---

## 9. Non-functional concerns

### 9.1 Scale — many Businesses × many entrepreneurs × goals
- The dominant object is `goal` (one plan per active goal per cycle), not partners. Planning
  cost is `O(active goals)` per daily sweep; C5 reads are `O(rows in the filtered slice)` off
  indexed, denormalized columns. Both are sized by `data-architecture.md` §5's
  `business_id`-leading indexes.
- **Fan-out is per-Business.** Both the daily sweep (§5) and the export (§8) partition work by
  `business_id`, so one large Business does not couple to another's cutoff, and cross-Business
  isolation is a natural sharding axis if C3/C6 later become workers (§10).

### 9.2 Batch windows
Three time-bounded batch stages per Business per day, all owned by S2, all in Business-local time:
1. **Ingestion window** — admins upload/enter achievements (any time; each commit marks goals
   dirty).
2. **Planning window** — event-driven re-planning through the day **plus** a guaranteed daily
   sweep *before* cutoff, so every active goal has a current plan at cutoff.
3. **Review window → cutoff** — operators acknowledge/steer; at cutoff C6 snapshots and exports.
   Steering after cutoff lands in tomorrow's cycle (or a manual re-trigger).

The single-writer SQLite model (`data-architecture.md` §7.2) means a large bulk upload and a
planning sweep serialize rather than parallelize; this is acceptable at pilot cadence because
neither is human-latency-sensitive, and each write is kept short (row-level import transactions,
debounced planning). It is also the first thing §10 revisits.

### 9.3 Auditability
Auditability is a *storage-shape* property here, not a bolt-on log:
- **Append-only ledgers** for the decision trail: `agent_plan` is versioned (`superseded_by`),
  `progress_event` corrections supersede (never overwrite) with a `progress_event_correction_log`
  entry, `nudge` rows are never deleted, `daily_plan_export` is append-only with a `checksum`.
  So "what did the agent decide, on what data, and what did we hand off" is reconstructable for
  any past day (agent-planning-spec §2.4, §6; `data-architecture.md` §4.3).
- **Steering is attributable and traceable both directions**: `agent_feedback` records who/when/
  scope/duration; `agent_feedback_applied_plan` records exactly which plan versions each directive
  shaped.
- **Universal audit columns** (`created_by/at`, `updated_by/at`, `deleted_at`) on every canonical
  table (`data-architecture.md` §0.3), and every management action is attributable (functional-spec
  CC1).
- **The three surfaces never disagree** — dashboard (C5), review queue (C4), and export (C6) read
  the same maintained plan state for a given moment (functional-spec CC5), because C5's read models
  are maintained from the same writes, not computed independently.

### 9.4 Reliability of the daily export (the identified single point of failure)
PRD §11.1 flags the `.md` export as a single point of failure. Mitigations that are architectural
(not just operational): export is **idempotent and re-runnable** (append + supersede, never
in-place); a **zero-nudge day still produces a file** so downstream can tell "empty" from "broke";
export success/failure is written to `read_business_daily_kpi` and surfaced on the dashboard
immediately, and a failure raises an operator alert via the S3 notification seam; the manual
re-trigger path (Operator-only) exists for late corrections before consumption.

---

## 10. When this decomposition changes shape (scale triggers)

Same posture as `data-architecture.md` §7.3 — build the monolith now, extract on a trigger, not
in anticipation:

1. **Concurrent high-volume ingestion/planning starts to serialize** → extract **C3 (and its
   dirty-queue)** into a separate worker process; move the DB to **PostgreSQL** so writers no
   longer single-thread. The §5 queue seam makes this a deployment change, not a redesign.
2. **A compliance mandate for DB-enforced tenant isolation** → Postgres + row-level-security
   keyed on `business_id`, replacing the query-layer discipline of §2 invariant 2.
3. **Dashboard read patterns outgrow indexed queries** → C5's Layer-2 summary tables become
   Postgres materialized views or a read replica.
4. **Multiple app instances needed** → SQLite (single-file, single-host) is the binding
   constraint; move to Postgres and run C1/C2/C4/C5/C6 as horizontally-scaled stateless app
   instances with C3 as a singleton-or-sharded worker.

Because every component talks to the DB only through S3's data-access layer and every cross-component
call is a narrow interface, none of these extractions touches business logic.

---

## 11. Deployment topology & tech stack

### 11.1 Recommended topology (current build)

```mermaid
flowchart TB
    subgraph HOST["Single host / container (one deployable)"]
        NODE["Node.js process<br/>Express/Fastify HTTP + in-process Scheduler (S2)<br/>C1–C6 + S1 + S3 as modules"]
        SPA["Static React SPA bundle<br/>(served by the same process)"]
        DBF[("data/app.db  — SQLite WAL")]
        UPL[("data/uploads/  — staged CSVs")]
        EXP[("data/exports/  — daily .md files")]
        NODE --- DBF
        NODE --- UPL
        NODE --- EXP
        NODE --- SPA
    end
    VAULT["Factory Secrets vault<br/>(SESSION_SECRET, app secrets)"] -->|env at run/ship| NODE
    BROWSER["Operator / Admin browser"] -->|HTTPS| NODE
    NODE ==>|"daily .md hand-off (push or shared location)"| COMMS["Communication Platform"]
```

**One process, one file DB, local disk** — the smallest thing that satisfies the capability packs
and the pilot. The in-process scheduler (S2) runs the daily sweep, cutoff export, and housekeeping;
no external cron, queue broker, or object store is introduced. This is deliberate: it matches
`data-architecture.md` §7.1's "zero operational surface for a first-phase, few-Business pilot," and
every heavier piece (worker, Postgres, replica, broker) is introduced only on a §10 trigger.

### 11.2 Tech stack and rationale

| Layer | Choice | Rationale (why this, here) |
|---|---|---|
| Runtime | **Node.js + TypeScript** | Matches the capability packs verbatim (`better-sqlite3`, the migration runner, the config module, the outbox/adapters seam, Playwright e2e are all TS) — choosing anything else would mean re-inventing vetted building blocks the brief forbids reinventing. |
| HTTP | **Express or Fastify** (single app) | Serves the API and the built SPA from one process; middleware is the natural home for S1 (session→`business_id`, role matrix). |
| Database | **SQLite via `better-sqlite3`, WAL** | Mandated by `docs/architecture/capabilities/database.md`; a good fit for pilot write volumes (daily planning + periodic bulk upload, not high-frequency OLTP). Synchronous API pairs cleanly with the single-writer, transaction-per-row import design. Portable schema → Postgres on a §10 trigger. |
| Schema | **Numbered migrations in `db/migrations/`**, applied by `getDb()` on boot | Capability-pack rule: **all** DDL in numbered files, never in app code; add a new file to change schema, never edit an applied one. Prevents schema drift. |
| Config/secrets | **Single `config` module**; secrets via env from Factory vault; sessions signed with `SESSION_SECRET` | Capability-pack rule: no scattered `process.env`, no committed secrets; document every var in `.env.example`. |
| File storage | **Local disk** `data/uploads/` (staged CSVs) and `data/exports/` (`.md`) | Local-storage pack: server-generated `randomUUID` filenames for uploads, size cap, `path.basename` + inside-dir check on retrieval (traversal-safe). Exports are append-only artifacts. |
| Hand-off / notifications | **Outbox + `MessageSender`-style adapter seam** | Messaging pack: **this platform does not send partner messages** — the seam is used only for internal operator alerts (export ready/failed) and as the pluggable transport for handing the `.md` to the Comms Platform. Default = local outbox (records, never blasts); a real endpoint is a one-file adapter. Never import a provider SDK in app code. |
| Front-end | **React SPA (Vite)** with the Eko Factory design tokens (§8-of-tokens / §12 here) | The UI-facing surface (Admin/CRUD, upload review, plan-review queue, dashboard, outbox/export views) is token-driven for a professional, consistent UI; served as a static bundle by the same Node process. |
| Tests | **Playwright** e2e in `tests/e2e/*.spec.ts` + `playwright.config.ts` booting this app | e2e pack: one flow per acceptance criterion (create/list, bulk-upload review-and-commit, plan review + acknowledge, nudge-the-agent, dashboard segment filter, trigger export and assert `.md`). `data-testid` on targeted elements. |
| Payments pack | **Not used** | No checkout/order flow exists in this platform; the payments capability pack is out of scope here. Noted only so its absence is a decision, not an oversight. |

### 11.3 Required environment variables (documented in `.env.example`, names only)
`PORT`, `DATABASE_FILE`, `SESSION_SECRET` (Factory auto-provisions), plus (when the real
hand-off transport is wired) a Comms-Platform destination var read through the `config` module —
never hard-coded, never committed.

---

## 12. Design tokens — only UI-facing services expose them

Per the brief, the Eko Factory Design Language tokens are consumed **only by the UI-facing
surface**, and only there:

- **Who uses them:** the React SPA screens served for C1's upload-review, C2's admin/CRUD forms,
  C4's plan-review & nudge-the-agent queue, C5's dashboard, and the outbox/export-history view.
  They set brand (`#e5670f`), neutrals, IBM Plex Sans/Mono type, the 8px spacing scale, radii,
  and elevation.
- **The one semantic binding that crosses into data:** `PlanStatus` maps to the semantic status
  tokens — `verified` → green, `running` → blue, `parked` → amber, `failed` → red — so status
  chips in the review queue and dashboard are consistent and never ad-hoc-colored (functional-spec
  §7.2/§7.3). The **Call channel** gets its own distinct badge/icon (not a status color), per its
  higher-scrutiny treatment.
- **Who does NOT use them:** C3 (planning), C6 (export), S2/S3, and the data-access layer are
  headless — they carry no styling. Crucially, the **`.md` export is plain, unstyled Markdown**:
  the design tokens must not leak into the file the Comms Platform consumes. The boundary artifact
  is deliberately presentation-free so the downstream system owns rendering (§8.1).

---

## 13. Traceability

| Requirement (this task) | Where satisfied |
|---|---|
| Major component decomposition (ingestion, CRUD/admin, Planning Engine, Nudge Orchestration, Dashboard/read-model, Daily Plan Exporter) | §2 (C1–C6) + supporting S1–S3 |
| Component diagram (mermaid) | §3 |
| Primary data flow: input entities → planning → review/nudge → approved plan → daily `.md` | §4 |
| Boundary: THIS platform decides what/how/why/CTA & produces the plan; external Comms Platform executes | §1, §8.1 |
| `.md` file contract at a structural level (sections, per-entrepreneur blocks, channel, message, CTA, timing) | §8.2 (defers exact labels to data-model §5) |
| Agent triggering: scheduled vs. event-driven on new achievements | §5 |
| How humans nudge/override agent plans | §6 |
| Segmented dashboards via read models / materialized views | §7 |
| Non-functional: scale, batch windows, auditability | §9 |
| Deployment topology + tech stack with rationale | §11 |
| Design tokens only insofar as UI-facing services expose them | §12 |

---

**STATUS**
- **Proven:** Read `docs/architecture/data-architecture.md`, `docs/product/prd.md`, `docs/specs/functional-spec.md` (both
  pages, in full), `docs/specs/agent-planning-spec.md`, `docs/architecture/data-model.md` §5 (the `.md` contract),
  and the six `docs/architecture/capabilities/*.md` packs before writing, and confirmed the docs directory
  contents. Authored `docs/architecture/system-architecture.md` covering every element the task named: a
  nine-component decomposition (the six named services plus auth/tenancy, scheduler, and platform
  foundation) with per-component responsibility/trigger/owned-tables; a system-context diagram, a
  component diagram, and an end-to-end data-flow sequence diagram (three Mermaid diagrams); the
  explicit boundary between this platform (decides what/how/why/CTA, produces the plan) and the
  external Communication Platform (executes it), with a structural restatement of the
  `daily-plan.v1` `.md` contract that defers exact field labels to `data-model.md` §5; the
  scheduled-vs-event-driven triggering model with a debounced dirty-queue seam; the human
  acknowledge-vs-steer model and its hard override boundary; the two-layer read-model/materialized-view
  design for the segmented dashboard; non-functional treatment of scale, batch windows, and
  auditability; a deployment topology diagram and a tech-stack table whose every row is reconciled
  to the mandated capability packs (SQLite/migrations/config/storage/messaging-seam/e2e, payments
  noted as unused); and design-token usage confined to UI-facing services with the explicit rule
  that the `.md` export stays presentation-free.
- **Unproven:** This is a design document only — no service, module, migration, scheduler, or
  export code was written or run; no diagram was rendered (Mermaid was hand-checked for syntax,
  not compiled); no `.md` file was generated; nothing was benchmarked. Component boundaries,
  the dirty-queue/debounce approach, read-model refresh strategy, and the topology recommendation
  are reasoned from the requirements and the existing data/agent designs, not validated against a
  running system or real volumes (none exist yet). The choice of Express vs. Fastify, the exact
  `read_*` summary-table set, and the file-hand-off transport are left as build-time decisions,
  not asserted as final.
- **Open questions:** Inherits the still-open items from PRD §11.2 that bear on architecture —
  whether delivery outcomes ever flow back as a planning signal (would add an inbound integration
  component and reopen the one-directional boundary, §1/§8.1); whether any nudge class requires
  mandatory pre-export approval beyond the per-Business Call gate (would turn C4's soft gate into
  a hard one in the §4 flow); the authentication/SSO model behind S1 (functional-spec §9 defines
  authorization, not authentication); the concrete file hand-off transport to the Comms Platform
  (push vs. pull, §8.3); and the point at which §10's scale triggers fire in practice, which is
  volume-dependent and unmeasured at pilot stage.
</content>
</invoke>
