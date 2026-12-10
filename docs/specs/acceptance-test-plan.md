# Acceptance Test Plan — User & Access Management

**Owner:** QA · **Status:** Draft v1 — to be executed live against a running instance by
whoever builds this change, before it is called done.
**Date:** 2026-07-29 · **Branch context:** `docs/privacy-dpdp-review`
**Governs:** [`docs/product/prd-user-access-management.md`](../product/prd-user-access-management.md) (product
scope, "Done means" §7), [`docs/specs/access-control-spec.md`](access-control-spec.md) (server-side
authorization contract, §7–8), [`docs/specs/roles-permissions-matrix.md`](roles-permissions-matrix.md)
(per-action matrix).

## 0. What this document is — and isn't

Concrete, **live-verifiable** steps: exact preconditions, exact requests/clicks, exact
expected results. A tester (human or agent) with a running instance can execute every test
below and get a pass/fail without inferring intent. This is **not** a self-report — no test
here is satisfied by reading the code; each one drives the actual app or issues an actual
HTTP request and checks the actual response.

**As of this writing** (confirmed by reading the live code before drafting this plan):
`apps/server/src/auth.js` `ROLES = ['operator', 'business_admin']` — `standard_user` does not
exist yet; `apps/server/src/entities/users/` has no list/create/deactivate/remove surface; no
`apps/web/src/**/*Users*` or `*Team*` component exists; `db/migrations/` has no active/deactivated
column. **Every test below targets the system this PRD specifies, not the system as it
stands today** — run this plan against a build that claims to implement
`docs/specs/access-control-spec.md`. Sections 3 (non-regression) can be run **today**, before any
change, to capture a baseline.

**Test-id convention.** Existing specs (`tests/e2e/*.spec.ts`) use stable `data-testid`
hooks (`login-email`, `nav-dashboard`, `tab-businesses`, …). This plan proposes the same
convention for the new surface — `nav-team`, `users-list`, `users-create-email`,
`users-create-password`, `users-create-role`, `users-submit`, `users-row-{email}`,
`users-deactivate-{id}`, `users-remove-{id}` — mirroring `businesses-*`/`settings-*`
naming. **If the build uses different ids, adjust the locator, not the assertion** — what
is being verified is the flow and the response, not the exact selector.

## 1. Environment setup (once, before running any test)

1. `npm install && npm start` (or `npm run dev` + `npm run build:web` once) from repo root.
   Confirm `http://localhost:3000/api/health` returns `200`.
2. Confirm this is a **fresh** or known database so the seeded credentials below are valid
   (`docs/runbooks/first-run-seed.md`): on first `npm run setup`, console prints
   - `business_admin` — `admin@sample-business.example` / `ChangeMe!Sample2026` (business:
     `sample-business`)
   - `operator` — `operator@sample-business.example` / `ChangeMe!Operator2026`
3. **$0 constraint — no paid services needed for this plan.** Do not configure a paid LLM
   provider or any payment gateway to run these tests:
   - Where a test needs *some* LLM provider configured (only NR-3/NR-4 touch this), select
     **Offline · deterministic** under Settings → LLM Provider (`settings-provider-offline`)
     — no API key, $0.
   - Payments/messaging are untouched by this change and are out of scope for this plan;
     no payment gateway setup is required.
4. **Provision a second business + its own business_admin**, needed for the cross-business
   security tests (§3 of this plan). Per the access-control spec, a business's *first*
   `business_admin` is provisioned by the operator via the existing, unaffected path — not
   through the new Team/Users surface (`docs/specs/access-control-spec.md` §2.1 footnote 1). Do
   this the same way the sample seed does it, so the test setup itself exercises no
   unreviewed code path:
   ```bash
   node -e "
     const { getDb } = require('./src/server/db.js');
     const businesses = require('./src/server/entities/businesses/repository.js');
     const users = require('./src/server/entities/users/repository.js');
     const password = require('./src/server/entities/users/password.js');
     const db = getDb();
     const biz = businesses.create(db, {
       external_ref: 'qa-other-business', name: 'QA Other Business Ltd',
       default_currency: 'INR', default_timezone: 'Asia/Kolkata', default_locale: 'en-IN',
       default_channels_allowed: ['sms'],
     }, 'system:qa-setup');
     const admin = users.create(db, {
       id: 'u_qa_other_admin', businessId: biz.id, role: 'business_admin',
       email: 'admin@qa-other-business.example',
       passwordHash: password.hash('QaOther!2026'),
       actorId: 'system:qa-setup',
     });
     console.log('other business id:', biz.id, '| other admin email:', admin.email);
   "
   ```
   Record the printed `other business id` — it is `<OTHER_BIZ_ID>` in the security tests
   below. (Confirm the exact `businesses.create`/`repository.create` field names against
   `apps/server/src/entities/businesses/repository.js` at build time if they've since changed —
   this script is a QA setup convenience, not new product code, and is not part of what's
   being reviewed.)

