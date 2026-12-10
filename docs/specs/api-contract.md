# API Contract — Goal-Based Agent Builder Platform

**Owner:** API Design, Eko Bharat Ventures
**Status:** Draft v1
**Date:** 2026-07-26
**Relationship to other docs:** [`docs/architecture/data-model.md`](../architecture/data-model.md) is the logical
domain model and owns every field name, enum, bulk-upload row contract, and the
`daily-plan.v1` `.md` schema used below — this document does not redefine any of those,
it exposes them over HTTP. [`docs/architecture/data-architecture.md`](../architecture/data-architecture.md) owns the
storage shape (`import_batch`/`import_batch_row` staging, upsert semantics, soft-delete
vs. append-only-ledger split) that the endpoints below are a thin HTTP face on.
[`docs/architecture/system-architecture.md`](../architecture/system-architecture.md) owns the component boundaries
(C1–C6, S1–S3) — this document says which component each endpoint group calls into.
Where this document and those could drift, they win on domain/storage/component
semantics; this document wins on wire shape (paths, verbs, payloads, status codes).

**Scope note:** External HTTP surface only — no UI/screen design, no internal
service-to-service calls, no DB schema. Every schema below is a **restatement** of
attributes already defined in `docs/architecture/data-model.md` §1/§3/§4; nothing here introduces a
new domain concept.

---

## 0. Conventions (apply to every endpoint unless overridden)

### 0.1 Versioned base path
All routes are under `/api/v1`. Paths below omit this prefix for brevity — e.g.
`GET /businesses` means `GET /api/v1/businesses`. A breaking wire change ships as
`/api/v2`; `v1` field names/enum values never change in place (same stability posture as
the `.md` contract, data-model §5.5).

### 0.2 Auth model and multi-tenant scoping — read this before any endpoint below
Every route requires an authenticated session (cookie or bearer session token issued by
S1; authentication mechanism itself is out of scope, functional-spec §9 note). A session
resolves to exactly one role:

- **`role:operator`** (Platform Operator) — cross-business. May act on any Business, or
  explicitly across several via `business_ids`.
- **`role:business_admin`** (Business Admin) — pinned to exactly one `business_id` at
  session creation. **This pin is never accepted from request input** — a `business_id`
  in a body/query that differs from the session's pin is rejected `403`, never silently
  overridden and never silently ignored (functional-spec §2.5 AC1, §9 CC4). For a
  Business Admin, `business_id` is *implicit* on every route below and may be omitted
  from the request entirely.

**"Auth scope" on every endpoint below names exactly who may call it**, taken verbatim
from the functional-spec §9 permissions matrix. `operator` = Platform Operator only.
`operator, admin:own` = both roles, Business Admin restricted to their own Business.
`admin:own` = Business Admin of the owned Business only (rare — none of the writes below
are Admin-exclusive). A caller outside the named scope gets `403`, not `404` (existence
is not hidden from an authenticated-but-unauthorized caller in this platform — only
tenant *data* is hidden: an Admin naming another Business's `id` gets `404`, since that
row is outside their tenant boundary and must not even confirm existence, per
functional-spec §2.5 AC1).

**Every non-`business` resource carries a `business_id`.** Write endpoints (`POST`,
`PATCH`) require it in the body for an Operator call (defaulted/locked for an Admin
call); list endpoints (`GET` collection) require it as a query param for an Operator call
— either one `business_id` or a repeated `business_ids=` for an explicit cross-business
view — and it is implicit for an Admin call. There is no "unscoped" list endpoint; an
Operator asking for "everything" still passes an explicit `business_ids` list or the
literal `business_ids=all` (which the server expands server-side, so "all" is a named,
audited choice, not a missing filter).

### 0.3 Resource addressing — id vs. ref
Path parameters are always the platform `id` (UUID). Cross-entity references in a
request **body** may be given either as the platform id (`micro_entrepreneur_id`) or as
the business-supplied `external_ref` (`micro_entrepreneur_ref`) — exactly one of the pair
per reference, `422` if both or neither are present. This mirrors the `*_ref`-based
addressing bulk-upload rows already use (data-model §4) so a client that only has
human-known codes on hand (e.g. building a bulk-adjacent integration) never needs a
separate lookup round-trip. A convenience read-by-ref alias exists on every entity
collection: `GET /{collection}/by-ref/{external_ref}?business_id=…`.

### 0.4 Pagination
Cursor-based on every list endpoint: `?limit=<1-200, default 50>&cursor=<opaque>`.
Ordering is stable (`created_at, id` ascending by default; `?sort=-created_at` etc. where
a sort is offered per-endpoint, §0.7). Response envelope:

```json
{
  "data": [ /* items */ ],
  "page": { "limit": 50, "next_cursor": "eyJpZCI6Ii4uLiJ9", "total_count": 1834 }
}
```

`next_cursor: null` marks the last page. `total_count` is an approximate/cached count on
high-cardinality dashboard endpoints (§4) and is called out there where it is *not*
exact — never on the five core entity lists, where it is a precise `COUNT`.

### 0.5 Filtering
Every list endpoint's filters are query params, **AND-combined** (functional-spec §7.5
AC6 — segments compose as an intersection). Per-entity filter params are listed with each
endpoint. Free-text search (where offered) is `q=`.

### 0.6 Errors
```json
{
  "error": {
    "code": "validation_error",
    "message": "target_value must be greater than 0",
    "field_errors": [ { "field": "target_value", "reason": "must be > 0" } ]
  }
}
```

