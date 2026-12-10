# Auth & Session Architecture — real login for the actor the tenancy check already consumes

_Author: security-minded backend architecture · Date: 2026-07-28 · Scope: **server-side auth + session only.** Adds a credential-verifying login, a session read, and a logout at the `/api/v1/*` paths, backed by a real `user` table, so a validated session populates the exact `{ role, businessId, userId }` actor that `resolveScopeBusinessId` and every `entities/*/auth.js` already read. Does **not** touch payments, KYC/AML, the object model, the agent planning contract, the frontend, or the scope-resolver logic itself (that fix already shipped — see `docs/architecture/security-scope-isolation.md`)._

This is the single missing link. The scope enforcement below it is already correct and deny-by-default; the gap is entirely upstream — nothing today proves the caller is who they claim. Today `POST /api/login` (`app.js:107-121`) **mints a session from a caller-supplied `role`/`businessId`**, so it is a session-mint, not a login: any client can hand itself `business_admin` for any business. This design replaces that with credential verification and closes the hole without changing anything downstream of `req.auth`.

Sized to **one short build session**: one migration, one password helper, one users repository, three route handlers replacing three existing ones, one seed hook for a test admin, and one negative test.

---

## 0. What already exists (do not rebuild)

| Component | File | Status |
|---|---|---|
| Signed-cookie mint/verify (`createSession`, `resolveActor`, `attachAuth`) | `apps/server/src/auth.js` | **Reuse unchanged** except the expiry hardening in §2. |
| Actor attach on every request (`req.auth` **and** `req.actor`) | `apps/server/src/app.js:166` | Reuse — the pipeline already runs before every router. |
| Scope resolver `resolveScopeBusinessId(actor, requested)` | `apps/server/src/agent/router.js` | Reuse — reads `actor.role`, `actor.businessId`. |
| Per-entity scope rules (`isOperator`/`isAdminOwn`/`listScopeBusinessId`/`canAccess`) | `apps/server/src/entities/{businesses,goals,products,microEntrepreneurs}/auth.js` | Reuse — all read `auth.role` + `auth.businessId`. |
| Deny-by-default 401 when `req.auth` absent | `entities/goals/controller.js:33`, `agent/router.js:133-135` | Reuse — the failure-closed floor. |
| Session secret from env | `config.sessionSecret` ← `SESSION_SECRET` (`config.js:28-35`) | Reuse — the only place env is read. |
| Test auth-injection harness (`x-test-auth` header) | `agent/__tests__/router-scope.test.js:62`, `entities/*/__tests__/http.test.js` | Reuse for existing tests; the new negative test uses **real cookies** instead (§5). |

**What is missing:** (1) a `user` credential store, (2) password hashing/verification, (3) a login that verifies against that store instead of trusting the body, (4) the versioned `/api/v1/session` + `/api/v1/logout` reads the frontend depends on. Everything else is plumbing that already works.

---

## 1. The three endpoints

All three live in `app.js`'s `apiRoutes` block, replacing the current `/api/login`, `/api/logout`, `/api/me` (which are removed, not left dual-mounted — a parallel client-trusting mint path is itself the vulnerability).

### `POST /api/v1/login`

**Request:** `{ email, password }` — and **nothing else**. The handler must not read `role` or `businessId` from the body at all (not "read and ignore" — not read, so no reviewer or future edit can re-thread them in).

