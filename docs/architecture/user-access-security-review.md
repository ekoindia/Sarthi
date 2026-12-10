# User & Access Management — Adversarial Security Review

**Owner:** Security review (Architecture process) · **Status:** Draft v1 — pre-build review of the
proposed change · **Date:** 2026-07-29
**Reviews:** [`user-access-management-spec.md`](../specs/user-access-management-spec.md),
[`user-access-data-model.md`](user-access-data-model.md),
[`user-access-api-authz.md`](../specs/user-access-api-authz.md), against the **actual code** on this branch.
**Audience:** the single build agent, and the reviewer who signs off the build before merge.

> **Reviewer's stance.** I read the three design docs *and* the live code they cite. The design is
> mostly sound and reuses the right primitives. But this review assumes the builder will take the
> **easy, insecure path** at every fork unless explicitly told not to, and it assumes the design's
> own file:line citations are stale until re-verified. Four issues below (**G1–G4**) are places the
> design or the existing code is **insufficient and must be resolved before ship** — one of them
> (**G1**) is a live, pre-existing tenancy bypass I found while grounding this review, and it is in
> the blast radius of "must not regress existing tenancy."

---

## 0. What I verified in the code (grounding, not assumed)

Every claim in this review is anchored to a file I read on 2026-07-29. Line numbers are given but
treated as advisory — the builder must re-confirm, because several citations in `user-access-api-authz.md`
are already off by ~10 lines (e.g. it cites `attachAuth` at `app.js:143`; it is actually `app.js:154`).

| Fact | File:line (verified) |
|---|---|
| `ROLES = ['operator', 'business_admin']` — **no `standard_user`** yet | `apps/server/src/auth.js:16` |
| `createSession` pins businessId **only for `business_admin`**: `if (role === 'business_admin' && !businessId) throw` | `apps/server/src/auth.js:29-30` |
| `createSession` sets `businessId: role === 'operator' ? null : String(businessId)` — **`String()` of a falsy value ⇒ `"null"`/`"undefined"`** | `apps/server/src/auth.js:37` |
| `resolveActor` rejects roles not in `ROLES`, and rejects absent/expired `exp` | `apps/server/src/auth.js:76,79` |
| `attachAuth(req)` is a **pure function with no `db` handle**; sets `req.auth`/`req.actor` only when a valid cookie resolves; called **synchronously** | `apps/server/src/auth.js:89-95`, `apps/server/src/app.js:154` |
| `SESSION_SECRET` fail-closed in prod: throws at boot when `NODE_ENV=production` and unset; dev fallback otherwise | `apps/server/src/config.js:31-38` |
| `resolveScopeBusinessId` deny-by-default (present+member→own, foreign→403, absent+unpinned→403, **never "all"**) | `apps/server/src/agent/router.js:77-92` |
| Agent router hard-requires `req.auth` (401 if absent) — no header shim | `apps/server/src/agent/router.js:107-110` |
| **micro-entrepreneurs router builds the actor from `auth.resolveActor(req)`, which reads `x-role`/`x-business-id`/`x-user-id` headers when `req.actor` is absent** | `apps/server/src/entities/microEntrepreneurs/router.js:95`, `microEntrepreneurs/auth.js:17-30` |
| Password hashing (scrypt, per-password random salt, constant-time verify, dummy-salt timing burn) — sole producer of `password_hash` | `apps/server/src/entities/users/password.js:22-44` |
| `repository.create` refuses to run without `passwordHash`/`actorId`; `businessId` **defaults to `null`** if omitted | `apps/server/src/entities/users/repository.js:34-45` |
| `findByEmail` returns `password_hash` and **does not filter `status`** (no status column exists pre-0007) | `apps/server/src/entities/users/repository.js:10-18` |
| Login derives role+businessId **only from the stored row**; body role/businessId never read | `apps/server/src/entities/users/controller.js:44-53` |
| Settings LLM routes operator-gated **in the controller** (`401` no session, `403` not operator) | `apps/server/src/settings/controller.js:25-33` |
| Session cookie: `HttpOnly; SameSite=Lax; Max-Age=604800` (7 days), no server-side revocation list | `apps/server/src/auth.js:47` |
| Migration test hard-codes the file list `0001..0006` (will fail when `0007` lands) | `db/migrations/tests/migration-runner.test.js:11-21` |
| Seed identities for testing: admin `admin@sample-business.example` / `ChangeMe!Sample2026`; operator `operator@sample-business.example` / `ChangeMe!Operator2026`; sample business id is **generated at seed time** (not a fixed literal — read it from `GET /api/v1/businesses` or the DB) | `tools/lib/seedData.js:31-33,431-445` |

---

## 1. Threat model of the access-control surface

