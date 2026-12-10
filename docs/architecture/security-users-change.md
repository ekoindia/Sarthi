# Security — Multi-User Businesses (Change A), adversarial threat model + enforcement checklist

**Owner:** Security Architecture · **Status:** Final for build — this is the checklist the developer builds to and the reviewer signs off against
**Date:** 2026-07-29
**Scope:** backend/API only — the four endpoints of Change A (`POST /api/v1/users`, `GET /api/v1/users`, `PATCH /api/v1/users/:id` deactivate/reactivate), the `0007` migration, and the `ROLES`/login/`attachAuth` changes they require. No UI. This doc does **not** redesign; it hardens and makes testable the invariants already fixed in [`data-model-users.md`](data-model-users.md), [`api-authz-users.md`](../specs/api-authz-users.md), [`roles-permissions-matrix.md`](../specs/roles-permissions-matrix.md), [`security-scope-isolation.md`](security-scope-isolation.md).

**Read live against HEAD (2026-07-29) before writing — these are the current facts every check below is anchored to:**

| Fact confirmed in code | File:line |
|---|---|
| `ROLES = ['operator', 'business_admin']` — `standard_user` **not yet present** | `apps/server/src/auth.js:16` |
| Session actor is `{role, businessId, userId}`, minted **only** from the stored row; `businessId` forced `null` for operator, `String(businessId)` otherwise | `apps/server/src/auth.js:28-48` |
| `attachAuth` verifies signature + `exp` only — it does **NOT** re-read the DB or check user `status` per request (that control does not exist yet) | `apps/server/src/auth.js:89-95` |
| `createSession` throws if `role` not in `ROLES`, or `business_admin` with falsy `businessId` | `apps/server/src/auth.js:29-30` |
| Login mints role/businessId from the row, never the request body; unknown-email and wrong-password return one byte-identical `401` after a real scrypt verify | `apps/server/src/entities/users/controller.js:40-54` |
| `findByEmail` does **NOT** filter `status='active'` today (no status column exists yet) | `apps/server/src/entities/users/repository.js:10-18` |
| Password hashing = scrypt `N=16384`, 16-byte salt, constant-time verify, dummy-salt timing burn; `hash()` is the only producer; plaintext never logged/returned | `apps/server/src/entities/users/password.js` |
| `repository.create` refuses to run without a pre-computed `passwordHash` (never hashes/sees plaintext itself) | `apps/server/src/entities/users/repository.js:34-37` |
| `SESSION_SECRET` fail-closed: throws at boot when `NODE_ENV=production` and the value is unset/empty; otherwise falls back to a published dev default | `apps/server/src/config.js:31-38` |
| Deny-by-default tenancy pattern to mirror: `isAdminOwn`/`listScopeBusinessId`/`canReadId`, no ad-hoc role checks in handlers | `apps/server/src/entities/businesses/auth.js:13-41` |
| `0006_users.sql` — current `user` DDL: no `status`, no role `CHECK`, comment-only `(role, business_id)` invariant | `db/migrations/0006_users.sql` |

**Reading key.** Every row below is one **testable check**. `[GATE]` = build must not ship without it. `[NEW]` = control does not exist in HEAD and must be added by this change. `[KEEP]` = control exists; the check is that it is **not regressed**. Verification is written as a command/observation a human or CI can run — pass = the stated observed result, fail = anything else.

---

## 1. Invariants under attack (the four pillars)

| # | Invariant | Fails open how (the thing we are defending against) |
|---|---|---|
| **P1** | Cross-tenant isolation: a `business_admin` acts only within `req.auth.businessId`; absent/forged/null scope **denies**, never means "all" | An unscoped `SELECT/UPDATE`, or a client-supplied `business_id` honored, exposes/mutates another business's users |
| **P2** | No privilege escalation: nobody creates an `operator` or grants a role above their own tier via this surface | Role read from client input, or an allowlist that includes `operator`, mints a platform-wide account |
| **P3** | Password secrecy: hashed at rest, never logged, never in any response body or error | Plaintext echoed on create, or `password_hash` selected into a response, or `req.body` logged |
| **P4** | `SESSION_SECRET` fail-closed: the app refuses to start / reject auth rather than sign sessions with a missing/published-default secret | A forgeable session (default secret in prod) lets an attacker mint any actor, defeating P1–P2 wholesale |