| Status | Meaning |
|---|---|
| `400` | Malformed request — bad JSON, wrong type, missing required field. |
| `401` | No/invalid/expired session. |
| `403` | Authenticated, but role or tenant scope forbids this action (§0.2). |
| `404` | No such resource **in the caller's tenant scope** (§0.2 — existence outside scope is not confirmed). |
| `409` | Conflict with current state — duplicate `external_ref` on strict create, duplicate active Goal triple (data-architecture §1.4), stale plan version, closed-period Achievement edit attempted via `PATCH` instead of `/corrections`. |
| `422` | Well-formed but fails cross-field/business validation (data-model §4's per-entity cross-field rules; picklist value not active for this Business). |
| `429` | Rate limit (upload endpoints only, §0.9). |
| `202` | Accepted — async job created; poll `Location` header / `GET /jobs/{id}` (§0.8). |

### 0.7 Update semantics — JSON Merge Patch, not the CSV `__CLEAR__` sentinel
`PATCH` bodies follow JSON Merge Patch: an **omitted** field is left unchanged; a field
present with value `null` **clears** it (only where the field is nullable); a field
present with a value **sets** it. This achieves the same "blank = unchanged, explicit
clear = clear" rule bulk CSV rows express with the `__CLEAR__` token (data-model §4) —
CSV needs a sentinel because a CSV cell can't distinguish "absent" from "empty string";
JSON already can, so no sentinel is needed here.

### 0.8 Async jobs (bulk-upload commit, broad-scope agent re-plan, export generation)
Any operation whose work is unbounded by request size (committing thousands of rows,
re-planning a whole segment, rendering the platform-wide `.md`) returns `202 Accepted`
with a `Location: /jobs/{jobId}` header and this body shape:

```json
{ "job": { "id": "uuid", "type": "import_commit", "status": "queued", "created_at": "…" } }
```

`GET /jobs/{jobId}`:
```json
{
  "id": "uuid",
  "type": "import_commit | agent_feedback_regeneration | export_generate",
  "status": "queued | running | succeeded | failed | partially_succeeded",
  "result": { /* shape depends on type — see each section */ },
  "error": null,
  "created_at": "…", "started_at": "…", "completed_at": "…"
}
```
`partially_succeeded` is a first-class terminal state, not a variant of `failed` — it is
how a bulk commit or a broad feedback regeneration reports "most of it worked, N items
did not," matching the "no bulk upload ever partially commits a *row*, but a *batch* may
partially commit" rule (data-architecture §4.1).

### 0.9 Idempotency
Every `POST` that creates a resource with a side effect (`create`, `bulk-upload`,
`agent-feedback`, `exports/generate`) accepts an optional client-generated
`Idempotency-Key` header. A retried request with the same key **and** the same body
within a 24h window replays the original response verbatim rather than re-executing
(standard retry-safety, distinct from the entity-level `external_ref` upsert idempotency
below). Same key with a **different** body is `409` (misuse — a client must not reuse a
key across distinct intents).

Separately, and specific to this platform's data model: `POST /{collection}` (manual
create) is a **strict create** — a duplicate `external_ref` within the Business is `409`,
because a human hitting "Create" twice by mistake should be told, not silently upserted.
`POST /{collection}/bulk-upload` is, by contrast, always an **upsert** on `external_ref`
(data-model §4 — "re-uploading the same `external_ref` updates the existing record") —
this asymmetry is deliberate: bulk upload is the re-run-safe machine path, manual create
is the human path where silent overwrite would hide a mistake. To update a record found
via manual create, use `PATCH`.

### 0.10 What is never bulk-importable
`AgentPlan`, `Nudge`, `AgentFeedback`, `DashboardSegment`, and `DailyPlanExport` have no
`bulk-upload` endpoint — they are produced by the platform or authored through the API
itself, never onboarded (data-model §4, closing note).

---

## 1. Businesses

Owned by **C2** (Entity CRUD/Admin). `business` has no bulk-DELETE and no hard delete —
"delete" always means archive (data-architecture §1.1, §4.3).

