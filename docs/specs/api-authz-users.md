# API & Authorization — User Management (Change A)

**Owner:** Architecture · **Status:** Final for build — implements the approved design, does not redesign it
**Date:** 2026-07-29
**Scope:** the four backend/API-only endpoints for Change A — create user, list users, deactivate user,
reactivate user. No UI, no role-change endpoint, no hard delete (all out of scope for this change; see §7).

**This document implements, and does not redesign, the already-approved stack:**
[`docs/specs/user-access-management-spec.md`](user-access-management-spec.md) (product rules),
[`docs/specs/roles-permissions-matrix.md`](roles-permissions-matrix.md) (capability matrix, rows A11–A15),
[`docs/architecture/data-model-users.md`](../architecture/data-model-users.md) (schema, migration `0007`, scoped queries §5),
[`docs/specs/user-access-api-authz.md`](user-access-api-authz.md) (the fuller endpoint design this doc narrows to
exactly the four operations this session's task requires — role-change (§1.3 there) and hard-delete/remove
(§1.5 there) are explicitly deferred, not built here). Where this doc and those disagree on a literal (e.g.
`standard_user` vs. `business_user`), this doc follows `data-model-users.md`'s resolution: the enum value is
`standard_user`.

---

## 0. Grounding — read live from the code before writing this doc

| Fact | File:line |
|---|---|
| Session actor `{ role, businessId, userId }`, minted only from the stored `user` row at login (`auth.js#createSession`), HMAC-signed cookie, `iat`/`exp` enforced server-side | `apps/server/src/auth.js:16-48` |
| `attachAuth(req)` resolves the cookie once per request and sets `req.auth`/`req.actor`; absent/invalid/expired cookie ⇒ no `req.auth` set at all | `apps/server/src/auth.js:89-95` |
| `ROLES = ['operator', 'business_admin']` today — this change adds `'standard_user'` to this array (and to the DB `CHECK`, `db/migrations/0007_user_roles_status.sql`, already specified in `data-model-users.md` §3.3) | `apps/server/src/auth.js:16` |
| Per-resource auth-module pattern — a small, dedicated, unit-testable module the handler calls; no ad-hoc `if (role === …)` in handlers | `apps/server/src/entities/businesses/auth.js:13-41` |
| Operator-only gate enforced **in the controller**, not just hidden client-side (`401` no session, `403` wrong role) | `apps/server/src/settings/controller.js:23-30`, `apps/server/src/settings/auth.js:12` |
| Route mount order: `handleUsers` (session routes) is checked first inside `/api/` dispatch; new entity handlers are added the same way, each returning `true` when it claims the request | `apps/server/src/app.js:158-175` |
| `entities/users/repository.js` today exposes only `findByEmail`/`findById`/`create`, no `SELECT` list, no `UPDATE` — this change adds `listByBusiness`, `updateStatus`, `countActiveAdmins` | `apps/server/src/entities/users/repository.js:1-48` |
| Password hashing: `entities/users/password.js#hash` — scrypt, random 16-byte salt, format `scrypt$<cost>$<saltB64>$<hashB64>`; the only producer of `password_hash` | `apps/server/src/entities/users/password.js:20-25` |
| Error shape convention across the app: `{ error: { code, message } }` | `docs/specs/api-contract.md` §0 |
| `SESSION_SECRET` fail-closed in production (throws at boot if unset when `NODE_ENV=production`) — unchanged, no new secret introduced | `apps/server/src/config.js` |

**Net design shape:** one new resource, `entities/users` extended with an **admin surface** (list/create/deactivate/
reactivate), guarded by a new `entities/users/adminAuth.js` module mirroring `entities/businesses/auth.js`, mounted
under `/api/v1/users` alongside the existing session routes. No change to login/session/logout, to any other
entity's scoping, or to `SESSION_SECRET` handling.

---

## 1. Endpoints

Base path **`/api/v1/users`** — this base is otherwise unused today (session routes are
`/api/v1/login|session|logout`, a different resource); no collision. `businessId` is **always**
`req.auth.businessId` on every route below — never read from request body or query string.

