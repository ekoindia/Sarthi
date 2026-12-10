# Architecture — User/Role/Permission Audit Trail

**Owner:** Architecture · **Status:** Final for build — integration/wiring spec
**Date:** 2026-07-30
**Type:** CHANGE to the existing goal-based-agents app. Backend-only.

## What this document is (and is not)

This is the **integration architecture** for the audit trail: where in the existing code
changes are intercepted, how the write stays atomic with the mutation, how the actor is
resolved, and how the read path stays read-only and admin-only. It is the glue between
three already-approved specs, which it **references and does not redesign**:

- **Product requirements** — [`docs/product/audit-trail-prd.md`](../product/audit-trail-prd.md) (FR1–FR11, AC1–AC13, scope, non-goals).
- **Schema / migration / indexing** — [`docs/architecture/audit-data-model.md`](audit-data-model.md) (the `user_audit_log` table, migration `0008`, indexes). **The SQL schema is defined there, not here.**
- **Read endpoint contract** — [`docs/specs/audit-api-contract.md`](../specs/audit-api-contract.md) (`GET /api/v1/audit-log`, query params, response envelope, auth gate). **The endpoint payload is defined there, not here.**

It also follows the platform capability packs: migration discipline
([`docs/architecture/capabilities/database.md`](capabilities/database.md)), config-module reads, and
the existing auth conventions ([`docs/specs/auth-session-contract.md`](../specs/auth-session-contract.md)).

---

## 1. The current model, as verified in code (2026-07-30)

| Concern | Where | Fact |
|---|---|---|
| Roles | `apps/server/src/auth.js:15` | `ROLES = ['operator','business_admin','standard_user']` |
| Actor on every request | `apps/server/src/auth.js` (`attachAuth`, `resolveActor`) | `req.auth = { role, businessId, userId }`, HMAC-signed cookie, **re-derived from the `user` row per request**; no cookie → no auth → `401` (never defaults open). |
| The `user` table | `db/migrations/0006_users.sql`, `0007_user_roles_status.sql` | `role ∈ {operator,business_admin,standard_user}`, `status ∈ {active,deactivated}`, both DB-`CHECK`-enforced; `created_by/updated_by/created_at/updated_at` on the row (mutable, last-writer-only — **not** a history). |
| **The only writer of the `user` table** | `apps/server/src/entities/users/repository.js` | Module header asserts it: "The only reads/writes of that table live here — no hand-written INSERTs elsewhere." This is the invariant that makes a single capture choke point possible. |
| DML sites that change role/permission state | `repository.create` (M1), `repository.changeStatus` (M2 deactivate / M3 reactivate) | These are the **only two functions** that mutate role/status. `changeStatus` already runs its read-then-write inside one `BEGIN/COMMIT`; `create` is a bare `INSERT` today. |
| Actor identity into the repo | `adminController.create`/`applyStatusChange` pass `actorId: ctx.auth.userId` | The controller already resolves the actor from `ctx.auth` and threads it down. Role is **not** yet passed — this change adds it (§4). |
| Seed / bootstrap writer | `tools/setup.js` → `repository.create({ actorId: 'system:seed' })` | Same `create()` function, but **no HTTP request, no `req.auth`**. Explicitly out of audit scope (PRD §0.2, §4.1 FR5). |
| Admin gate pattern to reuse | `apps/server/src/entities/users/adminAuth.js`, `apps/server/src/settings/auth.js` | Dedicated per-resource auth module (`isBusinessAdmin`/`isOperator`/`scopeBusinessId`), capability-before-tenancy, enforced in the controller — never inline `if (role===…)`, never UI-only. |
| Where resource handlers mount | `apps/server/src/app.js:100-109` (build) and `:161-175` (dispatch) | Each resource is a `createHandler(db)` closure matched by path prefix; a new resource slots in beside `handleUsers`/`handleBusinesses`. |

**Not a mutation path today** (PRD §0.2): there is no role-change endpoint and no
hard-delete endpoint — both were deliberately deferred (`docs/specs/api-authz-users.md` §7). The
capture mechanism below is built so that adding either later is a one-line `audit.append`
call at the new site, not a redesign (§4.4).

---

## 2. Design in one paragraph