| Method | Path | Purpose | Auth scope |
|---|---|---|---|
| `GET` | `/businesses` | List | `operator` (own row only for `admin:own`, i.e. this list is a 0-or-1-item list for an Admin) |
| `GET` | `/businesses/{id}` | Get one | `operator, admin:own` |
| `POST` | `/businesses` | Create | `operator` |
| `PATCH` | `/businesses/{id}` | Update | `operator` (any field); `admin:own` (**non-identity fields only** — `notes`, `contact_email`; a Business Admin `PATCH`ing `name`/`status`/`default_currency`/`default_timezone`/`default_locale` is `403`, functional-spec §9) |
| `DELETE` | `/businesses/{id}` | Archive (`status → archived`) | `operator` |
| `POST` | `/businesses/bulk-upload` | Bulk create/update | `operator` (only entity restricted to Operator-only bulk upload — matches `businesses.csv`'s "Platform Operator only" note, data-model §4.1) |

**Filters (`GET /businesses`):** `status`, `q` (name/external_ref).

**Schema** (fields per data-model §1.1; all writable except `id`):
`external_ref` (req, unique), `name` (req), `status` (enum: `active`/`suspended`/`archived`, default `active`), `default_currency` (ISO-4217, default `INR`), `default_timezone` (IANA tz), `default_locale`, `contact_email`, `notes`, `nudge_frequency_cap` (int?, per-Business override of the platform default), `default_channels_allowed` (`[]enum Channel`).

```json
// POST /businesses  (201)
{
  "external_ref": "TRADING", "name": "Eko Trading", "default_currency": "INR",
  "default_timezone": "Asia/Kolkata", "default_channels_allowed": ["sms", "whatsapp", "email"]
}
```
Response `201`: full Business object + audit fields (`created_at/by`, `updated_at/by`).
`409` if `external_ref` already exists. `403` if caller is `admin:own` (Admins cannot
create Businesses at all).

**Bulk upload** (`POST /businesses/bulk-upload`) — multipart `file` (CSV/XLSX, header row
`businesses.csv` shape, data-model §4.1) + optional `Idempotency-Key`. `202`:
```json
{ "import_batch": { "id": "uuid", "entity_type": "business", "status": "validating", "total_rows": 340 } }
```
See §6 (shared import-batch mechanics) for status polling, per-row errors, and commit —
identical for all five importable entities.

---

## 2. Micro-entrepreneurs

Owned by **C2**. Full soft-delete (data-architecture §4.3).

| Method | Path | Purpose | Auth scope |
|---|---|---|---|
| `GET` | `/micro-entrepreneurs` | List | `operator, admin:own` |
| `GET` | `/micro-entrepreneurs/{id}` | Get one | `operator, admin:own` |
| `POST` | `/micro-entrepreneurs` | Create | `operator, admin:own` |
| `PATCH` | `/micro-entrepreneurs/{id}` | Update | `operator, admin:own` |
| `DELETE` | `/micro-entrepreneurs/{id}` | Soft-delete (`deleted_at` set, `status → inactive`) | `operator, admin:own` |
| `POST` | `/micro-entrepreneurs/bulk-upload` | Bulk create/update | `operator, admin:own` |

**Filters:** `business_id`/`business_ids` (§0.2), `status`, `tier`, `geo_state`,
`geo_city`, `tag` (repeatable), `preferred_channel`, `q` (full_name/external_ref/phone/email).

**Schema** (data-model §1.2): `external_ref` (req, unique in Business), `full_name` (req), `phone_e164`, `email`, `whatsapp_opt_in`/`sms_opt_in`/`email_opt_in`/`call_opt_in` (bool, default false), `preferred_channel` (enum Channel), `preferred_language`, `status` (enum MEStatus, default `active`), `tenure_start` (date), `geo_state`, `geo_city`, `tier`, `tags` (`[]string`), `quiet_hours` (`{start, end, tz}`).

```json
// PATCH /micro-entrepreneurs/{id}   (200)
{ "tier": "Gold", "tags": ["kyc-pending"], "call_opt_in": null }
```
`call_opt_in: null` clears the opt-in per §0.7 (nullable field). `422` if `phone_e164`
is cleared while an opt-in channel that needs it stays true (data-model §4.2 cross-field
rule).

**Bulk upload** — `micro_entrepreneurs.csv` shape, `tags` column `;`-separated
(data-model §4.2). Same shared mechanics as §6.

Convenience: `GET /micro-entrepreneurs/{id}/agent-plans` — alias for
`GET /agent-plans?micro_entrepreneur_id={id}&current=true` (§4.1); this is the "list an
agent's current plan(s) for one entrepreneur" entry point the review UI uses directly
from an ME's profile.

---

## 3. Products / Activities

Owned by **C2**. `kind` is immutable after create (data-architecture §1.3) — a `PATCH`
containing `kind` different from the stored value is `422`.

| Method | Path | Purpose | Auth scope |
|---|---|---|---|
| `GET` | `/products-activities` | List | `operator, admin:own` |
| `GET` | `/products-activities/{id}` | Get one | `operator, admin:own` |
| `POST` | `/products-activities` | Create | `operator, admin:own` |
| `PATCH` | `/products-activities/{id}` | Update | `operator, admin:own` |
| `DELETE` | `/products-activities/{id}` | Soft-delete (`is_active → false`, `deleted_at` set) | `operator, admin:own` |
| `POST` | `/products-activities/bulk-upload` | Bulk create/update | `operator, admin:own` |

**Filters:** `business_id`/`business_ids`, `kind` (`product`/`activity`), `is_active`,
`default_metric`, `q` (name/external_ref).

**Schema** (data-model §1.3): `external_ref` (req), `name` (req), `kind` (req, enum ProductKind, immutable), `default_metric` (req, enum Metric), `default_unit` (req, enum Unit), `description`, `is_active` (default true).

A `DELETE` (deactivate) on a ProductActivity that has active Goals referencing it does
**not** cascade — existing Goals keep functioning; only *new* Goal creation against an
inactive ProductActivity is blocked (`422` on the Goal create, §4), per data-architecture
§1.3's "inactive ⇒ not selectable for new Goals" note.

---

## 4. Goals

Owned by **C2**. `goal_type` drives which of the Monthly/One-time field groups is
required — enforced as `422` on the cross-field rule (data-model §4.4), not silently
coerced.

| Method | Path | Purpose | Auth scope |
|---|---|---|---|
| `GET` | `/goals` | List | `operator, admin:own` |
| `GET` | `/goals/{id}` | Get one | `operator, admin:own` |
| `POST` | `/goals` | Create | `operator, admin:own` |
| `PATCH` | `/goals/{id}` | Update | `operator, admin:own` |
| `DELETE` | `/goals/{id}` | Soft-delete (`status → cancelled`, `deleted_at` set) | `operator, admin:own` |
| `POST` | `/goals/bulk-upload` | Bulk create/update | `operator, admin:own` |

**Filters:** `business_id`/`business_ids`, `micro_entrepreneur_id`,
`product_activity_id`, `goal_type` (`monthly_recurring`/`one_time`), `status`,
`pace_status`, `metric`, `priority`, `due_before`/`due_after` (one-time), `q`.

**Schema** (data-model §1.4): `external_ref` (req), `micro_entrepreneur_id`|`micro_entrepreneur_ref` (req), `product_activity_id`|`product_activity_ref` (req), `title` (req), `goal_type` (req, enum), `metric` (req, enum), `target_value` (req, decimal), `unit` (req, enum), `direction` (default `increase`), `baseline_value`, `baseline_as_of`, `period` (req iff `monthly_recurring`), `period_anchor_day` (default 1), `recurs_until`, `due_date` (req iff `one_time`), `starts_on` (default today), `priority`, `status` (default `active`).

Response also carries the **derived, read-only** rollup fields (never accepted on
write — present in a write body is ignored, not an error, since a client may be
round-tripping a `GET` response): `current_period_start/end`, `progress_value`,
`progress_pct`, `pace_status`, `progress_updated_at`.

```json
// POST /goals   (201)
{
  "business_id": "b-1", "micro_entrepreneur_ref": "ME-AEPS-10293",
  "product_activity_ref": "AEPS", "title": "₹50k AePS GTV — Aug 2026",
  "goal_type": "monthly_recurring", "metric": "txn_value", "target_value": 50000,
  "unit": "inr", "period": "monthly", "starts_on": "2026-08-01"
}
```
`409` if this would create a second **active** Goal for the same
`(micro_entrepreneur_id, product_activity_id, metric)` triple (data-architecture §1.4's
partial unique index) — response names the conflicting Goal's `id`.
`422` if `goal_type=monthly_recurring` and `due_date` is set (or the reverse), or if
`unit` is incompatible with `metric`.

**Bulk upload** — `goals.csv` shape (data-model §4.4), referencing ME and ProductActivity
by `_ref` columns exactly as the JSON body does.

---

## 5. Achievements (Progress Events)

Owned by **C2**, written inside the same transaction that recomputes the owning Goal's
rollup (data-architecture §1.4.1). **No `DELETE`** — `progress_event` is an append-only
ledger (data-architecture §4.3); the only way to change history is the Historical
Correction sub-resource, and only for a closed period / terminal Goal.

| Method | Path | Purpose | Auth scope |
|---|---|---|---|
| `GET` | `/achievements` | List | `operator, admin:own` |
| `GET` | `/achievements/{id}` | Get one | `operator, admin:own` |
| `POST` | `/achievements` | Create (upserts on `(goal_id, occurred_on)`) | `operator, admin:own` |
| `PATCH` | `/achievements/{id}` | In-place edit — **only while the goal's current period is open** | `operator, admin:own` |
| `POST` | `/achievements/{id}/corrections` | Historical Correction (closed period / terminal Goal) | `operator` **only** (functional-spec AC5) |
| `POST` | `/achievements/bulk-upload` | Bulk create/update (upserts per row) | `operator, admin:own` |

**Filters:** `business_id`/`business_ids`, `goal_id`, `micro_entrepreneur_id`,
`occurred_on_from`/`occurred_on_to`, `source` (`manual`/`bulk_upload`/`system_feed`).

**Schema** (data-model §1.5): `goal_id`|`goal_ref` (req), `external_ref` (opt, unique in Business when given), `occurred_on` (req, date), `value` (req, decimal), `value_kind` (enum ValueKind, default `delta`), `unit` (defaults to the Goal's unit; must be compatible), `note`.
`micro_entrepreneur_id`, `period_key`, `source`, `recorded_at` are **derived, read-only**
(ME and `period_key` are inferred from the Goal, not accepted on write — data-model §4.5).

`PATCH` on a row whose Goal's current period has already closed (monthly) or whose Goal
is terminal (`achieved`/`missed` one-time) is `409` with `code: "period_closed"` — the
error body names the `/corrections` path as the required alternative.

```json
// POST /achievements/{id}/corrections   (201, operator only)
{ "value": 46500, "reason": "Upstream feed double-counted 2026-08-11's cash-outs" }
```
Response:
```json
{
  "superseded_event": { "id": "old-uuid", "superseded_at": "…" },
  "new_event": { "id": "new-uuid", "value": 46500, "note": "[correction:op-42] Upstream feed double-counted 2026-08-11's cash-outs" },
  "correction_log_id": "uuid"
}
```
This exactly implements data-architecture §1.5.1: the old row is superseded, not
overwritten, and a `progress_event_correction_log` entry is created. It does **not**
mark the Goal dirty for re-planning (the period/Goal is already closed,
system-architecture §5).

**Bulk upload** — `achievements.csv` shape (data-model §4.5); every valid row goes
through the same upsert-or-supersede logic as a single `POST`/`.../corrections` call —
bulk re-upload of an open-period row upserts in place; bulk re-upload naming a
closed-period row is **rejected per-row** with `error_reason: "period_closed"` (bulk
upload has no Operator-only correction escalation path — corrections are always a
deliberate, attributed single-row API/UI action).

---

## 6. Bulk upload — shared import-batch mechanics (all five entities)

Every `POST /{collection}/bulk-upload` above returns the same shape and is followed by
the same three calls, regardless of `entity_type`. This is a deliberate single mechanism
(data-architecture §4.1's `import_batch`/`import_batch_row`), not five bespoke pipelines.

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/{collection}/bulk-upload` | Upload file → stage + validate. `202`. |
| `GET` | `/imports/{batchId}` | Batch status + counts. |
| `GET` | `/imports/{batchId}/rows` | Paginated per-row results. |
| `POST` | `/imports/{batchId}/commit` | Commit `row_status=valid` rows. `202`. |
| `DELETE` | `/imports/{batchId}` | Discard a batch before commit (no-op after committed). |

**Accepted file formats:** CSV or XLSX, first row = header, column names snake_case
case-insensitive, matching the per-entity contract in data-model §4. Max upload size and
row count are Business-configurable (S3 storage cap); exceeding either is `400` before
any row is parsed.

**`POST /{collection}/bulk-upload`** — `multipart/form-data`: `file` (required),
`business_id` (required for Operator; implicit for Admin). `202`:
```json
{ "import_batch": { "id": "batch-1", "entity_type": "goal", "status": "validating", "file_name": "goals_aug.csv", "total_rows": 812 } }
```

**`GET /imports/{batchId}`** — `200` once validation finishes:
```json
{
  "id": "batch-1", "entity_type": "goal", "status": "ready_to_commit",
  "total_rows": 812, "valid_rows": 795, "failed_rows": 17,
  "uploaded_by": "user-9", "uploaded_at": "…", "committed_at": null
}
```
`status`: `validating → ready_to_commit → committing → committed | committed_partial`.
This **is** the pre-commit review summary functional-spec §1.4 requires — nothing is
written to a canonical table before an explicit `commit`.

**`GET /imports/{batchId}/rows`** — filters `row_status`
(`pending`/`valid`/`invalid`/`committed`). `200`:
```json
{
  "data": [
    { "row_number": 14, "row_status": "invalid", "error_reason": "product_activity_ref 'AEPS-2' not found in Business",
      "raw_row": { "external_ref": "G-991", "product_activity_ref": "AEPS-2", "...": "..." }, "diff_preview": null },
    { "row_number": 15, "row_status": "valid", "error_reason": null,
      "raw_row": { "...": "..." }, "diff_preview": { "target_value": { "old": 40000, "new": 50000 } } }
  ],
  "page": { "limit": 50, "next_cursor": "…" }
}
```
`diff_preview` is populated for rows that resolve to an **existing** `external_ref`
(an update), showing only changed fields — this is the per-row diff functional-spec §1.4
calls for, before commit.

**`POST /imports/{batchId}/commit`** — body `{}` (commits all `valid` rows) or
`{ "row_numbers": [15, 16] }` (commit a subset, e.g. after the uploader chose to exclude
some valid-but-unwanted rows). `202`, job `type: "import_commit"`, `result` on
completion:
```json
{ "committed": 795, "failed_during_commit": 0, "batch_status": "committed" }
```
Each row commits in **its own transaction** through the same `upsertX()` function a
manual `POST`/`PATCH` uses (data-architecture §4.1) — one row's failure at commit time
never rolls back a sibling row, and `import_batch.status` becomes `committed_partial`
if any row fails at this stage (rare — most failures are caught at validation).

**Idempotency of the whole flow:** re-running `POST /{collection}/bulk-upload` with the
*same file* creates a **new** `import_batch` (uploads are never deduped against a prior
batch) but every row still upserts on its `external_ref` (or `(goal_id, occurred_on)` for
Achievements) inside `commit` — so re-uploading the same file twice and committing both
batches is safe and produces the same end state, per data-model §4's upsert rule.

---

## 7. Agent Plans

Owned by **C3** (generation) / **C4** (review actions). Read-only except for the two
human-action sub-resources; a Plan is never created or edited directly through this API
— only the planning engine writes `agent_plan`/`nudge` rows.

| Method | Path | Purpose | Auth scope |
|---|---|---|---|
| `GET` | `/agent-plans` | List / review queue | `operator, admin:own` |
| `GET` | `/agent-plans/{id}` | Inspect current or a specific version | `operator, admin:own` |
| `GET` | `/agent-plans/{id}/versions` | Version history for this Goal | `operator, admin:own` |
| `POST` | `/agent-plans/{id}/acknowledge` | Passive review action | `operator, admin:own` |
| `POST` | `/agent-plans/{id}/guardrail-approval` | Approve a guardrail-held plan (e.g. Call) | `operator`; `admin:own` **only if delegated** for their Business (§9 matrix) |
| `GET` | `/micro-entrepreneurs/{id}/agent-plans` | Convenience alias for `?micro_entrepreneur_id=` | `operator, admin:own` |

### 7.1 `GET /agent-plans`
**Filters:** `business_id`/`business_ids`, `micro_entrepreneur_id`, `goal_id`, `status`
(`verified`/`running`/`parked`/`failed`), `channel` (recommended channel), `is_new_since_review` (bool), `acknowledged` (bool), `pending_guardrail_approval` (bool), `planned_for_from`/`planned_for_to`, `tag`, `tier`, `geo_state`, `current` (bool, default `true` — `false` includes superseded versions). `?expand=nudges` embeds each plan's `nudge[]` inline (default off, to keep list payloads small — list items otherwise carry `nudge_count` only).
**Sort:** `sort=` `-planned_for` (default), `priority`, `-is_new_since_review` (changed-since-review-first, matching the review queue's "new/changed first" ordering, functional-spec §6).

Response item (data-model §1.6):
```json
{
  "id": "plan-1", "business_id": "b-1", "goal_id": "g-1", "micro_entrepreneur_id": "me-1",
  "version": 3, "status": "running", "planned_for": "2026-08-14",
  "rationale": "Aug GTV is ₹48,000 (96% of target); pace slipped after a flat week.",
  "recommended_channel": "whatsapp", "nudge_count_in_window": 2,
  "is_new_since_review": true, "acknowledged_by": null, "acknowledged_at": null,
  "acknowledged_version": null, "superseded_by": null, "last_planned_at": "…",
  "nudge_count": 1
}
```

### 7.2 `GET /agent-plans/{id}`
`200` — full plan + embedded `nudges[]` (each per data-model §1.7: `id`, `channel`,
`what`, `why`, `why_progress_event_id`, `cta`, `cta_link`, `scheduled_for`, `send_window`,
`priority`, `language`, `status`, `withheld_reason`) + `applied_feedback[]` (the
`agent_feedback` rows whose `applied_in_plan_ids` includes this plan version, each
summarized `{id, scope, instruction, directive_type}` — the visible back-reference
functional-spec §6.3 requires). `?version=2` returns a specific historical version
instead of the current one (still `200`, current-ness indicated by `superseded_by`).

### 7.3 `GET /agent-plans/{id}/versions`
`200` — paginated list of prior `AgentPlan` rows for the same `goal_id`, newest first,
each in the §7.1 summary shape, so a reviewer can see the diff trail
(functional-spec §6.3's "expanding a changed plan shows a diff against the last
acknowledged version" is rendered client-side from consecutive versions here).

### 7.4 `POST /agent-plans/{id}/acknowledge`
Body: `{}`. Sets `acknowledged_by`/`acknowledged_at`/`acknowledged_version = version` on
**the current version** — `409` if `{id}` refers to a version that has since been
superseded (`superseded_by` is set), body naming the current plan's `id` so the client
re-fetches instead of acking stale content. `200` returns the updated plan. Acknowledging
does **not** trigger re-planning (data-model §1.6 — it's a trust signal, not steering).

### 7.5 `POST /agent-plans/{id}/guardrail-approval`
Body: `{ "note": "string?" }`. Only meaningful when the plan (or one of its Nudges, e.g. a
`call` channel Nudge) is held by a per-Business channel-approval guardrail
(agent-planning-spec §4.4). `200` returns the plan with the held Nudge(s)' `status`
advanced out of guardrail-hold. `403` if the caller's role/Business isn't delegated this
action (functional-spec §9 — configurable per Business). `409` if nothing on this plan is
currently guardrail-held.

---

## 8. Agent Feedback — "nudge the agent"

Owned by **C4**, consumed by **C3** at its next planning pass (system-architecture §6).
This is the human-adjustment endpoint the brief calls "nudge the agent" — distinct from a
`Nudge` (the outbound message to a partner).

| Method | Path | Purpose | Auth scope |
|---|---|---|---|
| `GET` | `/agent-feedback` | List | `operator, admin:own` |
| `GET` | `/agent-feedback/{id}` | Get one | `operator, admin:own` |
| `POST` | `/agent-feedback` | Submit a steering directive → triggers regeneration | `operator, admin:own` (scope-limited, below) |
| `POST` | `/agent-feedback/{id}/revoke` | Revoke before `effective_until` | `operator, admin:own` (same scope rule) |

**Filters (`GET /agent-feedback`):** `business_id`/`business_ids`, `scope`, `status`
(`active`/`revoked`/`expired`), `goal_id`, `agent_plan_id`, `micro_entrepreneur_id`,
`directive_type`.

**Schema** (data-model §1.8): `scope` (req, enum: `plan`/`goal`/`micro_entrepreneur`/`segment`/`global`), exactly one of `agent_plan_id`, `goal_id`, `micro_entrepreneur_id`, `segment_key` set to match `scope` (none set for `global`) — `422` otherwise, `instruction` (req, text), `directive_type` (req, enum), `effective_from` (req, date, default today), `effective_until` (opt date, null = until revoked).

**Scope authorization** (functional-spec §9 matrix, enforced server-side, not just hidden
in a UI selector):
- `role:operator` — any `scope`, including `global` and cross-Business `segment`.
- `role:business_admin` — `scope` in `plan`/`goal`/`micro_entrepreneur`/`segment`, where
  the target (or the segment) resolves to the Admin's own Business. `scope: global` is
  `403`. A `segment_key` that would span Businesses is `403`.

```json
// POST /agent-feedback
{
  "business_id": "b-1", "scope": "micro_entrepreneur", "micro_entrepreneur_id": "me-1",
  "instruction": "Pause outreach this week — partner requested a break.",
  "directive_type": "suppress_contact", "effective_from": "2026-08-14", "effective_until": "2026-08-21"
}
```

**Response depends on scope breadth**, because a `plan`/`goal`-scoped directive touches
exactly one Goal's plan (cheap to regenerate inline) while `micro_entrepreneur`/
`segment`/`global` can touch many:

- **`scope: plan` or `goal`** — synchronous regeneration, `200`:
  ```json
  {
    "feedback": { "id": "fb-1", "status": "active", "...": "..." },
    "regenerated_plan": { "id": "plan-1", "version": 4, "status": "parked", "...": "full AgentPlan, §7.2 shape ..." }
  }
  ```
- **`scope: micro_entrepreneur`, `segment`, or `global`** — `202`, `Location: /jobs/{jobId}`:
  ```json
  {
    "feedback": { "id": "fb-2", "status": "active", "...": "..." },
    "regeneration_job": { "id": "job-1", "status": "queued", "affected_goal_count_estimate": 47 }
  }
  ```
  `GET /jobs/{jobId}` result on completion: `{ "regenerated_plan_ids": ["..."], "affected_goal_count": 47 }`.

This is the "returns the regenerated plan" behavior the brief asks for in the common
single-plan/single-goal case, and an honest async job for the broad-scope case rather
than a request that silently blocks on regenerating dozens of plans.

Per agent-planning-spec §3.2, a directive can change channel/timing/tone/priority or
force a `park`; it **cannot** alter a Nudge's factual `why` — the planning engine applies
it as a constraint at step 9 of its own pipeline, never as a direct write to Nudge
content, so no field on this endpoint can set `what`/`why`/`cta` directly (there is no
such field in the schema above; this is enforced by omission, not a runtime check).

**`POST /agent-feedback/{id}/revoke`** — body `{}`. Sets `status: revoked` and triggers
the same regeneration behavior as creation (revoking is also a steering change).
`409` if already `revoked`/`expired`.

---

## 9. Dashboards

Owned by **C5** (Layer-1 denormalized columns + Layer-2 `read_*` summary tables,
system-architecture §7). All read-only except the saved-segment CRUD. Every endpoint
below shares the filter vocabulary in functional-spec §7.2: **Business, Product/Activity,
Goal type, Channel, Plan status, Achievement/pace status, tag/tier/region, and period**.

| Method | Path | Purpose | Auth scope |
|---|---|---|---|
| `GET` | `/dashboard/summary` | KPI tiles | `operator` (platform-wide or `business_ids`); `admin:own` (own Business only) |
| `GET` | `/dashboard/goals` | Segmented Goal table | `operator, admin:own` |
| `GET` | `/dashboard/plans` | Segmented Plan queue + status totals | `operator, admin:own` |
| `GET` | `/dashboard/trends` | Time-series (MoM earnings, achievement rate) | `operator, admin:own` |
| `GET` | `/dashboard-segments` | List saved segments | `operator, admin:own` |
| `POST` | `/dashboard-segments` | Save a segment | `operator, admin:own` |
| `GET` | `/dashboard-segments/{id}` | Get one | `operator, admin:own` (per `visibility`) |
| `PATCH` | `/dashboard-segments/{id}` | Update | owner, or `operator` |
| `DELETE` | `/dashboard-segments/{id}` | Delete | owner, or `operator` |

**Shared filter params** on `summary`/`goals`/`plans`/`trends`: `business_id`/`business_ids` (§0.2 — for `admin:own` this is always exactly their own, and passing another is `403`), `product_activity_id`, `goal_type`, `pace_status`, `plan_status`, `channel`, `tag`, `tier`, `geo_state`, `period_from`/`period_to`. Any endpoint also accepts `segment_id=` to load a saved `DashboardSegment`'s facets as the base filter (inline params override the saved segment's on a per-field basis — functional-spec §6's "reopen the same view").

### 9.1 `GET /dashboard/summary`
`200`:
```json
{
  "as_of": "2026-08-14T09:00:00Z",
  "entrepreneurs_nudged_count": 128, "coverage_pct": 87.4,
  "channel_mix": { "sms": 60, "whatsapp": 55, "email": 20, "call": 8 },
  "plans_generated_count": 143, "plans_pending_ack_count": 31,
  "export_status": { "plan_date": "2026-08-14", "status": "finalized", "generated_at": "…" },
  "fatigue_pct": 1.2, "trust_signal_rate": 4.6
}
```
`plans_pending_ack_count` for a given filter scope is guaranteed to match the count
returned by `GET /agent-plans?...&acknowledged=false` for the same filters
(functional-spec §7.5 AC4 — both are read from the same maintained state, §system-architecture §7 Layer 1).

### 9.2 `GET /dashboard/goals`
Paginated (`page` envelope, §0.4); each row is a Goal summary: `id`, `external_ref`,
`title`, `goal_type`, `metric`, `target_value`, `unit`, `progress_value`, `progress_pct`,
`pace_status`, `micro_entrepreneur` (`{id, full_name, external_ref, tier}`),
`product_activity` (`{id, name, kind}`). `total_count` here is **exact**, not
approximate — Goal count is bounded per Business and this is the primary segmentation
table, not a rollup.

### 9.3 `GET /dashboard/plans`
Same item shape as `GET /agent-plans` (§7.1), plus a `totals` block scoped to the current
filter (not just the current page) so the UI can show "31 pending of 143" without a
second call:
```json
{ "data": [ /* AgentPlan summaries */ ], "totals": { "verified": 92, "running": 31, "parked": 15, "failed": 5 }, "page": { "...": "..." } }
```
Per functional-spec §7.5 AC2, `parked` and `failed` are always both populated and
mutually exclusive within this same response — no plan is left unclassified.

### 9.4 `GET /dashboard/trends`
**Additional params:** `metric` (req: `earnings_mom` | `goal_achievement_rate` | `activity_completion_rate`), `granularity` (default `month`).
`200`:
```json
{
  "metric": "goal_achievement_rate", "granularity": "month",
  "series": [
    { "period": "2026-06", "goal_type": "monthly_recurring", "value": 71.2, "unit": "percent" },
    { "period": "2026-07", "goal_type": "monthly_recurring", "value": 74.8, "unit": "percent" }
  ]
}
```
Minimum range returned is the last 6 months or since Business onboarding, whichever is
shorter (functional-spec §7.5 AC3) unless `period_from` narrows it explicitly.

### 9.5 Saved segments (`DashboardSegment`, data-model §1.9)
Standard CRUD on the schema in data-model §1.9 (`name`, `owner_id` derived from caller,
`visibility` enum, and the `filter_*` facets listed above as columns rather than a nested
object, for direct query-string round-tripping). `visibility: platform` create/edit is
`operator`-only; `business` and `private` are available to `admin:own`. `GET`/list is
filtered to segments visible to the caller (`private`: owner only; `business`: same
Business; `platform`: everyone).

---

## 10. Daily Plan Export

Owned by **C6**, triggered by **S2** at cutoff or manually. Read/trigger only — the `.md`
content itself is generated by the platform, never authored via this API.

| Method | Path | Purpose | Auth scope |
|---|---|---|---|
| `GET` | `/exports` | History/log | `operator` (all); `admin:own` (own Business's entries, if per-Business separation is configured) |
| `GET` | `/exports/{id}` | Metadata for one export | `operator, admin:own` (own) |
| `GET` | `/exports/{id}/download` | Raw `.md` file | `operator, admin:own` (own) |
| `POST` | `/exports/generate` | Manual (re-)trigger | `operator` **only** (functional-spec §9) |

**Filters (`GET /exports`):** `business_id`/`business_ids` (`business_id=all` selects
platform-wide combined exports where `business_id IS NULL`, data-model §1.10),
`plan_date_from`/`plan_date_to`, `status` (`draft`/`finalized`/`handed_off`).

### 10.1 `GET /exports/{id}`
`200`:
```json
{
  "id": "exp-1", "business_id": null, "plan_date": "2026-08-14",
  "generated_at": "2026-08-14T04:30:00Z", "status": "handed_off",
  "nudge_count": 143, "channel_breakdown": { "sms": 60, "whatsapp": 55, "email": 20, "call": 8 },
  "md_schema_version": "daily-plan.v1", "checksum": "sha256:…",
  "download_url": "/api/v1/exports/exp-1/download"
}
```
The raw `md_document` (which can be large) is never inlined in this metadata response —
callers fetch it via `download_url` (§10.2).

### 10.2 `GET /exports/{id}/download`
`200`, `Content-Type: text/markdown; charset=utf-8`, `X-Content-Checksum: sha256:…`,
body = the exact `daily-plan.v1` document (data-model §5). This is the hand-off artifact
itself — the Communication Platform's integration, if it pulls rather than is pushed to
(system-architecture §8.3), reads from exactly this endpoint (or the equivalent
`data/exports/*.md` file path it wraps).

### 10.3 `POST /exports/generate`
Body: `{ "scope": "platform" | "business", "business_id": "uuid?"  /* required iff scope=business */, "plan_date": "date?"  /* default: today, Business-local */ }`. `202`, `Location: /jobs/{jobId}`, job `type: "export_generate"`. On completion, `result`:
```json
{ "export_id": "exp-2", "supersedes_export_id": "exp-1", "nudge_count": 143 }
```
The new export **supersedes** the prior one for the same `(scope/business_id, plan_date)`
but both remain in history (`GET /exports` — data-architecture §1.9: exports are
append-only, a re-trigger inserts a new row, never overwrites). A day with zero eligible
Nudges still produces a `finalized` export with `nudge_count: 0` (functional-spec §8.5
AC4 / data-model §5.5) — this is distinguishable from a failed generation, which surfaces
as `status: failed` on the job, not as a missing export row.

---

## 11. Endpoint index (all routes at a glance)

| Group | Routes |
|---|---|
| Businesses | `GET,POST /businesses` · `GET,PATCH,DELETE /businesses/{id}` · `POST /businesses/bulk-upload` |
| Micro-entrepreneurs | `GET,POST /micro-entrepreneurs` · `GET,PATCH,DELETE /micro-entrepreneurs/{id}` · `POST /micro-entrepreneurs/bulk-upload` · `GET /micro-entrepreneurs/{id}/agent-plans` |
| Products/Activities | `GET,POST /products-activities` · `GET,PATCH,DELETE /products-activities/{id}` · `POST /products-activities/bulk-upload` |
| Goals | `GET,POST /goals` · `GET,PATCH,DELETE /goals/{id}` · `POST /goals/bulk-upload` |
| Achievements | `GET,POST /achievements` · `GET,PATCH /achievements/{id}` · `POST /achievements/{id}/corrections` · `POST /achievements/bulk-upload` |
| Bulk-upload mechanics | `GET,DELETE /imports/{batchId}` · `GET /imports/{batchId}/rows` · `POST /imports/{batchId}/commit` |
| Agent Plans | `GET /agent-plans` · `GET /agent-plans/{id}` · `GET /agent-plans/{id}/versions` · `POST /agent-plans/{id}/acknowledge` · `POST /agent-plans/{id}/guardrail-approval` |
| Agent Feedback | `GET,POST /agent-feedback` · `GET /agent-feedback/{id}` · `POST /agent-feedback/{id}/revoke` |
| Dashboards | `GET /dashboard/summary` · `GET /dashboard/goals` · `GET /dashboard/plans` · `GET /dashboard/trends` · `GET,POST /dashboard-segments` · `GET,PATCH,DELETE /dashboard-segments/{id}` |
| Export | `GET /exports` · `GET /exports/{id}` · `GET /exports/{id}/download` · `POST /exports/generate` |
| Jobs (shared async) | `GET /jobs/{jobId}` |

---

## 12. Traceability

| Requirement (this task) | Where satisfied |
|---|---|
| Businesses/ME/Product-Activity/Goal/Achievement — full CRUD | §1–§5 |
| BULK-UPLOAD per entity: file formats, validation response, per-row errors, idempotency, async job status | §1–§5 (per-entity `bulk-upload`) + §6 (shared mechanics) |
| Agent plans: list/inspect per entrepreneur | §7, `GET /micro-entrepreneurs/{id}/agent-plans` |
| "Nudge the agent" endpoint returning the regenerated plan | §8 |
| Dashboards: segmented/aggregated reads with business/product/goal-status/period filters | §9 |
| Daily plan `.md` export endpoint/job | §10 |
| Method, path, request/response schema, status codes, auth scope, pagination/filtering per endpoint | §1–§10 tables + inline schemas |
| Multi-tenant scoping on every route | §0.2, restated per endpoint's Auth scope column |
| Consistent REST conventions, versioned base path | §0.1, §0.3–§0.9 |
| No new domain concepts beyond data-architecture.md | Every schema cites its data-model §1/§3/§4 source |

---

**STATUS**
- **Proven:** Read `docs/architecture/data-model.md`, `docs/architecture/data-architecture.md`, and
  `docs/architecture/system-architecture.md` in full, plus the relevant sections of
  `docs/specs/functional-spec.md` (§9 permissions matrix, §7 dashboard segmentation/AC, §8
  export feature list) and `docs/specs/agent-planning-spec.md` (§3.2/§3.4 override boundary,
  acknowledge-vs-steer model) before writing, to ensure every field name, enum, role rule,
  and filter facet below is a restatement of an already-specified concept, not an
  invention. Authored `docs/specs/api-contract.md` covering every element the task asked for:
  full CRUD + bulk-upload for all five importable entities with accepted file formats,
  the per-row validation/error/diff shape, `external_ref`/`(goal_id, occurred_on)`
  idempotency, and the shared async import-batch job pattern (§1–§6); Agent Plan
  list/inspect-per-entrepreneur and version history, plus a "nudge the agent" endpoint
  whose response is either the synchronously regenerated plan (narrow scope) or an async
  job (broad scope), matching the brief's "submits a human adjustment and returns the
  regenerated plan" for the common case honestly (§7–§8); segmented/aggregated dashboard
  reads with the exact filter vocabulary functional-spec §7.2 requires, plus saved-segment
  CRUD (§9); a daily `.md` export/history/manual-trigger surface with an idempotent,
  append-only-supersede job pattern (§10); and, on every single endpoint, method, path,
  request/response schema, status codes, auth scope (traced to the functional-spec §9
  matrix), and pagination/filtering conventions, with multi-tenant `business_id` scoping
  stated once as a global rule (§0.2) and then called out per endpoint's Auth scope
  column rather than repeated in full each time.
- **Unproven:** This is a design document only — no server, route, or client was
  implemented or run; no request was actually sent against a live endpoint; nothing here
  was validated against an OpenAPI linter or contract-tested. The async job model
  (`GET /jobs/{jobId}`), the synchronous-vs-async split for `agent-feedback` by scope
  breadth, and the exact shape of dashboard KPI fields are reasoned from the upstream
  specs' stated behavior and this document's own judgment about a sane HTTP surface, not
  validated against a running implementation.
- **Open questions:** Inherits the still-open items from the upstream docs that bear on
  this surface specifically — the authentication/SSO mechanism behind every session
  referenced in §0.2 (functional-spec §9 note, PRD §11.2 item 7 — this document assumes a
  session exists and resolves to a role + tenant pin, but does not design login/SSO);
  whether delivery outcomes ever flow back into this platform (would add a new inbound
  endpoint group not designed here, system-architecture §1/§8.1); and whether the
  Communication Platform hand-off is push (this platform calls out) or pull (Comms polls
  `GET /exports/{id}/download`) — §10.2 documents the pull shape since it is this
  platform's side of either integration, but the push variant (an outbound webhook this
  API does not need to expose) is unresolved per system-architecture §8.3.