### 1.1 `POST /api/v1/users` — create user

- **Purpose:** a business admin creates a new user (email, role, initial password) in their own business.
- **Authorization predicate:** `req.auth != null && req.auth.role === 'business_admin'`.
- **Request:**
  ```json
  { "email": "new.user@acme.test", "role": "standard_user", "password": "<initial-credential>" }
  ```
  - `role` ∈ `{ "business_admin", "standard_user" }` — server-constructed allowlist (§3). `"operator"`, or any
    other string, is rejected — never silently downgraded or accepted.
  - No `business_id` field is honored. If present and it differs from `req.auth.businessId` ⇒ `403` (§3, guard 2).
    The new row's `business_id` is always `req.auth.businessId`.
  - `password` is plaintext **in transit only**; it is hashed by `password.hash()` inside the controller before
    the repository ever sees it (§5).
- **Response `201`:**
  ```json
  { "user": { "id": "8f2e...-uuid", "business_id": "biz_acme", "role": "standard_user",
              "email": "new.user@acme.test", "status": "active",
              "created_at": 1785300000000, "updated_at": 1785300000000 } }
  ```
  **Never** `password` or `password_hash` in this body, in a log line, or anywhere else.
- **Status codes:**
  | Code | Condition |
  |---|---|
  | `201` | created |
  | `400` | missing/blank `email`, `password`, or `role` |
  | `401` | no/invalid/expired session (`req.auth` absent) |
  | `403` | `req.auth.role !== 'business_admin'` (operator or standard_user), or `role: "operator"` requested, or a foreign `business_id` supplied |
  | `409` | email already registered anywhere on the platform (`idx_user_email` is platform-wide, unchanged) — non-enumerating message |

### 1.2 `GET /api/v1/users` — list users in a business

- **Purpose:** list every user (any status) in the caller's own business.
- **Authorization predicate:** `req.auth != null && req.auth.role === 'business_admin'`.
- **Request:** no body. **Any `?business_id=` query param naming a business other than the caller's own ⇒ `403`.**
  Its absence never means "all businesses" — it is not read at all; scope is always `req.auth.businessId`.
- **Response `200`:**
  ```json
  { "users": [
    { "id": "8f2e...-uuid", "business_id": "biz_acme", "role": "standard_user",
      "email": "new.user@acme.test", "status": "active",
      "created_at": 1785300000000, "updated_at": 1785300000000 },
    { "id": "u_sample_admin", "business_id": "biz_acme", "role": "business_admin",
      "email": "admin@acme.test", "status": "active",
      "created_at": 1700000000000, "updated_at": 1700000000000 }
  ] }
  ```
  `password_hash` is **never** in the `SELECT` list (not stripped after the fact — never fetched).
- **Status codes:** `200` ok · `401` no session · `403` not `business_admin`, or a foreign `business_id` named.

### 1.3 `PATCH /api/v1/users/:id` `{ "status": "deactivated" }` — deactivate

- **Purpose:** deactivate a user in the caller's own business; they can no longer log in and their live session
  (if any) stops working on its next request (§6).
- **Authorization predicate:** `req.auth != null && req.auth.role === 'business_admin'`.
- **Request:** `{ "status": "deactivated" }`. No other field is accepted on this route.
- **Scope:** `UPDATE user SET status='deactivated', ... WHERE id = :id AND business_id = :callerBusinessId AND
  status = 'active'`. A foreign-business `:id` matches **zero rows** ⇒ `404` (existence never confirmed
  cross-tenant, mirroring `businesses/auth.js#canReadId`).
- **Last-admin guardrail:** if the target row's `role = 'business_admin'`, and it is the sole remaining **active**
  `business_admin` in the business, the deactivate is refused with `409 last_admin` — checked and applied inside
  one transaction (§4).