---

## 2. P1 — Cross-tenant access (deny-by-default tenancy)

| ID | Attack scenario | Required control | Runtime verification (pass = stated result) |
|---|---|---|---|
| **T1.1** `[GATE]` | Admin of `biz_acme` lists another business: `GET /api/v1/users?business_id=biz_other` | Query param `business_id` is **never read** for scope; scope is always `req.auth.businessId`. A param naming a different business ⇒ `403` **before** any query (`api-authz-users.md` §2.2 step 4) | `curl` as acme admin cookie → `403 {error.code:"forbidden"}`. Response body contains **no** `biz_other` user. Repeat with no cookie → `401`. |
| **T1.2** `[GATE]` | Admin of `biz_acme` creates a user under another business: `POST /api/v1/users` body includes `"business_id":"biz_other"` | `business_id` field is not honored; if present and ≠ session's ⇒ `403` before the `INSERT`. The `INSERT` binds `business_id = req.auth.businessId` unconditionally | `curl` create with foreign `business_id` → `403`. Then `SELECT count(*) FROM user WHERE business_id='biz_other' AND email=<attempted>` → **0** (no row written on the refused call). |
| **T1.3** `[GATE]` | Admin of `biz_acme` deactivates a user that belongs to `biz_other` (guesses/knows the id): `PATCH /api/v1/users/<biz_other_user_id>` | Scope predicate is **inside the same statement**: `UPDATE ... WHERE id=:id AND business_id=:callerBusinessId AND status='active'`. Foreign id matches 0 rows ⇒ `404` (existence never confirmed cross-tenant) | Seed a user in `biz_other`; `PATCH` it as acme admin → `404` (identical to a wholly-unknown id). Then `SELECT status FROM user WHERE id=<biz_other_user_id>` → **unchanged** (`active`). |
| **T1.4** `[GATE]` | Absent/null scope defaults to "all": force `req.auth.businessId` to be falsy (e.g. a malformed session) and issue a list/create | `scopeBusinessId(auth)` returns the concrete session value; if it is ever falsy the request **`403`s**, never falls back to an unfiltered `SELECT/UPDATE`. No code path builds a users query without a bound `WHERE business_id = ?` | Code-grep: every `user`-table query added by this change contains `WHERE business_id`. Unit test: call the guard with `{role:'business_admin', businessId:null}` → returns deny/`403`, not an unscoped query. |
| **T1.5** `[GATE]` | Forged tenancy via request headers (copying the legacy `microEntrepreneurs` `x-role`/`x-business-id` dev shim) | The users-admin handlers read tenancy **only** from `req.auth` (set once by `attachAuth`); no `x-role`/`x-business-id`/body/query role or business is read on `/api/v1/users*` | Code-grep `apps/server/src/entities/users/` for `x-role`, `x-business-id`, `headers[`, `body.role` used as scope, `body.business_id` → **no** occurrence feeds authorization. `curl` with `x-business-id: biz_other` header → ignored, still scoped to acme. |
| **T1.6** `[GATE]` | Cross-tenant existence oracle: distinguish "id exists in another business" from "id does not exist" via differing status codes/latency | Both return the **same** `404` with the same body (mirrors `businesses/auth.js#canReadId`) | Compare `PATCH` on a real foreign-business id vs. a random UUID: identical `404` body and code. |
| **T1.7** `[KEEP]` | DB-layer backstop bypass: a handler bug writes a `business_admin`/`standard_user` row with `NULL`/foreign business | `db/migrations/0007` adds `CHECK ((role='operator' AND business_id IS NULL) OR (role IN ('business_admin','standard_user') AND business_id IS NOT NULL))` | Against the migrated DB: `INSERT INTO user(... role='standard_user', business_id=NULL ...)` → **CHECK constraint failed**. |

