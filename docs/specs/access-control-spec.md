# Access-Control Spec — Multi-User (User & Access Management)

**Owner:** Security Engineering · **Status:** Draft v1 — build + security-review contract
**Date:** 2026-07-29 · **Branch context:** `docs/privacy-dpdp-review`
**Governs the change:** [`docs/product/prd-user-access-management.md`](../product/prd-user-access-management.md)
**Companion docs (do not duplicate, cross-reference):**
[`docs/specs/roles-permissions-matrix.md`](roles-permissions-matrix.md) (row-per-action matrix),
[`docs/architecture/security-scope-isolation.md`](../architecture/security-scope-isolation.md) (`resolveScopeBusinessId` contract),
[`docs/architecture/auth-session-architecture.md`](../architecture/auth-session-architecture.md) (actor shape / session mechanics).

## 0. What this document is

The authoritative **access-control model** for adding multiple users per business. It
defines the permission matrix, the deny-by-default tenancy rules, the anti-escalation
checks, password handling, and `SESSION_SECRET` boot policy — each pinned to the **real
code seam** that enforces it, so a reviewer can check the implementation line-by-line. It
does **not** redesign the UI; UI hiding is defense-in-depth only and never the control.

**Grounding — what HEAD actually enforces today** (read live before writing this spec):

| Seam | File · symbol | State today |
|---|---|---|
| Actor shape | `apps/server/src/auth.js` — `attachAuth` → `req.auth = req.actor = { role, businessId, userId }` | Attached from the signed cookie before any router runs (`apps/server/src/app.js:154`). No cookie → no `req.auth` → routers 401. |
| Role enum | `apps/server/src/auth.js:16` — `ROLES = ['operator', 'business_admin']` | **Two** roles only. `createSession` (`:29`) and `resolveActor` (`:76`) both whitelist against `ROLES`; an unknown role never resolves. |
| Session mint | `apps/server/src/auth.js:28` `createSession` | `businessId = role === 'operator' ? null : String(businessId)`; throws if a `business_admin` has no `businessId` (`:30`). HMAC-SHA256 signed, server-side `exp` (TTL 7d). |
| Tenancy resolver | `apps/server/src/agent/router.js:77` `resolveScopeBusinessId(actor, requested)` | Deny-by-default; **absent scope never means "all"** (rules (a)–(d) below). |
| Per-entity scope | `apps/server/src/entities/{businesses,goals,achievements,microEntrepreneurs}/auth.js` | `isOperator` / `isAdminOwn` / `resolveWriteBusinessId` / `resolveListBusinessScope` / `canAccess`. `isAdminOwn` currently matches **only** `role === 'business_admin'`. |
| Credentials | `apps/server/src/entities/users/{controller,password,repository}.js`, `db/migrations/0006_users.sql` | Login/session/logout only. Passwords = **scrypt**, salted, `scrypt$N$salt$hash`. No user-management surface, **no active/deactivated column**. |
| Settings gate | `apps/server/src/settings/auth.js:12` `isOperator` | LLM-Provider settings are operator-only; a `business_admin` gets 403 and no tab. |
| Session secret | `apps/server/src/config.js:31` `sessionSecret()` | **Already fail-closed** in production; dev fallback only when `NODE_ENV !== 'production'`. Covered by `apps/server/src/__tests__/config.test.js`. |

**Net delta this spec authorizes:** add the `standard_user` role, an active/deactivated
user state, and a business-scoped Team/Users management surface — all *composed onto* the
existing deny-by-default seams, never bypassing them.

---

## 1. Roles (PRD names → code)

Reference PRD `§2`. Three roles total; exactly these three — no custom/granular roles.

| PRD role | `role` string | Tenancy | Session `businessId` |
|---|---|---|---|
| **Platform Operator** | `operator` | Cross-business; member of **nothing** by default | `null` at mint (`auth.js:37`) — never "all" |
| **Business Admin** | `business_admin` | Exactly one business, pinned at mint | its own `business_id` from the stored row |
| **Standard User** | `standard_user` | Exactly one business, pinned **identically** to Business Admin | its own `business_id` from the stored row |

**Required code change — `apps/server/src/auth.js`:**
- `ROLES = ['operator', 'business_admin', 'standard_user']` (`:16`).
- `createSession` (`:30`) invariant must extend so a `standard_user` **also** requires a
  non-null `businessId`: `if ((role === 'business_admin' || role === 'standard_user') && !businessId) throw`.
  Equivalently, invert to: only `operator` may have a null `businessId`; every other role
  must carry one, or `createSession` throws (→ 500, never a widened scope).
