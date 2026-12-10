# API Contract — Audit Trail (Read-Only, Admin-Only)

**Owner:** API Design · **Status:** Draft v2 — for build + security review
**Date:** 2026-07-30
**Type:** API design for the audit trail feature scoped by
[`docs/product/audit-trail-prd.md`](../product/audit-trail-prd.md) — backend-only, one new read endpoint.
**No handler is implemented by this document** — this is a contract for the build to
implement against, exactly as `docs/specs/api-authz-users.md` was for Change A.

**v2 change note:** v1 §8 misstated the capture call sites as living inside
`entities/users/adminController.js`'s `create`/`patch` handlers. Fixed in §6 and §8 to match
[`docs/architecture/audit-trail-architecture.md`](../architecture/audit-trail-architecture.md) §3.1–§3.3: capture is
wired into `entities/users/repository.js`'s `create`/`changeStatus`, inside their existing
transactions, so the audit write is atomic with the mutation (PRD AC11). Flagged by
development review against `docs/architecture/audit-trail-security-review.md` P0-2 step 4 / P1-3, which
notes that controller-layer capture would put the audit write outside the mutation's
transaction, turning the intended fail-closed guarantee into fail-open.

**This document implements, and does not redesign, the already-approved chain:**
[`docs/product/audit-trail-prd.md`](../product/audit-trail-prd.md) (product requirements, FR1–FR11, AC1–AC13),
[`docs/architecture/audit-trail-architecture.md`](../architecture/audit-trail-architecture.md) (integration/wiring —
where capture is called from, which this contract's read path must not contradict),
[`docs/architecture/data-model-users.md`](../architecture/data-model-users.md) (schema/migration discipline this
table's migration follows), [`docs/specs/api-authz-users.md`](api-authz-users.md) (the
`/api/v1/users` admin-gate pattern this endpoint's auth reuses), and
[`docs/specs/api-contract.md`](api-contract.md) §0.4/§0.5/§0.6 (pagination, filtering, and
error-shape conventions this endpoint follows). Where this doc resolves an open question
the PRD left unresolved (§8 there), the resolution and its reasoning are stated inline,
not silently picked.

---

## 0. Grounding — read live from the code before writing this doc

| Fact | Where confirmed |
|---|---|
| Route dispatch: a `createHandler(db)` closure per resource, matched by path prefix, mounted before the app-level fallback; method-based branching inside, `405 method_not_allowed` on an unsupported verb for a matched path | `apps/server/src/entities/users/http.js:72-150` |
| Error shape: `{ error: { code, message, field_errors? } }`, `field_errors` present only when non-empty | `apps/server/src/entities/users/adminController.js:25-36`, `apps/server/src/settings/controller.js:12-23` (identical helper duplicated per resource) |
| Auth gate order — **capability before tenancy**: (1) no `ctx.auth` → `401 unauthorized`; (2) role not permitted → `403 forbidden`; (3) tenancy scope resolved from `ctx.auth`, never client input; (4) a client-named `business_id` that differs from the resolved scope → `403 forbidden` | `apps/server/src/entities/users/adminController.js:38-62`, mirrored in `apps/server/src/entities/businesses/auth.js`, `apps/server/src/settings/auth.js` |
| Per-resource dedicated auth module (`isOperator`/`isBusinessAdmin`/`scopeBusinessId`), no inline `if (role === …)` in a controller | `apps/server/src/settings/auth.js`, `apps/server/src/entities/users/adminAuth.js` |
| Cursor pagination, **actually implemented** (not just documented): `?limit=<1-200, default 50>&cursor=<opaque base64url>`, response `{ data: [...], page: { limit, next_cursor, total_count } }` | `apps/server/src/entities/businesses/controller.js:15-16,38-70`, `apps/server/src/entities/businesses/repository.js:47-94` |
| `password_hash`/credential material structurally never in a `SELECT` list for a response — not stripped after the fact, never fetched | `apps/server/src/entities/users/adminController.js:64-76`, `apps/server/src/entities/users/repository.js` |
| Migration discipline: numbered `.sql` in `db/migrations/`, one transaction each, recorded in `_migrations`, hard-coded file-list assertion in the runner test | `docs/architecture/capabilities/database.md`, `db/migrations/tests/migration-runner.test.js` |
| Current migration head: `0007_user_roles_status.sql` (applied). No `0008` file exists — the `0008_rollback_user_roles_status.sql` sketched in `docs/architecture/data-model-users.md` §3.4 was never created, so `0008` is unclaimed | `db/migrations/` directory listing, `data/app.db` `_migrations` table |
| `GET /api/v1/users` (list) does **not** paginate today — it returns `{ users: [...] }` unpaginated, appropriate for a small per-business roster | `apps/server/src/entities/users/adminController.js:79-93` |
| Timestamp convention: epoch-ms integers (`Date.now()`), field names `created_at`/`updated_at` | `db/migrations/0006_users.sql`, `apps/server/src/entities/users/repository.js` |

**Net design shape:** one new resource, `entities/audit`, read-only, mounted the same way
`entities/users` is — a `createHandler(db)` matched by path prefix, added to the same
composition point in `apps/server/src/app.js` that already mounts `handleUsers`,
`handleBusinesses`, `handleSettings`, etc. It reuses the businesses-list pagination shape
(cursor, `{data, page}`) rather than the unpaginated users-list shape, because an
append-only audit table only grows (`audit-trail-prd.md` FR9).

---

## 1. Method + path

```
GET /api/v1/audit-log
```

- Base path `/api/v1/audit-log` is otherwise unused today — no collision with
  `/api/v1/users*`, `/api/v1/businesses*`, `/api/v1/settings*`, or any other mounted
  resource.
- **This is the only route on this resource.** No `GET /api/v1/audit-log/{id}` is added —
  the PRD calls for exactly "one new endpoint" (FR6) that lists records; a single-record
  fetch is not a stated requirement and is not added speculatively (repo convention:
  don't build beyond what's asked).
- **No `POST`/`PATCH`/`PUT`/`DELETE` on this path, ever, for any role** (PRD §5.1, FR6,
  AC7). Any non-`GET` method on `/api/v1/audit-log` returns `405 method_not_allowed`, the
  same convention `entities/users/http.js#methodNotAllowed` already uses for an
  unsupported verb on a matched path — **not** `403`, since the path exists and is
  reachable, only the verb is wrong. This is a deliberate, structural absence: the handler
  module for this resource exports no create/update/delete function at all, so there is no
  code path to wire a write verb to even by mistake.

---

## 2. Authentication and admin-only authorization

### 2.1 Mechanism — reused, not reinvented

Identical session resolution to every other protected route: `apps/server/src/auth.js#attachAuth`
resolves the signed session cookie once per request, upstream of this resource, and sets
`req.auth = { role, businessId, userId }` (absent/invalid/expired cookie ⇒ `req.auth` is not
set at all). This resource's controller **never** re-parses the cookie and **never** accepts
a role/business from a header — same non-negotiable rule `api-authz-users.md` §2.3 states for
`/api/v1/users*`.

### 2.2 New auth module: `apps/server/src/entities/audit/auth.js`

Mirrors `entities/users/adminAuth.js` and `settings/auth.js` exactly — a small, dedicated,
unit-testable module the controller calls; no ad-hoc `if (role === …)` inline.

```js
// The two roles permitted to read the audit trail. standard_user is excluded entirely —
// PRD §4.2 FR7 ("at minimum this must exclude standard_user").
function isAuditReader(auth) {
  return auth?.role === 'operator' || auth?.role === 'business_admin';
}

function isOperator(auth) {
  return auth?.role === 'operator';
}

// Tenancy anchor for a business_admin caller — ALWAYS their own session business, never
// client input. Meaningless (unused) for an operator caller — see §2.4.
function scopeBusinessId(auth) {
  return auth && auth.businessId;
}

module.exports = { isAuditReader, isOperator, scopeBusinessId };
```

### 2.3 Resolution of the PRD's open access-model question (§8 there)

`audit-trail-prd.md` §8 flagged, without resolving, whether the read endpoint is
**operator-only** (mirroring `settings/auth.js`'s platform-infra pattern) or **operator +
business_admin scoped to their own business** (mirroring the `entities/users` admin pattern
itself), and required that either resolution enforce deny-by-default tenancy if
`business_admin` access is granted.

**This document resolves it as: operator (platform-wide) + business_admin (own business
only).** Reasoning: the PRD's own problem statement (§1) names both personas explicitly —
"a business owner investigating 'who deactivated my teammate and when,' **or** an operator
auditing platform-wide access changes" — so operator-only would leave the business-owner
use case, the PRD's lead example, unserved. `standard_user` is excluded regardless of this
choice (§4.2 FR7, hard requirement). Deny-by-default tenancy for the `business_admin` branch
is enforced identically to `GET /api/v1/users` (§2.4).

### 2.4 Check order — every request runs this exact sequence

Capability-before-tenancy, identical structure to `api-authz-users.md` §2.2:

```
1. if (!req.auth)                        → 401 unauthorized
2. if (!isAuditReader(req.auth))         → 403 forbidden   // standard_user lands here
3. if (isOperator(req.auth)):
     business_id filter is OPTIONAL — omitted means platform-wide (every business),
     present means narrow to that one business (or repeat as business_ids= — see §3).
     No 403 branch here: an operator naming any business_id is always in-scope.
   else (business_admin):
     businessId = scopeBusinessId(req.auth)                // = req.auth.businessId, always
     if request carries a business_id/business_ids param and it names anything other
       than businessId                                     → 403 forbidden
     query is scoped WHERE business_id = businessId          // deny-by-default at the query layer
4. remaining filters (§3) are validated and AND-combined onto whichever scope §3 resolved to
```

A `business_admin` therefore sees only audit records whose target `user` belongs to their
own business (i.e. every capture from a mutation on `/api/v1/users*` performed within their
business) — this holds regardless of who the **actor** was, since deny-by-default tenancy
scopes on the target's business, matching how `entities/users` list already scopes (data-model-users.md §5.2).

### 2.5 Responses for unauthenticated / non-admin callers

| Caller | Status | Body |
|---|---|---|
| No session / invalid / expired cookie | `401` | `{ "error": { "code": "unauthorized", "message": "No or invalid session." } }` |
| `standard_user` (any business) | `403` | `{ "error": { "code": "forbidden", "message": "Only a Business Admin or Platform Operator may view the audit trail." } }` |
| `business_admin` naming a `business_id`/`business_ids` other than their own | `403` | `{ "error": { "code": "forbidden", "message": "business_id must match the caller's own Business." } }` |
| `operator` or `business_admin` (in-scope) | `200` | §4 |

Exactly the same fail-closed posture as `/api/v1/users*` (`api-authz-users.md` §1) — never a
default-open response on a missing/malformed session, never a distinguishable error that
would let a caller probe for whether a business/record exists outside their scope.

---

## 3. Query parameters

Cursor pagination + AND-combined filters, per `docs/specs/api-contract.md` §0.4/§0.5 and PRD
FR8/FR9. All parameters are optional except where noted.

| Param | Meaning | Notes |
|---|---|---|
| `limit` | Page size | Integer `1`–`200`, default `50` — identical bounds/default to `entities/businesses/controller.js#parseLimit`. Out-of-range or non-integer → `400 validation_error`. |
| `cursor` | Opaque pagination cursor | Base64url-encoded, opaque to the client — same mechanism as `entities/businesses/repository.js#decodeCursor`. Never constructed by the client from scratch; only round-tripped from a prior `page.next_cursor`. |
| `actor_user_id` | Filter to records where this user performed the action | Exact match on `actor_user_id`. |
| `entity_id` | Filter to records affecting this target user | Exact match on `entity_id`. This is "the affected user" filter FR8 requires. |
| `entity_type` | Filter by target entity type | Only `"user"` is a valid value today (PRD §2.2 — no non-user mutations are captured). Present for forward compatibility per PRD §3.4; any other value returns `422 validation_error`, not a silently empty result, so a caller is told the filter is not yet meaningful rather than getting a confusing zero-row page. |
| `action` | Filter by action kind | One of `create` / `deactivate` / `reactivate`. Forward-compatible with `role_change` / `remove` on arrival (PRD §3.4) — not valid values today; `422 validation_error` if supplied. |
| `business_id` | Scope to one business | For `operator`: narrows platform-wide to one business. For `business_admin`: optional and must equal their own `businessId` if present (else `403`, §2.4) — functionally a no-op since their scope is already pinned. |
| `business_ids` | Scope to several businesses (operator only) | Repeated query param, e.g. `?business_ids=biz_a&business_ids=biz_b`. Mirrors `docs/specs/api-contract.md` §0.2's `business_ids=` convention for an Operator's explicit multi-business view. `403` if a `business_admin` supplies this at all (it can never resolve to "my one business" unambiguously — same guard as a foreign `business_id`). |
| `from` | Start of a time range (inclusive) | Epoch-ms integer or ISO-8601 string (server accepts either, normalizes to epoch-ms internally — matches `created_at`'s own storage type). Filters on `created_at >= from`. Matches the PRD's own §4.2 FR8 wording, "a time range (from/to)," verbatim. |
| `to` | End of a time range (inclusive) | Filters on `created_at <= to`. `422 validation_error` if `to < from`. |

**AND-combination**: every filter present narrows the result set as an intersection, never a
union — identical rule to `docs/specs/api-contract.md` §0.5 and PRD FR8/AC8. Example:
`?actor_user_id=u_admin_1&action=deactivate&from=1785200000000` returns only deactivate
events performed by `u_admin_1` on or after that timestamp.

**Ordering**: fixed, not client-configurable — most-recent-first (`created_at DESC, id DESC`
as the stable tiebreaker), per PRD FR10. No `sort=` param is offered; unlike `agent-plans`
(`api-contract.md` §7.1), the audit trail's one meaningful order is "what just happened,"
so a configurable sort is not built (scope discipline, PRD does not ask for it).

---

## 4. Response schema

### 4.1 Envelope

```json
{
  "data": [ /* audit record objects, §4.2 */ ],
  "page": { "limit": 50, "next_cursor": "eyJpZCI6Ii4uLiJ9", "total_count": 1834 }
}
```

Identical envelope shape to every other cursor-paginated list in this platform
(`docs/specs/api-contract.md` §0.4; `entities/businesses/controller.js#list`). `next_cursor: null`
marks the last page. `total_count` is an exact `COUNT` scoped by the same filters as `data`
(not approximate — this table's cardinality is per-business/per-mutation, not a
platform-wide dashboard rollup, so an exact count is cheap the same way it is for
`GET /businesses`).

### 4.2 Audit record object

| Field | Type | Meaning |
|---|---|---|
| `id` | string (uuid) | The audit record's own id. `crypto.randomUUID()`, matching this repo's id-generation convention (`entities/businesses/repository.js:104`, `entities/users/adminController.js:137`). |
| `business_id` | string | The business the affected `user` belongs to — always the target's `business_id` at the time of the mutation, never null (every user/role/permission mutation this PRD covers is business-scoped; `operator` accounts are out of scope for this table entirely, since they are never created/modified via `/api/v1/users*`). |
| `actor_user_id` | string | The authenticated caller who performed the mutation — from `req.auth.userId` on the mutating request, never client-supplied. |
| `actor_role` | string | The actor's role *at the time of the mutation* (`business_admin` for every M1–M3 event today, since only a `business_admin` can call `/api/v1/users*` — `api-authz-users.md` §1). Captured for completeness per PRD §8's recommendation, so a later actor role change doesn't retroactively change what this record shows. |
| `entity_type` | string | Always `"user"` today (PRD §2.2). Present, not omitted, so a future entity type needs no shape change (PRD §3.4). |
| `entity_id` | string | The target `user.id` — the row that was created, deactivated, or reactivated. |
| `action` | string | One of `create` / `deactivate` / `reactivate` today. |
| `changes` | object | Map of `field_name -> { "old": value \| null, "new": value \| null }`. One entry per field that changed in this mutation — see §4.3. Never contains `password` or `password_hash` in any form (PRD FR4, AC5). |
| `created_at` | integer (epoch ms) | When the mutation — and its audit record — committed. Same `Date.now()` source and same field name convention as every other `created_at` in this schema (§0). Because capture is atomic with the mutation (PRD FR11/AC11), this is not distinguishable from "when the mutation happened." |

**No `updated_at`, `updated_by`, or any mutable column** — an audit record has no lifecycle
after being written (§6, immutability).

### 4.3 `changes` shape per action

| Action | `changes` |
|---|---|
| `create` | `{ "role": { "old": null, "new": "<assigned role>" }, "status": { "old": null, "new": "active" } }` — both fields present because M1 simultaneously assigns a role and sets the default status (PRD §3.1). |
| `deactivate` | `{ "status": { "old": "active", "new": "deactivated" } }` |
| `reactivate` | `{ "status": { "old": "deactivated", "new": "active" } }` |

### 4.4 Example payload

```
GET /api/v1/audit-log?entity_id=u_9f2e2b41&limit=50
```
```json
{
  "data": [
    {
      "id": "aud_7e4c1b2a-0000-4000-8000-000000000003",
      "business_id": "biz_acme",
      "actor_user_id": "u_admin_1",
      "actor_role": "business_admin",
      "entity_type": "user",
      "entity_id": "u_9f2e2b41",
      "action": "reactivate",
      "changes": { "status": { "old": "deactivated", "new": "active" } },
      "created_at": 1785315600000
    },
    {
      "id": "aud_7e4c1b2a-0000-4000-8000-000000000002",
      "business_id": "biz_acme",
      "actor_user_id": "u_admin_1",
      "actor_role": "business_admin",
      "entity_type": "user",
      "entity_id": "u_9f2e2b41",
      "action": "deactivate",
      "changes": { "status": { "old": "active", "new": "deactivated" } },
      "created_at": 1785312000000
    },
    {
      "id": "aud_7e4c1b2a-0000-4000-8000-000000000001",
      "business_id": "biz_acme",
      "actor_user_id": "u_admin_1",
      "actor_role": "business_admin",
      "entity_type": "user",
      "entity_id": "u_9f2e2b41",
      "action": "create",
      "changes": {
        "role": { "old": null, "new": "standard_user" },
        "status": { "old": null, "new": "active" }
      },
      "created_at": 1785300000000
    }
  ],
  "page": { "limit": 50, "next_cursor": null, "total_count": 3 }
}
```
Most-recent-first (§3, FR10): reactivate, then deactivate, then create, even though create
happened first chronologically.

---

## 5. Error responses

Every error uses the app's standard shape (`docs/specs/api-contract.md` §0.6,
`entities/users/adminController.js#errorResponse`):

```json
{ "error": { "code": "<snake_case_code>", "message": "<human-readable>", "field_errors": [ /* only for 422 on filter validation */ ] } }
```

| Status | `code` | Condition |
|---|---|---|
| `400` | `validation_error` | `limit` missing bounds (not an integer, or outside `1`–`200`) — mirrors `entities/businesses/controller.js#parseLimit`'s existing `400` (not `422`) for this specific case, for consistency with the one other place this exact check already exists in the codebase. |
| `401` | `unauthorized` | No/invalid/expired session (§2.5). |
| `403` | `forbidden` | Caller is `standard_user`; or a `business_admin` supplies a `business_id`/`business_ids` naming anything but their own business (§2.4, §2.5). |
| `405` | `method_not_allowed` | Any verb other than `GET` on `/api/v1/audit-log` (§1). |
| `422` | `validation_error` | `entity_type` present and not `"user"`; `action` present and not one of `create`/`deactivate`/`reactivate`; `to` earlier than `from`; `cursor` present but not a well-formed opaque cursor (malformed/tampered — same handling as a bad cursor on any other cursor-paginated list). |

No `404` on this resource: there is no single-record fetch (§1), so there is no "unknown id"
case to distinguish from an empty filtered list — a filter combination matching zero records
returns `200` with `"data": []`, `"page": { "next_cursor": null, "total_count": 0 }`, the
same as any other list endpoint's empty-result case (never a `404` for "no rows matched,"
which would be inconsistent with every other `GET`-collection endpoint in this API).

---

## 6. No write/update/delete endpoints — explicit, not by omission

- **This resource exposes `GET /api/v1/audit-log` and nothing else.** No
  `POST /api/v1/audit-log`, no `PATCH /api/v1/audit-log/{id}`, no
  `DELETE /api/v1/audit-log/{id}` — for any role, including `operator`. This is the literal
  implementation of PRD §5.1 ("Audit records, once written, are never updated or deleted by
  any application code path, for any role") and AC7/AC10.
- **Structural, not just a documented rule:** the new `entities/audit` module exports a
  single controller function (`list`) and a single repository read function — there is no
  `create`/`update`/`delete` function anywhere in the module for a future handler to
  accidentally wire up. Capture into this table (writing new rows) happens via
  `entities/audit`'s `append(db, record)` function, called from **inside**
  `entities/users/repository.js`'s `create` (M1) and `changeStatus` (M2/M3) — the same
  transaction as the mutation itself, per `docs/architecture/audit-trail-architecture.md` §3.1–§3.3 — not
  through any endpoint on this resource and not from the controller layer. This atomicity is
  load-bearing, not incidental: PRD AC11 requires the audit write to commit or roll back
  together with the mutation it records, so a crash mid-request can never leave a committed
  user-table change with no audit row (`docs/architecture/audit-trail-security-review.md` P0-2 step 4,
  P1-3). Capturing from the controller instead — outside the repository's transaction —
  would turn that fail-closed guarantee into fail-open and is explicitly **not** how this is
  wired; this resource is read-only both at the routing layer (§1) and at the module-surface
  layer.
- **If a captured record is ever wrong** (a bug in capture), the fix is a new, forward-only
  correcting record or a reviewed data migration — never an in-place edit through this or
  any other API (PRD §5.1). This mirrors the existing `Achievement` correction pattern
  (`docs/specs/api-contract.md` §5, `POST /achievements/{id}/corrections`) in spirit — supersede,
  never overwrite — though this resource does not even expose a corrections sub-resource,
  since no product requirement calls for one.
- A reviewer can confirm this by inspecting the diff for the shipped change: no `UPDATE` or
  `DELETE` statement targets the new audit table anywhere in it (AC10).
- **No new UI, for any caller.** This document specifies a backend API contract only.
  Nothing under `apps/web/` is added or changed — no audit screen, no list/filter view, no link
  from the existing Team screen, no export button. Reading the trail happens exclusively
  through the endpoint in §1, for admin tooling or a future UI that is explicitly **not**
  part of this change (PRD §2.2, AC13; `docs/architecture/audit-trail-architecture.md` §7 states the
  same non-goal at the integration-architecture layer — restated here so this contract
  document is self-contained on the point).

---

## 7. Field-name alignment with the PRD and data-model spec

| This contract's field | PRD term (`audit-trail-prd.md` §3) | Data-model precedent |
|---|---|---|
| `actor_user_id`, `actor_role` | "Actor (who)... their user id (and, for context, their role... at the time)" (§3, table row 1; role capture recommended §8) | `req.auth.userId`/`req.auth.role`, `created_by`/`updated_by` naming pattern (`data-model-users.md` §1.1) |
| `entity_type`, `entity_id` | "Entity + entity id... always the user entity, plus the target row's id" (§3, table row 2) | `user.id` (`data-model-users.md` §1.5) |
| `action` | "Action... create-with-role, deactivate, reactivate" (§3, table row 3; §3.1–§3.3) | Derived from M1/M2/M3 (`audit-trail-prd.md` §0.2) |
| `changes.<field>.old` / `.new` | "Old value → new value... For M1... old is empty/absent... For M2/M3... old and new are the status values" (§3, table row 4) | `status`/`role` enum values (`data-model-users.md` §1.5, §2) |
| `created_at` | "Timestamp (when)... Server clock at write time, same source every other audited column already uses" (§3, table row 5) | `created_at` (epoch ms, `Date.now()`) on every existing table (`data-model-users.md` §1.5) |
| `business_id` | (tenancy, not itemized in §3, but required by FR7/FR8 for scoping and the business-level filter) | `user.business_id` (`data-model-users.md` §1.1–§1.2) |

No field on this contract introduces a new domain concept beyond what
`audit-trail-prd.md` §3 and `data-model-users.md` §1–§2 already name — this document is a
wire-shape restatement, the same relationship `docs/specs/api-contract.md`'s own scope note (§0
intro there) declares for its domain.

---

## 8. What this document does not specify (left to the data-model/build step)

- **The migration and table DDL.** This is an API contract, not a schema doc — the table
  backing `changes`/`business_id`/etc. (whether `changes` is stored as a JSON column, or
  normalized into a separate old/new-value table) is a downstream data-model decision. The
  next unclaimed migration file is `0008_...sql` (§0) — its name and exact DDL are not
  chosen here.
- **The exact wiring of the `append` call inside `entities/users/repository.js`'s `create`
  and `changeStatus` functions** (PRD FR1–FR3) is owned by
  [`docs/architecture/audit-trail-architecture.md`](../architecture/audit-trail-architecture.md) §3.1–§3.3, not this
  document. This contract only specifies what is read back out via `GET /api/v1/audit-log`
  (§1–§4); it does not restate or redesign where the write happens. For the avoidance of
  doubt, since an earlier draft of this section misstated the location: capture is **not**
  in `entities/users/adminController.js` — it is in the repository layer, inside the same
  transaction as the `INSERT`/`UPDATE` it accompanies, which is what makes the write atomic
  with the mutation (PRD AC11; architecture doc §3.1's reasoning; §6 above restates this for
  the read-only guarantee).
- **Retention/volume/archival policy** — PRD §2.2 explicitly defers this; this contract
  does not add a purge or archive endpoint.

---

**STATUS**

- **Proven (read/confirmed live on 2026-07-30):** `docs/product/audit-trail-prd.md` (full PRD, all
  FRs/ACs/open questions this contract resolves or explicitly leaves open);
  `apps/server/src/entities/users/{adminController,adminAuth,http}.js` (route dispatch, error
  shape, capability-before-tenancy auth order, serialization discipline — the exact
  patterns this new resource's handler/auth module must mirror);
  `apps/server/src/entities/businesses/{controller,repository}.js` (the only place in the live
  codebase where cursor pagination — `limit`/`cursor`/`{data,page}` — is actually
  implemented, not just documented, confirmed by reading the pagination code, not assumed
  from `docs/specs/api-contract.md`); `apps/server/src/settings/{auth,controller}.js` (the
  operator-only gate pattern, `requireOperator`); `docs/specs/api-contract.md` §0.4–§0.6
  (pagination/filtering/error conventions); `docs/architecture/data-model-users.md` (schema/migration
  discipline, `user` table shape, `created_at` timestamp convention);
  `docs/specs/api-authz-users.md` (the `/api/v1/users` admin-gate design this endpoint's auth
  reuses); `docs/architecture/audit-trail-architecture.md` (integration/wiring spec — capture location in
  `entities/users/repository.js`'s `create`/`changeStatus`, inside their existing
  transactions — §6/§8 of this document were corrected in v2 to match it);
  `docs/architecture/audit-trail-security-review.md` (P0-2 step 4, P1-3 — the atomicity/fail-closed
  concern that drove the v2 correction); `db/migrations/` directory listing + `data/app.db`'s
  `_migrations` table (confirmed `0007` is the current head and `0008` is unclaimed — no
  rollback file was ever created).
- **Unproven:** No code was written or run in this task — this is an API contract document
  only, per the task's explicit instruction not to implement the handler. No
  `entities/audit/*` module, no migration file, no route mounting in `apps/server/src/app.js`,
  and no capture call inside `entities/users/repository.js` exist yet. The example
  payload in §4.4 and every status-code table are the specification the build must satisfy,
  not observed runtime behavior.
- **Open questions:** None left open by this document for the parts it covers — §2.3
  resolves the PRD's §8 access-model question explicitly, with reasoning. Genuinely
  downstream (not this document's job, §8 above): exact table DDL/migration file name,
  retention policy (PRD §2.2, still deferred), and whether `changes` is stored as JSON or
  normalized — those are data-model/build decisions, not wire-contract ones.
