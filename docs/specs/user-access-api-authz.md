# User & Access — API & Authorization Design

**Owner:** Architecture · **Status:** Draft v1 — build-facing design for the single build agent and the security reviewer
**Date:** 2026-07-29
**Type:** API + authorization design for the CHANGE described in
[`docs/specs/user-access-management-spec.md`](user-access-management-spec.md) (what must be true) and
[`docs/architecture/user-access-data-model.md`](../architecture/user-access-data-model.md) (schema/migration). This document is the
**endpoint + guard layer** those two deliberately left unspecified: route shapes, the deny-by-default
authorization module, the privilege-escalation checks, session handling, and per-role Settings gating.
Build as **one agent, one PR**; expect a **security review** before merge.

**Do not restate here:** the schema/migration (`user-access-data-model.md` §1–§3 — `0007_user_roles_status.sql`,
the `status` column, the role/`business_id` CHECK), the role/permission intent
(`user-access-management-spec.md` §1–§4), or the full curl scenarios
(`acceptance-security-scenarios.md`). This doc consumes all three.

---

## 0. Grounding — read directly from the code, cited, not assumed

| Fact this design builds on | File:line |
|---|---|
| Session actor is `{ role, businessId, userId }`, minted **only** from the stored `user` row at login, HMAC-signed cookie, `iat`/`exp` enforced server-side | `apps/server/src/auth.js:28-48`, `apps/server/src/entities/users/controller.js:44-54` |
| `attachAuth(req)` resolves the cookie once per request and sets `req.auth`/`req.actor`; **absent/invalid/expired ⇒ no `req.auth`** (downstream returns 401) | `apps/server/src/auth.js:89-95`, `apps/server/src/app.js:143` |
| `ROLES = ['operator', 'business_admin']` today — the build widens the DB CHECK to add `standard_user` (data-model §1.5) and must add `'standard_user'` to this array | `apps/server/src/auth.js:16` |
| Deny-by-default scope resolver: present+member→allow, present+not-member→`403 forbidden`, absent+pinned→own, absent+unpinned(operator)→`403 business_scope_required`, **never "all"** | `apps/server/src/agent/router.js:77-92` |
| Per-resource auth module pattern (`isOperator`/`isAdminOwn`/`listScopeBusinessId`/`canReadId`) — a small, testable module, no ad-hoc checks in handlers | `apps/server/src/entities/businesses/auth.js:13-41` |
| Settings LLM routes are operator-only, enforced **in the controller** (`401` if no auth, `403` if not operator) — not merely hidden in nav | `apps/server/src/settings/controller.js:26-30`, `apps/server/src/settings/auth.js:12` |
| Router mount order in the assembled app; each handler returns `true` when it claims the request | `apps/server/src/app.js:150-172` |
| Nav gating today: Settings link rendered only `when resolved.role === 'operator'` | `apps/web/src/app/AppShell.tsx:85-89` |
| Password hashing (`scrypt`, salted, constant-time verify, dummy-salt timing burn) — the **only** producer of a `password_hash` | `apps/server/src/entities/users/password.js`, referenced `entities/users/repository.js:34-45` |
| `SESSION_SECRET` fail-closed in production (throws at boot if unset when `NODE_ENV=production`); dev fallback documented | `apps/server/src/config.js:29-38` |

**Net design shape:** add **one new resource** — a users-management surface under `/api/v1/users` — served by a
new handler in the `entities/users` module, gated by a new `entities/users/auth.js` that mirrors
`entities/businesses/auth.js` exactly. Reuse `password.hash` for credentials, `resolveActor`/`attachAuth` for
session, and the existing "controller enforces, nav only hints" discipline. No change to
`resolveScopeBusinessId`, the cookie scheme, or any existing entity's scoping.

---

## 1. Endpoints — user management

All under base **`/api/v1/users`**. This base is unused today (the session routes are `/api/v1/login|session|logout`,
served by a different handler — `app.js:151`), so there is no path collision. Served by a new
`users.createAdminHandler(db)` mounted in the entity-router chain (§6.3). Every route below is **`business_admin`-only**;
`operator` and `standard_user` both get `403` (§2, §3). `businessId` is **always** `req.auth.businessId` — never read
from body or query on any of these routes.