- **Response `200`:**
  ```json
  { "user": { "id": "8f2e...-uuid", "business_id": "biz_acme", "role": "standard_user",
              "email": "new.user@acme.test", "status": "deactivated",
              "created_at": 1785300000000, "updated_at": 1785301000000 } }
  ```
- **Status codes:** `200` ok · `401` no session · `403` not `business_admin` · `404` unknown id or foreign-business
  id (indistinguishable) · `409 last_admin` guardrail tripped.

### 1.4 `PATCH /api/v1/users/:id` `{ "status": "active" }` — reactivate

- **Purpose:** reactivate a previously-deactivated user in the caller's own business; they can log in again with
  their existing password.
- **Authorization predicate:** identical to 1.3 — `req.auth != null && req.auth.role === 'business_admin'`.
- **Request:** `{ "status": "active" }`.
- **Scope:** `UPDATE user SET status='active', ... WHERE id = :id AND business_id = :callerBusinessId AND status =
  'deactivated'`. Same 404-on-foreign-id behavior as 1.3.
- **Guardrail:** none — reactivating only ever increases the active-admin count.
- **Response `200`:** same shape as 1.3, `status: "active"`.
- **Status codes:** `200` ok · `401` no session · `403` not `business_admin` · `404` unknown id or foreign-business id.

**Route summary**

| # | Method | Path | Body | Role required | Purpose |
|---|---|---|---|---|---|
| 1.1 | POST | `/api/v1/users` | `{email, role, password}` | `business_admin` | Create user in own business |
| 1.2 | GET | `/api/v1/users` | — | `business_admin` | List users in own business |
| 1.3 | PATCH | `/api/v1/users/:id` | `{status:"deactivated"}` | `business_admin` | Deactivate |
| 1.4 | PATCH | `/api/v1/users/:id` | `{status:"active"}` | `business_admin` | Reactivate |

`operator` and `standard_user` get `403` on all four — see §2. This mirrors `roles-permissions-matrix.md` rows
A11/A12/A14 (list/create/deactivate) and its A14 reactivate note.

---

## 2. Authorization guard — deny-by-default tenancy

### 2.1 New module: `apps/server/src/entities/users/adminAuth.js`

Mirrors `entities/businesses/auth.js` exactly — a small, dedicated module the handlers call; **no inline
`if (role === …)` in the handlers.**

```js
// role gate — the ONLY role permitted on this resource.
function isBusinessAdmin(auth) { return auth?.role === 'business_admin'; }

// tenancy anchor — ALWAYS the session's own business, never client input.
function scopeBusinessId(auth) { return auth.businessId; }

// server-constructed allowlist for the `role` field on create. Never includes 'operator'.
function assignableRoles() { return ['business_admin', 'standard_user']; }

module.exports = { isBusinessAdmin, scopeBusinessId, assignableRoles };
```

`operator` is intentionally **not** granted here: this change adds no operator-facing cross-business roster
(matrix row A11, "not required"). An operator hitting any `/api/v1/users*` route gets `403`, identically to a
`standard_user`.

### 2.2 Check order — every one of the four handlers runs this exact sequence

**Capability before tenancy.** The role check denies before any business-scope resolution, so a `standard_user`
gets `403` even against their **own** business — "it's my own business" is never a workaround.

```
1. if (!req.auth)                    → 401 unauthorized
2. if (!isBusinessAdmin(req.auth))   → 403 forbidden      // standard_user AND operator land here
3. businessId = scopeBusinessId(req.auth)                 // = req.auth.businessId, always
4. if request carries a business_id (body/query) and it !== businessId → 403 forbidden
5. build the query with WHERE business_id = businessId    // deny-by-default at the query layer
```

### 2.3 Where this lives, so it cannot be bypassed per-route

- **Single choke point:** `req.auth` is populated once, upstream, by `auth.attachAuth` at `app.js` request-dispatch
  time — the same resolver every existing entity trusts. The users-admin handler never re-parses the cookie and
  never accepts a role/business from a header (no `x-role`/`x-business-id` dev shim on this resource — that
  pattern exists on the legacy `microEntrepreneurs/auth.js` header shim and must **not** be copied here).