**Flow:**
1. Look up the user by `email` (case-normalized) via the new `entities/users/repository.js`. On no row → `401 { error: { code: 'invalid_credentials' } }`, **no `Set-Cookie`**.
2. `password.verify(plaintext, storedHash)`. On mismatch → the **same** `401 invalid_credentials`, no cookie (identical response for unknown-email and wrong-password so the endpoint doesn't leak which emails exist).
3. On success, call the existing `auth.createSession({ role: user.role, businessId: user.business_id, userId: user.id })`. Both `role` and `businessId` come **only from the stored row**. `createSession` already forces `businessId: null` for an `operator` and requires a `businessId` for a `business_admin` (`auth.js:28-30`), so an inconsistent row fails closed at mint time.
4. Respond `200 { actor }` with the `Set-Cookie` header `createSession` returns.

**How it replaces the hard-coded operator:** today the shell's apparent "operator" identity is a client-side default (`apps/web/src/app/session.ts` `DEFAULT_SESSION`) resting on a server login that rubber-stamps whatever role the caller claims. After this change the role/business are a property of an authenticated **row**, and an unauthenticated caller gets no actor at all — the deny-by-default floor already returns 401 everywhere `req.auth` is absent.

### `GET /api/v1/session`

Returns the current actor or an explicit "none":
- Valid cookie → `200 { actor: { role, businessId, userId } }` (exactly `resolveActor`'s output).
- Absent / invalid / tampered / expired cookie → `200 { actor: null }`.

**Chosen convention: `200 { actor: null }`, never `401`, for this route only.** The frontend (`useShellSession`) uses this one endpoint to decide "logged in?" vs "redirect to login"; a `200`-with-null keeps that a normal branch, not an error path, and `null` is impossible to mistake for a default identity. (Every *other* endpoint still 401s on absent auth — that floor is unchanged.) Implementation is a one-liner over the already-attached `req.auth`.

### `POST /api/v1/logout`

Clears the cookie by setting `session=; Path=/; HttpOnly; Max-Age=0` (mirrors the current `/api/logout` at `app.js:122-129`), so a subsequent `GET /api/v1/session` reports `{ actor: null }`. Because sessions are stateless signed cookies, logout is purely cookie-clearing on the client; there is no server session table to invalidate (see §2 trade-off).

**Route-order note:** these three are matched inside `apiRoutes`, which runs *after* the entity routers in `app.js:170-181`. Since none of the entity prefixes match `/api/v1/login|session|logout`, they fall through correctly — but the handler must still call `auth.attachAuth(req)` first (already done unconditionally at `app.js:166`) so `GET /api/v1/session` sees `req.auth`.

---

## 2. The signed-cookie session scheme

**Format (unchanged from `auth.js`):** `session = base64url(JSON payload) + "." + base64url(HMAC-SHA256(payload, SESSION_SECRET))`.

- **Signing / verification:** `crypto.createHmac('sha256', config.sessionSecret)`. Verification uses `crypto.timingSafeEqual` after a length check (`auth.js:57`) — constant-time, so a signature can't be brute-forced byte-by-byte. The payload is signed, not encrypted: `{ role, businessId, userId }` is non-secret (it's the caller's own identity), and the HMAC makes it unforgeable, which is the only property required. **No secret material ever goes in the cookie.**
- **Secret handling:** `SESSION_SECRET` is read once, only in `config.js` (per the config capability pack), and Factory auto-provisions it from the encrypted vault at run/ship. The dev fallback (`dev-insecure-session-secret-change-me`) exists only so a zero-config local run boots; the first-run seed/setup writes a real random value into `.env`. `SESSION_SECRET` is added to `.env.example` (name only). **Rotating the secret invalidates all existing cookies** (every signature stops verifying) — acceptable, users simply re-login; documented so it isn't a surprise.
- **Expiry — the one hardening to add.** Today the cookie carries `Max-Age=604800` (7 days) but the **signed payload has no expiry claim**, so a copied cookie value is valid forever server-side regardless of the browser's Max-Age. Add `iat` and `exp` (e.g. `iat + 7d`) into the signed payload in `createSession`, and in `resolveActor` reject the session when `exp` is absent or `< now` (return `null`, which routes to the same failure-closed 401 / `{actor:null}`). This makes expiry an authenticated, server-enforced property, not a client honor-system. Clock: `Date.now()` at mint and verify. This is a ~6-line change confined to `auth.js`; no new dependency.
- **CSRF / SameSite posture:** cookie stays `HttpOnly` (no JS/XSS theft), `SameSite=Lax`, `Path=/`. `Lax` means the cookie is **not** sent on cross-site *sub-requests* (the vector for CSRF POSTs) but **is** sent on top-level navigations — which is exactly right here: the app is a same-origin SPA served by this same server (`serveStatic` in `app.js`), all state-changing calls are same-origin `fetch`, and there is no third-party form-post surface. `Lax` therefore neutralizes classic cross-site CSRF **without** a separate CSRF token, keeping the build small. **`Secure` is deliberately omitted** so the cookie works over `http://localhost` on the subscription engine; when a deployment terminates TLS, set `Secure` too (call this out in `.env.example`/deploy notes rather than hard-coding it).
- **Why this fits the subscription-engine deployment:** the engine runs this as one self-contained Node process serving both the API and the built SPA from a single origin, on local disk, with secrets injected as env vars — there is no separate auth service, no shared session store, no cross-origin frontend. A **stateless signed cookie** needs no Redis/session table, survives process restarts (validity is a pure function of the secret + signature, not server memory), and requires zero external accounts — matching every other capability pack's "local-first, provider-seam-later" posture. The trade-off it accepts: no server-side revocation of an individual live session before its `exp` (logout clears the *client's* cookie but a copied token stays valid until expiry). For this app's threat model (single-tenant-per-user admin tooling, short 7-day expiry, HttpOnly) that trade-off is appropriate; a future move to server-tracked sessions is a localized change behind the same `resolveActor` seam.

---

## 3. How a validated session populates the actor (field-name trace)

The whole point: the actor produced here must be **byte-identical in shape** to what the scope check already reads. Traced end to end:

1. **Stored row** (`user` table, §4-migration): columns `id`, `email`, `password_hash`, `role` (`'operator' | 'business_admin'`), `business_id` (nullable; NULL for operator, a real FK for admin).
2. **Login** calls `createSession({ role: row.role, businessId: row.business_id, userId: row.id })`. `createSession` (`auth.js:27-34`) builds the payload `{ role, businessId: role==='operator' ? null : String(businessId), userId }`. → **field names `role`, `businessId`, `userId`.**
3. **Attach:** `attachAuth(req)` (`auth.js:70-76`) sets **both** `req.auth = actor` **and** `req.actor = actor` (same object). Some consumers read `req.auth`, some read `req.actor` — both must exist, and they do.
4. **Consumption — the exact reads that must line up:**
   - `agent/router.js`: `const actor = req.auth` → `resolveScopeBusinessId(actor, requested)` reads `actor.role` and `actor.businessId`.
   - `entities/businesses/auth.js`: `isOperator(auth)` reads `auth.role`; `listScopeBusinessId`/`canReadId` read `auth.businessId`.
   - `entities/goals/auth.js`: `resolveWriteBusinessId`/`resolveListBusinessScope`/`canAccess` read `auth.role` + `auth.businessId`.
   - `entities/products/authScope.js`, `entities/microEntrepreneurs/auth.js`, `settings/auth.js`: same two fields.

Every reader uses precisely `role` and `businessId` (+ `userId` for audit columns like `app_settings.updated_by`). **No new actor shape, no adapter, no rename** — login just needs to feed `createSession` from the row instead of from the body. That is the single behavioral change; the field names already match.

---

## 4. Deny-by-default tenancy invariants

These are the guarantees the login layer must **not** regress. They already hold below `req.auth`; the risk is entirely that a sloppy login re-introduces client-controlled scope.

**Invariants (all failure-closed):**

1. **Absent/empty scope is never "all".** `resolveScopeBusinessId` (per `security-scope-isolation.md` §3) returns a concrete authorized `businessId` **or throws** — it never returns `null`/`''`/`'all'`. A missing `businessId` from an operator → `403 business_scope_required`, never a platform load.
2. **A user only ever sees their own business.** A `business_admin`'s scope is pinned to `actor.businessId` at *session-mint time* from the stored row (§3), never taken from request input. Any request naming a different business is denied (`canAccess` returns false → treated as not-found/forbidden), regardless of role.
3. **`businessId` comes from the row, never the body.** The login handler does not read `role`/`businessId` from the request. This is the invariant that makes #1 and #2 trustworthy: if scope could be client-supplied, every check below is theater. This is the one place the old `/api/login` violated the model.
4. **Operator ≠ superuser for tenant data.** An `operator` carries `businessId: null` by construction and therefore has **no** business membership; they are denied the per-business agent/entity data by default (they are not a member of anything). Any future "operator sees all" is an explicit, audited, opt-in scope selection — never a default (`security-scope-isolation.md` §2).
5. **No auth → no access.** A request with no valid cookie gets no `req.auth`; every entity/agent route returns `401` (`goals/controller.js:33`, `router.js:133`). The unauthenticated floor is unchanged by this work.

**Failure-closed behavior at each junction:** unknown email → 401 no cookie · wrong password → 401 no cookie · tampered/expired/absent cookie → `resolveActor` returns `null` → 401 (or `{actor:null}` on the session-read route) · admin row with NULL `business_id` → `createSession` throws at mint (`auth.js:29`) → login 400/500, never a null-scoped admin session · operator supplying a `businessId` → resolver throws 403. In every path the *default outcome of any ambiguity or error is denial*, and no path yields a default identity or a widened scope.

---

## 5. The required negative test

**Goal:** prove the invariants hold through the **real login seam** — a `POST /api/v1/login` → `Set-Cookie` → authenticated request path — not via injected `req.auth`. The existing `router-scope.test.js` already proves the resolver via the `x-test-auth` shortcut; this test proves the new login is not a bypass of it.

**File:** new `apps/server/src/__tests__/loginTenancy.test.js` (`node:test` + `node:assert/strict`, boots the real `createApp(db)` over `http.createServer`, drives it with `fetch`, threading the real `Set-Cookie` back on subsequent requests — no `x-test-auth`).

**Arrange (real rows, via the seed/migration of §4):** two businesses `biz-A`, `biz-B`, each with one goal; a `business_admin` user for `biz-A`; an `operator` user.

**Assertions:**
- **Primary (mandatory):** log in as the **operator** (real cookie), then `POST /api/v1/agent/plan` with `{ businessId: 'biz-B' }` → `403`, `body.error.code === 'forbidden'`, and the response body contains **no** `biz-B` business/goal payload. Repeat for `/sweep` and `GET /daily-export?businessId=biz-B`.
- **No-scope enumeration:** operator calls the same three with **no** `businessId` → `403 business_scope_required`; `body.planned`/`body.markdown` absent; the response never references `biz-B`'s goal id (guards the `null`-means-all regression).
- **Cross-surface:** as the `biz-A` **admin** (logged in for real), `GET /api/v1/goals?business_id=biz-B` → denied by `entities/goals/auth.js` (empty/forbidden, not `biz-B`'s goal) — proving the boundary holds through the entity routers too, not just the agent router.
- **Admin can't escape its pin:** the `biz-A` admin naming `businessId: 'biz-B'` on `/agent/plan` → `403 forbidden` even though the role differs.
- **Bypass canary:** the test must **fail** if run against a login that lets a client-supplied `businessId` leak into the session (the whole point of §4 invariant #3).

**Where it hooks in:** it exercises the assembled `createApp` handler, so it sits above `attachAuth` and below the real routers — the same integration seam the entity `http.test.js` suites use, but authenticated by cookie. Add it to the default `node --test` run.

---

## 6. Files to touch (build checklist, one session)

| # | File | Change |
|---|---|---|
| 1 | `db/migrations/0006_users.sql` (new) | `CREATE TABLE user (id, email UNIQUE, password_hash, role, business_id NULL FK, created_at)`. **DDL only in a numbered migration** (database pack). Applied on boot by the existing runner. |
| 2 | `apps/server/src/auth/password.js` (new) | `hash(plaintext)` / `verify(plaintext, hash)` over Node's built-in `crypto.scrypt` (self-salting string; no dependency). Unit-tested; never logs/persists plaintext. |
| 3 | `apps/server/src/entities/users/repository.js` (new) | `findByEmail(db, email)` → row or null. Read-only; no DDL. |
| 4 | `apps/server/src/auth.js` (modify) | Add `iat`/`exp` to the signed payload in `createSession`; reject absent/expired `exp` in `resolveActor` (§2 expiry hardening). Nothing else changes. |
| 5 | `apps/server/src/app.js` (modify) | Replace `/api/login`, `/api/logout`, `/api/me` (`app.js:107-132`) with `/api/v1/login` (credential verify — no `role`/`businessId` from body), `/api/v1/session` (`200 {actor}` or `{actor:null}`), `/api/v1/logout`. |
| 6 | seed hook (first-run seed task) | Insert the sample `business_admin` + `operator` users so login has real credentials — coordinates with the separate seed task; this doc only requires the two test users exist for §5. |
| 7 | `.env.example` (modify) | Document `SESSION_SECRET` (name only); note `Secure` cookie flag for TLS deployments. |
| 8 | `apps/server/src/__tests__/loginTenancy.test.js` (new) | The §5 negative test. |
| 9 | `apps/server/src/auth/__tests__/password.test.js`, `.../loginRoute.test.js` (new) | Password round-trip; login success sets cookie, failure sets none. |

**Out of scope (separate tasks, per the PRD's task-breakdown):** the login UI + `useShellSession` rewrite (`apps/web/`), the full seed dataset, coverage-gap closure, and the agent-loop end-to-end wiring. This doc is the server auth+session slice only.

---

## 7. Non-goals

- No change to `resolveScopeBusinessId` or any `entities/*/auth.js` — the scope logic is already correct and stays untouched.
- No server-side session store / revocation list (stateless signed cookie is the deliberate fit for this deployment; §2 trade-off).
- No operator-sees-all capability — remains explicitly denied by default.
- No frontend, payments, messaging, KYC/AML, or object-model changes.