Wire conventions match the rest of the app: JSON bodies, error shape `{ error: { code, message } }`
(`api-contract §0.6`), `req.auth` already resolved upstream by `attachAuth`.

### 1.1 List users — `GET /api/v1/users`

- **Required role:** `business_admin`.
- **Request:** no body. **Any `?business_id=` query param naming a business other than the caller's own ⇒ `403`**
  (§3, escalation guard 2); the param is never used to widen scope, and its **absence never means "all."**
- **Response `200`:**
  ```json
  { "users": [
    { "id": "u_…", "email": "ops@acme.test", "role": "standard_user",
      "status": "active", "created_at": 1730000000000, "updated_at": 1730000000000 }
  ] }
  ```
- **`password_hash` is never in the `SELECT` list** (data-model §5) — not stripped after the fact, never fetched.
- Query shape (data-model §5): `SELECT id, email, role, status, created_at, updated_at FROM user WHERE business_id = :callerBusinessId`.

### 1.2 Invite / create user — `POST /api/v1/users`

- **Required role:** `business_admin`.
- **Request:**
  ```json
  { "email": "new.user@acme.test", "password": "<initial-credential>", "role": "standard_user" }
  ```
  - `role` ∈ `{ "business_admin", "standard_user" }` — **allowlist constructed server-side** (§3, guard 1). Any other
    value, including `"operator"`, ⇒ `422 invalid_role` (or `403` — see §3); never silently downgraded or accepted.
  - **No `business_id` field is honored.** If present and ≠ caller's own ⇒ `403` (§3, guard 2). The new row's
    `business_id` is always `req.auth.businessId`.
  - `password` is hashed by `password.hash` **inside the create controller** before it touches the repository
    (§5); the plaintext is never logged, stored, or returned.
- **Response `201`:**
  ```json
  { "user": { "id": "u_…", "email": "new.user@acme.test", "role": "standard_user",
              "status": "active", "created_at": 1730000000000 } }
  ```
  **No `password` and no `password_hash` in the response body** (spec §3.1). Whether the initial credential is
  echoed once for the admin to relay is an open UX question (§8) — if so, echo the **plaintext the admin just typed**,
  never a stored/derived value, and never persist or log it.
- **Errors:** duplicate email anywhere on the platform ⇒ `409 email_taken` with a **non-enumerating** message
  (the `idx_user_email` unique index is platform-wide, data-model §2); missing/blank `email`/`password`/`role` ⇒ `422`.

### 1.3 Update role / reactivate — `PATCH /api/v1/users/:id`

- **Required role:** `business_admin`.
- **Request:** `{ "role": "business_admin" }` and/or `{ "status": "active" }` (reactivate). Same role allowlist as create;
  `"operator"` ⇒ `422`/`403`. `business_id` is never patchable.
- **Scope:** the `UPDATE … WHERE id = :id AND business_id = :callerBusinessId` predicate (data-model §5) means a
  foreign-business `:id` matches **zero rows** → treated as `404 not_found` (existence never confirmed cross-tenant,
  mirroring `businesses/auth.js` `canReadId`).
- **Last-admin guardrail (§4):** a role change that would downgrade the last active `business_admin` to
  `standard_user` ⇒ `409 last_admin` — refused, not partially applied.
- **Response `200`:** the updated user (same shape as 1.1, no hash).

### 1.4 Deactivate — `PATCH /api/v1/users/:id` `{ "status": "deactivated" }`

- **Required role:** `business_admin`. Same scoped `UPDATE` as 1.3.
- **Effect:** `status = 'deactivated'`. A deactivated user's next **login** fails with the same `401 invalid_credentials`
  as wrong-password (data-model §1.3; login gate filters `status = 'active'`). Live sessions: see §5.2.
- **Last-admin guardrail (§4):** refused with `409 last_admin` if it would drop the business to zero active admins.

### 1.5 Remove — `DELETE /api/v1/users/:id`