Introduce a new read-mostly resource module, **`apps/server/src/entities/audit/`**, mirroring the
shape of `entities/users/`. It owns exactly two things: (a) an **`append(db, record)`**
writer — a single parameterised `INSERT` into `user_audit_log`, callable **inside a caller's
open transaction** — and (b) a **read path** (repository query + controller + GET-only route)
for `GET /api/v1/audit-log`. Capture is wired by having the two existing `user`-table DML
sites in `entities/users/repository.js` call `audit.append` **within the same transaction**
as the mutation they accompany. The users controller resolves the actor from `req.auth` and
passes an explicit **audit context** down to the repository; the seed path passes none, so it
writes no audit record. Nothing else in the app changes.

`audit.append` is the **single choke point** for every audit write — both mutation sites, and
any future one, funnel through it rather than hand-writing an `INSERT`. This mirrors the
existing discipline that all `user`-table DML lives in one repository.

---

## 3. Capture points — exact locations and mechanism

### 3.1 Where capture lives, and why there

Capture lives in **`entities/users/repository.js`**, not in the controller and not in an ORM
hook (there is no ORM). Reason: PRD §5.3 / AC11 require the audit write to be **atomic** with
the mutation — committed in the *same* unit of work, so a crash can never leave a mutation
persisted without its audit record (or vice versa). Only the repository owns the transaction
boundary, so only the repository can guarantee atomicity. The controller's job is unchanged
in kind: resolve *who* from `req.auth` and pass it down (§4).

### 3.2 M1 — user created (role assigned) · `repository.create`

`create` is a bare `INSERT` today (no explicit transaction). Wrap the existing `INSERT` **and**
the new `audit.append` in one `BEGIN … COMMIT`, mirroring `changeStatus`'s existing pattern:

- Gate the audit write on an **audit context** argument (§4). When present (HTTP path), append
  one record after the `INSERT`, inside the same transaction, then `COMMIT`.
- When **absent** (seed path, `actorId: 'system:seed'`), do the `INSERT` exactly as today and
  append **nothing** — satisfying PRD §4.1 FR5 (seed is not audited) without a special-case
  string check on the actor id.
- Old value: none (row did not exist). New value: the assigned `role` and initial
  `status: 'active'`. **Never the password or hash** (FR4) — `create` never sees plaintext and
  the audit record never reads the hash column.

### 3.3 M2 / M3 — deactivate / reactivate · `repository.changeStatus`

`changeStatus` is already transactional (`apps/server/src/entities/users/repository.js:91-119`).
Add the `audit.append` call **only in the `outcome === 'ok'` branch**, after the `UPDATE` and
before `COMMIT`:

- The `not_found` and `last_admin` branches `COMMIT` **without** writing — so a `404` or a
  `409 last_admin` refusal produces **zero** audit records automatically (PRD §4.1 FR3, AC4).
  No extra guard is needed; capture is placed on the success path only.
- Old value / new value are exactly the before/after `status` the transaction already holds
  (`target.status` → `targetStatus`), so **no extra read** is added to the hot path
  (PRD §5.3: no "look up prior history to diff").

### 3.4 Forward compatibility (not built now)

A future role-change or hard-delete endpoint will add a third/fourth DML site in this same
repository. Covering it is a single `audit.append(db, {... action: 'role_change'|'remove', changes:{role:{old,new}}})`
call inside that site's transaction — the `changes` column is a general `{field:{old,new}}`
JSON shape (see `docs/architecture/audit-data-model.md`), not hard-coded to `status`, so no schema or
capture redesign is required (PRD §3.4).

---

## 4. Actor identity resolution

The actor is **always** derived from the authenticated session, **never** from client input
(PRD §3 "never a client-supplied 'acting as' field").

1. `attachAuth` (`apps/server/src/auth.js`) has already set `req.auth = { role, businessId, userId }`
   from the signed cookie, re-derived from the live `user` row, before any handler runs.
2. `adminController.create` / `applyStatusChange` build an **audit context** from `ctx.auth`
   and pass it into the repository alongside the existing `actorId`:

   ```
   audit = {
     actorUserId: ctx.auth.userId,
     actorRole:   ctx.auth.role,                 // NEW: role was not threaded before
     businessId:  adminAuth.scopeBusinessId(ctx.auth),  // the target's business == caller's
   }
   ```

   `actorId` is already passed today; this change adds `actorRole` (and reuses the
   already-resolved scoped `businessId`). No new source of identity is introduced.
3. The repository composes the full record — actor fields from the audit context, target
   fields + `changes` from the mutation's own before/after state, `created_at` from
   `Date.now()` at write time (the same clock every other audited column uses) — and hands it
   to `audit.append`.