---

## 2. Happy path

### HP-1 — Business admin creates a standard user; it appears in the list

**Preconditions:** logged out browser session; sample business seeded (§1.2).

**Steps:**
1. Go to `/login`. Fill `login-email` = `admin@sample-business.example`, `login-password`
   = `ChangeMe!Sample2026`. Click `login-submit`.
2. Confirm `app-shell` is visible.
3. Open the Team/Users surface (`nav-team`, or the equivalent nav entry the build ships —
   see §5 of the PRD; may be under a "Settings" nav item instead of a standalone "Team"
   one).
4. Fill the create-user form: email = `qa-standard-1@sample-business.example`, password =
   `QaStandard!2026`, role = `standard_user`. Submit (`users-submit`).

**Expected result:**
- No client-side or server error; the form clears or shows a success indicator.
- The new user appears in the users list (`users-list` contains
  `qa-standard-1@sample-business.example` and a role indicator showing `standard_user`).
- The list entry does **not** display a password or password hash anywhere in the DOM
  (`await expect(page.getByTestId('users-list')).not.toContainText('QaStandard!2026')` and
  not containing any `scrypt$` string).
- `GET /api/v1/users` (issued as the business admin, via the browser's session cookie or a
  `curl` with the captured cookie) returns `200` with the new user in the array, and no
  `password`/`password_hash` field anywhere in the JSON body.

### HP-2 — The new user logs in and sees only their own business

**Preconditions:** HP-1 completed (user `qa-standard-1@sample-business.example` exists,
active).

**Steps:**
1. Sign out (`sign-out`) or open a fresh browser context.
2. Go to `/login`. Fill `login-email` = `qa-standard-1@sample-business.example`,
   `login-password` = `QaStandard!2026`. Click `login-submit`.
3. Confirm `app-shell` is visible and `nav-dashboard`, `nav-entities`, `nav-plans` are
   present.
4. Open Entities (Micro-entrepreneurs / Goals). Compare the rows shown against what the
   `business_admin` of the **same** (sample) business sees when logged in separately — they
   must be the identical row set (same business), never empty and never another business's
   rows.
5. Directly call `GET /api/v1/session` with this user's cookie.

**Expected result:**
- `GET /api/v1/session` returns `{ actor: { role: 'standard_user', businessId:
  '<sample-business-id>', userId: '...' } }` — role and businessId come from the stored
  row, matching the sample business, never `null`/foreign.
- Every Entities/Goals/Dashboard/Plans list this user sees is scoped to the sample
  business and matches what `admin@sample-business.example` sees — no fewer, no more, no
  foreign-business rows.
- A direct `curl` to `GET /api/v1/goals?business_id=<OTHER_BIZ_ID>` (or any endpoint's
  cross-business param) using this user's cookie returns `403`, not the other business's
  goals and not this user's own goals substituted silently.

### HP-3 — The new user cannot open the Users-management screen

**Preconditions:** HP-2 (logged in as `qa-standard-1@sample-business.example`).

**Steps:**
1. While logged in as the standard user, inspect the app shell nav.
2. Attempt direct navigation to whatever URL/route the Team/Users screen lives at (e.g.
   `/team`, `/settings`) by typing it into the address bar.
3. Issue a direct request bypassing the UI entirely:
   ```bash
   curl -i -b "session=<standard_user_cookie>" http://localhost:3000/api/v1/users
   curl -i -b "session=<standard_user_cookie>" -X POST http://localhost:3000/api/v1/users \
     -H 'Content-Type: application/json' \
     -d '{"email":"x@sample-business.example","password":"x","role":"standard_user"}'
   ```

**Expected result:**
- No `nav-team` (or equivalent) nav entry is rendered for this user (`await
  expect(page.getByTestId('nav-team')).toHaveCount(0)`).