---

## 3. P2 — Privilege escalation

| ID | Attack scenario | Required control | Runtime verification |
|---|---|---|---|
| **T2.1** `[GATE]` | Admin creates an operator: `POST /api/v1/users` with `"role":"operator"` | `assignableRoles()` is **server-constructed** = `['business_admin','standard_user']`, never includes `operator`; a `role` not in it ⇒ `400/403` before write (`api-authz-users.md` §3 Guard 1) | `curl` create `role:"operator"` as acme admin → `4xx`, **never** `201`, never silently downgraded. `SELECT count(*) FROM user WHERE role='operator' AND email=<attempted>` → **0**. |
| **T2.2** `[GATE]` | Admin invents a role above/outside the tier: `"role":"superadmin"` / `"root"` / `"business_owner"` | Same allowlist rejects any value not exactly in the two-element set; DB `CHECK (role IN ('operator','business_admin','standard_user'))` is the backstop | `curl` with each bogus role → `4xx`. Direct `INSERT` of a bogus role against migrated DB → **CHECK constraint failed**. |
| **T2.3** `[GATE]` | `standard_user` self-elevates or manages anyone: a `standard_user` session calls any of the four routes (even against its **own** business) | **Capability before tenancy** (`api-authz-users.md` §2.2): role check (`isBusinessAdmin`) denies at step 2, before scope is resolved — "it's my own business" is not a workaround. `operator` also `403`s here (no cross-business roster in this change) | `curl` all four routes with a `standard_user` cookie → `403` each. Repeat with an `operator` cookie → `403` each. |
| **T2.4** `[GATE]` | Role smuggled through an unexpected field / array / case: `"role":["standard_user","operator"]`, `"role":"OPERATOR"`, duplicate `role` keys | Allowlist check is exact-string membership on a single scalar; non-string/array/case-variant ⇒ reject (no normalization that could coerce `"OPERATOR"`→`operator`) | `curl` each variant → `4xx`, never `201` with an operator/elevated row. |
| **T2.5** `[NEW]` | `ROLES` mismatch lets an escalated row mint a session: DB accepts a role the app can't validate, or vice-versa | `apps/server/src/auth.js:16` `ROLES` gains `'standard_user'` **in the same change** as the `0007` `CHECK`, so DB-valid rows and session-mintable roles are the same set; `operator` stays mintable only from a genuinely-operator row | Unit: `createSession({role:'standard_user', businessId:'biz_acme', userId:'x'})` succeeds; `createSession({role:'root',...})` throws. Confirm `ROLES` and the `0007` `CHECK` list the **same three** values. |
| **T2.6** `[GATE]` | Escalation via the create response: admin reads the `201` body to confirm they minted an operator | Response `role` echoes the **stored** value, which the allowlist already capped; no path returns a role the DB did not accept | `curl` create `standard_user` → `201` body `role:"standard_user"`. No 4xx path returns a `201`-shaped success. |

---

## 4. P3 — Password handling