4. **Seed path**: `tools/setup.js` calls `repository.create` with **no audit context** →
   step 2 never runs → no audit record. This is the mechanism that excludes bootstrap
   creation cleanly.

**Correlation id.** The app has no request/correlation-id middleware today (verified: no such
field on `req` in `app.js`/`auth.js`). The record shape in `docs/architecture/audit-data-model.md` therefore
does not require one. If a correlation id is introduced platform-wide later, it is an additive
nullable column via a new migration — flagged, not built.

---

## 5. Read-only and admin-only, end to end

### 5.1 Read-only by construction

- **No write API.** The `entities/audit` module exposes `GET /api/v1/audit-log` and nothing
  else. Any non-`GET` on that path returns `405 method_not_allowed`, matching the existing
  per-resource convention (PRD AC7; contract in `docs/specs/audit-api-contract.md`).
- **No mutation of records anywhere.** `audit.append` is the *only* statement that touches
  `user_audit_log`, and it is an `INSERT`. There is **no** `UPDATE`/`DELETE` against the table
  in any code path, for any role including operator (PRD §5.1, AC10 — verifiable by grepping
  the diff for `UPDATE user_audit_log` / `DELETE ... user_audit_log`). The table sits on the
  **append-only ledger** side of this codebase's existing soft-delete-vs.-ledger split
  (`docs/architecture/data-architecture.md`), like `agent_plan` and `daily_plan_export`.

### 5.2 Admin-only by construction

- A dedicated **`entities/audit/auth.js`** module (the `isAuditReader`/`isOperator`/
  `scopeBusinessId` gate already sketched in `docs/specs/audit-api-contract.md` §2) is enforced in
  the controller, capability-before-tenancy, exactly like `entities/users/adminAuth.js`:
  1. no `req.auth` → `401`;
  2. not an audit reader (`standard_user`, and any unauthenticated) → `403`;
  3. `operator` → platform-wide (optionally narrowed by `business_id(s)` query param);
     `business_admin` → **forced** to `WHERE business_id = req.auth.businessId` at the query
     layer (deny-by-default tenancy; a foreign `business_id` → `403`).
- **`standard_user` can never read the trail**, and access **fails closed** on a missing or
  malformed session — same guarantee as every other guarded resource (PRD §5.2).
- **No credential leakage** (PRD FR11, AC5): the read query selects only `user_audit_log`
  columns and never joins `user.password_hash`; the `changes` column never contains a
  password/hash because capture never writes one (§3.2).

### 5.3 Off the hot path

The read endpoint is a separate admin surface. It is **not** touched by `attachAuth` or any
per-request check, so login and session resolution latency are unaffected (PRD §5.3). Read
performance for the FR8 filters is served by the `business_id`-leading composite indexes
defined in `docs/architecture/audit-data-model.md`.

---

## 6. Component & data-flow diagram

```mermaid
flowchart TD
  subgraph client["Caller (business_admin / operator)"]
    A1["POST /api/v1/users"]
    A2["PATCH /api/v1/users/:id {status}"]
    A3["GET /api/v1/audit-log"]
  end

  subgraph auth["apps/server/src/auth.js"]
    AA["attachAuth → req.auth = {role, businessId, userId}"]
  end

  subgraph users["entities/users (existing, instrumented)"]
    UC["adminController.create / applyStatusChange\nresolve audit ctx from req.auth"]
    UR["repository.create (M1)\nrepository.changeStatus (M2/M3)\n— owns the transaction —"]
  end

  subgraph audit["entities/audit (new)"]
    AW["audit.append(db, record)\n— single INSERT, runs INSIDE caller's txn —"]
    AAUTH["auth.js: isAuditReader / scopeBusinessId"]
    ARC["controller.list (admin gate)"]
    ARR["repository.list (read query)"]
  end

  DB[("SQLite\nuser (mutable)  ·  user_audit_log (append-only)")]
  SEED["tools/setup.js\n(no audit ctx → no record)"]

  A1 --> AA --> UC --> UR
  A2 --> AA
  UR -->|"same transaction (atomic)"| AW
  UR -->|"UPDATE / INSERT user"| DB
  AW -->|"INSERT user_audit_log"| DB
  SEED --> UR

  A3 --> AA --> AAUTH --> ARC --> ARR -->|"SELECT (scoped, GET-only)"| DB

  classDef new fill:#e6f4ea,stroke:#137333;
  classDef existing fill:#e8f0fe,stroke:#1a73e8;
  class AW,AAUTH,ARC,ARR new;
  class AA,UC,UR existing;
```