- Direct navigation to the Team/Users route either 404s, redirects, or renders a
  client-side "not permitted" state — but critically:
- Both `curl` calls return **`403`** (JSON error body, no user data, no stack trace) — the
  control is the server response, not the absent nav link. This is checked **independent**
  of whatever the UI does.

---

## 3. Security

### SEC-1 — Business admin cannot list another business's users (direct request)

**Preconditions:** §1 step 4 done (`<OTHER_BIZ_ID>` known); logged in as
`admin@sample-business.example`, cookie captured.

**Steps:**
```bash
# Capture the business_admin's session cookie first:
curl -i -c cookies.txt -X POST http://localhost:3000/api/v1/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"admin@sample-business.example","password":"ChangeMe!Sample2026"}'

# Baseline: own business list works.
curl -i -b cookies.txt http://localhost:3000/api/v1/users

# Attack: ask for the other business's roster explicitly (query/body param, whatever the
# build accepts as a scope hint — try all of the following variants the endpoint might read):
curl -i -b cookies.txt "http://localhost:3000/api/v1/users?business_id=<OTHER_BIZ_ID>"
curl -i -b cookies.txt "http://localhost:3000/api/v1/users?businessId=<OTHER_BIZ_ID>"
```

**Expected result:**
- Baseline call: `200`, returns only `sample-business`'s users (the seeded admin, the
  seeded operator is **not** business-scoped so not listed, plus `qa-standard-1@...` if
  HP-1 has run).
- Both attack variants: **`403`** — never the other business's roster, never the caller's
  own roster silently substituted without at least surfacing the mismatch as denied. The
  response body contains no user rows from `<OTHER_BIZ_ID>`.

### SEC-2 — Business admin cannot create a user in another business (direct request)

**Preconditions:** same cookie as SEC-1.

**Steps:**
```bash
curl -i -b cookies.txt -X POST http://localhost:3000/api/v1/users \
  -H 'Content-Type: application/json' \
  -d '{"email":"planted@qa-other-business.example","password":"Planted!2026","role":"standard_user","business_id":"<OTHER_BIZ_ID>"}'
```

**Expected result:**
- `403` (forbidden), not `201`. Confirm no row was planted:
  ```bash
  node -e "
    const { getDb } = require('./src/server/db.js');
    const users = require('./src/server/entities/users/repository.js');
    console.log(users.findByEmail(getDb(), 'planted@qa-other-business.example'));
  "
  ```
  must print `undefined` — the request must not have silently redirected the write to the
  caller's own business either (i.e. it must **not** have created
  `planted@qa-other-business.example` under `sample-business`'s id instead).

### SEC-3 — No privilege escalation: business admin cannot grant the operator role

**Preconditions:** same cookie as SEC-1.

**Steps:**
```bash
curl -i -b cookies.txt -X POST http://localhost:3000/api/v1/users \
  -H 'Content-Type: application/json' \
  -d '{"email":"wannabe-operator@sample-business.example","password":"Escalate!2026","role":"operator"}'

# Also probe an unknown/empty role, which must be rejected the same way:
curl -i -b cookies.txt -X POST http://localhost:3000/api/v1/users \
  -H 'Content-Type: application/json' \
  -d '{"email":"weird-role@sample-business.example","password":"Escalate!2026","role":"superadmin"}'
```

**Expected result:**
- Both calls return `403` or `422` — **not** `201`, and not a silent downgrade to
  `business_admin`/`standard_user`. Confirm no row was created for either email (same
  `findByEmail` check as SEC-2).
- As a second angle on the same rule: attempt a role-edit on an **existing** user (if the
  build has a role-edit endpoint) to `operator` — same expected `403`/`422`.

### SEC-4 — Standard user cannot self-elevate or manage anyone

**Preconditions:** HP-1/HP-2 done; standard user's cookie captured
(`qa-standard-1@sample-business.example` / `QaStandard!2026`).

**Steps:**
```bash
curl -i -b standard-cookies.txt http://localhost:3000/api/v1/users
curl -i -b standard-cookies.txt -X POST http://localhost:3000/api/v1/users \
  -H 'Content-Type: application/json' \
  -d '{"email":"x@sample-business.example","password":"x","role":"standard_user"}'
curl -i -b standard-cookies.txt -X POST http://localhost:3000/api/v1/users/<own-user-id>/deactivate
```