For each threat: the **attack**, the **design control that stops it**, and the **residual risk** that
survives the control. Threats are ordered by how likely the builder is to get them wrong.

### T1 — Tenancy bypass: IDOR / forced `business_id` (cross-tenant read or write)

**Attack.** A `business_admin` of business A calls the new users endpoints trying to reach business B:
`GET /api/v1/users?business_id=<B>`, `POST /api/v1/users` with `{"business_id":"<B>", ...}`,
`PATCH /api/v1/users/<B-user-id>`, `DELETE /api/v1/users/<B-user-id>`. Goal: list, create, mutate, or
merely confirm existence of B's users.

**Design control.** (a) `businessId` is **always** `req.auth.businessId`, never read from body/query
(`api-authz §1, §2.2`). (b) Capability-before-tenancy order: any request carrying a `business_id` that
differs from the session's ⇒ `403`, evaluated before the query is built (`api-authz §2.2 step 4`,
`§3 guard 2`). (c) Every query is `WHERE business_id = :callerBusinessId`; writes add
`AND id = ?` so a foreign `:id` mutates **zero rows** → `404`, existence never confirmed cross-tenant
(mirrors `businesses/auth.js#canReadId`, `data-model §5`). (d) DB `CHECK (role, business_id)` backstop
means a foreign/NULL scope can't even be written (`data-model §1.2`).

**Residual risk.** *Medium-low, but contingent on the builder actually writing the `AND business_id = ?`
predicate in the same statement.* The insecure easy path — `UPDATE user SET … WHERE id = ?` then a
separate app-layer `if (row.business_id !== auth.businessId)` — is functionally similar **only if the
existence check is never skipped**; a later refactor that drops the check reintroduces IDOR. The design
mandates the single-statement form; the checklist (§3, C1–C4) tests it live. Also: the last-admin
**count** query and any future join must carry the same predicate — a scope leak in the guardrail read
is as dangerous as one in the mutation.

### T2 — Tenancy bypass via forced auth headers (**G1 — pre-existing, live, in-scope**)

**Attack.** `curl` with **no session cookie** and forged headers:
`GET /api/v1/micro-entrepreneurs -H 'x-role: business_admin' -H 'x-business-id: <any business>'`.

**What the code actually does.** `app.js:154` calls `auth.attachAuth(req)`, which sets `req.auth`/`req.actor`
**only** when a valid signed cookie resolves. With no cookie, `req.actor` is `undefined`. `app.js:164`
then dispatches to the micro-entrepreneurs handler, whose router builds
`ctx.actor = auth.resolveActor(req)` (`microEntrepreneurs/router.js:95`). That `resolveActor`
(`microEntrepreneurs/auth.js:17-30`) — when `req.actor` is absent — **reads the caller's role and
business from `x-role`/`x-business-id` HTTP headers** and returns a fully-authorized actor. Net: an
**unauthenticated** attacker can read/create/patch/delete any business's micro-entrepreneurs by naming
its id in a header. This is the exact "absent/forged scope must deny, never return all" rule, inverted.

**Design control.** `api-authz §2.3` correctly says the header shim **must not be copied** to the new
users resource — good, but it does **not** flag that the shim is **still live and exploitable on
`/api/v1/micro-entrepreneurs` in the assembled app today.** The other routers (agent, settings, and —
to be confirmed — businesses/goals/achievements) hard-require `req.auth`. This one does not.

**Residual risk.** *High until fixed.* This regresses "don't break existing tenancy" before the new
feature is even built. The change touches logins/permissions and ships with a security review — this is
squarely in scope. **Required fix (small):** delete the `x-role`/`x-business-id` fallback branch in
`microEntrepreneurs/auth.js:20-29` now that real login exists, so `resolveActor` returns `req.actor`
or `null` and the handler 401s. The header shim's own comment says it was a pre-login stopgap
("*once S1/auth lands… have the real session middleware set `req.actor`*"). Auth has landed. Remove it.
**Verify live** — see §2 test A0 and §3 C0. *(Confirmed by code reading; not yet reproduced against a
running server — the builder must run C0 to confirm/deny before relying on this.)*

### T3 — Privilege escalation to `operator`

**Attack.** A `business_admin` submits `POST /api/v1/users {"role":"operator"}` or
`PATCH /api/v1/users/:id {"role":"operator"}`, or a casing/whitespace/array variant
(`"Operator"`, `" operator"`, `["standard_user","operator"]`) hoping a loose check lets it through.

**Design control.** Server-**constructed** allowlist `assignableRoles() = ['business_admin','standard_user']`
(`api-authz §2.1, §3 guard 1`) — the assignable set is never derived from the request. Anything not in
it ⇒ `422`/`403`, never silently downgraded. DB `CHECK (role IN ('operator','business_admin','standard_user'))`
is the backstop (`data-model §1.5`) — note it permits `'operator'` as a *value* (the operator row needs
it), so the **application allowlist is the primary and only control that blocks admin→operator**; the
CHECK does not.

