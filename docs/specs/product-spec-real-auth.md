# Product Spec — Real Auth, Seed Data, Coverage Closure & E2E Agent Loop

**Owner:** Product, Eko Bharat Ventures
**Status:** Draft v1
**Date:** 2026-07-28
**Type:** CHANGE to an existing, already-built app — not a new product
**Reads alongside (not replacing):** `docs/product/prd-goal-based-agents-functional.md`,
`docs/product/task-breakdown-goal-based-agents.md`, `docs/product/delivery-plan-goal-based-agents-auth.md`,
`docs/specs/acceptance-criteria-and-coverage.md`, `docs/architecture/security-scope-isolation.md`,
`docs/architecture/current-state-map.md`.

**Re-grounding note — read first.** The four documents above were written earlier on
2026-07-28 and describe a state where *none* of this work had started. Since then, four
tracks have actually been built and merged (`git log`: `auth-session-server`,
`first-run-seed`, `coverage-backend`, `login-ui-frontend` — most recent commit `052dbb1`).
This spec is re-grounded against the **current HEAD**, verified by direct read/grep in this
session (file list in STATUS), not by trusting those docs' own claims or the merged tracks'
own test reports. **The headline finding: most of the originally-scoped feature code
already exists and has passing module-level tests — but the pieces are not assembled.**
The server still boots with the old insecure auth routes live and the new ones unmounted, so
none of the already-built, already-tested code is reachable from a real running app. The
remaining work is dominated by **wiring/assembly tasks**, plus a handful of confirmed-still-open
feature gaps — not a green-field build.

---

## 1. Problem Statement

The app is served as one composed frontend + backend (`docs/architecture/serve-and-build-integration.md`,
`docs/architecture/current-state-map.md`), and, per the requirement that produced the four docs above, four
build tracks already landed to make it "fully functional":

- **Auth/session module** — `apps/server/src/entities/users/{controller,http,index,password,repository}.js`
  and `db/migrations/0006_users.sql` implement real, scrypt-hashed, credential-verified login,
  a signed-cookie session, `GET`/`POST` session read/logout, and a tenancy-proof test
  (`loginTenancy.test.js`) — all passing at the module level
  (`docs/product/tracks/auth-session-server/test-report.md`: 520/522 repo tests pass).
- **Login UI** — `apps/web/src/app/{LoginPage.tsx,session.ts,auth.ts,AppShell.tsx}` already fetch
  the real session from `GET /api/v1/session`, redirect unauthenticated visitors to `/login`,
  show a working sign-out, and have **zero** reachable hard-coded `DEFAULT_SESSION` path —
  40/40 frontend tests pass (`docs/product/tracks/login-ui-frontend/test-report.md`).
- **First-run seed** — `tools/lib/seedData.js` / `tools/setup.js` / `tools/seed.js`
  create a sample business, a `business_admin` login, ≥3 micro-entrepreneurs, ≥2 products,
  and both a Monthly and a One-time goal, idempotently — 12/12 tests pass
  (`docs/product/tracks/first-run-seed/test-report.md`).
- **Some coverage gaps** — the bulk-upload domain's growth-% target resolution and
  cross-entity scope guard are closed (`docs/product/tracks/coverage-backend/test-report.md`).