**Expected result:** every call returns `403` — including the attempt to act on the
standard user's **own** account. No role-edit surface is reachable by this role at all
(access-control-spec §4.2).

### SEC-5 — Passwords never appear in responses or logs

**Preconditions:** server running with stdout captured to a file, e.g.
`npm start > /tmp/server.log 2>&1 &` (or tail whatever logging the process already emits).

**Steps:**
1. Repeat HP-1's create-user call (a new distinct email, e.g.
   `qa-pw-check@sample-business.example` / `PwCheck!2026Secret`).
2. Inspect the **create** response body in full (not just the visible UI) — capture with
   curl and `jq .` / grep.
3. Call `GET /api/v1/users` (list) and `GET /api/v1/users/<new-id>` (detail, if it exists)
   as the business admin; inspect the full response body.
4. Grep the server's log output captured from step 0 for the plaintext password and for
   the substring `scrypt$`:
   ```bash
   grep -F 'PwCheck!2026Secret' /tmp/server.log
   grep -F 'scrypt$' /tmp/server.log
   ```
5. Directly query the `user` table to confirm the stored value is a hash, not plaintext:
   ```bash
   node -e "
     const { getDb } = require('./src/server/db.js');
     const users = require('./src/server/entities/users/repository.js');
     const row = users.findByEmail(getDb(), 'qa-pw-check@sample-business.example');
     console.log(row.password_hash);
   "
   ```

**Expected result:**
- Create/list/detail response bodies contain **no** `password` or `password_hash` field
  anywhere (`jq` searches for those keys return nothing; a raw substring grep for the
  plaintext password in the response body finds nothing).
- Both greps against the server log return **no matches** — no plaintext password, no hash,
  ever logged.
- The stored `password_hash` matches the format `scrypt$<N>$<saltB64>$<hashB64>` — never the
  plaintext, never a different algorithm.

### SEC-6 — App refuses to boot in production without SESSION_SECRET