- No other field is added to the actor surface. `standard_user` is a **capability**
  difference from `business_admin`, **not** a tenancy difference (PRD `§3.4`, `§4`).

---

## 2. Permission matrix

Legend: ✅ allowed · ❌ denied (server-side `403`) · **own** = own-business-only.
"Data scope" for both business roles is identical; they differ only on **user-management**
and **operator-only** rows. This condenses [`roles-permissions-matrix.md`](roles-permissions-matrix.md)
§2 into the authorization decision per action.

### 2.1 Users

| Action | Endpoint (to build) | Operator | Business Admin | Standard User |
|---|---|---|---|---|
| List users | `GET /api/v1/users` | ❌ (no cross-business roster view; see §2.5) | ✅ **own** business only | ❌ `403` |
| Create/invite user | `POST /api/v1/users` | ❌ from this surface¹ | ✅ **own** business only | ❌ `403` |
| Assign role on create | `role` field on `POST /api/v1/users` | — | ✅ **only** `{business_admin, standard_user}` | ❌ |
| Deactivate user | `POST /api/v1/users/{id}/deactivate` | ❌ from this surface | ✅ **own** business only | ❌ `403` |
| Remove user | `DELETE /api/v1/users/{id}` | ❌ from this surface | ✅ **own** business only | ❌ `403` |
| View/act on another business's roster | any of the above with a foreign business | ❌ | ❌ `403 forbidden` | ❌ `403` |

¹ The **first** `business_admin` of a business is still provisioned by the operator via the
existing, unaffected path (seed / `repository.create`), **not** through this surface (PRD
`§1` out-of-scope, `§3.2`). This surface is business-admin-owned.

### 2.2 Settings

| Action | Endpoint | Operator | Business Admin | Standard User |
|---|---|---|---|---|
| LLM Provider settings (view/edit) | `apps/server/src/settings/*` (`/api/v1/settings*`) | ✅ operator-only | ❌ `403` (`settings/auth.js` `isOperator`) | ❌ `403` |
| Team/Users settings screen | the `GET /api/v1/users` surface above | ❌ | ✅ **own** business | ❌ (no tab) |

**Settings-tab-per-role rule (PRD `§5`, no silently-missing tab):** every role gets either a
shown tab backed by a working screen, or no tab at all — never a shown tab that 403s or
renders empty. Operator → LLM Provider (unchanged). Business Admin → Team/Users. Standard
User → **no** Settings tab (deliberate absence). This is a UI convention; the **control**
is the server-side gate, not the nav.

### 2.3 Dashboard, Entities, Plans (existing data surface)

| Action | Endpoint | Operator | Business Admin | Standard User |
|---|---|---|---|---|
| View Dashboard | `web` dashboard + underlying reads | ✅ cross-business | ✅ **own** | ✅ **own** |
| Business CRUD | `/api/v1/businesses*` | ✅ any | ✅ read + limited PATCH **own** | ✅ identical to admin |
| Micro-entrepreneurs / Products / Goals / Achievements CRUD | `/api/v1/{micro-entrepreneurs,goals,achievements,...}` | ✅ explicit business | ✅ **own** | ✅ **own**, identical to admin |
| Agent Plan / Sweep / Review / Nudge | `/api/v1/agent/*`, `agent-plans`, `agent-feedback` | ✅ explicit business | ✅ **own** | ✅ **own** |
| Daily Plan Export | `GET /api/v1/agent/daily-export` | ✅ explicit business | ✅ **own** | ✅ **own** |
| Bulk upload | `apps/server/src/bulk/*` | ✅ explicit `business_ref` | ✅ **own** | ✅ **own** |

**Key rule:** for every row in §2.3, `standard_user` gets the **same data scope** as
`business_admin`. The existing entity `auth.js` modules must treat `standard_user` as a
pinned single-business member — see §3.2.

### 2.4 Session

Login / `GET /session` / logout — unchanged for all three roles; role & `businessId`
come **only** from the stored `user` row, never the request body
(`entities/users/controller.js:45`). Deactivated users must fail login (§4).

### 2.5 Operator & business rosters — explicit