- **Required role:** `business_admin`. **"Remove" is permanent deactivation, not a hard `DELETE FROM user`**
  (data-model §1.3 resolves this: audit columns `created_by`/`updated_by` reference `user.id` by value with no FK —
  a hard delete would orphan them). Same DB write as 1.4 (`status = 'deactivated'`), same last-admin guardrail,
  same scoped `WHERE id = ? AND business_id = ?`.
- **Response `200 { "ok": true }`.** Deactivate vs. remove are the same DB operation; any UI distinction is a
  list-filter choice, not a second code path (data-model §6 open question 1).

**Route summary**

| # | Method | Path | Role | Purpose |
|---|---|---|---|---|
| 1.1 | GET | `/api/v1/users` | `business_admin` | List users in caller's business |
| 1.2 | POST | `/api/v1/users` | `business_admin` | Create/invite user (role ∈ {admin, standard}) |
| 1.3 | PATCH | `/api/v1/users/:id` | `business_admin` | Change role / reactivate |
| 1.4 | PATCH | `/api/v1/users/:id` `{status:deactivated}` | `business_admin` | Deactivate |
| 1.5 | DELETE | `/api/v1/users/:id` | `business_admin` | Remove (= permanent deactivate) |

---

## 2. Authorization guard — deny-by-default tenancy, enforced in one place

### 2.1 The new module: `apps/server/src/entities/users/auth.js`

Mirrors `entities/businesses/auth.js` (`auth.js:13-41`) exactly — a small, dedicated, unit-testable module that
handlers call; **no ad-hoc `if (role === …)` in the handlers themselves.** It exposes:

```js
// role gate — the ONLY role permitted on the users-management resource.
function isUserAdmin(auth)        { return auth?.role === 'business_admin'; }

// tenancy anchor — ALWAYS the session's own business, never client input.
function scopeBusinessId(auth)    { return auth.businessId; }   // a concrete string for a business_admin

// server-constructed role allowlist for create / role-change (never includes 'operator').
function assignableRoles(/*auth*/) { return ['business_admin', 'standard_user']; }
```

Note: `operator` is intentionally **not** granted here — this change adds no operator-facing cross-business roster
(spec §1, matrix A11 "❌ not required"). An operator hitting `/api/v1/users` gets `403`, exactly like a standard user.

### 2.2 The check order every handler follows — capability before tenancy

Each of the five handlers runs this exact sequence. **Order matters:** the capability check denies **before** any
tenancy resolution, so a standard user gets `403` even against their **own** business ("it's my own business" is
never a workaround — spec §3.3, security rule 4).

```
1. if (!req.auth)            → 401 unauthorized        // attachAuth attached nothing
2. if (!isUserAdmin(auth))   → 403 forbidden           // standard_user AND operator land here
3. businessId = scopeBusinessId(auth)                  // = req.auth.businessId, ALWAYS
4. if client sent a business_id (body/query) && it !== businessId → 403 forbidden   // never widen, never redirect
5. build the query with WHERE business_id = businessId // deny-by-default at the query layer (data-model §5)
```

### 2.3 Where this is checked so it cannot be bypassed per-route

- **Single choke point per request:** `req.auth` is populated once, upstream, by `auth.attachAuth` in
  `app.js:143` — the same resolver every existing entity trusts. The users handler reads `req.auth`; it never
  re-parses the cookie or accepts a role/business from headers or body. There is **no** `x-role`/`x-business-id` dev
  shim on this resource (unlike the older `microEntrepreneurs/auth.js:17-30` header shim — that predates real login
  and must **not** be copied here).
- **Steps 1–4 live in the handler and delegate to `users/auth.js`** — the same "controller enforces, not the client"
  discipline `settings/controller.js:26-30` already uses for the operator gate. A security reviewer checks the guard
  in **one file** (`users/auth.js` + the five handler entry points), not scattered per route.
- **Step 5 is enforced structurally by the DB:** every query is `WHERE business_id = :callerBusinessId`
  (data-model §5), and writes use `WHERE id = ? AND business_id = ?`, so even a handler bug that let a foreign `:id`
  through mutates **zero rows** rather than a foreign row. The `(role, business_id)` CHECK constraint
  (data-model §1.2) is the final backstop: a `business_admin` row can never be written with a `NULL`/foreign scope.
