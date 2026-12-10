# PRD — Audit Trail for User/Role/Permission Changes

**Owner:** Product
**Status:** Draft v1 — for build + security review
**Date:** 2026-07-30
**Type:** CHANGE to the existing goal-based-agents app. Backend-only: one migration, one
new admin-only read endpoint. **No new UI** — this is scoped explicitly against
`docs/product/team-management-prd.md` and `docs/product/changes/DESIGN-CHANGE.md`, which already shipped the
Team screen this data will one day be surfaced in; that surface is not touched here.

**Relationship to other docs:** This PRD does not redesign the user/role/permission
system built in `docs/product/prd-user-access-management.md` (Change A) and
`docs/product/team-management-prd.md` (Change B) — it observes their existing mutation paths and
adds a record of what happened. It reuses the schema conventions in
`docs/architecture/data-model-users.md`, the migration discipline in `docs/architecture/capabilities/database.md`,
and the admin-gate/API conventions in `docs/specs/api-authz-users.md`. It does not touch
login, sessions, or tenancy scoping for any *other* resource.

---

## 0. What already exists (read this before designing anything)

Verified against the current code and docs, so this PRD starts from fact, not assumption.

### 0.1 The user/role/permission model today

| Piece | Where | State today |
|---|---|---|
| Roles | `ROLES = ['operator', 'business_admin', 'standard_user']` | `apps/server/src/auth.js:16` |
| `user` table | `db/migrations/0006_users.sql`, widened by `db/migrations/0007_user_roles_status.sql` | Columns: `id, business_id, role, email, password_hash, status, created_at, created_by, updated_at, updated_by`. `role ∈ {operator, business_admin, standard_user}`, `status ∈ {active, deactivated}`, both DB-`CHECK`-enforced. |
| Session actor | `req.auth = { role, businessId, userId }`, minted at login, re-derived from the `user` row on every request | `apps/server/src/auth.js` (`createSession`, `attachAuth`) |
| Per-resource admin auth gate pattern | `apps/server/src/entities/users/adminAuth.js` (`isBusinessAdmin`, `scopeBusinessId`, `assignableRoles`), mirrored from `apps/server/src/entities/businesses/auth.js` and `apps/server/src/settings/auth.js` (`isOperator`) | Exists, reused pattern for every gated resource |
| Error shape | `{ error: { code, message } }` | `docs/specs/api-contract.md` §0.6, `apps/server/src/entities/users/adminController.js` |
| Pagination convention | Cursor-based: `?limit=<1-200,default 50>&cursor=<opaque>`, response envelope `{ data: [...], page: { limit, next_cursor, total_count } }` | `docs/specs/api-contract.md` §0.4 |
| Migration system | Numbered SQL files in `db/migrations/`, applied once each in its own transaction, recorded in `_migrations`; never edit an applied file | `docs/architecture/capabilities/database.md`; current files run `0001`–`0007` |
| Append-only ledger precedent | The domain already distinguishes soft-delete (mutable, current-state) tables from **append-only ledgers** for anything that is itself a history (e.g. `agent_plan` versions, `daily_plan_export`) — "never soft-deleted or purged" | `docs/architecture/data-architecture.md` (soft-delete-vs.-append-only-ledger split, lines ~688–695, ~917–921) |

### 0.2 The three mutation paths that change a user's role or permission state today

Confirmed by reading `apps/server/src/entities/users/adminController.js` (exports exactly
`{ list, create, patch }`) and `apps/server/src/entities/users/http.js` (route table):