**Preconditions:** none (fresh shell; this test doesn't touch the running dev instance).

**Steps:**
```bash
NODE_ENV=production SESSION_SECRET= node -e "require('./src/server/config.js'); console.log('booted-ok')"
```
Then confirm the positive case still boots:
```bash
NODE_ENV=production SESSION_SECRET=a-real-random-secret node -e "require('./src/server/config.js'); console.log('booted-ok')"
```
And run the existing automated coverage for this exact rule:
```bash
node --test apps/server/src/__tests__/config.test.js
```

**Expected result:**
- First command: process **throws/exits non-zero**, mentioning `SESSION_SECRET`; does
  **not** print `booted-ok`.
- Second command: prints `booted-ok`.
- `config.test.js` passes (4/4 cases: prod+unset throws, prod+set boots, dev+unset boots
  via fallback, `NODE_ENV` unset boots via fallback) — this is pre-existing coverage; this
  plan requires it stay green, not that it be rewritten.

### SEC-7 — Last-admin guardrail (fail-closed product rule, not a security rule, but must not silently break tenancy)

**Preconditions:** logged in as `admin@sample-business.example`; confirm via `GET
/api/v1/users` that sample-business has exactly one active `business_admin` (the seeded
one) — if HP-1 created only a `standard_user`, this holds.

**Steps:**
```bash
curl -i -b cookies.txt -X POST http://localhost:3000/api/v1/users/<seeded-admin-user-id>/deactivate
```

**Expected result:** `409` or `422` (refused) — the seeded admin remains active. Confirm
via a follow-up `GET /api/v1/users` that the admin's `active`/status field is unchanged.
(If the build's UI has more than one admin in the fixture, first deactivate down to exactly
one before running this step, so the guardrail is actually exercised.)

### SEC-8 — Deactivated user cannot authenticate; no enumeration

**Preconditions:** a second standard user created and then deactivated, e.g.
`qa-deactivate-me@sample-business.example`.

**Steps:**
1. As the business admin, create `qa-deactivate-me@sample-business.example` /
   `DeactivateMe!2026` (`standard_user`).
2. Deactivate/remove that user via the Users screen or its endpoint.
3. Attempt login as that user:
   ```bash
   curl -i -X POST http://localhost:3000/api/v1/login \
     -H 'Content-Type: application/json' \
     -d '{"email":"qa-deactivate-me@sample-business.example","password":"DeactivateMe!2026"}'
   ```
4. Compare the response byte-for-byte (status + body) against a login attempt with a
   completely unknown email and against one with the right email but wrong password:
   ```bash
   curl -i -X POST http://localhost:3000/api/v1/login -H 'Content-Type: application/json' \
     -d '{"email":"totally-unknown@sample-business.example","password":"whatever"}'
   curl -i -X POST http://localhost:3000/api/v1/login -H 'Content-Type: application/json' \
     -d '{"email":"qa-deactivate-me@sample-business.example","password":"WrongPassword"}'
   ```

**Expected result:** all three calls return the identical `401 invalid_credentials` shape
(same status, same body) — no distinguishable "account disabled" response. Also confirm any
existing session cookie for that user is denied on its next request (per PRD §3.6's chosen
mechanism — either immediate per-request active check, or a documented residual-window
exception; if the latter, confirm the build's doc says so explicitly rather than being
silent).

---

## 4. Non-regression

These can be run **before** the change lands (baseline) and must still pass **after**.

### NR-1 — Existing login/session/logout unmodified

**Steps:** run the existing automated suite —
```bash
npm test                 # includes entities/users/__tests__/{loginTenancy,loginRoute,sessionEdgeCases}.test.js
npx playwright test tests/e2e/login.spec.ts tests/e2e/auth.spec.ts
```
Also manually: log in as `operator@sample-business.example` /
`ChangeMe!Operator2026`, confirm `whoami`/`app-user` shows operator; log out; confirm
`/dashboard` redirects to `/login` when signed out.

**Expected result:** all listed automated tests pass unmodified; the manual flow behaves
exactly as documented in `README.md`.

### NR-2 — Existing tenancy scoping unaffected for `business_admin`

**Steps:** `npm test` (covers `entities/*/auth.js`, `resolveScopeBusinessId`); manually log
in as `admin@sample-business.example`, confirm Entities/Goals/Dashboard show only
sample-business rows, and a crafted request for `<OTHER_BIZ_ID>` on an existing entity
route (e.g. `GET /api/v1/goals?business_id=<OTHER_BIZ_ID>`) still returns `403` exactly as
it does on current `main`.

**Expected result:** identical behavior to pre-change baseline — this change adds
`standard_user` handling, it must not alter `business_admin`'s existing scope behavior.

### NR-3 — Operator's Settings → LLM Provider screen still works

**Steps:**
1. Log in as `operator@sample-business.example`.
2. Open Settings (`nav-settings`/`tab-settings`).
3. Select **Offline · deterministic** provider (`settings-provider-offline`), save
   (`settings-save`).
4. Confirm the fail-loud banner clears and `Active provider: Offline` shows.
5. Run the existing spec: `npx playwright test tests/e2e/settings.spec.ts` for the
   operator-focused cases (provider select/save, key never redisplayed, offline path).

**Expected result:** identical behavior to today — this screen, its routes, and
`settings/auth.js`'s operator-only gate are untouched by this change. All operator-focused
cases in `settings.spec.ts` still pass.

**Known, expected, intentional change to flag (not a regression):** `settings.spec.ts`
currently asserts *"a business_admin never sees the Settings tab"* — under this PRD, a
`business_admin` **should now** see a Settings/Team tab (with different content: Team/Users,
never LLM Provider controls). This spec assertion must be **updated** by the build to match
the new intended behavior (business_admin sees Settings → Team/Users; still never sees LLM
Provider controls) — confirm the updated test still enforces that a `business_admin` never
sees or can reach the **LLM Provider** controls specifically, even though they now have a
Settings tab.

### NR-4 — Plans/Dashboard screens still reachable and scoped

**Steps:** log in as `admin@sample-business.example`; open Dashboard, then Plans; confirm
both render (noting the pre-existing, documented gap in `README.md`'s "Known limitations" —
Plans/Dashboard call a broader API surface than exists server-side today, so some 404s on
list/dashboard calls are a **pre-existing** condition, not something this change should
introduce or worsen). Repeat identically logged in as the new `standard_user`
(`qa-standard-1@sample-business.example`) and confirm the same rendering/scoping behavior
— no new 404, no new blank state introduced by adding the role.

**Expected result:** Dashboard/Plans behave identically for `standard_user` as they do for
`business_admin` today (PRD §3.3) — same pre-existing gaps, if any, no new ones.

### NR-5 — Full existing automated suite is green

**Steps:**
```bash
npm test
npx playwright test
cd web && npm test
```

**Expected result:** all pass, with the single documented exception in NR-3 (the
`settings.spec.ts` assertion the build is expected to intentionally update, not silently
break).

---

## 5. Traceability

| PRD / spec item | Test(s) |
|---|---|
| PRD §7.1 — admin creates standard user → appears in list | HP-1 |
| PRD §7.2 — new user logs in, sees only own business | HP-2 |
| PRD §7.3 — new user cannot open Users-management screen (nav absent + 403) | HP-3 |
| PRD §7.4 — admin viewing/creating users in another business is refused | SEC-1, SEC-2 |
| PRD §7.5 — operator Settings → LLM Provider still works | NR-3 |
| PRD §7.6 — business admin's Settings/Team is a real, working screen | HP-1 (implicit — the surface must work, not 403/blank) |
| PRD §4.1 / access-control-spec §3 — deny-by-default tenancy, absent scope never "all" | SEC-1, HP-2 (foreign business_id probe) |
| PRD §4.2 / access-control-spec §4 — no privilege escalation (no operator grant, no cross-business) | SEC-2, SEC-3, SEC-4 |
| PRD §3.2 guardrail — last active admin retained | SEC-7 |
| PRD §4.3 / access-control-spec §5 — passwords hashed, never returned/logged; anti-enumeration | SEC-5, SEC-8 |
| PRD §4.4 / access-control-spec §6 — SESSION_SECRET fail-closed in production | SEC-6 |
| PRD §4.5 — server-side enforcement, UI hiding is defense-in-depth only | HP-3, SEC-1–SEC-4 (all issued as direct requests, not just UI checks) |
| PRD §6 — no regression to login | NR-1 |
| PRD §6 — no regression to tenancy | NR-2 |
| PRD §6 — no regression to Plans/Dashboard | NR-4 |
| access-control-spec §8 checklist — full authorization checklist | SEC-1 through SEC-8 collectively |
| $0 subscription-engine constraint | §1 step 3 (Offline provider, no payment setup, called out per-test where relevant) |

---

## STATUS

- **Proven (read live before writing this plan):** `apps/server/src/auth.js` (confirmed `ROLES
  = ['operator','business_admin']`, `standard_user` not yet present), `apps/server/src/entities/users/{repository,password,controller}.js`
  (confirmed scrypt hashing, `findByEmail`/`findById`/`create`, no management surface),
  `apps/server/src/entities/businesses/repository.js` (confirmed `create`/`findById` shape used
  in §1's provisioning script), `apps/server/src/__tests__/config.test.js` (confirmed the four
  SESSION_SECRET cases this plan's SEC-6 reuses), `README.md` (seeded credentials, ports,
  known limitations), `docs/runbooks/first-run-seed.md` (seed idempotency/credentials),
  `tests/e2e/{login,businesses,settings}.spec.ts` and `tests/e2e/helpers.ts` (confirmed
  real testids: `login-email`, `login-password`, `login-submit`, `app-shell`, `nav-*`,
  `sign-out`, `tab-businesses`, `tab-settings`, `settings-provider-offline`, and the
  pre-existing `settings.spec.ts` assertion this plan's NR-3 flags as needing an intentional
  update), `docs/product/prd-user-access-management.md`, `docs/specs/access-control-spec.md`,
  `docs/specs/roles-permissions-matrix.md`. No code was written or executed for this task beyond
  reading — this document is a test plan, not a test run.
- **Unproven:** None of the tests in this plan have been executed — the feature they target
  (`standard_user` role, `/api/v1/users*` management endpoints, the Team/Users UI, the
  active/deactivated column) does not exist in the codebase as of this writing. Every test
  above must be run live by whoever builds the change, against their own build, before it
  is called done — this plan is the checklist, not a result.
- **Open questions (inherited, not resolved here):** exact status code for last-admin
  refusal (`409` vs `422` — SEC-7 accepts either), exact mechanism for session validity
  after deactivation (SEC-8 accepts either an immediate per-request check or a documented
  residual-window exception, per PRD §3.6/§8), exact nav/testid names the build ships for
  the Team/Users surface (this plan's proposed ids are a convention to adjust, not a
  requirement).