| ID | Attack scenario | Required control | Runtime verification |
|---|---|---|---|
| **T3.1** `[GATE]` | Plaintext at rest: initial password stored readable | Controller calls `password.hash(body.password)` and passes only the **result** to `repository.create`; `create` refuses to run without a pre-hashed `passwordHash` and never hashes/sees plaintext | After a create, `SELECT password_hash FROM user WHERE email=<new>` → value starts `scrypt$16384$…`, is **not** the plaintext, and differs across two creates of the same password (random salt). |
| **T3.2** `[GATE]` | Plaintext/hash in a response body: create/list/patch echoes the credential | No response-bound query selects `password_hash`; the list `SELECT` column list **excludes** it (never fetched, not stripped after the fact); create `201` and patch `200` bodies omit `password` and `password_hash` | `curl` create, list, deactivate, reactivate → `grep -i` each JSON body for `password` and `scrypt$` → **no match**. |
| **T3.3** `[GATE]` | Plaintext in logs: `req.body` / the password logged on the create path (success or error) | The create handler logs only non-secret fields (e.g. `email`, `role`) if it logs at all; no `console.log(body)`/`JSON.stringify(req.body)` on this route; errors surface `{code,message}` only, never the submitted password | Code-grep `apps/server/src/entities/users/` for `console.`/`log(` referencing `body`/`password`/`pw` → none on the credential path. Run a create with server stdout captured → the plaintext string appears **nowhere** in logs. Trigger a `400`/`409` on create → error body/log contains no password. |
| **T3.4** `[GATE]` | Plaintext in an error/validation echo: a `400` "invalid" response reflects the offending value | Validation errors name the **field**, not the value; the password value is never interpolated into a message | `curl` create with a deliberately bad password (e.g. too short, if validated) → error message references the field, contains no submitted characters. |
| **T3.5** `[KEEP]` | Hashing weakened/replaced: a new create path introduces a second, weaker hasher | `entities/users/password.js#hash` (scrypt, unchanged params) is the **only** producer of a `password_hash` in the codebase | Code-grep for `password_hash =` / `INSERT INTO user` — every write of the column traces to `password.hash()`. No new `createHash('md5'|'sha1')`, `bcrypt`, plaintext assignment introduced. |
| **T3.6** `[KEEP]` | Login timing/response oracle degraded by the new `status` filter | Deactivated-user login returns the **same** `401 invalid_credentials` as wrong-password/unknown-email, after the same real scrypt verify (no early return that leaks "exists but deactivated") | Login as a deactivated user vs. wrong password vs. unknown email → identical `401` body/code; no measurable branch that returns before `password.verify` runs. |

---

## 5. P4 — SESSION_SECRET fail-closed

**Confirmed existing behavior (do not weaken):** `config.js#sessionSecret()` returns `process.env.SESSION_SECRET` when set to a non-empty value; when unset/empty it **throws at boot** if `NODE_ENV=production`, otherwise returns the published dev default `'dev-insecure-session-secret-change-me'`. All session signing/verification (`auth.js#sign`) depends on this single value. **Honest scope note:** the existing control is *fail-closed on missing/empty in production*; it does **not** perform an entropy/length ("weak") check — the only "weak" value it actively refuses is the empty/unset case in production (and, by consequence, the published default is unreachable in production because reaching it requires an unset var, which throws). See gap **T4.4**.

| ID | Attack scenario | Required control | Runtime verification |
|---|---|---|---|
| **T4.1** `[KEEP][GATE]` | App boots in production with no secret → signs every session with a source-published default → attacker forges any actor | Boot throws when `NODE_ENV=production` and `SESSION_SECRET` unset/empty; process does not start | `NODE_ENV=production SESSION_SECRET= node <server entry>` → process **exits non-zero** with the "SESSION_SECRET is required…" error; no port bound. |
| **T4.2** `[KEEP]` | Forged/tampered/unsigned cookie accepted | `resolveActor` recomputes the HMAC and `timingSafeEqual`s it; length-mismatch or bad signature ⇒ `null` ⇒ `401` on protected routes, `{actor:null}` on `/session` | Send a cookie with a flipped signature byte, and one with no signature → `/api/v1/users` `401`; `/api/v1/session` `{actor:null}`. |
| **T4.3** `[KEEP]` | Secret documented as a real value / committed | `.env.example` lists `SESSION_SECRET=` (name only, blank); no real secret committed; `npm run setup` generates a random value | `grep SESSION_SECRET .env.example` → blank RHS. `git log -p` / working tree contains no real secret value. |
| **T4.4** `[NEW][recommended, not blocking]` | Production boots with a present-but-weak secret (e.g. `SESSION_SECRET=x`) — passes the current unset/empty check but is brute-forceable | The existing check does **not** guard entropy. *Recommended* addition (flagged as a gap, not silently invented into this change): in production, also refuse a `SESSION_SECRET` shorter than a minimum length. **If not added this session, record it as a known, accepted gap — do not claim strength validation exists.** | If implemented: `NODE_ENV=production SESSION_SECRET=x node <entry>` → refuses to start. If not implemented: this row stays open in STATUS, and T4.1's boot-throw-on-empty remains the only enforced guarantee. |