The operator has **no** default cross-business user-listing view (PRD `§3.5`). If such a
view is ever added it must follow the same explicit-opt-in-per-business pattern as
`resolveListBusinessScope` (operator must name a concrete `business_id`; never default-all).
Until then, `GET /api/v1/users` is a **business-role-only** surface and returns `403` for an
operator, which is the fail-closed default.

---

## 3. Deny-by-default tenancy rules

**Principle: every user/data query MUST resolve to a concrete `businessId` before it
touches the DB. An absent / empty / `undefined` scope MUST NEVER expand to "all rows." The
fail-closed default is `403`, enforced server-side — never by UI hiding.**

### 3.1 The canonical resolver (existing — reuse, do not reinvent)

`apps/server/src/agent/router.js:77` `resolveScopeBusinessId(actor, requested)` is the reference
implementation. Its rules, which every new query must mirror:

| Case | Caller state | Result |
|---|---|---|
| (a) explicit id == own | member of the asked business | return that id |
| (b) explicit id != own | not a member | **throw `403 forbidden`** |
| (c) no id, pinned | business role (`businessId != null`) | return own `businessId` |
| (d) no id, unpinned | operator (`businessId == null`), no explicit target | **throw `403 business_scope_required`** — never `.all()` |

The per-entity modules encode the same shape: `resolveWriteBusinessId` /
`resolveListBusinessScope` return `{ error: 'missing' }` (→ `403`) rather than an unscoped
query when scope is ambiguous (`entities/goals/auth.js:30,47`); `canAccess` returns `false`
for a null/foreign `business_id`, so existence outside tenant scope is never confirmed
(`:67`).

### 3.2 Composing `standard_user` into the existing gates

`standard_user` must get the **same tenancy treatment as `business_admin`** everywhere data
scope is resolved. Today the predicate `isAdminOwn(auth)` (in every
`entities/*/auth.js`) matches **only** `business_admin`; a `standard_user` would fall
through to `{ error: 'missing' }` and be denied every data read. That is a **functional
regression**, not a security one, but it must be fixed correctly:

- Introduce a **tenancy predicate** that is true for *both* pinned business roles, e.g.
  `isBusinessMember(auth) => auth?.role === 'business_admin' || auth?.role === 'standard_user'`,
  and use it wherever the current code uses `isAdminOwn` **for data scope** (list scope,
  write scope, `canAccess`, `resolveScopeBusinessId`'s "own membership" branch).
- Keep a **separate capability predicate** `isBusinessAdmin(auth) => auth?.role === 'business_admin'`
  used **only** for the user-management surface (§2.1) and any admin-only field write
  (e.g. the Business PATCH allow-list stays admin-shaped).
- **Do not** widen `isOperator`. Do not let `standard_user` reach any operator branch.
- `resolveScopeBusinessId` already works unchanged for `standard_user` because it keys off
  `actor.businessId != null`, which is true for a pinned standard user — verify this rather
  than assume.

**Rule of thumb for the reviewer:** data-scope checks key on *"is this actor pinned to a
business?"* (both business roles), capability checks key on *"is this actor a
`business_admin`?"*. Never conflate the two.

### 3.3 Where tenancy is enforced (server-side only)

- **401 floor:** `attachAuth` (`auth.js:89`) attaches `req.auth` only for a valid signed,
  non-expired cookie; no cookie → no `req.auth` → every protected router returns 401. This
  is the failure-closed floor for *every* route (`app.js:154`).
- **Scope gate:** the resolver in §3.1, called inside each entity/router handler **before**
  any DB access, on a `businessId` derived from `req.auth` — never from request body / query
  / path for a pinned business role.
- **UI (defense-in-depth only):** nav visibility in `apps/web/src/app/AppShell.tsx`. Never the
  sole gate; a hand-crafted request must still be refused server-side.

### 3.4 New user-management queries — the fail-closed floor

Every `/api/v1/users*` handler MUST:
1. Resolve `businessId := req.auth.businessId` **server-side** — ignore any `businessId` /
   `business_id` in the body, query, or path. A foreign id present in the request is a
   **`403 forbidden`** (not silently redirected to the caller's own business).
2. Be **structurally incapable** of a cross-business or unscoped user query — the SQL must
   always carry a concrete `WHERE business_id = ?` bound to the session's pin. There is no
   code path where an absent scope yields all users.
3. Deny before touching the DB if `req.auth` is absent (401) or the caller is not a
   `business_admin` (`403`) — capability check first, then tenancy.

---

## 4. No privilege escalation

A `business_admin` can neither grant the operator role nor touch another business. Enforced
by **server-side checks**, not omitted UI options.

### 4.1 Role-assignment allowlist (no operator grant)

- The create/role-assign handler constructs the allowlist **itself**:
  `const ASSIGNABLE_ROLES = ['business_admin', 'standard_user'];` and rejects anything else
  with `403`/`422` — including `role: 'operator'`, unknown strings, empty, or missing.
- The allowlist is **not** derived from client input and **not** merely a UI dropdown; a
  raw `POST /api/v1/users {"role":"operator"}` from a `business_admin` session must be
  refused server-side. Mirror the "server constructs the allow-list" discipline already used
  by `patchFieldAllowList` (`entities/businesses/auth.js:36`).
- `createSession` (`auth.js:29`) independently rejects any role not in `ROLES`; `operator`
  created without a null businessId, or a business role with a null businessId, throws.

### 4.2 businessId equality on every mutation (no cross-business)

- On **create**: the new row's `business_id := req.auth.businessId`, hard-assigned
  server-side. A body-supplied `business_id` that differs → `403 forbidden`, never
  overridden silently. (Mirror `resolveWriteBusinessId`'s mismatch → error shape,
  `entities/goals/auth.js:30`.)
- On **deactivate / remove / role-edit**: load the target row, then assert
  `target.business_id === req.auth.businessId` **before** mutating. A target in another
  business is treated as **not-found / `403`** (existence outside scope not confirmed,
  matching `canAccess`, `entities/goals/auth.js:67`). A missing target is a `404`.
- A `standard_user` hitting any of these endpoints is denied by the **capability** check
  first (`403`), regardless of whether the target is in their own business — no
  self-elevation, no role self-edit.

### 4.3 Last-admin guardrail (fail-closed product rule)

A business must always retain **≥1 active `business_admin`**. Deactivate / remove /
role-downgrade that would drop the active-admin count to zero MUST be **refused** (block,
fail-closed — `409`/`422`), enforced at the handler via a count query
(`SELECT COUNT(*) ... WHERE business_id = ? AND role = 'business_admin' AND active = 1`)
inside the same transaction as the mutation. This prevents a business locking itself out;
it is a product rule but must fail closed, never silently leave a business admin-less.

---

## 5. Password handling

Already implemented for login; the new create surface MUST reuse it unchanged.

- **Algorithm: scrypt** (Node `crypto.scryptSync`), salted per-password, cost `N=16384`,
  32-byte key, 16-byte random salt. Stored format `scrypt$<N>$<saltB64>$<hashB64>`
  (`apps/server/src/entities/users/password.js`). Do **not** introduce bcrypt/argon2/a new dep —
  reuse `password.hash()`.
- **Create path:** the handler calls `password.hash(plaintext)` and passes only the derived
  string to `repository.create({ passwordHash })`. `repository.create` never sees or hashes
  a plaintext, and never accepts a pre-hashed value from the client (`repository.js:34`).
- **Never stored/logged/returned in plaintext:** no plaintext (and no hash) is ever logged,
  echoed, or included in any response body. The create response returns the user's
  `{ id, email, role, business_id, active }` — **never** `password` or `password_hash`. The
  `user` list/detail responses omit `password_hash` entirely (the repository already selects
  it only for the login verify path; user-management reads must **not** select it).
- **Verify path (login):** `password.verify` is constant-time (`crypto.timingSafeEqual`) and
  always burns a full scrypt even on a missing/malformed hash, so timing can't distinguish
  cases (`password.js:32`). Login returns one byte-identical `401 invalid_credentials` for
  unknown-email *and* wrong-password *and* (new) **deactivated user**
  (`controller.js:19`) — no account-enumeration oracle.
- **Deactivated users cannot authenticate:** login MUST treat `active = 0` (or removed) as a
  credential failure returning the same `401 invalid_credentials`, resolved **before** minting
  a session. Do not leak "deactivated" vs "not found."

**Required schema change — new migration `0007_users_active.sql`** (0006 has no such
column): add `active INTEGER NOT NULL DEFAULT 1` (and optionally `deactivated_at`,
`deactivated_by`) to `user`; consider a `CHECK (role IN ('operator','business_admin','standard_user'))`
and `CHECK (role = 'operator' OR business_id IS NOT NULL)` to make a bad seed fail loud
rather than widen scope. Update `repository.findByEmail` to filter to `active = 1` (or
return `active` so the controller can enforce it) — keeping the anti-enumeration timing
guarantee.

---

## 6. SESSION_SECRET — fail-closed in production

**Already implemented and tested — the reviewer confirms it is not regressed.**

- `apps/server/src/config.js:31` `sessionSecret()`: returns `process.env.SESSION_SECRET` if set;
  else if `NODE_ENV === 'production'` **throws at boot** ("refusing to start with an insecure
  default"); else returns the dev fallback. Resolved at module-load so an unset secret in
  prod prevents startup, never issues forgeable sessions.
- Covered by `apps/server/src/__tests__/config.test.js` (prod+unset → throws; prod+set → boots;
  dev+unset → dev fallback).
- **Constraint:** none of this change may weaken it. The signed cookie
  (`createSession`/`resolveActor`) must keep using `config.sessionSecret`; do not add a code
  path that signs or verifies sessions with a hard-coded or request-derived key.

---

## 7. Endpoints & guards that must exist (build checklist)

New surface, mounted in `apps/server/src/app.js` alongside the existing entity handlers, **after**
`handleUsers` (session routes) and **before** the `apiRoutes` fallback, under `req.auth`
resolved by `attachAuth`:

| # | Endpoint | Method | Guard (server-side) | Fail-closed default |
|---|---|---|---|---|
| U1 | `/api/v1/users` | GET | `isBusinessAdmin(req.auth)` → else 403; scope `WHERE business_id = req.auth.businessId` | absent/unpinned → 403; never all users |
| U2 | `/api/v1/users` | POST | `isBusinessAdmin`; `role ∈ {business_admin, standard_user}`; `business_id := req.auth.businessId` | foreign business_id → 403; `role='operator'`/unknown → 403/422; password hashed |
| U3 | `/api/v1/users/{id}/deactivate` | POST | `isBusinessAdmin`; `target.business_id === req.auth.businessId`; last-admin guardrail | foreign/absent target → 403/404; would-zero-admins → 409/422 |
| U4 | `/api/v1/users/{id}` | DELETE | same as U3 | same as U3 |

Required new module(s), mirroring the existing entity pattern exactly:
- `apps/server/src/entities/users/auth.js` — dedicated, unit-testable gate exposing
  `isBusinessAdmin`, `isBusinessMember`, `scopeBusinessId(auth)`, `canManage(auth, targetBusinessId)`,
  and the `ASSIGNABLE_ROLES` allowlist. **Modeled on** `entities/businesses/auth.js` /
  `settings/auth.js` — not invented.
- `apps/server/src/entities/users/managementController.js` + `managementHttp.js` (or extend the
  existing `controller.js`/`http.js`) for U1–U4, returning `{ status, body }` with
  `password_hash` **never** selected/returned.
- `db/migrations/0007_users_active.sql` (§5).
- `apps/server/src/auth.js` — add `standard_user` to `ROLES` and the businessId invariant (§1).
- Entity `auth.js` modules — introduce `isBusinessMember` for data scope so `standard_user`
  reads/writes its own business (§3.2).
- `apps/web/src/app/AppShell.tsx` — Team/Users nav shown for `business_admin` only (defense-in-depth).

---

## 8. Authorization checklist (security review runs this against the diff)

Server-side unless noted. Each item is pass/fail on the implementation.

**Tenancy / deny-by-default**
- [ ] `GET /api/v1/users` always emits `WHERE business_id = ?` bound to `req.auth.businessId`; there is **no** code path that lists users without a concrete businessId.
- [ ] Any `businessId`/`business_id` in a `/api/v1/users*` body, query, or path is ignored for scoping; a value differing from the session pin → `403 forbidden` (not silently redirected).
- [ ] An operator (unpinned) hitting `/api/v1/users*` gets `403` (no default cross-business roster).
- [ ] `resolveScopeBusinessId` and the entity `resolve*BusinessScope`/`canAccess` helpers still deny (`403`/not-found), never `.all()`, on absent/foreign scope — including for `standard_user`.
- [ ] A `standard_user` can read/write its own business's Dashboard/Entities/Plans (no functional regression) but only its own.

**No privilege escalation**
- [ ] `POST /api/v1/users {"role":"operator"}` from a `business_admin` → `403`/`422`; allowlist `{business_admin, standard_user}` is built server-side, not from client input.
- [ ] Created user's `business_id` is force-set to `req.auth.businessId`; cannot be client-chosen.
- [ ] Deactivate/remove/role-edit assert `target.business_id === req.auth.businessId` before mutating; foreign target → `403`/`404`.
- [ ] A `standard_user` gets `403` on every `/api/v1/users*` route (capability check before tenancy); cannot edit its own role.
- [ ] Last-admin guardrail: an action that would leave 0 active `business_admin` in a business is refused (`409`/`422`), enforced by a count query in the mutation's transaction.
- [ ] `ROLES` in `auth.js` includes `standard_user`; `createSession` throws for a business role with null `businessId` and for any role ∉ `ROLES`.

**Passwords**
- [ ] New users' passwords hashed via `password.hash` (scrypt, salted) — no plaintext stored.
- [ ] No response body or log line contains a plaintext password or `password_hash`; user list/detail do not select `password_hash`.
- [ ] Login for a deactivated/removed user returns the same `401 invalid_credentials` (no enumeration; deactivation not distinguishable from wrong-password).

**Session / boot**
- [ ] `SESSION_SECRET` unset with `NODE_ENV=production` → boot throws (`config.test.js` green); no session is signed with a hard-coded/request-derived key.
- [ ] Session role/businessId still come only from the stored `user` row (`controller.js:45`), never request body.
- [ ] No route added that bypasses `attachAuth`'s 401 floor.

**Settings-tab-per-role**
- [ ] Operator Settings → LLM Provider still works (unchanged); `business_admin`/`standard_user` still 403 on `settings/*`.
- [ ] `business_admin` has a working Team/Users screen; `standard_user` has no Settings tab (no shown-tab-that-403s).

**Live acceptance (verify, don't self-report) — from PRD "Done means":**
- [ ] Business admin creates a standard user → appears in list → that user logs in → sees only their business → cannot open the Users-management screen (server 403, not just hidden).
- [ ] Business admin attempting to view/create users in another business is refused (`403`).
- [ ] Operator Settings → LLM Provider screen still works.
- [ ] No regression to existing login, tenancy, or Plans/Dashboard screens.

---

## STATUS

- **Proven (read live before writing):** `apps/server/src/auth.js` (confirmed `ROLES =
  ['operator','business_admin']`; `createSession`/`resolveActor` whitelist on `ROLES`;
  HMAC-SHA256 signed cookie, server-side `exp`), `apps/server/src/config.js` (confirmed
  `SESSION_SECRET` already fail-closed in production, dev fallback otherwise),
  `apps/server/src/entities/users/{controller,password,repository,http}.js` (confirmed scrypt
  `scrypt$N$salt$hash`, constant-time verify, dummy-hash anti-enumeration, role/businessId
  from stored row only, no user-management surface), `db/migrations/0006_users.sql` (confirmed
  no active/deactivated column), `apps/server/src/agent/router.js` (confirmed
  `resolveScopeBusinessId` rules (a)–(d), deny-by-default), `apps/server/src/entities/{businesses,goals}/auth.js`
  (confirmed `isOperator`/`isAdminOwn` matches only `business_admin`; `resolve*`/`canAccess`
  shapes), `apps/server/src/settings/auth.js` (operator-only), `apps/server/src/app.js` (routing order,
  `attachAuth` 401 floor), `docs/product/prd-user-access-management.md`, `docs/specs/roles-permissions-matrix.md`.
  Wrote `docs/specs/access-control-spec.md`.
- **Unproven:** No code was written, changed, or run in this task; no tests executed. Rows
  U1–U4, the `standard_user` role wiring, `0007` migration, and the `isBusinessMember`
  refactor describe the **required** contract — they do not exist in the codebase yet and
  have not been demonstrated. This is the checklist the implementation must satisfy.
- **Open questions (inherited from PRD §8, not security ambiguities here):** remove =
  hard-delete vs. soft-deactivate semantics; whether an in-flight session of a
  just-deactivated user is revoked immediately or expires with its cookie TTL; exact status
  codes for last-admin refusal (`409` vs `422`); initial-credential handoff mechanism
  (admin-set password vs. invite token). Every rule in §2–§6 holds regardless of how these
  are resolved.
