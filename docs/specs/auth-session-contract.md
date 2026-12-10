# Auth & Session Contract — `/api/v1/login`, `/api/v1/session`, `/api/v1/logout`

**Status:** Contract (source of truth for the server / frontend / seed build stages).
**Scope:** Server-side auth + session only. Does not change `resolveScopeBusinessId`
(`apps/server/src/agent/router.js`) or any `entities/*/auth.js` scope rule — those are already
deny-by-default and correct (`docs/architecture/security-scope-isolation.md`); this contract only
specifies how a real, credential-verified session comes to populate the actor they read.

This document is the **single** contract for these three routes. Where any other doc
(`docs/specs/auth-api-contract.md`, `docs/architecture/auth-session-architecture.md`) differs in detail, this
one governs, because it was re-verified line-by-line against the current code below.

---

## 0. Verified current state (read before building)

| Claim | Verified at |
|---|---|
| Today's routes are `POST /api/login`, `POST /api/logout`, `GET /api/me` — **unversioned**, no `v1` | `apps/server/src/app.js:107-132` |
| `POST /api/login` mints a session from **caller-supplied** `role`/`businessId`/`userId` in the body — no credential check exists | `apps/server/src/app.js:110-114` |
| No `user`/credential table exists in the schema | `db/migrations/0001_init.sql` … `0005_app_settings.sql` (grepped, no `password`/`user` table) |
| Signed-cookie mint/verify/attach (`createSession`, `resolveActor`, `attachAuth`) already exists and is reusable as-is except for the expiry hardening in §4 | `apps/server/src/auth.js:22-78` |
| The frontend has **no** call to any session endpoint — `useShellSession()` returns a hard-coded `{ role: 'operator', businessId: null, ... }` constant | `apps/web/src/app/session.ts:26-36` |
| The entity/agent access-check reads exactly `auth.role` and `auth.businessId` (plus requires `auth.userId` to be present, for audit columns — never for scope decisions) | `apps/server/src/agent/router.js` `resolveScopeBusinessId`; `entities/goals/auth.js`; `entities/businesses/auth.js`; `entities/products/authScope.js`; `entities/achievements/auth.js`; `entities/microEntrepreneurs/auth.js`; controllers' `!ctx.auth.userId` guard (e.g. `entities/goals/controller.js:32`) |
| `SESSION_SECRET` is the one env var already reserved for signing, read only through `config.js` | `apps/server/src/config.js:24-35`, `.env.example` |

**What this contract changes:** replaces the unversioned, client-trusting `/api/login` /
`/api/logout` / `/api/me` with versioned, credential-verified `/api/v1/login` /
`/api/v1/session` / `/api/v1/logout`, backed by a new `user` table. It does **not** touch
`auth.js`'s signing primitives (reused) or any downstream scope-check code (reused).

---

## 1. The ACTOR shape (pin this first — everything else follows from it)

The access-check code (`resolveScopeBusinessId` and every `entities/*/auth.js`) consumes
**exactly two fields** for authorization decisions:

```
actor.role        // 'operator' | 'business_admin'  — required
actor.businessId  // string | null                  — required (null only for operator)
```