- **Absent scope ⇒ deny, never "all":** `scopeBusinessId` returns the session's concrete `businessId`. A
  `business_admin` session is always pinned to exactly one business at mint time (`auth.js:30,37`), so there is no
  "unpinned business admin" state; if `req.auth.businessId` were ever falsy the query has no scope and the request
  must `403`, never fall back to an unfiltered `SELECT`. This is the same invariant `resolveScopeBusinessId`
  (`router.js:87-91`) enforces for the agent routes — restated here for the users resource.

---

## 3. Privilege-escalation guards — server-side, explicit

Three independent checks, each fail-closed. None relies on the client omitting a field.

**Guard 1 — role allowlist (no escalation to operator).** The set of assignable roles is **constructed by the
server** (`assignableRoles()` in §2.1), not derived from the request. On create (1.2) and role change (1.3):

```
if (!assignableRoles().includes(body.role)) → 422 invalid_role   // 'operator' can never pass
```

A `business_admin` therefore can never cause any user to hold `operator`, from any payload shape (spec rule 3).
Defense-in-depth backstop: the `CHECK (role IN ('operator','business_admin','standard_user'))` constraint
(data-model §1.5) blocks a bad value at the DB even if a new code path forgot the allowlist — but the allowlist is
the **primary** control and must be present in the handler regardless.

**Guard 2 — no cross-business targeting.** `business_id` is **never** read from client input on any users route
(§1, §2.2 step 4). If a request nonetheless carries a `business_id` (body or query) that differs from
`req.auth.businessId`, the handler returns `403 forbidden` — it is **never** silently ignored, silently redirected to
the caller's own business, or partially served (spec §3.4, rule 2). Symmetric across list and create. Because the
create `INSERT` binds `business_id = req.auth.businessId` and reject happens **before** the write, no row is ever
written under a foreign business even on a refused call.

**Guard 3 — no self-elevation for standard users.** Enforced by the capability-before-tenancy order (§2.2): a
`standard_user` fails the `isUserAdmin` check at step 2 for **every** users route, including any that would touch
their own account — so there is no role-assignment surface a standard user can reach at all (spec rule 4).

---

## 4. Last-admin guardrail

Any deactivate (1.4), remove (1.5), or role-downgrade (1.3) that would leave a business with **zero active
`business_admin`s** is refused with `409 last_admin` — blocked, never partially applied (spec §3.7, rule 7).

- **Where:** in the deactivate/remove/role-change handler, **inside the same transaction** as the mutation
  (read-count-then-write under one transaction so a concurrent second request cannot race past it — data-model §2).
- **The count query:** `SELECT COUNT(*) FROM user WHERE business_id = :callerBusinessId AND role = 'business_admin'
  AND status = 'active'`, backed by `idx_user_business_id_role` (data-model §2). If the target of the action is
  itself the sole remaining active admin (i.e. count would drop to 0), refuse.
- **Deliberately application-layer, not a DB trigger** (data-model §2) — an aggregate rule is clearer and more
  testable in a guarded function than in opaque DDL. UI may pre-check for convenience, but the server refusal is the
  authority.

---

## 5. Session handling

### 5.1 `SESSION_SECRET` fail-closed in production — unchanged, do not weaken

Already enforced in `config.js:29-38`: `sessionSecret()` throws at boot when `NODE_ENV=production` and
`SESSION_SECRET` is unset, and returns the documented dev fallback otherwise. **This change introduces no second
secret, no new signing path, and no bypass** (spec rule 6). All new session reads go through the existing
`auth.resolveActor`/`attachAuth`; all new cookies (none are added — login is unchanged) would go through
`auth.createSession`. `.env.example` already lists `SESSION_SECRET`; no new var is required.

### 5.2 Deactivation vs. the live-session window — explicit decision

Sessions are stateless signed cookies with a 7-day TTL and no server-side revocation list (`auth.js:17,79`). The spec
(§3.7, open question 2) requires an explicit choice, not silence. **Decision — enforce promptly via a per-request
active-user check:**