| # | Route | Handler | What it mutates |
|---|---|---|---|
| M1 | `POST /api/v1/users` | `adminController.create` → `repository.create` | Inserts a new `user` row with a **role** (`business_admin` or `standard_user`) and default `status='active'`. This is simultaneously "a user was created" and "a role was assigned" — there is no separate role-assignment step. |
| M2 | `PATCH /api/v1/users/:id { status: "deactivated" }` | `adminController.patch` → `applyStatusChange` → `repository.changeStatus` | Flips `status` `active → deactivated` — a **permission change** (the user loses all access on their next request, per `attachAuth`'s active-row check). |
| M3 | `PATCH /api/v1/users/:id { status: "active" }` | same as M2, opposite direction | Flips `status` `deactivated → active` — a **permission change** (access restored). |

**What does not exist today, and is therefore not a mutation path to cover:**
- **No role-change endpoint.** `docs/specs/api-authz-users.md` §7 and `docs/product/team-management-prd.md`
  §7 both confirm `PATCH /api/v1/users/:id { role: ... }` was explicitly deferred and was
  never built. `adminController.js` has no such handler. Out of scope for this PRD by
  construction — there is nothing to capture yet. If a role-change endpoint is built later,
  it becomes a fourth mutation path this audit trail must cover on arrival (§3.4).
- **No hard-delete endpoint.** Same deferral (`api-authz-users.md` §7); deactivate is the
  only removal mechanism that exists.
- **Seed/bootstrap user creation** (`tools/setup.js`, per `docs/runbooks/first-run-seed.md`)
  writes `user` rows via the same `repository.create`, but outside any HTTP request — there
  is no `req.auth` actor, only a fixed `actorId = 'system:seed'`. This is a one-time
  bootstrap step, not an ongoing admin action against a live audit surface. **Explicitly
  out of scope** (§2) — flagged, not silently dropped, in case a future reviewer expects it
  covered.

### 0.3 What already partially exists for accountability, and its limit

Every `user` row already carries `created_by`/`updated_by` (the acting user's id) and
`created_at`/`updated_at` (`db/migrations/0006_users.sql`, `0007_user_roles_status.sql`) —
`docs/product/prd-user-access-management.md` §3.2 explicitly named this as the reason a hard
delete was rejected in favor of soft-deactivation ("must not orphan or corrupt audit
trails that reference `created_by`/`updated_by`"). **This is not an audit trail**: it is
two mutable columns on the row itself, showing only the *most recent* writer and
timestamp. It cannot show who created a user if that user was later deactivated by someone
else (the create-time `created_by` survives, but there is no record of the deactivation
event — only the current `status` and `updated_by`, which overwrite whatever the previous
transition recorded). There is no history of role at creation vs. role now (moot today,
since role cannot change post-create — but relevant the day it can, §3.4), and no way to
answer "when was this user deactivated, and by whom, as opposed to who last touched it for
any reason." This PRD closes that gap.

---

## 1. Problem & goal

**Problem.** `docs/product/prd-user-access-management.md` §3.2 explicitly scoped an audit-log
**UI** out of Change A ("a dedicated audit *screen* is not required by this PRD") but
assumed the underlying `created_by`/`updated_by` columns were an adequate substitute. They
are not (§0.3): they are overwritten on every mutation and record only the last actor, not
a history. Today there is no way — for a security reviewer, a business owner investigating
"who deactivated my teammate and when," or an operator auditing platform-wide access
changes — to answer who changed what, from what to what, and when, for any user/role/
permission mutation, once that state has been overwritten by a later change.

**Goal.** A durable, read-only, append-only record of every user/role/permission change in
the system — who performed it, what entity and field changed, the old value, the new
value, and when — persisted via a database migration and exposed through an admin-only
read API. This is an observability/accountability feature: it records history, it does not
change what any actor is allowed to do.

---

## 2. Scope

### 2.1 In scope

- A new, append-only database table capturing one row per user/role/permission-affecting
  mutation (schema left to the downstream data-model design — not specified here, §6).
- Capture wired into the **three existing mutation paths** identified in §0.2 (M1–M3) —
  every one of them, with no gaps.
- A new **admin-only**, **read-only** HTTP endpoint that lists these records, filterable
  and paginated per the app's existing list-endpoint conventions (§4.2).
- The migration that creates the new table, following this repo's existing numbered-
  migration discipline (`docs/architecture/capabilities/database.md`), landing as the next file after
  `0007_user_roles_status.sql`.

### 2.2 Explicitly out of scope

- **No new UI.** Nothing in `apps/web/` is added or changed by this PRD — no audit screen, no
  link from the existing Team screen (`docs/product/changes/DESIGN-CHANGE.md`, `docs/product/team-management-prd.md`),
  no export button. The endpoint in §4.2 is consumed by tooling/future UI, not by this
  change.
- **No role-change or hard-delete capture**, because neither mutation path exists yet
  (§0.2). This PRD does not build those endpoints. It does specify (§3.4) that the audit
  table's shape must not need to be redesigned the day they arrive.
- **No capture of the one-time seed/bootstrap user creation** (§0.2) — no live actor, no
  session, not a repeatable admin action.
- **No capture of non-user mutations.** Businesses, Goals, Achievements, Micro-
  entrepreneurs, Products/Activities, Plans, and Settings/LLM-Provider changes are **not**
  covered by this PRD, even though some of them (e.g. Settings → LLM Provider, which is
  itself a form of platform "permission"/configuration change) might benefit from a similar
  pattern later. Widening beyond user/role/permission is a follow-on PRD, not a scope
  expansion of this one.
- **No write/edit/delete/redact capability on audit records themselves** — the trail is
  read-only by construction (§5.1); there is no endpoint that mutates or removes an entry,
  ever, for any role including operator.
- **No retention policy, archival, or purge mechanism.** This PRD does not specify how long
  records are kept or whether they are ever pruned — that is a follow-on decision once
  volume is understood, flagged here rather than silently assumed either way.
- **No login/session/logout changes**, and no change to any existing `entities/users/*`
  request/response contract (`docs/specs/api-authz-users.md` §1) — the three mutation endpoints'
  request/response shapes for their *callers* are unchanged; this PRD only adds a side
  effect (a new row written) to each, plus one wholly new, separate endpoint.
- **No changes to the last-admin guardrail, anti-enumeration behavior, password handling,
  or any other rule in `docs/product/prd-user-access-management.md` §4** — those product/security
  rules are unaffected and must not regress.

---

## 3. Change events to capture

Every write to the audit trail is triggered by one of the three mutation paths in §0.2,
and always carries the following five fields (semantics only — exact column names/types
are a data-model decision downstream, §6):

| Field | Meaning | Source |
|---|---|---|
| **Actor** (who) | The authenticated caller who performed the mutation — their user id (and, for context, their role and business at the time) | `req.auth.userId` / `req.auth.role` / `req.auth.businessId` on the request that performed the mutation — never a client-supplied "acting as" field |
| **Entity + entity id** | What was changed — always the `user` entity, plus the target row's id (the user being created, deactivated, or reactivated — note the actor and the target are the same person for none of M1–M3's typical flows, but are not assumed distinct either) | The target `user.id` |
| **Action** | The kind of change: create-with-role, deactivate, reactivate (and, on arrival, role-change/remove — §3.4) | Derived from which of M1–M3 fired |
| **Old value → new value** | The field(s) that changed, before and after. For M1 (create), "old" is empty/absent and "new" is the assigned role (and initial status). For M2/M3, "old" and "new" are the `status` values (`active`↔`deactivated`) | Read from the mutation's own before/after state — for M2/M3 this is exactly what `repository.changeStatus`'s transaction already reads (`target.status` before, `targetStatus` after) before it writes |
| **Timestamp** (when) | When the mutation was committed | Server clock at write time, same source every other audited column already uses (`Date.now()` in `repository.js`) |

### 3.1 Event: user created (role assigned)

Fires on every successful `M1` (`POST /api/v1/users` → `201`). Old value: none (the row
did not exist). New value: the assigned `role` and the default `status` (`active`). Actor:
the calling `business_admin`. This is the event that answers "who added this person, and
what role did they get."

### 3.2 Event: user deactivated

Fires on every successful `M2` (`PATCH .../:id {status:"deactivated"}` → `200`, i.e. the
`changeStatus` transaction's `outcome === 'ok'` branch — **not** on a `404`/`409 last_admin`
refusal, since nothing changed on those paths). Old value: `active`. New value:
`deactivated`. Actor: the calling `business_admin` (who may or may not be the same person
as the target, per the existing product rule that an admin cannot self-deactivate as the
sole remaining admin, but *can* otherwise).

### 3.3 Event: user reactivated

Fires on every successful `M3` (`PATCH .../:id {status:"active"}` → `200`, same
outcome-gating as §3.2). Old value: `deactivated`. New value: `active`.

### 3.4 Forward-compatibility note (not built now, but the shape must anticipate it)

`docs/specs/api-authz-users.md` §7 and `docs/product/team-management-prd.md` §7 both flag a future
role-change endpoint (`PATCH /api/v1/users/:id {role: ...}`) and a hard-delete/"remove"
endpoint as deliberately deferred, not cancelled. This PRD's event set is not required to
build capture for either today, but the schema and capture mechanism specified downstream
(§6) must be able to represent a **role** old→new transition (not just **status**) and a
**removal** action without a redesign — i.e. "field changed" should not be hard-coded to
mean "status" only. This is a constraint on the *design*, stated here as a product
requirement; it is not a request to build the two endpoints themselves.

---

## 4. Functional requirements

### 4.1 Capture — every mutation path must be covered, with no silent gaps

- **FR1.** Every successful `M1`/`M2`/`M3` mutation (§0.2, §3.1–§3.3) writes exactly one
  corresponding audit record, in the same unit of work as the mutation itself, so a
  mutation can never commit without its audit record also committing (and vice versa — no
  audit record for a mutation that didn't happen, e.g. a `404`/`409 last_admin`/`422`
  refusal on any of the three routes).
- **FR2.** Capture is enumerated exhaustively against the live route table
  (`apps/server/src/entities/users/http.js`) and the live handler exports
  (`apps/server/src/entities/users/adminController.js`), not assumed from documentation — if a
  fourth mutation path is added to that file in the future (role-change, remove, or
  anything else that writes to `user`), it is a bug for that path to ship without an
  audit-capture call, by the same discipline this PRD applies to M1–M3.
- **FR3.** A failed mutation attempt (validation error, `403`, `404`, `409 last_admin`, or
  any other non-2xx outcome on `POST /api/v1/users` or `PATCH /api/v1/users/:id`) never
  produces an audit record — the trail records what changed, not what was attempted.
- **FR4.** No audit record ever contains a password, password hash, or any other credential
  material — the "new value" for M1 is the assigned role (and default status), never the
  password field on the create request. This mirrors the existing, non-negotiable rule that
  no `user`-resource response body or log line ever carries credential material
  (`docs/product/prd-user-access-management.md` §4.3, `docs/architecture/security-users-change.md` P3).
- **FR5.** The seed/bootstrap creation path (§0.2) is explicitly excluded from capture —
  this is a product decision to state plainly in the build, not an oversight to discover
  later.

### 4.2 The admin-only read endpoint — product-level expectations

- **FR6.** One new endpoint, read-only (`GET` only — no `POST`/`PATCH`/`DELETE` on this
  resource, ever), that lists audit records.
- **FR7. Access control.** Exactly who may call this endpoint is a data-model/API design
  decision downstream (§6), but the product requirement is: **admin-only**, gated with the
  same "dedicated, testable, per-resource auth module + controller-level enforcement, never
  UI-hiding-only" discipline every other gated resource in this codebase already uses
  (`entities/users/adminAuth.js`, `settings/auth.js`) — not an ad-hoc inline role check. At
  minimum this must exclude `standard_user` entirely; whether a `business_admin` may read
  their own business's trail, versus this being `operator`-only (platform-wide oversight),
  is the one open product question this PRD flags rather than silently resolving (§8) —
  either resolution must still enforce deny-by-default tenancy scoping (no business ever
  sees another business's audit records) if `business_admin` access is granted at all.
- **FR8. Filtering, at a product level.** A reviewer must be able to narrow the list by, at
  minimum: the affected user (entity id), the acting user (actor), the business the
  mutation occurred in, the action type (create/deactivate/reactivate), and a time range
  (from/to). Exact query-parameter names and combination rules are downstream (§6), but
  filters must **AND-combine**, matching this app's existing list-filter convention
  (`docs/specs/api-contract.md` §0.5).
- **FR9. Pagination.** The endpoint follows the app's existing cursor-based list convention
  (`docs/specs/api-contract.md` §0.4: `limit`/`cursor`, `{data, page}` envelope) rather than
  inventing a new pagination scheme — consistency with every other list endpoint in the
  platform, and correctness at volume (an append-only table only grows).
- **FR10. Ordering.** Most-recent-first by default (a reviewer investigating "what just
  happened" is the common case), with the same stable secondary-key discipline
  (`created_at, id`) the rest of the platform's list endpoints already use.
- **FR11. No mutation surface.** The endpoint is additive only — it must not become a
  vector for reading data it shouldn't (e.g. it must never join in or expose
  `password_hash`, mirroring the existing structural guarantee on `GET /api/v1/users`,
  `docs/specs/api-authz-users.md` §1.2).

---

## 5. Non-functional requirements

### 5.1 Append-only / immutability

- Audit records, once written, are **never updated or deleted** by any application code
  path, for any role — this is the defining property of an audit trail (if it can be
  edited, it isn't one). This follows the same append-only-ledger discipline this codebase
  already applies elsewhere (`docs/architecture/data-architecture.md`'s soft-delete-vs.-append-only-
  ledger split, §0.1) — the new table belongs firmly on the ledger side, not the mutable-
  current-state side.
- No endpoint, including any future admin tooling, exposes update/delete on this resource.
  If a record is ever found to be wrong (e.g. a bug in capture), the fix is forward-only
  (a correcting record, or a data-migration reviewed like any other schema change) — never
  an in-place edit that erases the original.

### 5.2 Admin-only access

- Every read of the audit trail is gated server-side (FR7) — never client-side/UI-hiding
  only, consistent with `docs/product/prd-user-access-management.md` §4.5's platform-wide rule
  ("Both checks are enforced at the API/action layer, not by hiding UI") and every existing
  `*/auth.js` gate in this codebase.
- The audit trail is itself sensitive data (it reveals who did what, including which users
  exist and were deactivated) — it must never be reachable by `standard_user`, and access
  must fail closed (`401`/`403`) exactly like every other guarded resource, never default-
  open on a missing/malformed session.

### 5.3 Performance impact on existing writes

- **Capture must not measurably degrade the three existing mutation endpoints' latency or
  change their transactional guarantees.** Today's `changeStatus` (M2/M3) already runs
  inside one transaction (read-count-then-write, `docs/architecture/data-model-users.md` §5.3); adding
  an audit-record write must extend that **same** transaction, not add a second round-trip
  or a fire-and-forget side channel that could leave a mutation committed with no
  corresponding audit record (or vice versa) if the process crashes mid-write. Similarly,
  `create` (M1)'s audit write must be atomic with the `INSERT` it accompanies.
- **No new N+1 or unindexed-scan risk on the hot path.** The audit write is a single
  `INSERT` per mutation — it must not require a read of prior audit history to perform (no
  "look up the last record to compute a diff" step on the write path; the old/new values
  are already known from the mutation's own before/after state, §3).
- **The new read endpoint must not run against the same hot path as login/session
  resolution** — it is a separate, occasionally-read admin surface, not something
  `attachAuth` or any per-request check touches. Read-side performance (indexing for the
  filters in FR8) is a downstream data-model concern, but the product constraint is: adding
  this feature must not slow down login, session checks, or any of the existing `/api/v1/
  users*` mutation routes in any way a reviewer can measure before/after.

---

## 6. Reuse-and-don't-break constraints

Features and flows that already touch the mutation paths this PRD instruments, which must
continue to work exactly as they do today:

| Existing feature | File(s) | Must-not-break constraint |
|---|---|---|
| **Create/list/deactivate/reactivate users** (Change A backend) | `apps/server/src/entities/users/{adminController,adminAuth,repository,http}.js` | Request/response shapes, status codes, and all existing behavior (last-admin guardrail, anti-enumeration, foreign-business `403`/`404`) are unchanged for the *caller* of these routes — this PRD adds a side effect, not a new precondition, response field, or failure mode to the existing three endpoints. |
| **Team management screen** (Change B, live) | `apps/web/src/features/settings/*` (Team UI), consuming the four `/api/v1/users*` endpoints | Continues to call the same endpoints with the same contracts; §2.2 confirms no UI changes accompany this PRD, so the Team screen's create/list/deactivate/reactivate flows (`docs/product/team-management-prd.md` J1–J4) must keep passing unmodified. |
| **Login gate + live-session revocation** | `apps/server/src/auth.js` (`attachAuth`, per-request active-user check) | Unaffected — this PRD does not touch login, session minting, or the per-request `status` check; a deactivated user's session still drops on their next request exactly as today, independent of whether/when the audit record for that deactivation was written. |
| **Last-admin guardrail** | `apps/server/src/entities/users/repository.js#changeStatus` | The guardrail's refusal (`409 last_admin`) still produces **zero** audit records (FR3) — the transaction this PRD extends must not accidentally record a refused deactivate as if it succeeded. |
| **Migration runner + its test** | `docs/architecture/capabilities/database.md`, `db/migrations/tests/migration-runner.test.js` | The new migration is a new numbered file (next after `0007_user_roles_status.sql`) applied by the existing unchanged runner; the runner test's hard-coded expected-file-list assertion (already a known follow-up item from `0007`, per `docs/architecture/data-model-users.md` §3.5) must be extended again for the new file, exactly as it was for `0007`. |
| **Existing `entities/users` test suites** | `apps/server/src/entities/users/__tests__/*` | All existing tests continue to pass unmodified in behavior — this PRD adds new tests for capture, it does not change what the existing suite asserts about login/session/create/list/deactivate/reactivate. |
| **Settings/LLM Provider, Businesses, Goals, Achievements, Plans, Dashboard** | respective `entities/*`/`settings/*` modules | Entirely untouched — none of these mutate the `user` table and none are in scope for capture (§2.2); this PRD's migration adds one new table and instruments three existing handlers in `entities/users/`, nothing else. |

---

## 7. Acceptance criteria

- [ ] **AC1 — Create is captured.** A `business_admin` creates a `standard_user` (or
      another `business_admin`) via `POST /api/v1/users` → `201`. An audit record exists
      with actor = the creating admin, entity = the new user's id, action = create, old
      value = none, new value = the assigned role (and `active` status), timestamp ≈ the
      request time.
- [ ] **AC2 — Deactivate is captured.** A `business_admin` deactivates a user →
      `200`. An audit record exists with actor = the deactivating admin, entity = the
      target user's id, action = deactivate, old value = `active`, new value =
      `deactivated`, timestamp ≈ the request time.
- [ ] **AC3 — Reactivate is captured.** Symmetric to AC2, old/new reversed.
- [ ] **AC4 — Refused mutations produce no record.** A create that fails validation
      (`422`), a deactivate/reactivate on a foreign-business or unknown id (`404`), and a
      deactivate blocked by the last-admin guardrail (`409 last_admin`) each produce
      **zero** new audit records.
- [ ] **AC5 — No credential leakage.** Across AC1–AC3, no audit record, in any field,
      contains a plaintext password, a password hash, or any string matching the
      `scrypt$...` format.
- [ ] **AC6 — Endpoint is admin-only.** A `standard_user` calling the new read endpoint
      gets `401`/`403` per the resolved access model (§8); no unauthenticated request
      succeeds.
- [ ] **AC7 — Endpoint is read-only.** The new resource exposes no `POST`/`PATCH`/`PUT`/
      `DELETE` — every non-`GET` method on it is rejected (`405` or `403`, per the app's
      existing `method_not_allowed` convention).
- [ ] **AC8 — Filtering works and AND-combines.** Filtering by affected user, actor,
      business, action type, and a time range each narrows the result set correctly, and
      combining two or more filters returns the intersection, not the union.
- [ ] **AC9 — Pagination matches convention.** The endpoint returns the standard
      `{data, page:{limit,next_cursor,total_count}}` envelope; requesting past the last
      page returns `next_cursor: null`; results are ordered most-recent-first by default.
- [ ] **AC10 — Immutability.** No code path in the shipped change updates or deletes an
      existing audit record; a reviewer confirms this by code inspection (no `UPDATE`/
      `DELETE` statement targets the new table anywhere in the diff).
- [ ] **AC11 — Atomicity.** Killing the process between a mutation's data write and its
      audit write is not possible by construction — both are verified to occur inside the
      same DB transaction for each of M1/M2/M3 (code inspection + a test that forces a
      rollback mid-transaction and confirms neither the mutation nor the audit record
      persists).
- [ ] **AC12 — No regression.** The full existing `entities/users` test suite, the Team
      management UI journeys J1–J4 (`docs/product/team-management-prd.md` §6), and the migration
      runner test (extended for the new file) all pass against the changed code, run live
      against a running instance, not inferred from code review alone.
- [ ] **AC13 — No UI shipped.** The diff contains no changes under `apps/web/` — confirmed by
      reviewing the file list of the change, matching the "no new UI" requirement (§2.2)
      literally.

---

## 8. Open questions (flagged, not blocking, for the build/security-review to resolve explicitly)

- **Who exactly may call the read endpoint (FR7):** `operator`-only (platform-wide
  oversight, mirroring `settings/auth.js`'s operator-only pattern for platform infra), or
  `operator` **and** `business_admin` scoped to their own business's records (mirroring the
  `entities/users` admin pattern itself)? Both are defensible; this PRD does not pick one.
  Whichever is chosen must still satisfy deny-by-default tenancy (§4.2 FR7) if
  `business_admin` access is included.
- **Retention/volume:** no cap, archival, or purge policy is specified (§2.2) — flagged as
  a follow-on decision once real usage volume is understood, not silently assumed to be
  "keep forever" or "prune after N days."
- **Whether the audit record for M1 (create) should also capture the *actor's* role/
  business at time of action** (in addition to the target's), for completeness when an
  actor's own role later changes (moot today since role cannot change post-create, but see
  §3.4) — recommended for the data model to include, not mandated by this PRD's acceptance
  criteria.

---

**STATUS**

- **Proven (read/confirmed live on 2026-07-30):** `apps/server/src/auth.js` (`ROLES`,
  `createSession`, `attachAuth`'s per-request active-user check); `apps/server/src/entities/
  users/{adminController,adminAuth,repository,http,controller}.js` (confirmed the exact
  three mutation paths — create, deactivate, reactivate — and confirmed no role-change or
  hard-delete handler exists); `apps/server/src/entities/businesses/auth.js` and
  `apps/server/src/settings/auth.js` (the per-resource admin-gate pattern this PRD's endpoint
  must follow); `db/migrations/0001`–`0007` (current migration set, confirming `0007` is the
  latest and the next file is unclaimed); `docs/architecture/capabilities/database.md` (migration
  runner contract); `docs/specs/api-contract.md` §0.4–§0.6 (pagination/filtering/error
  conventions this PRD's endpoint must match); `docs/architecture/data-architecture.md` (the existing
  soft-delete-vs.-append-only-ledger convention this PRD's table follows);
  `docs/architecture/data-model-users.md`, `docs/specs/api-authz-users.md`, `docs/specs/roles-permissions-matrix.md`,
  `docs/product/prd-user-access-management.md`, `docs/product/team-management-prd.md`,
  `docs/product/changes/DESIGN-CHANGE.md`, `docs/architecture/security-users-change.md`, `docs/runbooks/first-run-seed.md`
  (read in full for context on the existing user/role/permission system, its security
  invariants, and its explicit prior deferral of an audit-log UI/mechanism).
- **Unproven:** No code, schema, or endpoint was written or run in this task — this is a
  product requirements document only. No migration file exists yet for the audit table; no
  capture code exists in `adminController.js`/`repository.js`; no read endpoint exists. The
  acceptance criteria in §7 are unverified checks for whoever builds this, not results.
- **Open questions:** see §8 — none are security ambiguities; the immutability, admin-only-
  access, and no-credential-leakage requirements in §5 and §4.1 are hard requirements
  regardless of how the open questions are resolved.