A third field, `userId`, is carried on the same object and is **required to be present**
(controllers 401 when it's missing — e.g. `goals/controller.js:32`) but is **never** read
by any scope/authorization branch — it is used only for audit columns
(`created_by`/`updated_by` on `goal`, `business`, `achievement` rows). Do not add any other
field (no `email`, no `permissions` array, no `businessName`) to the actor — nothing
downstream reads anything beyond these three.

```
actor = { role: 'operator' | 'business_admin', businessId: string | null, userId: string }
```

This is the **one** actor shape in the system: it is what `POST /api/v1/login` returns,
what `GET /api/v1/session` returns, and what `req.auth` / `req.actor` carry into every
router (`auth.js:70-76` attaches the same object under both names). No layer adapts or
renames it server-side.

**Deny-by-default invariant (must hold at every point in this contract):**
an absent, invalid, tampered, or expired session **never** resolves to a widened or
"all businesses" scope. Concretely:
- No cookie / bad signature / expired token → `resolveActor` returns `null` → no `req.auth`
  is attached → every protected route 401s (unchanged floor, `goals/controller.js:32`,
  `agent/router.js`).
- An `operator` actor has `businessId: null` by construction — this means "member of
  nothing," not "member of everything." `resolveScopeBusinessId` throws
  `403 business_scope_required` rather than defaulting to a platform-wide load
  (`security-scope-isolation.md §3`, rule d).
- `businessId` is only ever set from the authenticated user's own stored row at login time
  — never from request input at login, and never overridable per-request downstream
  (`entities/goals/auth.js` rejects a mismatched `business_id` in the body/query with
  `403`/empty result, it does not silently honor it).

---

## 2. `POST /api/v1/login`

**Auth required:** none (this is how a session is obtained).

### Request

```json
{ "email": "admin@sample-business.example", "password": "correct horse battery staple" }
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `email` | string | yes | Case-normalized (lower-cased) before lookup. |
| `password` | string | yes | Sent over the local/TLS channel; never logged. |

No other field is read. `role`/`businessId`/`userId` in the body are **not consulted at
all** — this is the specific defect being closed (§0), so the login handler must not
thread them through even as a fallback.

### Credential validation

1. Look up `user` by `email`. No row → proceed to step 3 (same outcome as a mismatch).
2. Verify `password` against the stored `password_hash` (`crypto.scrypt`, matching the
   precedent already in this codebase at `apps/server/src/settings/secrets.js:13-30` — no new
   dependency).
3. On success, mint a session via the **existing, unmodified** `auth.createSession({ role: user.role, businessId: user.business_id, userId: user.id })` (`auth.js:27-34`). Both `role`
   and `businessId` come only from the stored row.

### Success response

`200 OK`, header:
```
Set-Cookie: session=<token>; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800
```
(the exact attribute string `createSession` already returns, unchanged)

```json
{ "actor": { "role": "business_admin", "businessId": "biz-001", "userId": "u-42" } }
```

Operator login (`businessId` is always `null` for this role):
```json
{ "actor": { "role": "operator", "businessId": null, "userId": "u-9" } }
```

### Failure responses

| Case | Status | Body | `Set-Cookie`? |
|---|---|---|---|
| `email`/`password` missing or not a string | `400` | `{ "error": { "code": "bad_request", "message": "email and password are required." } }` | No |
| No user row for `email` | `401` | `{ "error": { "code": "invalid_credentials", "message": "Incorrect email or password." } }` | No |
| Row exists, password mismatch | `401` | **byte-identical** body to the row above | No |

Unknown-email and wrong-password are **deliberately indistinguishable** (both
`401 invalid_credentials`) so the endpoint cannot be used to enumerate registered emails.

A stored row that is internally inconsistent (an admin row with a NULL `business_id`) is a
seed/data-integrity bug, not a client error: `createSession` throws at mint
(`auth.js:29`), which surfaces as `500 internal_error` via the existing catch-all
(`app.js:187-190`) — this should never occur against a correctly seeded database.

---

## 3. `GET /api/v1/session`

**Auth required:** none — this route answers "who, if anyone, is logged in?" and must be
callable with no cookie present.

### Request

No body, no query params.

### Response — always `200`, never `401`

This is the one deliberate exception to "401 on absent auth." The frontend calls this
route once to decide "render the app" vs. "redirect to `/login`," so the answer must be a
normal `200` branch, not a caught error.

Valid session:
```json
{ "actor": { "role": "business_admin", "businessId": "biz-001", "userId": "u-42" } }
```

Absent, invalid, tampered, or expired cookie:
```json
{ "actor": null }
```

There is no `400`/`401`/`403` variant of this route — every failure to resolve a session
(no cookie, bad signature, unparseable payload, expired `exp`) collapses to the same
`{ "actor": null }` at `200`, so a forged or stale cookie gives the caller no signal about
*why* it failed.

---

## 4. `POST /api/v1/logout`

**Auth required:** none — logout must succeed even against an already-cleared or expired
cookie (idempotent).

### Request

No body required; a body, if sent, is ignored.

### Response

`200`, header:
```
Set-Cookie: session=; Path=/; HttpOnly; Max-Age=0
```
(clears the cookie by immediately expiring it — same mechanism as the current
`/api/logout`, `app.js:122-129`)

```json
{ "ok": true }
```

A subsequent `GET /api/v1/session` reports `{ "actor": null }`. There is no error case:
calling this with no cookie, an expired cookie, or a tampered cookie all return the same
`200 { "ok": true }` — the caller's post-condition ("I have no session") is already true or
becomes true either way.

---

## 5. The signed-cookie/token design

**Format (unchanged from `auth.js`):**
```
session = base64url(JSON payload) + "." + base64url( HMAC-SHA256(payload, SESSION_SECRET) )
```

- **Signing/verification:** `crypto.createHmac('sha256', config.sessionSecret)`
  (`auth.js:22-24`). Verification compares with `crypto.timingSafeEqual` after a length
  check (`auth.js:57`) — constant-time, so a forged signature can't be brute-forced
  byte-by-byte.
- **Payload fields:** `{ role, businessId, userId, iat, exp }`. `role`/`businessId`/`userId`
  are exactly the actor shape from §1 — nothing else goes in the payload. `iat`/`exp` are
  the one addition this contract makes to `createSession`'s current payload (today it signs
  `{ role, businessId, userId }` with no expiry claim — a copied cookie value is valid
  forever regardless of the `Max-Age` attribute, which is a client-side hint only). Add
  `iat = Date.now()`, `exp = iat + 7 days` to match the existing `Max-Age=604800`; in
  `resolveActor`, reject (return `null`) when `exp` is absent or `< now`. Signed but not
  encrypted — the payload is the caller's own non-secret identity; the HMAC's only job is
  making it unforgeable.
- **Tamper considerations:** any bit-flip in the payload or signature fails the
  `timingSafeEqual` check → `resolveActor` returns `null` → treated identically to "no
  cookie" (401 on protected routes, `{actor:null}` on `/session`). There is no partial-trust
  path — a session is either fully valid or fully rejected.
- **Replay considerations:** this is a bearer token with no per-request nonce — a copied
  cookie value remains valid until its `exp` (or until `SESSION_SECRET` is rotated, which
  invalidates every outstanding session at once, since no signature re-verifies). This is
  an accepted trade-off, not an oversight: there is no server-side session store to check a
  token against, so "logout" only clears the *client's* copy, and a stolen cookie is valid
  until natural expiry. `HttpOnly` (blocks JS/XSS exfiltration) and `SameSite=Lax` (blocks
  cross-site delivery on sub-requests, the CSRF vector) are the mitigations in place; there
  is no separate CSRF token because the app is a same-origin SPA with no third-party
  form-post surface (`serveStatic` in `app.js` serves both API and SPA from one origin).
  `Secure` is deliberately omitted so the cookie works over `http://localhost`; a TLS
  deployment should add it.
- **Secret handling:** `SESSION_SECRET` is read once, only through `config.js`
  (`config.js:24-35`), already documented (name only) in `.env.example`. No change needed
  to config/secrets plumbing — this contract reuses the existing var.
- **Compatibility with the subscription engine — no new infrastructure:** the engine runs
  one self-contained Node process serving both the API and the built SPA from a single
  origin, on local disk, with secrets injected as env vars. A stateless signed cookie
  requires no Redis/session table/external account, survives process restarts (validity is
  a pure function of the secret + signature, never server memory), and needs zero new
  capability packs. The only new piece is the `user` credential table, which is schema —
  added via a normal numbered migration per the database capability pack, not new infra.

---

## 6. Field-shape consistency (why this doc exists)

| Surface | Shape |
|---|---|
| `POST /api/v1/login` success | `{ "actor": { "role", "businessId", "userId" } }` |
| `GET /api/v1/session` (logged in) | `{ "actor": { "role", "businessId", "userId" } }` |
| `GET /api/v1/session` (logged out) | `{ "actor": null }` |
| Internal `req.auth` / `req.actor` (every entity/agent router) | `{ "role", "businessId", "userId" }` — same object, same field names |

`role` is `"operator" | "business_admin"` (`auth.js` `ROLES`). `businessId` is `null` for
`operator`, a non-null business id string for `business_admin` — never `''`, never
`"all"`. `userId` is always present when `actor` is non-null. No surface renames, wraps, or
adds a field beyond this set.

---

## 7. What replaces what

`POST /api/v1/login`, `GET /api/v1/session`, `POST /api/v1/logout` **replace**
`POST /api/login`, `GET /api/me`, `POST /api/logout` (`app.js:107-132`) — the old
unversioned routes are removed, not left dual-mounted (a parallel client-trusting mint path
is itself the vulnerability this contract closes).

---

## 8. Consumers of this contract

- **Server build:** implements the `user` table (migration), password hashing, the
  three routes above, and the `iat`/`exp` hardening in `auth.js`. Does not touch
  `resolveScopeBusinessId` or any `entities/*/auth.js`.
- **Frontend build:** `apps/web/src/app/session.ts` calls `GET /api/v1/session` instead of
  returning `DEFAULT_SESSION`; `actor: null` routes to a login screen that calls
  `POST /api/v1/login`; a visible sign-out calls `POST /api/v1/logout`. The `ShellSession`
  the shell already assembles (`role`, `businessId`, ...) maps directly from `actor`.
- **Seed build:** must create at least one `user` row per role (a `business_admin` tied to
  the seeded sample business, and optionally an `operator`) so login has real credentials
  to authenticate against — see `docs/runbooks/first-run-seed.md`.

---

**STATUS**
- **Proven:** This is a documentation task — no code was written or run. Every claim above
  about current behavior was verified by reading the live source: `apps/server/src/app.js:107-190`
  (current routes, catch-all error handling), `apps/server/src/auth.js` (full file — signing,
  verification, payload shape), `apps/server/src/config.js` (`SESSION_SECRET` plumbing),
  `apps/server/src/agent/router.js` (`resolveScopeBusinessId`), `entities/{goals,businesses,
  products,achievements,microEntrepreneurs}/auth.js` and their controllers' `ctx.auth`
  guards, `apps/web/src/app/session.ts` and `AppShell.tsx` (hard-coded session), `.env.example`,
  and all five `db/migrations/*.sql` files (confirmed no `user`/credential table exists yet).
- **Unproven:** No route in this contract (`/api/v1/login`, `/api/v1/session`,
  `/api/v1/logout`) is implemented yet — this document specifies the contract those
  separate server/frontend/seed build tasks must implement against. Nothing here was
  exercised against a running server.
- **Open questions:** none blocking — the design intentionally leaves login rate-limiting
  and server-side session revocation as explicit non-goals (stateless-cookie trade-off,
  §5), to be revisited only if the subscription engine's threat model changes.