- In `attachAuth` (`auth.js:89-95`), after `resolveActor` returns an actor, **look up the user row by
  `actor.userId` (PK) and drop the session (treat as unauthenticated → the caller sees 401 on protected routes,
  `{actor:null}` on `/session`) if the row is missing or `status !== 'active'`.** This is one indexed PK read per
  authenticated request against the already-open `db` handle.
- Consequence: a deactivated or removed user's **existing** session stops working on their **next** request — access
  does not effectively continue (spec §3.7). This also lets a **role change** take effect live if the check re-reads
  `role`/`business_id` from the row (recommended; keeps the cookie as identity + signature, the DB row as the
  authority). 
- **Cost / tradeoff, stated plainly:** this adds a DB read to the authenticated hot path that does not exist today.
  It is the one net-new touch to `attachAuth`. Accepted because it is a single PK lookup on a local SQLite DB and it
  is the only mechanism that closes the live-session gap without building a full revocation store (which the spec
  §5 explicitly scopes out). **Fallback if the build must stay strictly minimal:** skip the per-request check and
  document the up-to-7-day residual window as an accepted risk — spec §3.7 permits that **only if documented**. The
  build must pick one and say which; this doc recommends the per-request check.
- Either way, the **login gate is mandatory and independent:** `entities/users/repository.js#findByEmail` must
  filter `status = 'active'` (data-model §1.3) so a deactivated user can never start a **new** session.

### 5.3 Where password hashing happens on create / invite

- **Only** `entities/users/password.js#hash` ever produces a `password_hash` (data-model §4) — reused, not
  reinvented. The create handler (1.2) calls `password.hash(plaintext)` and passes the **result** to
  `repository.create({ …, passwordHash })`; `repository.create` already refuses to run without a `passwordHash` and
  never sees plaintext (`repository.js:34-45`).
- No plaintext is logged (no `console.log` of the body), stored (only `password_hash` column), or returned (1.2
  response omits both fields) — spec rule 5.

---

## 6. Settings gating per role — no silently-missing tab

The concrete gap this closes: today a `business_admin` has **no** Settings nav entry and every `/settings/llm` route
`403`s them (`AppShell.tsx:85`, `settings/controller.js:29`). After this change every role has a coherent Settings
experience, and none has a dead/missing tab.

| Role | Settings nav entry | Behind it | LLM Provider controls |
|---|---|---|---|
| `operator` | shown (unchanged) | LLM Provider (existing screen, untouched) | ✅ yes |
| `business_admin` | shown — **new** | **Team / Users** (§1 surface) | ❌ never rendered, `403` server-side |
| `standard_user` | **not shown** | — | ❌ `403` |

### 6.1 Server side (authoritative)

- LLM routes (`/api/v1/settings/llm*`) stay **operator-only**, enforced in `settings/controller.js:26-30` —
  **unchanged**. A `business_admin` or `standard_user` calling them still gets `403` (spec §3.5).
- Users routes (`/api/v1/users*`) are **`business_admin`-only** (§2). Operator and standard user get `403`.
- The two surfaces are disjoint: the Team/Users screen calls only `/api/v1/users*`, never `/settings/llm*`, so a
  business admin's Settings screen shows no LLM content and raises no `403` in normal use (spec §3.6).

### 6.2 Client side (defense-in-depth only, never the sole control)

In `AppShell.tsx`, extend the nav gate (currently `resolved.role === 'operator'` at line 85):

- Render the **Settings** nav link for `operator` **and** `business_admin` (not `standard_user`).
- Route `/settings` renders `SettingsApp` (LLM) for `operator`, and the **Team/Users** screen for `business_admin`.
- Direct navigation by a `standard_user` to `/settings` or the Team URL renders nothing actionable (redirect to
  `/dashboard`, matching the existing `<Route path="*" … Navigate to="/dashboard">` fallback at line 128) — and the
  server `403`s the underlying calls regardless (spec §3.3: direct URL never yields a working management UI).
- Add stable `data-testid`s (e.g. `nav-settings` already exists; add `nav-team`/`users-table`/`invite-user`) for the
  e2e specs.