---

## 6. Regression guard — existing flows that must not break

Change A adds one resource and widens `ROLES` + the `user` schema + the login `status` filter + a per-request `attachAuth` active-user check. That last item is the only change that touches an existing hot path, so it is the primary regression risk. Verify each below at runtime after the change.

| ID | Existing flow | Must still hold | How to confirm |
|---|---|---|---|
| **R1** `[KEEP]` | **Login** (`POST /api/v1/login`) | Every pre-existing active user (`user_sample_admin` operator/admin seeds) logs in with unchanged credentials; unknown-email and wrong-password still return one identical `401` | Log in as each seeded row → `200 {actor:{role,businessId,userId}}`. Wrong password + unknown email → identical `401 invalid_credentials`. |
| **R2** `[NEW]` | **Login status gate** | `findByEmail` (or the login handler) additionally requires `status='active'`; a deactivated user cannot start a new session, with the same `401` (no distinguishable "deactivated" error) | Deactivate a user, then log in as them → `401 invalid_credentials` (not a new/leaky code). Reactivate → login `200`. |
| **R3** `[NEW]` | **Session** (`GET /api/v1/session`) + live-session revocation | `attachAuth` gains a per-request check that drops the session when the backing row is missing or `status!='active'`; a still-valid cookie for a since-deactivated user resolves to `{actor:null}`/`401` on its **next** request. An **active** user's session is unaffected | Active user: `/session` → `200 {actor:{…}}` unchanged. Deactivate that user (via admin), reuse their existing cookie → next `/session` `{actor:null}`, protected route `401`. Confirm a normal active session still works (no false revocation, no extra latency regression that breaks existing tests). |
| **R4** `[KEEP]` | **Plans** (`/api/v1/agent-plans`, agent routes) | Untouched by this change; a `standard_user` has the same read/write to Plans as a `business_admin`; operator/admin behavior unchanged | Existing Plans e2e/integration suite passes. Log in as a new `standard_user` → can view/act on Plans exactly like an admin. |
| **R5** `[KEEP]` | **Dashboard** (`/api/v1/dashboard*`) | Untouched; `standard_user` sees the dashboard identically to `business_admin` | Existing Dashboard suite passes; `standard_user` `GET` dashboard → same shape/scope as admin. |
| **R6** `[KEEP]` | **Migration runner** | `0007` applies once in its own transaction, recorded in `_migrations`; app boots on the migrated schema; the runner test's hard-coded file list is extended to include `0007` | `db/migrations/tests/migration-runner.test.js` updated to expect `0007` and passes; fresh-DB boot applies `0001..0007` with no error; re-boot is idempotent (no re-apply). |
| **R7** `[KEEP]` | **No new client-trust surface** | The four new routes read role/business from `req.auth` only; no existing handler is modified except login (status filter) and `attachAuth` (active check) and `ROLES` | Diff review: changes confined to `entities/users/*`, `auth.js` (`ROLES` + `attachAuth`), login `findByEmail` status filter, `db/migrations/0007*`, and the runner test. No edit to `businesses`/`agent`/`dashboard`/`settings` handlers. |

---

## 7. Build-time enforcement checklist (single sign-off list)

Reviewer confirms each; a `[GATE]` unchecked blocks the change.