- **Steps 1–4 live in `entities/users/adminController.js`**, calling `adminAuth.js` — the same "controller
  enforces, not the client" discipline `settings/controller.js:23-30` already uses for the operator gate. A
  reviewer checks the guard in two files: `adminAuth.js` and the four handler entry points in
  `adminController.js`.
- **Step 5 is structurally backed by the DB:** every write is `WHERE id = ? AND business_id = ?` (data-model §5),
  so even a handler bug that let a foreign `:id` through mutates **zero rows**, not a foreign row. The
  `(role, business_id)` `CHECK` constraint (`db/migrations/0007_user_roles_status.sql`) is the final backstop — a
  `business_admin`/`standard_user` row can never be written with a `NULL`/foreign scope.
- **Absent scope ⇒ deny, never "all":** `scopeBusinessId` returns the session's concrete `businessId`. A
  `business_admin` session is always pinned to exactly one business at mint time (`auth.js#createSession`), so
  there is no "unpinned business admin" state. If `req.auth.businessId` were ever falsy, the request must `403`,
  never fall back to an unfiltered `SELECT`/`UPDATE` — the same invariant `resolveScopeBusinessId`
  (`apps/server/src/agent/router.js`) enforces for the agent routes.

---

## 3. No-privilege-escalation guards

Two independent, fail-closed checks. Neither relies on the client omitting a field.