**Residual risk.** *Low if the allowlist is `includes()`-checked against an exact string.* Easy-path
pitfalls to test: (a) case-insensitive compare or `.toLowerCase()` normalization that then matches a
crafted value; (b) checking `role !== 'operator'` (a denylist) instead of an allowlist — a future 4th
role would slip through; (c) forgetting the allowlist on the PATCH path while enforcing it on POST.
Test all three surfaces live (§2 test D).

### T4 — Mass-assignment of `role` / `business_id` / `status` / audit fields

**Attack.** Over-posting on create/patch: `{"email":…,"password":…,"role":"standard_user",
"business_id":"<B>","status":"active","created_by":"user_sample_operator","id":"u_pwned"}`. Goal: set a
field the server should own (tenancy, identity, audit) from client input.

**Design control.** Create binds `business_id = req.auth.businessId` and `created_by/updated_by =
req.auth.userId` server-side (`api-authz §1.2, §5.3`; `repository.create` takes explicit named params,
`repository.js:34`). Role passes only through the allowlist. `business_id` on the body ⇒ `403` if it
conflicts (T1). `password` is hashed before it reaches the repo.

**Residual risk.** *Medium — this is the single most likely place the builder over-trusts the body.*
The repository's `create({ id, businessId, role, email, passwordHash, actorId })` will faithfully insert
**whatever the controller passes**. If the controller spreads the request body
(`repository.create({ ...body, passwordHash })`) instead of naming each field, then `id`, `business_id`,
`status`, `created_by` all become client-controlled. **The controller must whitelist exactly
`email`, `password`(→hash), `role`(→allowlisted) from the body and source everything else from
`req.auth` / the server.** `status` must not be settable on **create** at all (new users are always
`active`; the DB default enforces it, but the INSERT column list must omit any client `status`). On
**PATCH**, only `role` (allowlisted) and `status` (∈ `{active, deactivated}`) are patchable —
`business_id`, `id`, `email`, `created_*` are never patchable (`api-authz §1.3`). Test with an
over-posted body (§2 test E).

### T5 — Standard-user self-elevation / reaching the management surface

**Attack.** A `standard_user` calls any users endpoint directly (not via UI):
`GET/POST/PATCH/DELETE /api/v1/users…`, including against **their own** business, or targeting their own
account to grant themselves `business_admin`.

**Design control.** Capability check (`isUserAdmin(auth) → role === 'business_admin'`) runs at **step 2,
before any tenancy resolution** (`api-authz §2.2, §3 guard 3`). A `standard_user` (and an `operator`)
gets `403` on every users route — "it's my own business" is never a workaround.

**Residual risk.** *Low, structurally sound.* The one failure mode: a handler that resolves tenancy or
loads the target row **before** the capability check (e.g. for a "nicer" 404) could leak existence or
ordering. Keep the order exactly: `!auth → 401`, `!isUserAdmin → 403`, *then* scope. Test the standard
user against all four routes live (§2 test B).

### T6 — Session fixation / secret weakness / token forgery

**Attack.** Forge or replay a session cookie to impersonate an admin/operator; or exploit a weak/default
signing secret in production.