- [ ] `[GATE]` `ROLES` in `auth.js` and the `0007` `CHECK` both list exactly `operator`, `business_admin`, `standard_user` (T2.5).
- [ ] `[GATE]` `db/migrations/0007_user_roles_status.sql` adds `status` + the role `CHECK` + the `(role,business_id)` `CHECK` via rebuild-and-swap; runner test extended to `0007` (T1.7, R6).
- [ ] `[GATE]` A dedicated `entities/users/adminAuth.js` provides `isBusinessAdmin`, `scopeBusinessId`, `assignableRoles` (=`['business_admin','standard_user']`); handlers contain **no** ad-hoc `if (role===)` (T2.1, mirrors `businesses/auth.js`).
- [ ] `[GATE]` Every handler runs the fixed order: `!auth→401`, `!isBusinessAdmin→403`, resolve own `businessId`, foreign `business_id`→403, query with `WHERE business_id=?` (T1.1–T1.5, T2.3).
- [ ] `[GATE]` Every `user`-table read/write added contains a bound `WHERE business_id = ?` = `req.auth.businessId`; no unscoped query; falsy scope ⇒ 403 (T1.4).
- [ ] `[GATE]` Deactivate/reactivate `UPDATE` carries `AND business_id=:caller` **in the same statement**; foreign id ⇒ 0 rows ⇒ 404 (T1.3, T1.6).
- [ ] `[GATE]` Last-admin guardrail: deactivate of the sole active `business_admin` refused `409 last_admin`, count+update in one transaction (`api-authz-users.md` §4).
- [ ] `[GATE]` `role` on create validated against the server-built allowlist; `operator`/bogus/array/case variants → 4xx, never written (T2.1, T2.2, T2.4).
- [ ] `[GATE]` `password.hash()` is the sole `password_hash` producer; list `SELECT` excludes `password_hash`; no body/log/error echoes plaintext or hash (T3.1–T3.5).
- [ ] `[GATE]` Login adds `status='active'`; deactivated login → identical `401` (R2, T3.6).
- [ ] `[GATE]` `attachAuth` drops sessions whose backing row is missing/`status!='active'`, without breaking active sessions (R3).
- [ ] `[GATE]` `SESSION_SECRET` boot-throw in production preserved; forged/tampered cookie → 401 (T4.1, T4.2).
- [ ] `[recommended]` Production weak-secret (present-but-short) refusal added, or logged as an accepted open gap (T4.4).
- [ ] `[GATE]` Regression: Plans, Dashboard, existing login suites pass; diff confined to the files in R7.

---

## STATUS

- **Proven (read/confirmed live on 2026-07-29):** the current `ROLES` set, `createSession`/`resolveActor`/`attachAuth` behavior (signature + `exp`, **no** per-request DB/status check today) in `apps/server/src/auth.js`; the login handler and its identical-`401` anti-enumeration path in `entities/users/controller.js`; `findByEmail` **not** filtering status today in `repository.js`; scrypt hashing and the "hash is the only producer / never logged / never returned" properties in `password.js`; `SESSION_SECRET` fail-closed-in-production behavior and the *absence* of any entropy/length check in `config.js`; the deny-by-default `businesses/auth.js` pattern; `0006_users.sql`'s current DDL; `.env.example` blank `SESSION_SECRET`. This document is the security spec/checklist for those facts.
- **Unproven / not done in this session:** No code was written or run. `0007`, `adminAuth.js`, the four handlers, the `ROLES` widening, the login `status` filter, and the `attachAuth` active-user check **do not exist in HEAD** — they are `[NEW]` controls this checklist requires the build to add. None of the runtime verifications above (T1–T4, R1–R7) were executed here; they are the checks the developer and reviewer run against the built change, not observed results.
- **Open questions / accepted gaps:** (1) **T4.4** — no production weak-secret (entropy/length) check exists today; adding one is recommended but out of Change A's tight scope. Until added, the enforced `SESSION_SECRET` guarantee is *boot-throw on unset/empty in production* only — do not describe it as strength validation. (2) `standard_user` vs. `business_user` literal, and platform-wide vs. per-business email uniqueness — both resolved in the approved data-model/API docs (`standard_user`, platform-wide) and carried unchanged here; neither is a security ambiguity. (3) The `attachAuth` per-request active-user check (R3) adds one indexed `findById` per request to existing hot paths — confirm it does not regress latency-sensitive existing tests when implemented.
</content>
</invoke>