Nav visibility is **defense-in-depth**; §2/§3/§6.1 server checks are the real controls (spec rule 8).

---

## 7. Route-by-route authorization table

`business_id` column = *where the effective business scope comes from*. **Client-supplied `business_id` is honored on
zero of these rows** — it is either ignored-and-derived-from-session or an outright `403` when it conflicts.

| Route | operator | business_admin | standard_user | anon | Scope source | Key guard |
|---|:--:|:--:|:--:|:--:|---|---|
| `GET /api/v1/users` | 403 | ✅ own biz | 403 | 401 | `req.auth.businessId` | cap-before-tenancy (§2.2); foreign `?business_id`→403 |
| `POST /api/v1/users` | 403 | ✅ own biz | 403 | 401 | `req.auth.businessId` on new row | role allowlist (§3 g1); foreign `business_id`→403 (g2); hash on create (§5.3) |
| `PATCH /api/v1/users/:id` | 403 | ✅ own biz | 403 | 401 | `WHERE id=? AND business_id=?` | role allowlist; last-admin (§4); foreign id→404 |
| `DELETE /api/v1/users/:id` | 403 | ✅ own biz | 403 | 401 | `WHERE id=? AND business_id=?` | soft-deactivate; last-admin (§4); foreign id→404 |
| `POST /api/v1/login` | ✅ | ✅ | ✅ | ✅ (pre-auth) | from stored row only | unchanged; login gate filters `status='active'` (§5.2) |
| `GET /api/v1/session` | ✅ | ✅ | ✅ | ✅→`{actor:null}` | self | unchanged; now reflects active-user check (§5.2) |
| `POST /api/v1/logout` | ✅ | ✅ | ✅ | ✅ | self | unchanged |
| `GET/PUT/DELETE /api/v1/settings/llm*` | ✅ | 403 | 403 | 401 | platform (not business) | operator gate `settings/controller.js:29` — **unchanged** |
| Dashboard / Entities / Goals / Achievements / Plans / Bulk | ✅ explicit biz | ✅ own biz | ✅ own biz (= admin) | 401 | existing resolvers | **unchanged** — standard_user identical to admin here (spec §2) |

"✅ own biz" for `standard_user` on the business features is the whole point of the role: identical day-to-day
surface to `business_admin`, minus only the four users-management rows and the operator-only LLM settings.

---

## 8. Sequencing — one short build session, with split points

Ordered so each step compiles/tests green before the next; the first natural split point is marked.

1. **Migration + role constant** (schema foundation).
   `db/migrations/0007_user_roles_status.sql` (data-model §3.3 — copy verbatim), add `'standard_user'` to
   `ROLES` in `auth.js:16`, and update the migration-runner file-list assertion
   (`db/migrations/tests/migration-runner.test.js:11-21` — data-model §3.5). *Verify:* `npm test` migrations green.
2. **Repository additions.** In `entities/users/repository.js`: `listByBusiness(db, businessId)` (no `password_hash`
   in `SELECT`), `updateStatus`/`updateRole` (scoped `WHERE id=? AND business_id=?`), `countActiveAdmins(db, businessId)`,
   and add `status='active'` filter to `findByEmail` (login gate, §5.2). Unit-test each.
3. **Auth guard.** `entities/users/auth.js` (§2.1) + unit tests (mirror `businesses/__tests__/`).
4. **Controller + handler.** `entities/users/adminController.js` (the five handlers, §1, guards §3, guardrail §4,
   hashing §5.3) and a `createAdminHandler(db)` in `entities/users/http.js`; export from `entities/users/index.js`.
   Mount in `app.js` in the entity chain (`if (p.startsWith('/api/v1/users')) { if (await handleUserAdmin(req,res)) return; }`)
   — after `handleUsers` (session routes) so login/session/logout are unaffected. Controller unit + http tests.

   **— SPLIT POINT — server is complete and testable via curl here.** If the session runs short, ship steps 1–4
   (backend + tests) as a reviewable unit; the UI (5–7) is a clean follow-on that changes no server behavior.