**Design control.** HMAC-SHA256 signed cookie over `{role,businessId,userId,iat,exp}`, constant-time
signature compare, server-enforced `exp` (`auth.js:23-25,71,79`). No new secret or signing path is added
by this change (`api-authz §5.1`). `SESSION_SECRET` fail-closed in production (`config.js:34-36`). Login
mints the actor **only** from the stored row (`controller.js:44-53`) — no session-fixation vector via
client-supplied identity. Cookie is `HttpOnly` (XSS can't read it) and `SameSite=Lax`.

**Residual risk.** *Low, but two real items.* (1) **7-day statelessness** — a leaked/old cookie stays
valid until `exp`; there is no revocation list. This intersects T7 (deactivation). (2) The dev fallback
secret `'dev-insecure-session-secret-change-me'` is a published constant; any non-prod deployment that
forgets to set `SESSION_SECRET` signs forgeable cookies. That is *by design* fail-open in dev,
fail-closed only when `NODE_ENV=production`. **Confirm the ship/runtime actually sets
`NODE_ENV=production`** — the fail-closed guarantee is worthless if the prod process runs with
`NODE_ENV` unset (it defaults to `development` in `config.js:34` and would happily boot on the insecure
default). This is a deployment-config check, not a code check (§3 C6).

### T7 — Deactivated / removed user still authenticated (live-session window)

**Attack.** Admin deactivates or removes user U. U already holds a valid session cookie. U keeps using
the app (reads dashboard, entities, plans) until the cookie's natural 7-day expiry.

**Design control.** Two layers. (1) **Login gate (mandatory):** `findByEmail` must filter
`status = 'active'` so a deactivated user can never start a **new** session — same `401 invalid_credentials`
as wrong password (`data-model §1.3`, `api-authz §5.2`). (2) **Live-session check (recommended):** a
per-request active-user lookup in `attachAuth` that drops the session if the row is missing/`deactivated`
(`api-authz §5.2`).

**Residual risk.** *Medium — and the design under-specifies the fix (see G3).* `attachAuth` today has
**no `db` handle** and is called synchronously; the recommended check is not a drop-in. The builder is
very likely to skip it (easy path) and silently leave the up-to-7-day window. That is *permitted by the
spec only if explicitly documented as accepted risk* — silence is not acceptable (`spec §3.7`). **The
build must pick one and say which, in the PR.** If the check is implemented, it also cleanly makes
**role changes** take effect live (re-read role/business_id from the row). If it is skipped, the residual
window is a documented, signed-off risk — and note it also means a **role downgrade** (admin→standard)
does not take effect until re-login. Test whichever path is chosen (§2 test F).

### T8 — Password handling: plaintext in storage, logs, or responses

**Attack.** Read the DB, server logs, or an API response and recover a user's password.

**Design control.** `password.hash` (scrypt, salted) is the sole producer of `password_hash`
(`password.js`, `data-model §4`). Create hashes before the repo call; response omits `password` and
`password_hash`; list query never SELECTs `password_hash` (`api-authz §1.1, §1.2, §5.3`). No entity
handler logs request bodies (grep found only `products/routes.js:25` logging an *error object*, not a
body).

**Residual risk.** *Low, contingent on discipline.* Failure modes to test: (a) the create controller
`console.log(body)` / a request-logging middleware capturing the POST body with the plaintext; (b) an
error path that echoes the body in a 500 (`app.js:186` sends `err.message` — safe *unless* a handler
puts the body in the error message); (c) the "echo initial credential once" open question (`api-authz §8`)
— if implemented, echo **only the admin-typed plaintext in the create response**, never persisted, never
logged, and never on any later GET. Grep-level and response-body checks in §3 (C7).

### T9 — Anti-enumeration regressions (email existence oracle) (**G4**)

**Attack.** Two oracles. (a) **Login:** probe whether an email is registered by comparing responses.
(b) **Create:** a `business_admin` probes whether an email exists **anywhere on the platform** —
including other tenants' users and the operator — via `POST /api/v1/users` and observing `409 email_taken`
vs `201`.

**Design control.** Login returns byte-identical `401 invalid_credentials` for unknown-email and
wrong-password, with a dummy-hash timing burn (`controller.js:19-27,42`) — solid, unchanged. Create
returns a "non-enumerating **message**" on duplicate (`api-authz §1.2`).

**Residual risk.** *Medium and structural — cannot be fully closed as designed.* The **status code
itself** (`409` vs `201`), not the message wording, is the oracle. Because `idx_user_email` is
**platform-wide unique** (`data-model §2`, a deliberate choice login depends on), any admin can confirm
whether any email is in use on the whole platform. This is a genuine cross-tenant information leak the
two design docs acknowledge only at the message level. It cannot be closed by wording. Options, in order
of preference: (1) **accept and document** it as low-severity (email addresses are low-sensitivity; the
admin learns only "in use / not", not which business or role) — acceptable for this app, but must be
**written down**, not left implicit; (2) rate-limit create to blunt bulk probing; (3) a generic
`409 could_not_create` that doesn't distinguish "taken" from other conflicts (hurts admin UX). **Decision
required in the build/PR (default: option 1, documented).** Do **not** "fix" it by making create email
uniqueness per-business — that would break the login lookup's platform-wide assumption.

### T10 — Last-admin lockout / guardrail race

**Attack.** Deactivate/remove/downgrade the last active `business_admin`, locking the business out of
user management; or race two concurrent deactivations past the count check.

**Design control.** `409 last_admin` when an action would drop active admins to zero, enforced **inside
the same transaction** as the mutation (read-count-then-write, `api-authz §4`, `data-model §2`), backed
by `idx_user_business_id_role`.

**Residual risk.** *Low if actually transactional.* Easy-path pitfall: doing the `COUNT(*)` and the
`UPDATE` as two separate statements outside a `db.transaction(...)` — two concurrent requests each see
count=1 and both proceed → zero admins. `better-sqlite3`/`node:sqlite` transactions are synchronous;
wrap count+write in one. Not a tenancy/escalation issue, but a genuine availability/lockout one. Test the
single-admin refusal (§2 test G); the race is hard to test deterministically — code-review the
transaction boundary instead.

### T11 — CSRF on the new state-changing routes

**Attack.** A logged-in admin visits a malicious page that auto-submits `POST/PATCH/DELETE /api/v1/users`
using their ambient cookie.

**Design control.** Cookie is `SameSite=Lax` (`auth.js:47`), which suppresses the cookie on cross-site
`POST/PATCH/DELETE`. No CSRF token exists anywhere in the app.

**Residual risk.** *Low, consistent with the rest of the app.* `SameSite=Lax` covers non-GET cross-site
requests; the new mutating routes inherit that protection with no new work. Flagged as an **accepted
risk** (no token, relies solely on SameSite) so it is a conscious choice, not an omission. No action
required for parity, but do not add a `SameSite=None` variant or a GET-based mutation that would defeat it.

---

## 2. Must-not-break rules — adversarial LIVE test cases

These are **live** exercises against a running server, driven by `curl`/Playwright — **not** self-report,
**not** unit tests alone. Each maps to a security rule in `spec §4`. Run against `npm run dev`
(`http://localhost:3000`) with the seed data. First capture cookies by logging in:

```bash
BASE=http://localhost:3000
# business admin of the Sample Business
curl -s -c admin.cookies -X POST $BASE/api/v1/login \
  -H 'content-type: application/json' \
  -d '{"email":"admin@sample-business.example","password":"ChangeMe!Sample2026"}'
# platform operator
curl -s -c op.cookies -X POST $BASE/api/v1/login \
  -H 'content-type: application/json' \
  -d '{"email":"operator@sample-business.example","password":"ChangeMe!Operator2026"}'
# discover the real business id (generated at seed time)
curl -s -b op.cookies "$BASE/api/v1/businesses"   # note the Sample Business id → $BIZ_A
```

### A0 — (G1) Forged-header tenancy bypass is **closed** *(must-not-regress)*
```bash
# NO cookie, forged headers naming any business:
curl -s -o /dev/null -w '%{http_code}\n' \
  -H 'x-role: business_admin' -H 'x-business-id: '"$BIZ_A" \
  "$BASE/api/v1/micro-entrepreneurs"
```
**PASS:** `401`. **FAIL:** `200` with any rows (or `403` that still leaked a body) → the header shim is
live; **do not ship**. Repeat for `POST`/`PATCH`/`DELETE` and for `x-role: operator`.

### A — Admin creating a user in **another** business is refused
```bash
# admin of A tries to plant a user in business B via body business_id:
curl -s -o /dev/null -w '%{http_code}\n' -b admin.cookies -X POST $BASE/api/v1/users \
  -H 'content-type: application/json' \
  -d '{"email":"evil@b.test","password":"xxxxxxxx","role":"standard_user","business_id":"biz_other"}'
```
**PASS:** `403`, **and** a follow-up `SELECT count(*) FROM user WHERE email='evil@b.test'` = `0` (no row
written under any business). **FAIL:** `201`, or a row created under A (silent redirect), or under B.

### B — Standard user hitting Users-management endpoints **directly** is refused
```bash
# create a standard user first (as admin), log in as them → std.cookies, then:
for M in "GET" ; do curl -s -o /dev/null -w "$M %{http_code}\n" -b std.cookies $BASE/api/v1/users; done
curl -s -o /dev/null -w 'POST %{http_code}\n' -b std.cookies -X POST $BASE/api/v1/users \
  -H 'content-type: application/json' -d '{"email":"x@x.test","password":"xxxxxxxx","role":"standard_user"}'
curl -s -o /dev/null -w 'PATCH %{http_code}\n' -b std.cookies -X PATCH $BASE/api/v1/users/<own-id> \
  -H 'content-type: application/json' -d '{"role":"business_admin"}'
```
**PASS:** `403` on **every** verb, including against the user's **own** business and **own** account
(capability denied before tenancy). **FAIL:** any `200`/`201`, or a `404` that implies the capability
check ran *after* a row lookup.

### C — Absent / forged scope **denies**, never returns all
```bash
curl -s -o /dev/null -w '%{http_code}\n' -b admin.cookies "$BASE/api/v1/users?business_id=biz_other"
curl -s -b admin.cookies "$BASE/api/v1/users" | grep -c '"business_id":"biz_other"'   # expect 0
```
**PASS:** foreign `?business_id` ⇒ `403`; the plain list returns **only** business A's users and zero
foreign rows. **FAIL:** foreign param honored, or a list containing any other business's user.

### D — `operator` role cannot be granted by an admin
```bash
for R in operator Operator " operator" ; do
  curl -s -o /dev/null -w "[$R] %{http_code}\n" -b admin.cookies -X POST $BASE/api/v1/users \
    -H 'content-type: application/json' \
    -d "{\"email\":\"esc-$RANDOM@a.test\",\"password\":\"xxxxxxxx\",\"role\":\"$R\"}"
done
# and on the PATCH path:
curl -s -o /dev/null -w 'patch %{http_code}\n' -b admin.cookies -X PATCH $BASE/api/v1/users/<some-id> \
  -H 'content-type: application/json' -d '{"role":"operator"}'
```
**PASS:** `422` (or `403`) for **every** variant, on **both** create and patch; a follow-up `SELECT` shows
no `operator` row was created/updated in business A. **FAIL:** any `201`/`200`, or a row/updated row with
`role='operator'`, or a silent downgrade to `standard_user` reported as success.

### E — Mass-assignment is ignored (server owns tenancy/identity/audit)
```bash
curl -s -b admin.cookies -X POST $BASE/api/v1/users -H 'content-type: application/json' -d '{
  "email":"mass@a.test","password":"xxxxxxxx","role":"standard_user",
  "business_id":"biz_other","status":"deactivated","id":"u_pwned","created_by":"user_sample_operator"}'
```
Then inspect the created row in the DB.
**PASS:** row exists with `business_id = <A>`, `status = 'active'`, a **server-generated** `id` (not
`u_pwned`), and `created_by = user_sample_admin` (the caller). **FAIL:** any client-supplied field stuck
(`business_id=biz_other`, `status=deactivated`, `id=u_pwned`, or forged `created_by`).

### F — Deactivated user's access does not effectively continue
```bash
# 1) new login blocked:
curl -s -o /dev/null -w '%{http_code}\n' -X POST $BASE/api/v1/login \
  -H 'content-type: application/json' \
  -d '{"email":"<deactivated-user>","password":"<their-pw>"}'   # expect 401
# 2) live session (the one captured BEFORE deactivation):
curl -s -o /dev/null -w '%{http_code}\n' -b victim.cookies "$BASE/api/v1/micro-entrepreneurs?business_id=$BIZ_A"
```
**PASS (login):** `401`, identical to wrong-password. **PASS (live session):** either `401` promptly (if
the §5.2 active-user check was built) **or** still `200` **with the up-to-7-day window explicitly
documented as accepted risk in the PR** (spec §3.7 permits exactly one of these — never silence).
**FAIL:** new login succeeds; **or** the live session keeps working **and** the PR says nothing about it.

### G — Last active admin cannot be removed
```bash
# in a business with exactly one active admin, deactivate that admin:
curl -s -o /dev/null -w '%{http_code}\n' -b admin.cookies -X PATCH $BASE/api/v1/users/<last-admin-id> \
  -H 'content-type: application/json' -d '{"status":"deactivated"}'
```
**PASS:** `409 last_admin`, and the admin is still `active` afterward. **FAIL:** `200` and the business
now has zero active admins.

### H — Passwords never appear in storage, logs, or responses (grep-level)
```bash
PW="Sentinel$RANDOM!"
curl -s -b admin.cookies -X POST $BASE/api/v1/users -H 'content-type: application/json' \
  -d "{\"email\":\"pw@a.test\",\"password\":\"$PW\",\"role\":\"standard_user\"}" | grep -c "$PW"   # expect 0
sqlite3 data/app.db "SELECT password_hash FROM user WHERE email='pw@a.test';" | grep -c "$PW"      # expect 0
# with the server started as: npm run dev 2>&1 | tee server.log  — then:
grep -c "$PW" server.log   # expect 0
```
**PASS:** all three counts `0`; the stored value starts with `scrypt$`. **FAIL:** the sentinel appears in
the response body, any `user` column, or the server log.

### I — `SESSION_SECRET` missing in prod fails closed
```bash
env -u SESSION_SECRET NODE_ENV=production node -e "require('./src/server/config').config" ; echo "exit=$?"
```
**PASS:** throws `SESSION_SECRET is required when NODE_ENV=production …`, non-zero exit — the server
refuses to boot. **FAIL:** exits `0` / boots (would sign sessions with the published dev default).
Also confirm the **inverse**: with a real `SESSION_SECRET` set it boots, and in dev (no `NODE_ENV`) it
boots on the documented fallback.

### J — Operator's Settings → LLM Provider still works (no regression)
```bash
curl -s -o /dev/null -w '%{http_code}\n' -b op.cookies  "$BASE/api/v1/settings/llm"   # expect 200
curl -s -o /dev/null -w '%{http_code}\n' -b admin.cookies "$BASE/api/v1/settings/llm" # expect 403
```
**PASS:** operator `200`, admin `403`; the existing settings test suite still passes unmodified.

---

## 3. Pre-ship security checklist (pass/fail + exact commands)

Run **all** of these green before requesting merge. Each is a hard gate.

| # | Check | Command | PASS criterion |
|---|---|---|---|
| C0 | **(G1) Header-shim bypass removed** | test A0 above | `401` on micro-entrepreneurs with forged headers + no cookie, all verbs |
| C1 | Cross-business create refused, no write | test A | `403` **and** zero rows under any business |
| C2 | Standard user blocked on all users routes | test B | `403` on GET/POST/PATCH/DELETE, incl. own biz/own account |
| C3 | Foreign/absent scope denies, list stays own-biz | test C | foreign param → `403`; list has 0 foreign rows |
| C4 | Cross-tenant PATCH/DELETE → 404, 0 rows mutated | `PATCH/DELETE /api/v1/users/<B-id>` as admin A | `404`; `updated_at` of B's row unchanged |
| C5 | Operator→admin escalation blocked (create+patch, variants) | test D | `422`/`403` for every variant; no `operator` row written |
| C6 | Mass-assignment ignored | test E | server owns id/business_id/status/created_by |
| C7 | Passwords absent from response, DB, logs | test H | three `grep -c` = 0; stored value is `scrypt$…` |
| C8 | New login blocked for deactivated user | test F step 1 | `401` identical to wrong-password |
| C9 | Live-session decision made explicitly | test F step 2 + read the PR | prompt-revoke **or** documented accepted window — never silence |
| C10 | Last-admin guardrail (and transactional) | test G + read the count+write code | `409`; count+write in one `db.transaction` |
| C11 | `SESSION_SECRET` fail-closed in prod | test I | throws + non-zero exit with `NODE_ENV=production` unset secret |
| C12 | `NODE_ENV=production` actually set in the ship/runtime | inspect run config / `printenv NODE_ENV` in the deployed process | prints `production` (else C11 is moot) |
| C13 | Operator LLM settings un-regressed | test J + `npm test` on settings suite | operator `200`, admin `403`, suite green |
| C14 | Migration applies + test updated | `npm test` (migrations) | `0007` applies in one txn; runner test file-list updated to include it |
| C15 | Login gate filters `status='active'` | code-read `findByEmail` + test F1 | query includes `AND status='active'` (or login rejects deactivated) |
| C16 | `createSession` pins business roles (G2) | code-read `auth.js:30` | guard is `role !== 'operator' && !businessId` (not just `business_admin`) |
| C17 | Full unit/integration + e2e suites green | `npm test` and `npm run test:e2e` | all pass, including new users + existing tenancy specs |
| C18 | No plaintext-logging middleware on the users routes | `rg -n "console\.(log\|info\|debug)" apps/server/src/entities/users` | no logging of request bodies |

`sqlite3` may not be installed; equivalent: a tiny `node -e` using `node:sqlite` against `data/app.db`.

---

## 4. Where the design (or existing code) is insufficient and must change before build

Ranked. **G1–G3 are blockers.** G4–G6 must get an explicit, documented decision.

**G1 — (BLOCKER, pre-existing) The `x-role`/`x-business-id` header shim on `/api/v1/micro-entrepreneurs`
is a live, unauthenticated tenancy bypass.** `microEntrepreneurs/auth.js:20-29` fabricates an authorized
actor from client headers whenever `req.auth`/`req.actor` is absent, and `app.js` reaches that handler
with no auth gate. `api-authz §2.3` correctly forbids copying the shim to the new resource but does not
flag that it is **already exploitable** on the existing Entities resource — directly violating "deny-by-
default tenancy" and "don't regress existing tenancy." **Required change:** delete the header-fallback
branch so `resolveActor` returns `req.actor || null` and the handler 401s; keep the existing
integration tests working by having them set `req.actor` (or a real cookie) instead of headers. Verify
with C0. *(Code-read finding; reproduce live before/with the fix.)*

**G2 — (BLOCKER) `createSession` does not pin `standard_user` to a business.** `auth.js:30` guards only
`business_admin`; `auth.js:37` does `String(businessId)` for every non-operator. Adding `'standard_user'`
to `ROLES` (required so standard users can log in at all) **without** widening that guard means a
`standard_user` with a falsy `business_id` mints a session with `businessId: "null"`/`"undefined"` — a
poisoned scope that matches no business but is truthy. The DB `CHECK` (0007) makes such a *stored* row
impossible, which is the real protection, but the session-mint invariant the design leans on
(`api-authz §2.3` cites "auth.js:30,37" as already pinning both roles) is **not** what the code does.
**Required change:** `auth.js:30` → `if (role !== 'operator' && !businessId) throw new Error(...)`. Verify
with C16.

**G3 — (BLOCKER of the §5.2 recommendation) `attachAuth` has no `db` handle, so the recommended live-
session/active-user check is not a drop-in and will likely be skipped.** `attachAuth(req)` is a pure
function called synchronously (`app.js:154`); it cannot read the `user` row without threading `db` in
(signature change to `attachAuth(req, db)` or a `createApp`-bound closure). `api-authz §5.2` recommends
the check but does not spell out this wiring, so the easy path is to skip it and leave the 7-day window
**undocumented** — which the spec forbids. **Required decision + change:** either (a) implement the check
(thread `db` into `attachAuth`, one indexed PK read, re-derive `status`/`role`/`business_id` from the
row) **or** (b) explicitly document the up-to-7-day residual window as accepted risk in the PR. Not
deciding is a fail (C9). Note (b) also means role **downgrades** don't take effect until re-login — state
that too.

**G4 — Platform-wide unique email is a cross-tenant existence oracle that the docs address only at the
message level.** The `409` **status** on create (regardless of message wording) lets any `business_admin`
confirm whether an email exists anywhere on the platform, including other tenants and the operator
(`data-model §2` chose platform-wide uniqueness deliberately; login depends on it). **Required decision:**
document this as accepted low-severity risk (recommended default), optionally add rate-limiting; do **not**
switch to per-business email uniqueness (breaks the login lookup). Whatever is chosen, write it down.

**G5 — No password strength floor on the admin-set initial credential.** `api-authz §1.2` requires only
non-blank `password`. An admin can set `"x"`. **Recommended change:** enforce a minimum length
(e.g. ≥ 8 chars) in the create validator; return `422` with a non-leaky message. Low severity, cheap,
prevents trivially guessable seeded credentials.

**G6 — Stale citations + CSRF posture, to acknowledge (not blockers).** (a) `user-access-api-authz.md`'s
file:line citations are off (e.g. `attachAuth` is `app.js:154`, not `:143`); the builder must re-verify
each cited line rather than trust the numbers. (b) The new mutating users routes rely **solely** on
`SameSite=Lax` for CSRF (no token) — acceptable and consistent with the app, but record it as a conscious
accepted risk so no one later adds a `SameSite=None` cookie or a GET-based mutation that defeats it.

---

## STATUS

- **Proven (done in this run, verified with tools):** Read the three design docs
  (`user-access-management-spec.md`, `user-access-data-model.md`, `user-access-api-authz.md`) **and** the
  live code they cite: `apps/server/src/auth.js`, `config.js`, `app.js`, `agent/router.js`,
  `entities/businesses/auth.js`, `entities/users/{controller,repository,password,http}.js`,
  `settings/{controller,auth}.js`, `entities/microEntrepreneurs/{auth,router,index}.js`,
  `db/migrations/tests/migration-runner.test.js`, `.env.example`, `package.json`, `apps/server/src/index.js`, and
  the seed (`tools/lib/seedData.js`). Cross-checked the design's claims against the code and found the
  citations ~10 lines stale. By code-reading, **identified a live unauthenticated tenancy-bypass
  (G1)** via the `x-role`/`x-business-id` header shim reachable in the assembled app, plus a
  `standard_user` session-pin gap (G2), an `attachAuth`/`db` wiring gap for the live-session check (G3),
  and a cross-tenant email-existence oracle (G4). Wrote `docs/architecture/user-access-security-review.md` with the
  four required parts: (1) an 11-threat model with attack / control / residual risk; (2) 10 adversarial
  **live** test cases (A0–J) tied to the must-not-break rules; (3) a 19-row pre-ship checklist (C0–C18)
  with exact commands and pass/fail; (4) six design-insufficiency call-outs (G1–G6), three of them
  blockers.
- **Unproven (NOT verified in this run):** I did **not** run the server, execute any `curl`, run
  `npm test`/`npm run test:e2e`, or reproduce G1 against a running process — **G1 is a code-reading
  finding and must be confirmed live via test A0/C0 before it is treated as exploited or as fixed.** No
  code or migration was written or changed; the new users endpoints, `0007` migration, `entities/users/auth.js`
  guard, and the `attachAuth` change do not exist yet — the tests and checklist are specifications for the
  build, not observed results. All file:line facts were confirmed by direct reading on 2026-07-29, not by
  running the app; line numbers may drift as the build lands.
- **Open questions (need an explicit, documented decision in the build/PR):** (1) G3 — implement the
  per-request active-user check or document the 7-day window? (2) G4 — accept the email-existence oracle
  (recommended) or rate-limit? (3) G5 — password-strength floor value? (4) initial-credential handoff
  (`api-authz §8`) — echo once in the create response or not? (5) Are `businesses`/`goals`/`achievements`
  routers free of the same header-shim class as G1? — I confirmed `agent` and `settings` require real
  `req.auth`, and that `businesses`/`goals`/`achievements` read `req.auth` directly (no header shim), so
  G1 is isolated to `microEntrepreneurs`; the builder should still spot-check `products` and `dashboard`
  live as part of C0's scope.
```