**Read the write path as one transaction:** `UR` and `AW` share a single `BEGIN…COMMIT`, so
the two `DB` writes commit together or roll back together.

---

## 7. Non-goals

- **No new UI.** Nothing under `apps/web/` changes — no audit screen, no link from the Team screen,
  no export button (PRD §2.2, AC13). The endpoint is for tooling/future UI only.
- **No SQL schema in this doc** — the `user_audit_log` DDL, migration `0008`, and indexes are
  owned by [`docs/architecture/audit-data-model.md`](audit-data-model.md).
- **No endpoint payload in this doc** — query params, response envelope, and error bodies are
  owned by [`docs/specs/audit-api-contract.md`](../specs/audit-api-contract.md).
- **No role-change / hard-delete endpoints** — deferred; capture is future-ready (§3.4) but the
  endpoints are not built.
- **No capture of seed/bootstrap creation, non-user mutations, retention/purge, or any change
  to login/session** (PRD §2.2).

## 8. Compatibility statement — features that must not break

| Existing feature | File(s) | Guarantee under this change |
|---|---|---|
| Create/list/deactivate/reactivate users | `entities/users/{adminController,repository,http,adminAuth}.js` | Request/response shapes, status codes, last-admin guardrail, anti-enumeration `404`, and foreign-business `403` are **unchanged for the caller**. This change adds a same-transaction side effect (one `INSERT`) and threads `actorRole` down — no new precondition, response field, or failure mode. |
| Login + live-session revocation | `apps/server/src/auth.js` (`attachAuth`) | Untouched. A deactivated user's session still drops on their next request, independent of the audit write. |
| Last-admin guardrail | `repository.changeStatus` | A `409 last_admin` refusal still writes **zero** audit records — capture is on the `ok` branch only (§3.3). |
| Seed / first-run bootstrap | `tools/setup.js` → `repository.create` | Still creates users with no audit record (no audit context passed). Behavior identical to today. |
| Team management UI (Change B) | `apps/web/src/features/settings/*` | Calls the same four `/api/v1/users*` endpoints with the same contracts; no UI change ships. |
| Migration runner + its test | `apps/server/src/db.js`, `db/migrations/tests/migration-runner.test.js` | New migration is a new numbered file (`0008`) applied by the **unchanged** runner; the runner test's hard-coded expected-file-list must be extended for `0008` (same follow-up done for `0007`). |
| Existing `entities/users` test suites | `entities/users/__tests__/*` | Continue to pass unmodified; new tests are added for capture, not substituted for existing assertions. |
| Settings/LLM-Provider, Businesses, Goals, Achievements, Micro-entrepreneurs, Products, Plans, Dashboard | respective modules | Entirely untouched — none mutate the `user` table; none are in scope for capture. |

---

## STATUS

- **Proven (read/confirmed live 2026-07-30):** `apps/server/src/auth.js` (roles, `attachAuth`/
  `resolveActor`, no-default-open, no correlation id); `apps/server/src/entities/users/`
  `adminController.js` (M1/M2/M3 handlers, actor from `ctx.auth`, capability-before-tenancy)
  and `repository.js` (sole `user`-table writer; `create` bare-INSERT; `changeStatus`
  transactional with `ok`/`not_found`/`last_admin` branches; seed uses `actorId:'system:seed'`);
  `apps/server/src/app.js:100-180` (resource mount + dispatch point for a new `entities/audit`
  handler); `db/migrations/` head at `0007`, runner in `apps/server/src/db.js`. Cross-checked against
  the approved [`audit-trail-prd.md`](../product/audit-trail-prd.md), [`audit-data-model.md`](audit-data-model.md),
  and [`audit-api-contract.md`](../specs/audit-api-contract.md).
- **Unproven:** No code, migration, or endpoint was written or run in this task — this is an
  architecture/integration document only. Atomicity (AC11), no-regression (AC12), and admin-only
  (AC6) are design guarantees to be verified by the build's tests, not results measured here.
- **Open questions:** None blocking. The read-endpoint access model (operator + own-business
  business_admin) is resolved in [`audit-api-contract.md`](../specs/audit-api-contract.md) §2; retention/purge
  is a flagged follow-on (PRD §8); a correlation id is additive if introduced platform-wide later (§4).