5. **Live-session check.** Add the per-request active-user lookup to `attachAuth` (§5.2). *Verify:* deactivate a
   user, confirm their existing session 401s on next request; confirm operator/admin sessions unaffected.
6. **Frontend.** Nav gate in `AppShell.tsx` (§6.2) + a Team/Users screen (list/invite/deactivate/remove) calling
   `/api/v1/users*`; reuse the `prototype/index.html` role-aware layout for IA (spec §6 q5).
7. **E2E.** Playwright specs (`tests/e2e/`) for the four "Done means" flows: admin creates standard user → appears in
   list → new user logs in → sees only own business → cannot open Users screen; admin refused another business;
   operator's LLM settings still work (spec §3, `acceptance-security-scenarios.md`).

**If steps 5–7 want to become their own agent/PR, that is fine and is the designed split** — it does not widen scope,
it sequences it. Do **not** split by inventing new capability (spec §5: a split that grows the surface is a signal to
cut back, not expand).

---

## 9. Open questions (deferred to build, none are security ambiguities)

1. **Initial-credential handoff** (spec §6 q4): does 1.2 echo the admin-typed plaintext once for manual relay?
   If yes, echo only what the admin typed, never persist/log it (rule 5). Recommended: yes, once, response-only.
2. **Deactivate vs. remove UI distinction** (data-model §6 q1): same DB op; if UX wants "removed" hidden from the
   default list, that is a `WHERE status='active'` filter on 1.1, not a schema/route change.
3. **Live-session check adoption** (§5.2): per-request active-user check (recommended) vs. documented 7-day window.
   The build must pick one explicitly.
4. **Team/Users IA placement** (spec §6 q5): under Settings vs. a top-level "Team" nav — check `prototype/index.html`
   first. Either satisfies §6 as long as the server gate (§2) is unchanged.

---

**STATUS**

- **Proven:** Read directly, before writing, and cited above: `apps/server/src/auth.js` (session mint/resolve/attach,
  `ROLES`), `apps/server/src/app.js` (mount order, `attachAuth` choke point), `apps/server/src/config.js` (`SESSION_SECRET`
  fail-closed), `apps/server/src/agent/router.js` (`resolveScopeBusinessId` deny-by-default), `apps/server/src/entities/
  businesses/auth.js` (the per-resource auth pattern this reuses), `apps/server/src/entities/users/{controller,
  repository,http,index}.js` and `password.js` reference (existing session surface + hashing), `apps/server/src/
  settings/{auth,http,controller}.js` (operator gate enforced in controller), `apps/server/src/entities/micro
  Entrepreneurs/auth.js` (the header-shim pattern explicitly NOT to copy), `apps/web/src/app/AppShell.tsx` (nav gate).
  Consumed `docs/specs/user-access-management-spec.md`, `docs/architecture/user-access-data-model.md`, `docs/specs/roles-permissions-matrix.md`.
  Wrote `docs/specs/user-access-api-authz.md` covering all six required areas: (1) the five user-management endpoints with
  method/path/request/response/role; (2) the deny-by-default authorization guard (`entities/users/auth.js`),
  capability-before-tenancy order, and exactly where it is enforced so it can't be bypassed per-route; (3) the three
  privilege-escalation guards; (4) how the operator's cross-business path stays distinct and unchanged; (5) session
  handling — `SESSION_SECRET` fail-closed and where hashing happens on create; plus an explicit live-session decision;
  (6) per-role Settings gating with no missing tab; and a route-by-route authz table plus a one-session build sequence.
- **Unproven:** No code was written or run in this session — this is design only. The endpoints, the
  `entities/users/auth.js` guard, the migration `0007`, the `attachAuth` active-user check, and the frontend do not
  exist yet; the route shapes, status codes, and query forms here are the specification for the build, not observed
  behavior. All cited file:line facts were confirmed by direct reading on 2026-07-29, not by running the app.
- **Open questions:** See §9 — initial-credential handoff, deactivate/remove UI distinction, live-session-check
  adoption, and Team/Users IA placement. None are security ambiguities; §2–§6's tenancy, escalation, hashing, and
  fail-closed rules are hard requirements regardless of how these resolve.
</content>
</invoke>