**Guard 1 — role allowlist (no escalation to operator, no self-elevation above caller's own role).**
`assignableRoles()` is constructed **by the server**, not derived from the request, and is used on create (1.1):

```
if (!assignableRoles().includes(body.role)) → 400 (or 403 — build's choice; either is acceptable as long as
                                                     'operator' can never pass)
```

**Allowed `actor_role → creatable_roles` matrix** (the entire matrix — every role not listed creates nothing):

| Actor role | Can create... | Cannot create |
|---|---|---|
| `business_admin` | `business_admin`, `standard_user` (both **in the actor's own business only** — see Guard 2) | `operator` (always refused — table below), and nothing in another business |
| `standard_user` | *(nothing — fails at §2.2 step 2, before role is even inspected)* | everything |
| `operator` | *(nothing on this resource — fails at §2.2 step 2)* | everything on `/api/v1/users*` |

A `business_admin` therefore can never cause any user to hold `operator`, from any payload shape, and can never
grant a role that does not exist in `assignableRoles()` — which is capped at their own tier (`business_admin`) and
below (`standard_user`); there is no role above `business_admin` for them to reach for on this surface at all,
since `operator` is excluded by construction rather than by a "role >= actor's role" comparison. Defense-in-depth
backstop: `CHECK (role IN ('operator','business_admin','standard_user'))` at the DB blocks a bad literal even if a
future code path forgot the allowlist — but the allowlist is the primary control and must be present in the
handler regardless.

**Guard 2 — no cross-business targeting.** `business_id` is never read from client input on any of the four
routes (§1, §2.2 step 4). A request carrying a `business_id` that differs from `req.auth.businessId` (body on
create, query on list) gets `403` — never silently ignored, never silently redirected to the caller's own
business. Because the create `INSERT` binds `business_id = req.auth.businessId` and the reject happens **before**
the write, no row is ever written under a foreign business, even on a refused call.

**Guard 3 (structural, not a separate code check) — no self-elevation by a standard user.** Enforced by the
capability-before-tenancy order in §2.2: a `standard_user` fails `isBusinessAdmin` at step 2 for all four routes,
including any that would touch their own account — there is no role-assignment surface a standard user can reach.

---

## 4. Last-admin guardrail

A deactivate (1.3) that would leave a business with **zero active `business_admin`s** is refused with
`409 last_admin` — blocked, never partially applied.

- **Where:** inside `entities/users/adminController.js`'s deactivate handler, in the **same transaction** as the
  `UPDATE` (read-count-then-write under one transaction, so a concurrent second deactivate cannot race past it).
- **Count query:** `SELECT COUNT(*) FROM user WHERE business_id = :callerBusinessId AND role = 'business_admin'
  AND status = 'active'`, backed by `idx_user_business_id_role` (`data-model-users.md` §1.5, §4). If the target
  is itself the sole remaining active admin (count would drop to 0), refuse before writing.
- **Application-layer, not a DB trigger** — an aggregate rule is clearer and testable in a guarded function than
  in opaque DDL; the DB `CHECK`s enforce per-row invariants, this enforces a per-business aggregate one.
- Not reachable via 1.4 (reactivate) — reactivating only ever increases the active-admin count, so no guardrail
  check runs on that path.

---

## 5. Password handling on create

- **Only** `entities/users/password.js#hash(plaintext)` ever produces a `password_hash` — reused, not
  reinvented. The create handler (1.1) calls `password.hash(body.password)` and passes the **result** to
  `repository.create({ ..., passwordHash })`; the repository never sees plaintext.
- **Never returned:** the 1.1 `201` response (and every list/patch response) omits both `password` and
  `password_hash` — the repository's `SELECT`/`INSERT ... RETURNING`-equivalent read never includes the column
  in a response-bound query.
- **Never logged:** no `console.log`/error-path logging of `req.body` on this route (a bug that logs the raw
  body would leak the plaintext password — the handler must log only non-secret fields, e.g. `email`/`role`, if
  it logs anything at all).
- **Fail-closed on `SESSION_SECRET`:** unchanged from today (`config.js`) — this change introduces no new secret
  and no new signing path; login continues to depend on the same fail-closed `sessionSecret()`.

---

## 6. Live-session interaction (deactivate takes effect promptly)

Sessions are stateless signed cookies with a 7-day TTL and no server-side revocation list. Per-request, after
`resolveActor` returns an actor, `attachAuth` looks up the user row by `actor.userId` and drops the session
(treated as unauthenticated — `401` on protected routes, `{actor:null}` on `/session`) if the row is missing or
`status !== 'active'`. Consequence: a deactivated user's **existing** session stops working on their **next**
request — deactivation is not a 7-day-delayed no-op. The **login gate is independent and mandatory regardless**:
`findByEmail` filters `status = 'active'`, so a deactivated user can never start a **new** session even if the
per-request check above were skipped.

---

## 7. Explicitly out of scope for this doc/change

- **Role change** (`PATCH /api/v1/users/:id { role: ... }`) — specified in the fuller design
  (`user-access-api-authz.md` §1.3) but not required by this session's acceptance criteria; not built here.
- **Hard delete / "remove"** (`DELETE /api/v1/users/:id`) — same fuller design (§1.5), same non-requirement;
  deactivate is the only removal mechanism this change ships.
- **Frontend/UI** — the "Team" screen (`docs/product/changes/DESIGN-CHANGE.md`) is an explicit follow-up; nothing here renders.
- **Operator provisioning of a business's first admin** — unaffected, unchanged existing path.

---

## 8. Acceptance-criteria → concrete request/response mapping

**AC1 — a business admin creates a `standard_user` in their business, the user appears in the list, and the new
user can log in.**

```
# as business_admin session cookie for biz_acme
POST /api/v1/users
{ "email": "teammate@acme.test", "role": "standard_user", "password": "Tr0ub4dor&3" }
→ 201 { "user": { "id": "…", "business_id": "biz_acme", "role": "standard_user",
                   "email": "teammate@acme.test", "status": "active", "created_at": …, "updated_at": … } }

GET /api/v1/users
→ 200 { "users": [ …, { "id": "…", "email": "teammate@acme.test", "role": "standard_user",
                          "status": "active", … } ] }

# as the new user
POST /api/v1/login
{ "email": "teammate@acme.test", "password": "Tr0ub4dor&3" }
→ 200 { "actor": { "role": "standard_user", "businessId": "biz_acme", "userId": "…" } }
```

**AC2 — a business admin creating or listing users in another business is refused.**

```
# as business_admin for biz_acme, targeting biz_other
GET /api/v1/users?business_id=biz_other
→ 403 { "error": { "code": "forbidden", "message": "…" } }

POST /api/v1/users
{ "email": "x@other.test", "role": "standard_user", "password": "…", "business_id": "biz_other" }
→ 403 { "error": { "code": "forbidden", "message": "…" } }   // business_id field ignored-then-rejected, row never written
```

**AC3 — a business admin creating an operator is refused.**

```
POST /api/v1/users
{ "email": "wannabe-operator@acme.test", "role": "operator", "password": "…" }
→ 400 { "error": { "code": "invalid_role", "message": "…" } }   // never 201, never silently downgraded
```

**AC4 — deactivate / reactivate round-trip, no regression to login/session/Plans/Dashboard.**

```
PATCH /api/v1/users/{teammate_id}
{ "status": "deactivated" }
→ 200 { "user": { …, "status": "deactivated", … } }

# teammate's existing session, next request
GET /api/v1/session   (teammate's cookie)
→ 200 { "actor": null }                      // dropped per §6

# teammate attempts login again
POST /api/v1/login  { "email": "teammate@acme.test", "password": "Tr0ub4dor&3" }
→ 401 { "error": { "code": "invalid_credentials", "message": "…" } }

PATCH /api/v1/users/{teammate_id}
{ "status": "active" }
→ 200 { "user": { …, "status": "active", … } }

POST /api/v1/login  { "email": "teammate@acme.test", "password": "Tr0ub4dor&3" }
→ 200 { "actor": { "role": "standard_user", "businessId": "biz_acme", "userId": "…" } }
```

No route above touches `/api/v1/businesses*`, `/api/v1/agent/*` (Plans), `/api/v1/dashboard*`, or the LLM
`/api/v1/settings*` resource — this change adds one new resource and widens `ROLES`/the `user` table schema; it
does not modify any existing handler, so those surfaces are unaffected by construction, not by re-verification in
this doc (runtime confirmation of "no regression" is the build/test step, not this design doc — see STATUS).

---

**STATUS**

- **Proven (read directly, before writing this doc, 2026-07-29):** `apps/server/src/auth.js` (session mint/resolve/
  attach, `ROLES`), `apps/server/src/app.js` (mount order, `attachAuth`/`handleUsers` dispatch), `apps/server/src/entities/
  users/{repository,controller,http,password}.js` (existing session surface + hashing + current repository
  surface — confirmed no list/deactivate/reactivate exists yet), `apps/server/src/entities/businesses/auth.js` (the
  per-resource auth pattern this reuses), `apps/server/src/settings/{auth,controller}.js` (operator gate enforced in
  the controller, the pattern this mirrors), `docs/specs/api-contract.md` (error-shape convention), and the approved
  design chain — `docs/architecture/data-model-users.md`, `docs/specs/user-access-api-authz.md`, `docs/specs/roles-permissions-matrix.md`
  — confirmed consistent with this doc's four endpoints; no redesign introduced.
- **Unproven:** No code was written or run in this session. This is a design/spec document — the endpoints, the
  `adminAuth.js` guard, the `adminController.js` handlers, `db/migrations/0007_user_roles_status.sql`, the
  `attachAuth` active-user check, and the four repository functions listed in §0 do not exist in the codebase yet.
  The request/response examples in §8 are the specification the build must satisfy, not observed runtime
  behavior — they were not executed against a running server or database in this session.
- **Open questions:** none security-relevant. (1) Whether 1.1's `201` should echo the admin-typed plaintext
  password once for manual handoff is a UX choice for the (separate) UI follow-up — this doc's response shape
  in §1.1 omits it, which is the safe default either way. (2) Role-change and hard-delete (§7) remain specified
  in `user-access-api-authz.md` if a later change wants them — deliberately not built here to keep this change
  tight, per the task's explicit scope of exactly create/list/deactivate/reactivate.