**But none of this is reachable from the actual running server.** Confirmed by direct read
of `apps/server/src/app.js` (this session): it still serves the **old** `POST /api/login`
(mints a session from client-supplied `body.role`/`body.businessId` — no credential check,
`app.js:107-121`), `POST /api/logout`, `GET /api/me` — and never `require`s
`./entities/users` at all. The new `/api/v1/login`, `/api/v1/session`, `/api/v1/logout` do
not exist in the assembled app. `node tools/build-check.js` (per the auth-session-server
track's own report) already reports the five `entities/users/*` files as **orphans** —
built, tested, but structurally unreachable from `apps/server/src/index.js`.

The practical effect: a real visitor still gets the client-trusting old login (a security
gap, not just an incompleteness — see §4), the already-correct frontend code calls session
endpoints that 404, and the seeded `business_admin` credential cannot actually log in through
`npm start`. Separately, confirmed by direct read of `apps/server/src/agent/ports/dataStore.js`
and grep of `src/server`: agent plans are still produced into a **per-request in-memory
store and discarded** (no `sqlDataStore.js` exists; `hydrateStore` in `router.js` builds a
fresh store per call), and the Plans UI's own `GET /api/v1/agent-plans*` /
`/api/v1/agent-feedback` calls (`apps/web/src/features/plans/api.ts`) have no mounted server
route (`grep -rn "agent-plans" src/server` → zero non-test hits) — so even a working login
would not yet close the loop from "plan a goal" to "see it in Plans" to "daily export."

## 2. Goals

- Assemble what is already built: mount the real auth module, remove the insecure old
  routes, and make the seeded credential log in through the actual running server.
- Persist agent plans to the SQL tables that already exist for them
  (`db/migrations/0002_entities_goals.sql`: `agent_plan`, `nudge`, `agent_feedback`) and mount
  the read routes the Plans UI already calls, so "plan a goal → see it in Plans → daily
  export" is a real, driveable path, not three isolated, individually-tested pieces.
- Close the specific, confirmed-still-open acceptance-criteria gaps enumerated in §3(d) below
  — re-verified against current code in this session, not assumed from older docs.
- Do all of this as **separate, small tasks**, each sized to finish inside one short session
  — most of them are now narrower than the original breakdown assumed, precisely because the
  feature code they'd otherwise build already exists.

### 2.1 Explicit Non-Goals

- **Do not** change the deny-by-default tenancy model. `resolveScopeBusinessId`
  (`apps/server/src/agent/router.js:103-118`) already implements the correct rule — confirmed by
  direct read this session — and is out of scope to modify. An absent/null `businessId` must
  keep resolving to `403 business_scope_required`, never "all."
- **Do not** redesign any screen/flow already specified in `docs/specs/functional-spec.md` /
  `docs/specs/product-ia.md`, or change the object model, the agent's planning contract, or the
  `.md` export format.
- **Do not** move the agent off the subscription engine. `claude_cli` ("Claude
  Subscription") stays the non-local default provider; `localComposer.js` stays reachable
  only via the explicit `offline` selection, never an automatic fallback.
- **Do not** re-implement anything the four merged tracks already built and tested (the auth
  module, login UI, seed script, bulk-domain growth-%/scope-guard logic). Tasks below wire
  and close gaps around that code; they do not rewrite it.
- **Do not** introduce SSO, MFA, password reset, or a user-management console — unchanged
  from the original PRD's non-goals.
- **Do not** weaken `entities/*/auth.js` per-entity scoping to make wiring easier.

---

## 3. Work Decomposed Into Session-Sized Tasks

Each task lists **intent**, **files/surfaces touched**, **dependencies**, and the
**reviewable outcome** a reviewer can check without re-reading this whole spec. Status
lines mark what is already true today (verified this session) versus what remains.

### (a) Auth + session server endpoints

**Already built, not yet reachable.** `db/migrations/0006_users.sql` (the `user` table),
`apps/server/src/entities/users/{password,repository,controller,http,index}.js` (scrypt
hashing, `POST /api/v1/login` verifying against the stored row only, `GET /api/v1/session`
returning `{actor}` or `{actor:null}` — never a default identity, `POST /api/v1/logout`)
all exist and pass their own module-level HTTP tests, including a real-login tenancy proof
(`loginTenancy.test.js`) that an authenticated operator/business_admin cannot read another
business's data. **Confirmed this session:** none of it is mounted in `apps/server/src/app.js`.

**Task T-WIRE-AUTH-01 — Mount the real auth module; delete the old client-trusting routes**
- **Intent:** make `POST /api/v1/login`, `GET /api/v1/session`, `POST /api/v1/logout`
  reachable through `npm start`, and remove the security hole where `POST /api/login` mints
  a session from whatever `role`/`businessId` the client claims.
- **Files/surfaces:** `apps/server/src/app.js` — `require('./entities/users')`, mount its handler
  ahead of the app-level `apiRoutes` block, delete the `/api/login` (`app.js:107-121`),
  `/api/logout` (`app.js:122-129`), `/api/me` (`app.js:130-132`) blocks entirely (not
  aliased — the existing acceptance criteria, AC-A7, require exactly one login surface).
- **Dependencies:** none — the module being mounted already exists and is tested.
- **Reviewable outcome:** `node tools/build-check.js` reports zero orphans (today it
  reports `entities/users/*` as orphaned — this task is what closes that). A manual/curl
  check: `POST /api/login` → `404`; `POST /api/v1/login` with the seeded credential → `200`
  + `Set-Cookie`; `GET /api/v1/session` with that cookie → the real actor. Existing entity
  test suites (`entities/*/__tests__/http.test.js`) show zero new failures (deny-by-default
  for unauthenticated callers is unchanged).

### (b) Login UI + real session in AppShell

**Already fully built and tested — no code task remains.** Confirmed this session by
reading `apps/web/src/app/session.ts` directly: `useShellSession()` fetches
`GET /api/v1/session` on mount, resolves to `bootstrapping` / `anon` / `authed`, has no
reachable hard-coded default (`grep -ri DEFAULT_SESSION apps/web/src/app` → no hits outside
unrelated per-feature `SessionContext` defaults), and `AppShell.tsx` redirects `anon` to
`/login` for every route and renders a visible `data-testid="sign-out"` control. 40/40
tests pass per `docs/product/tracks/login-ui-frontend/test-report.md`.

**Task T-VERIFY-LOGIN-UI-01 — Run the already-written Playwright spec against the wired app**
- **Intent:** the frontend track's own report flags that AC-B2/AC-B3 ("every screen
  reflects the logged-in business's data only") could not be proven without a live backend,
  and wrote `apps/web/src/app/e2e/login.spec.ts` for exactly this purpose but never ran it. Now
  that (a) is wired, run it for real.
- **Files/surfaces:** none expected to change; `apps/web/src/app/e2e/login.spec.ts` (run, not
  authored). Fix only what the run finds broken — do not touch already-passing unit tests.
- **Dependencies:** T-WIRE-AUTH-01 (needs the real backend to log in against).
- **Reviewable outcome:** the Playwright run passes against a served app + seeded DB, or a
  short list of exactly what broke and the minimal fix, called out separately from this task.

### (c) First-run seed data

**Already fully built and tested — no code task remains.** `tools/lib/seedData.js`
creates one business, one `business_admin` login
(`admin@sample-business.example` / `ChangeMe!Sample2026`), ≥3 micro-entrepreneurs, ≥2
products, both a Monthly and a One-time goal, non-trivial progress history, and is
idempotent on re-run — 12/12 tests pass per `docs/product/tracks/first-run-seed/test-report.md`,
which itself flags (as an out-of-scope finding, not a defect in the seed) that the seeded
login "only holds when `entities/users` is exercised directly... not yet through the real
running server" — i.e., it is blocked on exactly T-WIRE-AUTH-01 above, not on anything in
the seed itself.

**Task T-FIX-TEST-GLOB-01 — Include `scripts/**/*.test.js` in `npm test`**
- **Intent:** small housekeeping gap the first-run-seed track's own report flagged:
  `package.json`'s `"test"` script (`node --test "apps/server/src/**/*.test.js"
  "db/migrations/**/*.test.js"`, confirmed this session) does not include `scripts/`, so the
  seed/build-check/coverage-check test suites silently don't run under plain `npm test`.
- **Files/surfaces:** `package.json` (`"test"` script glob only).
- **Dependencies:** none.
- **Reviewable outcome:** `npm test` from the repo root now runs
  `tools/__tests__/{seedData,seedAcceptance,build-check,coverage-check}.test.js` alongside
  the existing suites, with no prior-passing test broken.

### (d) Close the coverage gaps

Re-verified against current code this session (not assumed from the older coverage docs).
Each row below is confirmed still open by direct read/grep; each is independent of the
auth/e2e workstream and can run in parallel with (a)/(e).

**Task T-COV-04 — Goal delete requires confirm + dependent count**
- **Intent:** deactivating a Goal with an in-flight agent plan must surface a
  dependent-count confirmation, never silently orphan the plan (functional-spec §4.7 CC3).
- **Files:** `apps/server/src/entities/goals/controller.js` (`remove()` — confirmed this session
  it takes no `confirm` parameter and unconditionally soft-deletes); new test under
  `entities/goals/__tests__/`. Port the same `confirmation_required`/`dependents`/
  `confirm=true` pattern already proven in `entities/businesses/`.
- **Dependencies:** none.
- **Reviewable outcome:** a test seeding a `running` `agent_plan` referencing the goal shows
  the first `remove()` call (no `confirm`) returns `confirmation_required` + count and does
  not delete; a second call with `confirm=true` deletes.

**Task T-COV-05 — Goal detail view surfaces all five dimensions**
- **Intent:** Metric, Target, Unit, Period/Deadline, Baseline shown together per goal
  (functional-spec §4.7 AC6).
- **Files:** `apps/web/src/features/entities/goals/GoalsPage.tsx`; new
  `apps/web/src/features/entities/goals/__tests__/GoalsPage.test.tsx` (confirmed this session:
  no such file exists yet).
- **Dependencies:** none.
- **Reviewable outcome:** component test asserts all five labels/values render for a
  fixture goal.

**Task T-COV-06 — Fix review-queue default filter (one-line + a test)**
- **Intent:** the queue's own copy claims it defaults to unacknowledged plans; the code
  contradicts it.
- **Files:** `apps/web/src/features/plans/components/ReviewQueue.tsx` — confirmed this session,
  `DEFAULT_FILTERS.unacknowledgedOnly` is still `false` at line 15; new
  `apps/web/src/features/plans/__tests__/ReviewQueue.test.tsx`.
- **Dependencies:** none. Smallest task in this set — do not scope-creep.
- **Reviewable outcome:** flip the flag to `true`; a new test asserts a freshly-mounted
  queue's first fetch requests `acknowledged: false`.

**Task T-COV-07 — Product/Activity deactivation confirmation**
- **Intent:** deactivating a Product/Activity with ≥1 active Goal referencing it shows a
  confirmation listing the affected Goal count (functional-spec §3.5 AC3).
- **Files:** `apps/web/src/features/entities/productsActivities/ProductsActivitiesPage.tsx`; new
  test under its `__tests__/`. Verify first whether the backend already returns a dependent
  count (mirroring Businesses' pattern) before assuming UI-only scope.
- **Dependencies:** none.
- **Reviewable outcome:** UI blocks the deactivation request until an explicit confirm; a
  test exercises this with ≥1 dependent Goal.

**Task T-COV-09 — Dashboard scoping: client filter + server-side rejection test**
- **Intent:** `resolveScopeBusinessId`'s deny-by-default fix is already correct
  server-side for the agent router (confirmed this session, `router.js:103-118` — do not
  re-implement). What remains is the dashboard surface specifically:
  `DashboardPage.tsx` computes its business filter client-side, and no test proves the
  server independently rejects a forged `business_id` on whatever feeds it.
- **Files:** `apps/web/src/features/dashboard/DashboardPage.tsx`; new
  `apps/web/src/features/dashboard/__tests__/DashboardPage.test.tsx` (confirmed this session: no
  `__tests__/` directory exists under `dashboard/` at all); the dashboard's data route only
  if it doesn't already route through the same scoping check.
- **Dependencies:** none.
- **Reviewable outcome:** server-side test proves a forged `business_id` from a
  `business_admin` is rejected/ignored; client test proves the dashboard's own request
  always includes its own `business_id`, never omits it.

**Task T-COV-02 — Goal growth-% baseline: migration + entity-level validation**
- **Intent:** functional-spec §4.7 AC1 — a Monthly goal with `baseline_mode=growth_pct` and
  no prior period is rejected or falls back to Absolute with a warning. **Note:** the
  coverage-backend track already closed the equivalent guarantee for the **bulk-upload**
  path (`apps/server/src/bulk/domain/entities/goal.js`); this task is the separate,
  still-open **entity/API** path — confirmed this session that `db/migrations/0002_entities_goals.sql`
  has no `baseline_mode`/`growth_pct` columns, and no later migration adds them.
- **Files:** new `db/migrations/0007_goal_baseline_mode.sql` (add the two columns, never edit
  a shipped migration); `apps/server/src/entities/goals/validation.js`; the existing
  `entities/goals/__tests__/growthPctBaseline.test.js` (present but currently failing/
  unrunnable against the missing columns — re-target once they exist).
- **Dependencies:** none — schema-only, independent of the auth workstream.
- **Reviewable outcome:** migration applies cleanly; `growthPctBaseline.test.js` passes
  against the real DB-backed columns.

**Task T-COV-03 — Goal auto-expire sweep**
- **Intent:** functional-spec §4.7 AC2 — a One-time goal auto-transitions to `Expired` the
  day after its deadline.
- **Files:** new `apps/server/src/entities/goals/expire.js`
  (`expireOverdueGoals(db, asOf)` — confirmed this session, no such file exists yet); new
  test under `entities/goals/__tests__/`.
- **Dependencies:** none. No scheduler/cron wiring required — the function must be correct
  and callable; nothing in `src/server` invokes scheduled jobs today, and adding one is out
  of scope here.
- **Reviewable outcome:** unit test calls the function directly, confirms `status` flips to
  `expired` past the deadline and further edits are blocked except Notes.

**Task T-COV-01 — Verify (not necessarily rebuild) the Business audit log on denial**
- **Intent:** functional-spec §1.6 AC2 — a denied write to a Business is logged. An earlier
  doc claimed a test file for this already exists (`entities/businesses/__tests__/auditLog.test.js`);
  **not independently re-verified in this session** (out of the file set read/grepped
  today — see STATUS). Treat as "confirm first" rather than "build from scratch."
- **Files:** `apps/server/src/entities/businesses/auth.js`,
  `entities/businesses/__tests__/auditLog.test.js`.
- **Dependencies:** none.
- **Reviewable outcome:** the test passes and actually asserts a `permission_denied` row
  (actor, action, timestamp) is written — not just that the 403 was returned.

**Task T-MOUNT-BULK-01 — Mount `apps/server/src/bulk/` on a real route**
- **Intent:** functional-spec §10 CC2 (no bulk upload ever partially commits a row) is
  proven at the unit level (`bulk/__tests__/importBatch.test.js`) but unreachable from the
  running app — confirmed this session, `apps/server/src/app.js` never `require`s `./bulk`
  (zero hits).
- **Files:** `apps/server/src/app.js` (mount a `POST .../bulk-upload` route through
  `bulk/index.js`'s existing exports, guarded by the same session + business-scope pattern
  every other route uses — check explicitly against the tenancy invariant in §4, since this
  is a new business-scoped surface); new `apps/server/src/__tests__/bulkIntegration.test.js`.
- **Dependencies:** none.
- **Reviewable outcome:** a real `POST` through the running app with valid + invalid rows
  commits the valid ones and reports the invalid ones; `node tools/build-check.js` still
  reports zero orphans afterward (this closes what is today an orphan-risk module).

### (e) End-to-end agent loop

**Confirmed NOT wired — this is the one area needing real (if small) new build work, not
just verification.** Direct read of `apps/server/src/agent/ports/dataStore.js` this session
confirms the file's own header states runtime plan artifacts are "NOT persisted here"; no
`sqlDataStore.js` exists anywhere under `apps/server/src/agent`; `hydrateStore` in `router.js`
builds a fresh in-memory store per request. Separately, `apps/web/src/features/plans/api.ts`
already calls `GET /api/v1/agent-plans`, `GET /api/v1/agent-plans/:id`,
`POST /api/v1/agent-plans/:id/acknowledge`, `GET`/`POST /api/v1/agent-feedback` — none of
which are mounted anywhere server-side (`grep -rn "agent-plans" src/server`, non-test →
zero hits, confirmed this session). The `agent_plan`/`nudge`/`agent_feedback` tables these
routes need already exist (`db/migrations/0002_entities_goals.sql`) — no new schema.

**Task INT-LOOP-01 — SQL-backed DataStore adapter**
- **Intent:** stop discarding produced agent plans; persist them to the tables that already
  exist for exactly this purpose.
- **Files:** new `apps/server/src/agent/ports/sqlDataStore.js` implementing the existing
  `ports/dataStore.js` interface against `agent_plan`/`nudge`/`agent_feedback`; wire into
  `agent/router.js`'s `hydrateStore`.
- **Dependencies:** none — tables already exist, no migration needed.
- **Reviewable outcome:** a test triggers `planGoal`, then reads the same plan back
  directly from the SQL table (not through any not-yet-built route); confirms the write
  path respects the existing `ux_agent_plan_current_per_goal` unique constraint (supersede,
  not duplicate, on re-plan) and stays scoped to one business.

**Task INT-LOOP-02 — Mount the Plans read-side routes**
- **Intent:** make the routes the Plans UI already calls actually exist.
- **Files:** `apps/server/src/app.js`, new `apps/server/src/agent/plansRouter.js`, guarded by the
  same session + `resolveScopeBusinessId` scoping every other route uses.
- **Dependencies:** INT-LOOP-01 (nothing to read until plans persist).
- **Reviewable outcome:** an integration test drives a real `GET /api/v1/agent-plans`
  through the running app as a logged-in `business_admin` and gets back only that
  business's persisted plans; the same call as a different business's admin returns none of
  the first business's plans; an operator with no scope gets `403 business_scope_required`.

**Task INT-LOOP-03 — Point daily export at persisted plans**
- **Intent:** `daily-export` currently re-plans inline on every call instead of rendering
  what the admin actually reviewed that day; switch its input source, `daily-plan.v1`
  format unchanged.
- **Files:** `apps/server/src/agent/router.js`, `agent/export/*`.
- **Dependencies:** INT-LOOP-01.
- **Reviewable outcome:** a test seeds a persisted plan via INT-LOOP-01's path, calls
  `GET /api/v1/agent/daily-export`, asserts the export includes that plan's nudge with no
  format change.

**Task INT-LOOP-04 — Full-loop verification (runs last)**
- **Intent:** confirm, end to end, through the served UI or its real HTTP routes — not a
  mocked-provider unit test — that: a provider selected in Settings → a `business_admin`
  plans a seeded goal → the plan appears in the Plans UI scoped to that business → today's
  `.md` export includes it; and separately, the fail-loud path with no provider configured
  still works.
- **Files:** none expected if the prior tasks land cleanly — fix only what's found broken.
- **Dependencies:** T-WIRE-AUTH-01, T-VERIFY-LOGIN-UI-01 (needs a real logged-in session),
  INT-LOOP-01, INT-LOOP-02, INT-LOOP-03. Last task in the whole spec.
- **Reviewable outcome:** with `claude_cli` selected as provider and a seeded
  `business_admin` session, triggering planning on a seeded goal does not return
  `provider_not_configured` and does not silently fall back to `localComposer.js`; the plan
  shows in Plans UI for that business only; the day's export includes it; unsetting the
  provider still surfaces the fail-loud message. Record which link (if any) was actually
  found broken and what was changed — this task's deliverable is evidence, not new code.

---

## 4. Hard Constraints

These gate every task above; no task may violate them to make wiring or seeding easier.

1. **Deny-by-default tenancy — non-negotiable.**
   > A user only ever sees their own business's data. An absent or null scope never means "all."

   `resolveScopeBusinessId` (`apps/server/src/agent/router.js:103-118`) already implements this
   correctly — confirmed by direct read this session — and every equivalent per-entity
   check under `entities/*/auth.js` must continue to. No task may introduce a code path
   where an omitted/null `businessId` resolves to "all businesses." This applies explicitly
   to T-WIRE-AUTH-01 (the new session must populate exactly the actor shape this check
   already consumes: `role`, `businessId`, `userId` — no new actor shape), T-MOUNT-BULK-01
   and INT-LOOP-02 (both add new business-scoped surfaces and must be checked against this
   rule in review before merge), and T-COV-09 (dashboard scoping).
2. **Signed session integrity.** The session mechanism `apps/server/src/auth.js` already
   provides (HMAC-signed cookie, `iat`/`exp` enforcement, tamper detection) is reused
   unchanged by T-WIRE-AUTH-01 — no parallel session format, no new signing scheme.
3. **Reuse the existing access-check.** No task re-implements or forks
   `resolveScopeBusinessId` or the per-entity `auth.js` scoping — they are consumed, not
   duplicated, everywhere a new surface is added (bulk upload, Plans read routes, dashboard
   data route).
4. **Subscription engine stays default.** `claude_cli` ("Claude Subscription") remains the
   non-local default reasoning path; `localComposer.js` stays reachable only via the
   explicit `offline` provider selection. INT-LOOP-04 is the task that verifies this
   explicitly; no other task touches provider-selection logic.
5. **No regression to already-passing tests.** Every task above that touches shared files
   (`app.js`, `router.js`, `package.json`) must show the existing test suites it doesn't own
   still pass afterward — stated per-task above as part of the reviewable outcome.

---

## 5. Assumptions (repo is ambiguous or evidence was outside this session's read set)

- **T-COV-01's actual pass/fail state was not independently re-verified this session** — an
  earlier doc claims a test file exists; it was not in the file set read/grepped here.
  Treat as "confirm first" per its task entry, not as confirmed-open like the others in §3(d).
- **The old `/api/login`/`/api/logout`/`/api/me` routes are assumed safe to delete outright**
  (not aliased), per the existing acceptance criterion AC-A7 in
  `docs/specs/acceptance-criteria-and-coverage.md` — if any other internal caller depends on the
  old shape, that would surface as a build-check/test failure in T-WIRE-AUTH-01's own
  reviewable outcome, not silently.
- **T-COV-07's exact backend directory name** (`entities/products/` vs.
  `entities/productsActivities/`) was not disambiguated this session — the task's builder
  must confirm the real path before starting, per the note inline.
- **Credential mechanism** (scrypt password hashing) is already built, not re-opened here —
  this spec treats T-AUTH-01's original open question (PRD §7 Q1) as resolved by the
  merged `auth-session-server` track, since re-litigating a working, tested implementation
  would violate §2.1's non-goal against rebuilding what already exists.

---

**STATUS**

- **Proven (read/grepped directly in this session):** `docs/architecture/current-state-map.md`,
  `docs/product/prd-goal-based-agents-functional.md`, `docs/product/task-breakdown-goal-based-agents.md`,
  `docs/product/delivery-plan-goal-based-agents-auth.md`, `docs/specs/acceptance-criteria-and-coverage.md`
  (all read in full), plus the four merged tracks' test reports (`docs/product/tracks/
  {auth-session-server,first-run-seed,coverage-backend,login-ui-frontend}/test-report.md`).
  Directly read/grepped the live code: `apps/server/src/app.js` in full (confirmed old
  `/api/login`/`/api/logout`/`/api/me` still live, `entities/users`/`./bulk` never
  `require`d), `apps/web/src/app/session.ts` and `AppShell.tsx` in full (confirmed real session
  wiring, no reachable hard-coded default), `apps/server/src/agent/router.js`
  (`resolveScopeBusinessId`/`hydrateStore`, confirmed correct deny-by-default logic and
  confirmed the in-memory-per-request store), `apps/server/src/agent/ports/dataStore.js`
  (confirmed "NOT persisted" by its own header), `db/migrations/*.sql` (6 files; confirmed
  `0006_users.sql` exists, confirmed no `baseline_mode`/`growth_pct` columns anywhere),
  `apps/server/src/entities/goals/controller.js` (no confirm/dependents logic),
  `apps/web/src/features/plans/components/ReviewQueue.tsx` (confirmed
  `unacknowledgedOnly: false` still at line 15), `package.json` (confirmed `test` script
  glob excludes `scripts/`), and glob checks confirming the absence of
  `apps/web/src/features/dashboard/__tests__/`, `apps/web/src/features/entities/goals/__tests__/
  GoalsPage.test.tsx`, `apps/server/src/entities/goals/expire.js`, and any
  `agent-plans`/`plansRouter` server file. Wrote `docs/specs/product-spec-real-auth.md` covering
  the problem statement, goals/non-goals, the work decomposed into session-sized tasks
  across all five requested areas, hard constraints, and explicit assumptions.
- **Unproven:** This is a specification document only — no code was written, no migration
  applied, no test run, no server started, and `node tools/build-check.js` /
  `npm test` were not re-executed in this session. Every "confirmed still open/done" claim
  above is based on direct source reads and greps performed this session (or, where cited,
  a prior track's own test-report claim of tests it ran) — not on independently re-running
  those tests here. T-COV-01's status is explicitly flagged as unverified rather than
  assumed either way.
- **Open questions:** (1) Whether the old `/api/login` route needs a deprecation window for
  any external caller not visible in this repo, or can be deleted outright in
  T-WIRE-AUTH-01 as assumed in §5. (2) T-COV-07's exact backend directory name — confirm at
  build time. (3) Whether the operator sample credential the seed produces is worth keeping
  given it has no default scope to view anything (inherited open question from
  `docs/runbooks/first-run-seed.md` §9, not resolved here). (4) Whether "area (d) done" should be
  measured against the older 40-criterion trace's "≥34/40" target or full closure of the
  live 50-criterion trace's non-pass rows — inherited from
  `docs/product/delivery-plan-goal-based-agents-auth.md` §4.3, still unresolved.
