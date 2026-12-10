# API Contract CHANGE — Context Freshness, Grounded Rationale & Completeness Gate

**Owner:** API Design · **Status:** Draft, for review before build · **Date:** 2026-08-01
**Type:** additive CHANGE to [`docs/specs/api-contract.md`](../../specs/api-contract.md) (v1 base contract) —
implements [`docs/product/changes/ARCH-CHANGE.md`](ARCH-CHANGE.md)'s three integration points over HTTP, for
[`docs/product/changes/PRD-CHANGE.md`](PRD-CHANGE.md)'s three capabilities, per the design in
[`docs/product/changes/DESIGN-CHANGE.md`](DESIGN-CHANGE.md).

**Relationship to `docs/specs/api-contract.md`:** all conventions in that document's §0
(versioned base path, auth/tenant model, pagination, filtering, error shape, `PATCH`
semantics, async-job shape, idempotency) apply unchanged to every endpoint below — this
document does not restate them, only adds to them. Every schema change below is
**additive**: new optional fields, new optional query params, one new enum value, two
new endpoint groups. No existing field, enum value, status code, or route is removed,
renamed, or repurposed.

**Scope note:** external HTTP surface, same as the base contract, plus one short
"internal entry point" callout per ARCH-CHANGE §3 (the scheduler's non-HTTP call), shown
for completeness since the task asks for the job's entry point, not just its HTTP face.

---

## 0. What's new, at a glance

| # | ARCH-CHANGE feature | New HTTP surface | Extends existing surface |
|---|---|---|---|
| 1 | Scheduled Context Refresh Job | `POST /agent/context-refresh`, `GET`/`PUT /settings/context-refresh` | `GET /micro-entrepreneurs[/{id}]` (+2 fields), `GET /dashboard/summary` (+3 fields) |
| 2 | Context-Grounded Plan Generation with Rationale | — | `GET /agent-plans[/{id}]`, `GET /dashboard/plans` (plan + nudge shape, +4 fields) |
| 3 | Context Completeness Gate | — | `GET /micro-entrepreneurs[/{id}]` (+1 field), `GET /agent-plans[/{id}]` (+2 fields), `GET /dashboard/summary`/`/plans` (+3 fields), `POST /agent/plan`/`/sweep` (result shape), one new `WithheldReason` enum value |

No endpoint changes verb, path, or auth scope for an existing route. No `v2` bump —
every change here is legal under the `v1` additive-evolution rule (api-contract §0.1).

---

## 1. New shared types

### 1.1 `EvidenceChip` (feature 2)

```json
{
  "signal": "performance_trend",
  "glyph": "📈",
  "label": "Sales trend +12% MoM",
  "delta": "+12% MoM",
  "source": { "type": "progress_event", "id": "pe-881", "as_of": "2026-08-13T09:00:00Z" }
}
```

| Field | Type | Notes |
|---|---|---|
| `signal` | Enum `EvidenceSignal` | see §1.2 — identifies which of the 8 citable pieces this is, so the UI renders a typed chip, not free text (PRD §3.5.2). |
| `glyph` | String | display glyph, e.g. `📈`/`📍`/`🏆`/`🗓`. Presentation-only, safe to ignore. |
| `label` | String | human-readable citation text. |
| `delta` | String? | movement value when a trend is actually supportable (a prior reading exists); `null` for a point-in-time-only citation — never a fabricated delta (PRD §3.6). |
| `source.type` | Enum `EvidenceSourceType` | `micro_entrepreneur` \| `progress_event` \| `goal` \| `nudge` \| `agent_feedback`. |
| `source.id` | UUID? | the backing row, when the signal traces to one specific row (`null` for a derived/rollup signal like `pace_vs_target`). |
| `source.as_of` | Timestamp | when the cited value was current — lets an operator judge an old citation against the plan's freshness badge (PRD §3.6) even if the underlying data has since gone stale. |

### 1.2 `EvidenceSignal` enum (PRD §1.2)

| Value | Derived from | Counts toward completeness? |
|---|---|---|
| `performance_trend` | `ProgressEvent` history (current + prior reading) | via fields 5+6 |
| `pace_vs_target` | `Goal.progress_pct` / `pace_status` | via field 5 |
| `location` | `geo_state`/`geo_city` | field 2 |
| `tier` | `tier` | field 3 |
| `tenure` | `tenure_start` | field 4 |
| `award` | achievement/award rollup | field 7 |
| `channel_history` | prior `Nudge`s this window | no (plan-history fact, PRD §1.2 closing note) |
| `operator_feedback` | applied `AgentFeedback` | no (already covered by `applied_feedback[]`, §7.2 of the base contract) |

### 1.3 `RequiredContextField` enum (PRD §1.1 — the 8-field completeness check)

| Value | Hard-required? | Label (UI) |
|---|---|---|
| `contactable_channel` | **yes** | "Consented, contactable channel" |
| `location` | no | "Location (state or city)" |
| `tier` | no | "Tier" |
| `tenure_start` | no | "Tenure start date" |
| `current_progress_reading` | **yes** | "Current progress reading" |
| `prior_progress_reading` | no | "Prior progress reading (for trend)" |
| `achievement_state` | no | "Achievement / award state (incl. explicit 'none yet')" |
| `channel_preference_or_quiet_hours` | no | "Preferred channel or quiet hours" |

Pass threshold: 6 of 8, with `contactable_channel` and `current_progress_reading`
hard-required regardless of the 6/8 count (PRD §1.1). This enum and threshold are
**server-computed** (`domain/completeness.js`, ARCH-CHANGE §5) — clients never compute
it themselves; every surface below only ever echoes the same server-derived object.

### 1.4 `ContextCompleteness` object

```json
{ "complete": false, "score": 5, "total": 8, "missing_fields": ["prior_progress_reading", "achievement_state", "tenure_start"] }
```
`missing_fields` uses the §1.3 enum values, ordered as listed in §1.3 (stable order for
the UI's expandable list, DESIGN-CHANGE §7).

### 1.5 `ContextFreshness` enum

`"fresh" | "stale" | "unknown"`. `"unknown"` is the pre-rollout / never-refreshed state
(DESIGN-CHANGE §7 backward-safe rule) — never a false `"fresh"`.

---

## 2. Feature 1 — Scheduled Context Refresh Job

### 2.1 Internal entry point (non-HTTP, for completeness)

Per ARCH-CHANGE §3, the in-process scheduler (system-architecture S2, newly wired) calls
this directly — it is **not** an HTTP route, listed here only because the task asks for
the job's entry point alongside its HTTP face:

```
AgentEngine#refreshContext(asOf: Date, { businessId?: string }) -> ContextRefreshRun
```
Iterates `active` MEs (optionally scoped to one Business), builds each snapshot via
`domain/contextSnapshot.js`, marks affected goals dirty (`AgentEngine.markDirty`), and
persists a `context_refresh_run` row. The two HTTP surfaces below (§2.2, §2.3) are thin
wrappers over this same method — a scheduled tick and a manual "Run now"/"Refresh now"
call converge on identical behavior, so there is exactly one refresh code path.

### 2.2 `POST /agent/context-refresh` — trigger a refresh

Owned by **C3** (agent engine), alongside the existing `/agent/plan` and `/agent/sweep`
routes in `apps/server/src/agent/router.js` (ARCH-CHANGE §6 touched-files table).

**Auth scope:** `scope: "platform"` → `operator` only. `scope: "business"` or
`scope: "micro_entrepreneur"` → `operator, admin:own` (own Business only — same
`resolveScopeBusinessId` deny-by-default rule as `/agent/plan`/`/agent/sweep`, §0.2).

Body:
```json
{ "scope": "business", "business_id": "b-1", "micro_entrepreneur_id": null, "as_of": "2026-08-14" }
```
| Field | Required | Notes |
|---|---|---|
| `scope` | req | `"platform"` \| `"business"` \| `"micro_entrepreneur"`. |
| `business_id` | iff `scope=business` (implicit for `admin:own`) | ignored for `platform`; must resolve within caller's scope. |
| `micro_entrepreneur_id` | iff `scope=micro_entrepreneur` | the ME's `business_id` is resolved and scope-checked the same way. |
| `as_of` | opt | default: today, Business-local — same convention as `/agent/sweep`. |

**Response — bounded scopes (`business`, `micro_entrepreneur`) run synchronously, `200`**
(mirrors `/agent/sweep`'s existing synchronous-regardless-of-goal-count precedent — a
single-Business or single-ME refresh is bounded work):
```json
{
  "run": {
    "id": "run-42", "scope": "business", "business_id": "b-1", "micro_entrepreneur_id": null,
    "status": "succeeded",
    "started_at": "2026-08-14T09:00:01Z", "completed_at": "2026-08-14T09:00:04Z",
    "refreshed_count": 41, "unchanged_count": 6, "failed_count": 0,
    "failed_micro_entrepreneur_ids": []
  }
}
```
`status`: `"succeeded"` (0 failures) \| `"partial"` (some failed) \| `"failed"` (upstream
source unavailable for the whole run — prior snapshot data is preserved untouched, PRD
§2.6).

**Response — `scope: "platform"` is unbounded (spans every Business) and follows the
existing async-job convention** (api-contract §0.8's own "broad-scope agent re-plan"
example — this is exactly that case): `202`, `Location: /jobs/{jobId}`,
`job.type: "context_refresh"`. `GET /jobs/{jobId}.result` on completion is the same
`run` shape as above with `"scope": "platform"`, `business_id: null`.

**`409`** (`code: "refresh_in_progress"`) if a run is already active for an
**overlapping** scope (PRD §2.6's overlap guard — e.g. a platform run in progress blocks
a business-scoped trigger for any Business, and vice versa; two different Businesses'
runs do not conflict with each other). Body names the in-progress `run.id` so the client
can poll it instead of retrying blind.

### 2.3 `GET /settings/context-refresh` — cadence + status

Mirrors `GET /settings/llm` exactly (`apps/server/src/settings/{http,controller}.js` pattern,
reused per ARCH-CHANGE §3 — same `app_setting` table, same operator-only, platform-wide
shape; no Business scoping, matching the existing LLM-provider settings surface).

**Auth scope:** `operator` only (`isOperator` gate, same as every `/settings/llm/*` route).

`200`:
```json
{
  "cadence": "daily",
  "day_of_week": null,
  "time_of_day": "03:00",
  "last_run": {
    "id": "run-41", "scope": "platform", "status": "partial",
    "started_at": "2026-08-13T03:00:00Z", "completed_at": "2026-08-13T03:02:11Z",
    "refreshed_count": 812, "unchanged_count": 40, "failed_count": 3,
    "failed_micro_entrepreneur_ids": ["me-9", "me-44", "me-201"]
  },
  "next_run_at": "2026-08-14T03:00:00Z",
  "recent_runs": [ /* up to 5, newest first, same run shape as last_run */ ]
}
```
`cadence: "off"` (the default on first use, PRD §2.5.1) → `last_run`/`next_run_at` may
both be `null` — rendered as "No refresh has run yet" (DESIGN-CHANGE §6.1 empty state),
never a fabricated `"unknown"` status.

### 2.4 `PUT /settings/context-refresh` — set cadence

**Auth scope:** `operator` only.

Body: `{ "cadence": "weekly", "day_of_week": "monday", "time_of_day": "03:00" }`.
`day_of_week` required iff `cadence: "weekly"`, rejected (`422`) if present for
`"off"`/`"daily"`. `200` returns the full updated §2.3 shape (mirrors `PUT /settings/llm`
returning `{ ok: true, ...getSettings() }`).

### 2.5 Extends `GET /micro-entrepreneurs` / `GET /micro-entrepreneurs/{id}`

Two **additive, read-only** fields on every ME object (derived, never accepted on write —
same "present in a write body is ignored" rule as Goal's rollup fields, api-contract §4):

```json
{ "...": "...", "context_refreshed_at": "2026-08-13T03:00:00Z", "context_freshness": "fresh" }
```
Pre-rollout / never-refreshed ME: `context_refreshed_at: null`, `context_freshness:
"unknown"` — existing clients that don't read these two fields are unaffected.

**New filter** on `GET /micro-entrepreneurs`: `context_freshness` (`fresh`/`stale`/`unknown`).

### 2.6 Extends `GET /dashboard/summary`

Three additive fields, read from the same `context_refresh_run`/snapshot state
§2.3/§2.5 read (ARCH-CHANGE §2 "one truth" rule):
```json
{ "...": "...", "context_freshness_pct": 87.4, "context_stale_count": 41, "context_last_run_at": "2026-08-14T03:00:00Z" }
```
`context_freshness_pct` = % of `active` MEs with `context_freshness: "fresh"` for the
current filter scope — matches `DESIGN-CHANGE §6.4`'s "Context freshness" KPI tile
exactly, including its "N stale · last job HH:MM" sub-line (`context_stale_count` +
`context_last_run_at`).

---

## 3. Feature 2 — Context-Grounded Plan Generation with Rationale

No new endpoints. Extends the existing Agent Plan response shapes (api-contract §7)
additively — an old client reading only the fields it already knows continues to work
unchanged (ARCH-CHANGE §4 "backward-safe" rule; PRD §3.7).

### 3.1 Extends the `AgentPlan` shape (`GET /agent-plans`, `GET /agent-plans/{id}`, `GET /dashboard/plans`)

Two additive fields, alongside the existing `rationale` string (unchanged in meaning and
content — citations are additive metadata *about* the rationale, not a replacement for it,
PRD §3.7):
```json
{
  "...": "... existing plan summary fields unchanged ...",
  "grounded_in": [ /* EvidenceChip[], §1.1 — 0 or more */ ],
  "grounded_count": 3
}
```
| Field | Notes |
|---|---|
| `grounded_in` | `EvidenceChip[]`. `[]` for a plan generated before this change shipped, or a generic-fallback plan (§4) — never fabricated retroactively (PRD §3.5.6). |
| `grounded_count` | `grounded_in.length` — the exact number the "grounded (n)" list-card micro-tag renders (DESIGN-CHANGE §6.2); a plan with `grounded_count: 0` omits the tag entirely, rendering exactly as today. |

### 3.2 Extends the `Nudge` shape (embedded in `GET /agent-plans/{id}`, `?expand=nudges`)

One additive field alongside the existing `why` text field (unchanged):
```json
{ "...": "... existing nudge fields (what, why, cta, ...) unchanged ...", "cited_signal": { "signal": "performance_trend", "glyph": "📈", "label": "Flat trend, last 4 days", "delta": null, "source": { "type": "progress_event", "id": "pe-880", "as_of": "2026-08-13T09:00:00Z" } } }
```
`cited_signal`: one `EvidenceChip` or `null`. **May** be absent even on a grounded plan —
citing the single driving signal per nudge is additive/optional (PRD §3.5.3), it does not
relax the existing non-negotiable rule that `why`'s prose itself trace to real
`ProgressEvent` data (`why_progress_event_id` is unchanged and still required whenever a
factual claim is made).

### 3.3 What does **not** change

- `rationale` (plan) and `why` (nudge) remain full prose strings — citations are a
  parallel, structured *view* of the same evidence, not a replacement encoding.
- `GET /agent-plans/{id}/versions`, `POST .../acknowledge`, `POST .../guardrail-approval`
  — unchanged request/response shape; the version-summary items pick up `grounded_in`/
  `grounded_count` for free since they reuse the same summary serializer.
- `GET /exports/{id}/download` (`daily-plan.v1` `.md`) — **no new fields.** Citations are
  a review-UI/audit concept and are explicitly excluded from the export (ARCH-CHANGE §4,
  PRD §3.7) — the exporter's `why` text is unchanged.
- `POST /agent-feedback` (`docs/specs/api-contract.md` §8) — unchanged; a regenerated plan
  returned from that endpoint carries `grounded_in`/`grounded_count` the same as any
  other plan response, no separate handling needed.

---

## 4. Feature 3 — Context Completeness Gate

### 4.1 New `WithheldReason` enum value

`context_incomplete` — added to the existing `WithheldReason` enum
(`docs/architecture/data-model.md` §3, `apps/server/src/agent/domain/enums.js`) alongside `fatigue_cap`,
`no_consent`, etc. Additive: existing values and existing consumers of this enum are
unaffected; a client that doesn't recognize a new enum value should already treat an
unrecognized `withheld_reason` as "needs attention, see rationale" (the existing UI
fallback for `failed`).

### 4.2 Extends the `AgentPlan` shape (blocked / generic outcomes)

Per ARCH-CHANGE §5's reuse decision, **blocked** and **generic** are not new
`PlanStatus` values — they are existing states plus new flags (§4.2.1 below), so the
`status` enum (`verified`/`running`/`parked`/`failed`) and every existing consumer of it
are **completely unchanged**:

| Outcome | `status` | `withheld_reason` | `is_generic_fallback` | `grounded_in` |
|---|---|---|---|---|
| Blocked | `failed` | `context_incomplete` | `false` | `[]` |
| Generic fallback | `running` | `null` | `true` | `[]` (hard rule, PRD §3.6) |
| Normal (complete context) | unaffected | unaffected | `false` | per §3 |

Two additive fields:
```json
{
  "...": "...",
  "is_generic_fallback": false,
  "context_completeness_at_generation": { "complete": false, "score": 5, "total": 8, "missing_fields": ["prior_progress_reading", "achievement_state", "tenure_start"] }
}
```
`context_completeness_at_generation`: the `ContextCompleteness` object (§1.4) **as it was
at the moment this plan version was generated** — a fixed snapshot, not live (PRD §4.6:
"the gate's outcome is fixed at generation time... a reviewer does not see a live
re-check just from opening the plan"). `null` on any plan generated before this change or
where the gate passed with a full 8/8 profile (kept non-null whenever completeness was
below full, even if it passed the 6/8 threshold, so an operator can see *why* a
grounded plan cites fewer than 8 possible signals).

`GET /agent-plans/{id}` (single-plan detail) additionally omits `nudges[]` content
rendering guidance is a UI concern, not a wire concern — the wire response for a
**blocked** plan simply has `nudges: []` (no `Nudge` rows were ever created, matching
today's `parked`/`failed` "no nudge content" behavior, api-contract §7.2) plus the two
fields above populated so `ContextGateBanner` has everything it needs in one call.

### 4.3 Extends `GET /micro-entrepreneurs` / `GET /micro-entrepreneurs/{id}`

One additive field, alongside the freshness fields from §2.5 — same resource, same
snapshot, one call (DESIGN-CHANGE §6.3 "one place an admin can see and fix both"):
```json
{ "...": "...", "context_completeness": { "complete": true, "score": 7, "total": 8, "missing_fields": ["achievement_state"] } }
```

**New filter** on `GET /micro-entrepreneurs`: `context_complete` (bool) — the same
below-threshold set the Dashboard "Blocked on incomplete context" tile counts (§4.4),
reachable from Entities for the actual per-field fix (one number everywhere,
ARCH-CHANGE §5 "no double-counting" rule).

### 4.4 Extends `GET /dashboard/summary`

One additive field:
```json
{ "...": "...", "blocked_context_count": 23 }
```
Count of **currently-active-Goal** MEs failing completeness — guaranteed to equal the
count from `GET /agent-plans?...&status=failed&withheld_reason=context_incomplete` for
the same filter scope, same guarantee pattern as the existing
`plans_pending_ack_count` cross-check (api-contract §9.1).

### 4.5 Extends `GET /dashboard/plans` totals block

```json
{ "data": [ "..." ], "totals": { "verified": 92, "running": 31, "parked": 15, "failed": 5, "blocked": 3, "generic": 4 }, "page": { "...": "..." } }
```
`blocked` and `generic` are **informational breakdowns**, not additional buckets summed
into the total: `blocked` ⊆ `failed` (the subset with `withheld_reason:
context_incomplete`), `generic` ⊆ `running` (the subset with `is_generic_fallback:
true`). `verified + running + parked + failed` still equals the full filtered count
exactly as today (api-contract §9.3 / functional-spec §7.5 AC2 unchanged) — an existing
client summing the original four fields gets the same number it always did.

### 4.6 New filters on `GET /agent-plans` and `GET /dashboard/plans`

| Param | Type | Meaning |
|---|---|---|
| `withheld_reason` | string | exact match against the (now 7-value) `WithheldReason` enum — lets a client ask for `status=failed&withheld_reason=context_incomplete` directly (the "Blocked" slice). |
| `is_generic_fallback` | bool | the "Generic" slice. |

Both are additive, AND-combined with existing filters per api-contract §0.5.

### 4.7 Extends `POST /agent/plan` and `POST /agent/sweep` result shape

Per `planner.js`'s existing `{ goalId, decision, plan, nudge, withheldReason, detail }`
result shape (unchanged field names — this section documents the **new value**, not a
new field): `decision: "fail"` with `withheldReason: "context_incomplete"` is now a
possible outcome, and `decision: "proceed"` may additionally carry the plan with
`plan.is_generic_fallback: true` set. Both are covered by §4.2's plan-shape extension —
`/agent/plan`'s response embeds the same `AgentPlan` object `/agent-plans/{id}` returns,
so no separate schema is defined here; the completeness outcome is visible the instant a
plan is (re)generated through either entry point, not only on a later `GET`.

---

## 5. Backward-compatibility & versioning summary

- **No `v2`.** Every change is additive per `docs/specs/api-contract.md` §0.1's stability rule:
  new optional response fields, one new enum value (`context_incomplete`), two new query
  params, two new routes plus extensions to two existing route groups (`/agent`,
  `/settings`). No existing field is renamed, retyped, or removed; no existing enum value
  changes meaning.
- **`PlanStatus` enum is unchanged** (`verified`/`running`/`parked`/`failed`) — "blocked"
  and "generic" are additive flag/reason combinations on the existing states, not new
  values a `status`-switching client would need to learn (§4.2).
- **A pre-rollout plan/ME renders identically.** `grounded_in: []`, `grounded_count: 0`,
  `context_completeness: null`/`"unknown"`, `context_freshness: "unknown"` are all
  falsy/empty defaults a client ignoring these fields never encounters as a behavior
  change (DESIGN-CHANGE §7, PRD §5 cross-cutting backward-safety requirement).
- **Totals still sum correctly** (§4.5) — a dashboard client written against the base
  contract keeps computing the same total from the same four fields.
- **The daily `.md` export is untouched** — no field added, no schema-version bump on
  `daily-plan.v1` (§3.3).
- **Idempotency/pagination/error conventions inherited as-is** (api-contract §0.4, §0.6,
  §0.9) — `POST /agent/context-refresh` accepts the same optional `Idempotency-Key`
  header as any other side-effecting `POST`.

---

## 6. Endpoint index (delta only — full index remains `docs/specs/api-contract.md` §11)

| Group | New/changed routes |
|---|---|
| Agent (context refresh) | `POST /agent/context-refresh` **(new)** |
| Settings (context refresh) | `GET, PUT /settings/context-refresh` **(new)** |
| Micro-entrepreneurs | `GET /micro-entrepreneurs`, `GET /micro-entrepreneurs/{id}` — **+3 response fields, +2 filters** |
| Agent Plans | `GET /agent-plans`, `GET /agent-plans/{id}`, `GET /dashboard/plans` — **+4 plan fields, +1 nudge field, +2 filters** |
| Dashboards | `GET /dashboard/summary` — **+4 fields**; `GET /dashboard/plans` — **totals +2 fields** |
| Jobs (shared) | `job.type` gains `"context_refresh"` (existing `GET /jobs/{jobId}` shape, api-contract §0.8, unchanged) |

---

## 7. Traceability

| ARCH-CHANGE integration point | Where satisfied |
|---|---|
| Refresh job trigger + status (F1) | §2.1 (internal entry point), §2.2 (manual trigger), §2.3–§2.4 (cadence/status surface) |
| Freshness surfaced on Plans/Entities/Dashboard (F1) | §2.5, §2.6 |
| Per-nudge/per-plan evidence citations (F2) | §1.1–§1.2, §3.1–§3.2 |
| Citations excluded from generic fallback / export (F2) | §3.3, §4.2 |
| Pre-model completeness check + block/generic outcomes (F3) | §4.1, §4.2, §4.7 |
| Missing-fields report on Entities + Dashboard (F3) | §1.3–§1.4, §4.3–§4.4 |
| Blocked/Generic visible & filterable alongside existing 4 states (F3) | §4.5–§4.6 |
| Additive-only, no breaking change to existing consumers | §5 |

---

**STATUS**
- **Proven:** Read `docs/product/changes/ARCH-CHANGE.md` (the integration architecture this document
  gives wire shape to), `docs/product/changes/PRD-CHANGE.md` (field lists, thresholds, citation table),
  `docs/product/changes/DESIGN-CHANGE.md` (component/screen requirements driving each field), and the
  existing `docs/specs/api-contract.md` in full for conventions and the exact shapes being
  extended. Read the current implementation these routes sit on —
  `apps/server/src/agent/router.js`, `apps/server/src/agent/plansRouter.js` (confirmed the real
  `rowToSummary`/`rowToNudge`/`PLAN_SELECT` field names and the `planGoal` result shape
  `{goalId, decision, plan, nudge, withheldReason, detail}`), `apps/server/src/agent/domain/
  gate.js` (confirmed the exact `decision`/`withheldReason` vocabulary a completeness
  branch would extend), `apps/server/src/settings/{http,controller}.js` (confirmed the
  operator-only, platform-wide, `app_setting`-backed pattern §2.3–§2.4 mirrors), and
  `apps/server/src/agent/domain/enums.js` (confirmed `WithheldReason`'s current 6 values
  before adding a 7th). Authored `docs/product/changes/API-CONTRACT-CHANGE.md` specifying method,
  path/signature, request/response field-level detail, status/error codes, and auth for
  every new/changed interface across all three features, and showed field-by-field how
  each extension is additive to the existing wire contract.
- **Unproven:** Design only — no route, migration, or scheduler was implemented or run;
  no request was sent against a live endpoint. The exact `409`/overlap-guard behavior,
  the `context_refresh` job-type wiring into the existing in-process `jobs` Map
  (`plansRouter.js`), and the completeness-branch's exact insertion point in `gate.js`
  are specified here consistent with ARCH-CHANGE but not yet coded or tested.
- **Open questions:** inherits ARCH-CHANGE §9 / PRD-CHANGE's open items that bear on the
  wire shape specifically — (1) refresh cadence scope (platform-wide vs. per-Business;
  this document assumed platform-wide, mirroring the LLM-settings precedent, per
  ARCH-CHANGE's own reading of the design as "one operator-wide control" — reversing that
  would move `/settings/context-refresh` under a Business-scoped path); (2) whether
  `grounded_in`/`cited_signal` persist as JSON columns or a side table (data-model stage;
  does not change this document's wire shape either way); (3) whether generic-fallback
  `Nudge`s are ever exportable (PRD §4.8) — if yes, a later change would need to extend
  §3.3's "export untouched" statement; (4) how "no awards yet" is set (PRD §4.6) — affects
  whether `achievement_state`'s presence in `missing_fields` needs a third explicit-null
  representation beyond the boolean-ish "present/missing" this document assumes.
