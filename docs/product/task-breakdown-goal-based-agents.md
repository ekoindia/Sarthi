# Task Breakdown — Make Goal-Based Agents Fully Functional

**Owner:** Product, Eko Bharat Ventures
**Status:** Draft v1
**Date:** 2026-07-28
**Derived from:** `docs/product/prd-goal-based-agents-functional.md` (the approved PRD — WHAT/WHY),
re-checked against the current repo (HEAD, 2026-07-28) and
`docs/specs/coverage-completion-plan.md` (the Verify coverage trace).

**Purpose:** Decompose the PRD into separate, small, reviewable tasks. Each task is sized
to finish inside **one short (~15 min) agent session**: one concern, a handful of files,
explicit testable acceptance criteria, and explicit `dependsOn` wiring. A builder should be
able to pick up any task with only this document and the cited source files.

**Re-grounding note (read before assigning tasks).** This breakdown was written after
re-reading the actual repo state, not just quoting the PRD/coverage plan. Two things have
changed since `docs/specs/coverage-completion-plan.md` was dated (2026-07-26):

- The **SECURITY** fix it names as a blocker for COV-08/09 has **already landed**:
  `apps/server/src/agent/router.js` now contains `resolveScopeBusinessId` implementing the
  deny-by-default rules (a)–(d) from `docs/architecture/security-scope-isolation.md` §3, and
  `apps/server/src/agent/__tests__/router-scope.test.js` already exists implementing T1–T5.
  **Do not re-do this fix.** T-COV-08/09 below are re-scoped to close only what's still
  actually open (the dashboard piece, C9).
- COV-01 (audit log) and part of COV-02 (growth-% baseline test file, `validation.js`
  wiring) already have test files in the repo
  (`apps/server/src/entities/businesses/__tests__/auditLog.test.js`,
  `apps/server/src/entities/goals/__tests__/growthPctBaseline.test.js`). **COV-02 is only
  partially done** — no migration adds `baseline_mode`/`growth_pct` columns yet (grepped
  `db/migrations/*.sql`, zero hits), so the test file's DB-backed assertions cannot pass yet.
  Task T-COV-02 below is re-scoped to just the missing migration + wiring.
- COV-04 (goal delete confirm), COV-05 (Goal detail dimensions), COV-06 (review-queue
  default filter — confirmed still `unacknowledgedOnly: false` in
  `apps/web/src/features/plans/components/ReviewQueue.tsx:15`), COV-07 (Product/Activity
  deactivation confirmation), and bulk-module mounting (COV-11) are all **confirmed still
  open** by direct grep/read on 2026-07-28.
- `apps/server/src/adapters.js` is already reachable (via `payments.js`/`messaging.js`, per
  `docs/architecture/current-state-map.md` §3.1) — the WIRING blocker for COV-10 is scoped to the agent
  engine actually reading real SQL data (already true — `hydrateStore` in `router.js`
  reads real tables) plus the missing Call-exclusion/paused-goal integration test itself.
  The WIRING blocker for COV-11 is real: `apps/server/src/bulk/` is built and unit-tested but
  **not** `require`d anywhere in `apps/server/src/app.js` (grepped, zero hits) — genuinely
  unmounted.

Every task below cites the file(s)/evidence it is grounded in. Builders should still
re-check the cited file immediately before starting, since repo state moves.

---

## 0. Cross-cutting invariant — restated, applies to every task

> **A user only ever sees their own business's data. An absent or null scope never means
> "all."**

This is `docs/architecture/security-scope-isolation.md` §3 and PRD §3/§5. It is **not** a task of its
own — it is a acceptance gate every task below must be checked against before merge:

- No task may introduce a code path where an omitted/null `businessId` resolves to "all
  businesses" or "all tenants."
- No task may weaken `resolveScopeBusinessId` (`apps/server/src/agent/router.js`) or the
  equivalent per-entity scoping (`entities/*/auth.js`) to make wiring/seeding easier.
- Any task that adds a new endpoint or UI surface reading business-scoped data must state,
  in its acceptance criteria, how that surface is scoped and must be checked against this
  invariant in review — this applies explicitly to T-AUTH-01/02/03 (session/actor
  population), T-LOGIN-UI-01/02 (frontend session), T-SEED-01 (seed data must not create a
  scope-bypass), and T-COV-08/09 (dashboard scoping).

---

## 1. Task list

### Area A — Server auth + session

#### T-AUTH-01 — Add `user` credential table + password hashing helper
**Concern:** Persist real, verifiable credentials. Today no `user`/credential table exists
anywhere in the schema (confirmed: grepped all of `db/migrations/*.sql`).
**Files:**
- New `db/migrations/0006_users.sql` — `user` table: `id`, `business_id` (nullable —
  NULL for `operator`, set for `business_admin`), `role` (`operator` | `business_admin`,
  reuse `auth.js`'s `ROLES`), `email` (unique), `password_hash`, `password_salt` (if not
  using a self-salting scheme), `created_at`, `created_by`, `updated_at`, `updated_by`.
- New `apps/server/src/entities/users/password.js` — hash/verify using `node:crypto`
  `scrypt` (matches the zero-new-dependency posture already used by
  `apps/server/src/secrets.js`'s AES-GCM design in `docs/architecture/llm-provider-architecture.md` §4).
**Acceptance criteria:**
- Migration applies cleanly on a fresh DB and is idempotent per the existing
  `_migrations` mechanism (matches `db/migrations/0001_init.sql`'s stated contract).
- `password.js` exports `hash(plaintext) -> {hash, salt}` (or a self-salting scrypt
  string) and `verify(plaintext, hash) -> boolean`; a unit test proves a correct
  password verifies true, an incorrect one verifies false, and the stored hash is never
  the plaintext.
- No plaintext password is logged or persisted anywhere (grep-checked in the test).
**dependsOn:** none (foundational).

#### T-AUTH-02 — `POST /api/v1/login` verifies credentials against the `user` table
**Concern:** Replace the self-declared-role session mint with real verification.
**Files:** `apps/server/src/app.js` (replace/extend the existing `/api/login` block,
`app.js:107-121`), new `apps/server/src/entities/users/repository.js` (lookup by email),
reuses `apps/server/src/auth.js`'s existing `createSession` unchanged.
**Acceptance criteria:**
- `POST /api/v1/login` with `{email, password}` matching a seeded/created user returns
  `200` and a session cookie whose `role`/`businessId` come from the **stored user row**,
  never from the request body (the request body no longer accepts `role`/`businessId`
  at all — remove those fields from the handler entirely, not just ignore them).
- An unknown email or wrong password returns a clear failure (`401`,
  `{error:{code:'invalid_credentials'}}`) and sets **no** session cookie — verified by a
  test asserting no `Set-Cookie` header is present on failure.
- The old `POST /api/login` route (mints from caller-supplied role/businessId) is
  removed, not left dual-mounted alongside the new `/api/v1/login` — the PRD requires no
  parallel session format/mint path.
- Test file: `apps/server/src/__tests__/loginRoute.test.js` (or alongside `entities/users/`)
  covering both the success and failure cases above.
**dependsOn:** T-AUTH-01.

#### T-AUTH-03 — `GET /api/v1/session` + `POST /api/v1/logout`
**Concern:** Expose current-session read and explicit sign-out at the new versioned paths.
**Files:** `apps/server/src/app.js` (add `/api/v1/session`, `/api/v1/logout`; the existing
`/api/me` and `/api/logout` at `app.js:122-132` can be kept as deprecated aliases or
removed — builder's call, but the new paths are what the frontend task depends on).
**Acceptance criteria:**
- `GET /api/v1/session` with a valid session cookie returns `200
  {actor: {role, businessId, userId}}`.
- `GET /api/v1/session` with no/invalid/tampered cookie returns an explicit
  unauthenticated response (`200 {actor: null}` or `401` — pick one and keep it
  consistent with T-LOGIN-UI-01's expectation) — **never** a default identity.
- `POST /api/v1/logout` clears the cookie (mirrors existing `app.js:122-129` logic) such
  that a subsequent `GET /api/v1/session` reports unauthenticated. Test this exact
  sequence in one test.
- Every existing entity/agent endpoint's deny-by-default behavior for an unauthenticated
  caller is unchanged (regression check — run the existing entity `__tests__/http.test.js`
  suites, no new failures).
**dependsOn:** T-AUTH-02 (needs a real login to produce a session to read/clear).

---

### Area B — Tenancy proof for the real login path

#### T-SEC-01 — Test: authenticated operator cannot read another business's data via real login
**Concern:** PRD §5's mandatory requirement — a test that exercises the **real
`POST /api/v1/login` → session → request** path, not synthetic `req.auth` injection
(the existing `router-scope.test.js` already proves the resolver logic via injected
`x-test-auth`; this task proves the same boundary holds through the new login seam so the
new seam is not a bypass).
**Files:** New `apps/server/src/__tests__/loginTenancy.test.js` (or under
`apps/server/src/entities/users/__tests__/`).
**Acceptance criteria:**
- Seeds two businesses (`biz-A`, `biz-B`), a `business_admin` user for `biz-A`, and an
  `operator` user, via T-AUTH-01's schema — real rows, not injected actors.
- Logs in as the `operator` via `POST /api/v1/login`, uses the real `Set-Cookie` on
  subsequent requests (no `x-test-auth` header).
- Asserts: `POST /api/v1/agent/plan` (and `/sweep`, `/daily-export`) with
  `businessId: 'biz-B'` → `403 forbidden`; the same three endpoints called with **no**
  `businessId` → `403 business_scope_required` (never a platform-wide result) — mirrors
  T1/T2 of `docs/architecture/security-scope-isolation.md` §5 but through the real cookie.
- Logs in as the `business_admin`, asserts a request naming `biz-B` explicitly is also
  denied (`403 forbidden`) even though it's a different role — mirrors T4.
- Also asserts an entity read (e.g. `GET /api/v1/goals?business_id=biz-B` as the `biz-A`
  admin) is denied by the existing `entities/*/auth.js` scoping, proving the boundary
  holds cross-surface through the real session, not just for the agent router.
- This test is the one PRD §5 calls "the new test's job" — it must fail if run against a
  version of T-AUTH-02 that lets a client-supplied `businessId` leak into the session.
**dependsOn:** T-AUTH-01, T-AUTH-02 (needs real login + real users to log in as).

---

### Area C — Login UI + real session driving AppShell

#### T-LOGIN-UI-01 — Login screen component
**Concern:** A login form, isolated from the shell wiring.
**Files:** New `apps/web/src/app/LoginPage.tsx` (+ `apps/web/src/app/login.css` if needed).
**Acceptance criteria:**
- Renders email + password fields and a submit button (`data-testid="login-email"`,
  `login-password`, `login-submit`).
- On submit, calls `POST /api/v1/session`'s companion login call
  (`POST /api/v1/login`) with `{email, password}`; on success calls an `onSuccess`
  callback prop (kept decoupled from routing — the shell wires navigation).
- On failure (401), shows an inline error message and does not navigate.
- Component test: `apps/web/src/app/__tests__/LoginPage.test.tsx` — submit with mocked
  fetch success → `onSuccess` called; submit with mocked 401 → error shown, `onSuccess`
  not called.
**dependsOn:** T-AUTH-02 (needs the real `/api/v1/login` contract to build against —
can be stubbed/mocked in the component test itself, so this can be developed in parallel
against the documented contract and only needs the real endpoint for integration, not for
this task's own tests).

#### T-LOGIN-UI-02 — Replace hard-coded `useShellSession()` with real `GET /api/v1/session`
**Concern:** `apps/web/src/app/session.ts`'s `useShellSession()` (currently returns
`DEFAULT_SESSION` = hard-coded `Platform Operator`, `session.ts:26-36`) must fetch and
reflect the real session.
**Files:** `apps/web/src/app/session.ts` (rewrite `useShellSession` as a hook that calls
`GET /api/v1/session` and holds it in state; the `toEntitiesSession`/`toSettingsViewer`/
`toPlansViewer` adapters at `session.ts:39-56` are unchanged per the PRD's explicit
non-goal of touching `AppShell`'s adapter logic).
**Acceptance criteria:**
- `useShellSession()` returns `null`/loading state until the `GET /api/v1/session` call
  resolves, then the real `{role, businessId, businessName, userName}` — no code path
  falls back to `DEFAULT_SESSION` silently on error (PRD §4(b) success criterion:
  "does not silently fall back to the old hard-coded default").
- A component test (`apps/web/src/app/__tests__/session.test.ts`) mocks the session fetch and
  asserts the hook's returned value matches the mocked response, and asserts a fetch
  error does not resolve to the old `Platform Operator` shape.
- The hard-coded `DEFAULT_SESSION` constant is removed from the shipped path (deleted or
  demoted to a test-only fixture — not reachable from `useShellSession()`).
**dependsOn:** T-AUTH-03 (needs the real `GET /api/v1/session` contract).

#### T-LOGIN-UI-03 — AppShell: unauth redirect to login + visible sign-out
**Concern:** Wire T-LOGIN-UI-01/02 into `AppShell.tsx` — redirect unauthenticated
visitors to login, add a sign-out control, keep every existing route/adapter call
unchanged per the PRD's explicit non-goal of redesigning the shell.
**Files:** `apps/web/src/app/AppShell.tsx` (add the login route + a guard around the existing
`<Routes>` block at `AppShell.tsx:53-77`; add a sign-out button in the `<header>` at
`AppShell.tsx:32-50`), `apps/web/src/main.tsx` (if the login route needs to sit outside the
authenticated shell).
**Acceptance criteria:**
- Visiting any shell route while `useShellSession()` resolves to "unauthenticated" (per
  T-LOGIN-UI-02's contract) redirects to `/login`, not the dashboard — matches PRD §4(b).
- After `LoginPage`'s `onSuccess` fires, the app navigates to `/dashboard` and the shell
  now shows the real session's data (manual/E2E check — see T-E2E-01).
- A sign-out button is visible in the header whenever a session is present
  (`data-testid="sign-out"`), calls `POST /api/v1/logout`, then redirects to `/login`.
- Refreshing the page while logged in preserves the session (re-fetches
  `GET /api/v1/session`, cookie-backed — not held only in JS memory) — PRD §4(b) last
  bullet.
- No changes to `toEntitiesSession`/`toSettingsViewer`/`toPlansViewer` or to any of the
  four mounted feature components' own code.
**dependsOn:** T-LOGIN-UI-01, T-LOGIN-UI-02.

---

### Area D — First-run seed data

#### T-SEED-01 — Seed script: sample business, business_admin, partners, products, goals
**Concern:** A fresh install has real data to log in and look at.
**Files:** New `apps/server/src/seed.js` (or `tools/seed.js`, matching the existing
`tools/build-check.js` convention), wired to a new `npm run seed` script in
`package.json`.
**Acceptance criteria:**
- Creates exactly one sample `business`, one `business_admin` `user` row (via
  T-AUTH-01's schema) with a clearly-labeled sample credential (e.g.
  `admin@sample-business.example` / a documented dev-only password — never a
  production-looking value), a handful (≥3) of `micro_entrepreneur` rows, ≥2
  `product_activity` rows, and goals covering **both** a Monthly and a One-time goal
  type (per `docs/specs/functional-spec.md` §4 — matches PRD §4(c) third bullet).
- Seeds enough `progress_event`/achievement history that at least one goal's computed
  pace/progress status is non-trivial (not all-zero) — needed for T-E2E-01 to have
  something meaningful to plan against.
- Re-running the script against an already-seeded DB is idempotent — a test
  (`apps/server/src/__tests__/seed.test.js`) runs the seed function twice and asserts row
  counts for the sample business/admin/goals do not double.
- If an `operator` sample credential is also seeded, it is clearly labeled as a
  dev/sample credential (PRD §4(c) last bullet) and — per the cross-cutting invariant in
  §0 — is **not** given any implicit cross-business scope; if a demo operator needs a
  scoped view, that must be an explicit `businessId` assignment on the seeded user row,
  not a code-level bypass of `resolveScopeBusinessId`.
**dependsOn:** T-AUTH-01 (needs the `user` table to seed into).

---

### Area E — Coverage-gap closures (one row of `docs/specs/coverage-completion-plan.md` each)

Each task below closes exactly one row from that plan's §1 table. The "Trace ref" column
cites the row id (`C1`–`C14`) and the target task id that plan itself assigned
(`COV-01`–`COV-11`), kept identical here so cross-referencing the two documents is
unambiguous.

#### T-COV-01 — Verify/complete audit log on Business permission denial
**Trace ref:** C1 / COV-01. **Concern:** §1.6 AC2 — a denied write to a Business is
logged.
**Files:** `apps/server/src/entities/businesses/auth.js`,
`apps/server/src/entities/businesses/__tests__/auditLog.test.js` (already exists — verify it
passes against current code; extend if the audit write itself isn't actually wired yet).
**Acceptance criteria:**
- Every 403 from `businesses/auth.js` writes a `permission_denied` audit record
  (reusing the `progress_event_correction_log` pattern per the coverage plan's closing
  action).
- `auditLog.test.js` passes and asserts the row exists (actor, action, timestamp) after
  a denied call — not just that the 403 was returned.
**dependsOn:** none — start immediately (re-verify only; likely a small completion, not
new-from-scratch, since the test file already exists).

#### T-COV-02 — Goal growth-% baseline: add migration + wire validation
**Trace ref:** C2 / COV-02. **Concern:** §4.7 AC1 — a Monthly goal with
`baseline_mode=growth_pct` and no prior period is rejected or falls back to Absolute
with a warning.
**Files:** New `db/migrations/0007_goal_baseline_mode.sql` (add `baseline_mode`,
`growth_pct` columns to `goal` — confirmed absent from every existing migration file by
grep), `apps/server/src/entities/goals/validation.js`, the existing
`apps/server/src/entities/goals/__tests__/growthPctBaseline.test.js` (already exists —
re-target its assertions at the new columns once they exist).
**Acceptance criteria:**
- Migration adds the two columns without altering any existing shipped migration file
  (per `db/migrations/0001_init.sql`'s stated "never edit after shipped" rule).
- `validation.js` implements: `baseline_mode=growth_pct` with no prior period → reject
  with a field error, or fall back to `absolute` with a warning surfaced in the response
  body (pick one per the coverage plan's original closing action and document the choice
  in the PR).
- `growthPctBaseline.test.js` passes against the real DB-backed columns (not just
  in-memory validation logic).
**dependsOn:** none — schema-only, independent of auth work.

#### T-COV-03 — Goal auto-expire sweep
**Trace ref:** C3 / COV-03. **Concern:** §4.7 AC2 — a One-time goal auto-transitions to
`Expired` the day after its deadline, without manual action.
**Files:** New function in `apps/server/src/entities/goals/` (e.g. `expire.js`,
`expireOverdueGoals(db, asOf)`), new test under
`apps/server/src/entities/goals/__tests__/`.
**Acceptance criteria:**
- `expireOverdueGoals(db, asOf)` flips `status` to `expired` for every One-time goal
  whose `due_date < asOf` and is not already `expired`/`achieved`.
- After expiry, further field edits to that goal are blocked except Notes (matches the
  coverage plan's closing action) — assert this in the same test.
- Unit test directly calls the function (no scheduler/cron wiring required by this
  task — confirmed no scheduler exists anywhere in `src/server`, and adding one is out of
  scope here; the function must simply be correct and callable).
**dependsOn:** none.

#### T-COV-04 — Goal delete requires confirm + dependent count
**Trace ref:** C4 / COV-04. **Concern:** §4.7 CC3 — deactivating a Goal with an
in-flight agent plan surfaces a dependent-count confirmation, never silently orphans the
plan.
**Files:** `apps/server/src/entities/goals/controller.js` (`remove()` — confirmed today it
takes no `confirm` parameter and unconditionally soft-deletes), new test in
`apps/server/src/entities/goals/__tests__/`.
**Acceptance criteria:**
- Port the Businesses `confirmation_required`/`dependents`/`confirm=true` pattern
  (already proven in `entities/businesses/`) into Goals' `remove()`.
- A test seeds a `running` `agent_plan` row referencing the goal; the first `remove()`
  call without `confirm=true` returns a `confirmation_required` response with the
  dependent count and does **not** delete; a second call with `confirm=true` deletes.
**dependsOn:** none.

#### T-COV-05 — Goal detail view surfaces all five measurable dimensions
**Trace ref:** C5 / COV-05. **Concern:** §4.7 AC6 — Metric, Target, Unit,
Period/Deadline, Baseline shown together.
**Files:** `apps/web/src/features/entities/goals/GoalsPage.tsx` (the list row's `fmt()`
helper only formats `progress_value`/`target_value`/`unit` today — confirmed no Metric
label, Baseline, or Deadline rendered per row, and no separate detail component exists),
new `apps/web/src/features/entities/goals/__tests__/GoalsPage.test.tsx`.
**Acceptance criteria:**
- Each goal row (or a detail expansion) renders all five dimensions together: Metric,
  Target, Unit, Period/Deadline, Baseline — visually grouped, not scattered across
  unrelated UI.
- Component test (mirroring the existing `GoalForm.test.tsx` harness) asserts all five
  labels/values are present in the rendered output for a fixture goal.
**dependsOn:** none.

#### T-COV-06 — Fix review-queue default filter
**Trace ref:** C6 / COV-06. **Concern:** §6.7 AC1 — default review queue shows
unacknowledged plans first; the queue's own copy already claims this but the code
contradicts it.
**Files:** `apps/web/src/features/plans/components/ReviewQueue.tsx` (confirmed today:
`DEFAULT_FILTERS.unacknowledgedOnly` is `false` at line 15, while line 91's copy says
"default-filtered to unacknowledged" — still true as of 2026-07-28), new
`apps/web/src/features/plans/__tests__/ReviewQueue.test.tsx`.
**Acceptance criteria:**
- `DEFAULT_FILTERS.unacknowledgedOnly` is `true`.
- New test asserts a freshly-mounted `ReviewQueue` (no filter interaction) requests
  `acknowledged: false` in its initial params — this is the specific regression the
  coverage plan flags as currently uncaught (no test file existed under
  `apps/web/src/features/plans/` before this task).
- This is a one-line fix plus a test — the smallest task in this set; do not scope-creep
  into other `ReviewQueue` behavior.
**dependsOn:** none.

#### T-COV-07 — Product/Activity deactivation confirmation
**Trace ref:** C7 / COV-07. **Concern:** §3.5 AC3 — deactivating a Product/Activity with
≥1 active Goal referencing it shows a confirmation listing the affected Goal count.
**Files:** `apps/web/src/features/entities/productsActivities/ProductsActivitiesPage.tsx`,
new test under `apps/web/src/features/entities/productsActivities/__tests__/`.
**Acceptance criteria:**
- The backend already returns a dependent count on deactivation attempts (per the
  coverage plan's evidence — confirm this is still true for the products entity, since
  it mirrors Businesses' server-side pattern); if it is not yet returned, add it using
  the same `confirmation_required`/`dependents` shape as T-COV-04, scoped to
  `apps/server/src/entities/productsActivities/` (or `entities/products/`, matching the
  actual directory found in the repo — confirm the exact path before starting).
- The UI shows a confirmation dialog listing the affected Goal count before committing a
  deactivation, and only proceeds on explicit confirm.
- New page-level test exercises deactivation with ≥1 dependent Goal and asserts the
  confirmation UI appears and blocks the request until confirmed.
**dependsOn:** none (server-side dependent-count check only if missing — verify first;
likely UI-only per the coverage plan's original evidence).

#### T-COV-08/09 — Dashboard scoping: client-side scope + server-side rejection test
**Trace ref:** C8, C9, C10, C11 (agent/dashboard scoping) / COV-08, COV-09.
**Concern:** With the SECURITY fix already landed in `router.js` +
`router-scope.test.js` (confirmed present on 2026-07-28 — **do not re-implement**), the
remaining open piece is specifically the **dashboard** surface (C9):
`apps/web/src/features/dashboard/DashboardPage.tsx:33` computes its business filter
client-side from `session.role`, and no test file exists under
`apps/web/src/features/dashboard/` to prove the server independently rejects a forged
`business_id`.
**Files:** `apps/web/src/features/dashboard/DashboardPage.tsx`, new
`apps/web/src/features/dashboard/__tests__/DashboardPage.test.tsx`, and — only if the
dashboard's server-side data endpoint does not already route through
`resolveScopeBusinessId` or an equivalent entity-scoped check — the relevant dashboard
data route.
**Acceptance criteria:**
- Server-side: a `business_admin` request with a forged/foreign `business_id` query
  param to whatever endpoint feeds the dashboard is rejected/ignored, not honored — add
  a test proving this (extend `router-scope.test.js` if the dashboard reuses the agent
  router's data path, or add an equivalent test on its actual endpoint).
- Client-side: `DashboardPage.test.tsx` asserts a `business_admin` session's request
  never sends an unscoped filter (i.e. always includes its own `business_id`, never
  omits it hoping the server defaults correctly).
- This task explicitly does **not** touch `apps/server/src/agent/router.js`'s
  `resolveScopeBusinessId` — that work is done. Re-verify by reading the current file
  before starting to confirm this remains true.
**dependsOn:** none (the SECURITY prerequisite is already satisfied — confirm this by
re-reading `apps/server/src/agent/router.js` before starting, since the coverage plan's
original text still describes it as blocked).

#### T-COV-10 — Agent enforcement against real SQL-backed data (Call-exclusion, paused-goal exclusion)
**Trace ref:** C12, C13 / COV-10. **Concern:** §1.6 AC5 (excluding `call` from a
Business's `default_channels_allowed` prevents the agent from ever selecting Call) and
§4.7 AC5 (pausing a Goal immediately removes it from the agent's active planning set) —
both need to be proven against the **real** SQL-backed store, not just the
`InMemoryDataStore` fixture.
**Files:** New integration test in `apps/server/src/agent/__tests__/`, e.g.
`realStoreEnforcement.test.js`.
**Acceptance criteria:**
- Creates a Business with `call` excluded from `default_channels_allowed` via the real
  entity module (`entities/businesses/`), then runs `planGoal`/`dailySweep` through
  `hydrateStore` (the real SQL-reading path in `router.js` — confirmed already wired and
  reachable, since `adapters.js`/the agent router already read real tables) and asserts
  no Call-channel plan is ever produced.
- Extends the same test (or a sibling) to pause a Goal via the real entity module and
  assert `dailySweep` enqueues 0 plans for it.
- This task is **not** blocked on any further wiring — `hydrateStore` already reads real
  `business`/`goal` tables (confirmed in `router.js:61-93`); the gap is purely the
  missing test, not missing plumbing.
**dependsOn:** none (re-scoped from the coverage plan's original "blocked on WIRING" —
the wiring it needed is already present).

#### T-COV-11 — Mount `apps/server/src/bulk/` on a real route + end-to-end partial-commit test
**Trace ref:** C14 / COV-11. **Concern:** §10 CC2 — no bulk upload ever partially
commits a row — proven at the unit level (`apps/server/src/bulk/__tests__/importBatch.test.js`)
but unreachable from the running app because `apps/server/src/app.js` never `require`s
`./bulk` (confirmed by grep, zero hits, still true 2026-07-28).
**Files:** `apps/server/src/app.js` (mount a `POST .../bulk-upload` route, wired through
`apps/server/src/bulk/index.js`'s existing exports), new
`apps/server/src/__tests__/bulkIntegration.test.js`.
**Acceptance criteria:**
- `apps/server/src/app.js` requires and mounts `./bulk` on a real HTTP route, guarded by the
  same auth/scoping pattern every other entity route uses (business-scoped — this new
  route must be checked against the §0 cross-cutting invariant explicitly, since it's a
  new surface).
- New integration test drives a real `POST` through the running app (`http.createServer`,
  matching the pattern in `router-scope.test.js`) with a file containing some valid and
  some invalid rows, and asserts the valid rows commit and the invalid rows are reported
  — the same guarantee `importBatch.test.js` proves at the unit level, now proven
  end-to-end.
- `tools/build-check.js`'s reachability check still reports zero orphans after this
  change (it should — `bulk/` becomes reachable, closing what was previously an orphan
  risk, not creating one).
**dependsOn:** none (the "WIRING" prerequisite this row cites is exactly what this task
does — it is not a separate upstream task).

---

### Area F — End-to-end agent loop

#### T-E2E-01 — Wire and verify: provider selected → plan → Plans UI → daily .md export
**Concern:** PRD §4(e) — confirm (and fix whatever link is broken) the full path: an LLM
provider configured in Settings → a `business_admin` plans a seeded goal → the plan
appears in the Plans UI scoped to that business → today's `.md` export includes it.
**Files:** Likely no new files if every prerequisite lands cleanly — this task is a
**verification + targeted fix** task, not a build-from-scratch task. Candidate touch
points if a link is found broken: `apps/server/src/agent/router.js` (plan-trigger endpoint),
`apps/web/src/features/plans/` (plan list fetch/scoping), `apps/server/src/agent/export/` (daily
export assembly).
**Acceptance criteria:**
- With `claude_cli` ("Claude Subscription") selected as the provider in Settings (the
  documented default per `docs/architecture/current-state-map.md` §2.3), a real `business_admin`
  session (via T-AUTH-02/T-SEED-01's seeded admin) can trigger planning for one of the
  seeded goals from T-SEED-01 and receives a resulting plan — not a
  `provider_not_configured` failure, and not a silent fallback to `localComposer.js`.
  Verify by driving the actual served UI (or the real HTTP route it calls), not just a
  unit test with a mocked provider.
- That plan appears in the Plans UI (`PlansApp`/`ReviewQueue`), scoped correctly to the
  logged-in admin's business — log in as a **different** seeded business's admin (if
  T-SEED-01 seeds more than one) or synthetically confirm via T-SEC-01's tenancy proof
  that it is not visible cross-business.
- The same day's `.md` export (`GET /api/v1/agent/daily-export`) includes the plan's
  nudge, in the existing `daily-plan.v1` structure — no format change, just presence.
- Separately, confirm the **fail-loud** path still works: with no provider configured,
  triggering planning surfaces `provider_not_configured` / "Connect an LLM provider in
  Settings" — not a silent fallback. This is PRD §4(e)'s explicit last bullet and
  §4(f)'s whole concern; a regression here is the single easiest way this PRD's other
  wiring accidentally breaks the subscription-engine decision.
- Record in the task's own PR/report which link (if any) was found broken and what was
  changed to fix it — this task's deliverable is evidence the loop works, not just code.
**dependsOn:** T-AUTH-02, T-AUTH-03, T-LOGIN-UI-03, T-SEED-01 (needs a real logged-in
business_admin with real seeded goal data to drive the loop end to end). Should run
**last** in the sequence for that reason.

---

## 2. Sequencing summary

```
Wave 1 (no dependencies — start immediately, any order, fully parallel):
  T-AUTH-01, T-COV-01, T-COV-02, T-COV-03, T-COV-04, T-COV-05, T-COV-06, T-COV-07,
  T-COV-08/09, T-COV-10, T-COV-11, T-LOGIN-UI-01 (buildable against the documented
  contract, mockable in its own tests)

Wave 2 (depends only on T-AUTH-01):
  T-AUTH-02, T-SEED-01                         → parallel with each other

Wave 3 (depends on T-AUTH-02):
  T-AUTH-03, T-SEC-01                          → parallel with each other

Wave 4 (depends on T-AUTH-03):
  T-LOGIN-UI-02

Wave 5 (depends on T-LOGIN-UI-01 + T-LOGIN-UI-02):
  T-LOGIN-UI-03

Wave 6 (depends on T-AUTH-02/03, T-LOGIN-UI-03, T-SEED-01 — runs last):
  T-E2E-01
```

**Parallelization notes:**
- All 11 `T-COV-*` tasks are mutually independent and independent of the entire auth
  workstream — a separate builder (or the same one, serially) can work through all of
  Wave 1's `T-COV-*` tasks at any time, including before or after Waves 2–6, since none
  of them touch `auth.js`, `session.ts`, or the new `user` table.
- Within Wave 1, `T-COV-08/09` explicitly does **not** wait on anything further — the
  coverage plan's original "blocked on SECURITY" note is stale (see the re-grounding
  note in §0); re-verify this against `apps/server/src/agent/router.js` before starting.
- T-SEC-01 (the mandatory tenancy proof through the real login path) must land no later
  than T-E2E-01 starts, since a broken tenancy boundary would make T-E2E-01's
  cross-business scoping check meaningless. It is placed in Wave 3 for this reason, not
  because it's technically blocking Wave 4/5's frontend work.
- T-E2E-01 is intentionally last and intentionally the only task with four dependencies
  — it is a verification pass over everything else, per PRD §4(e)'s framing as "confirm
  ... and wire whatever link is missing," not a green-field build.

---

## 3. Coverage-gap mapping (quick reference)

| Trace ref (coverage plan) | Task id here | Status observed 2026-07-28 |
|---|---|---|
| C1 / COV-01 | T-COV-01 | Test file exists; verify/complete only |
| C2 / COV-02 | T-COV-02 | Test file exists; migration + validation wiring missing |
| C3 / COV-03 | T-COV-03 | Confirmed still open (no expire function, no scheduler) |
| C4 / COV-04 | T-COV-04 | Confirmed still open (`controller.js` has no confirm param) |
| C5 / COV-05 | T-COV-05 | Confirmed still open |
| C6 / COV-06 | T-COV-06 | Confirmed still open (`ReviewQueue.tsx:15`) |
| C7 / COV-07 | T-COV-07 | Confirmed still open |
| C8, C10, C11 / COV-08 | T-COV-08/09 | **Underlying fix already landed** (`router.js` + `router-scope.test.js`) — nothing left to do here specifically |
| C9 / COV-09 | T-COV-08/09 | Confirmed still open (no `DashboardPage` test, client-only scoping) |
| C12, C13 / COV-10 | T-COV-10 | Wiring prerequisite already satisfied; only the integration test is missing |
| C14 / COV-11 | T-COV-11 | Confirmed still open (`bulk/` not required by `app.js`) |

---

## 4. Explicit non-goals for this breakdown (inherited from the PRD)

- No task here redesigns any screen/flow already specified in
  `docs/specs/functional-spec.md`/`docs/specs/product-ia.md`.
- No task changes the object model, the agent's planning contract, or the `.md` export
  schema.
- No task introduces SSO, MFA, password reset, or a user-management console.
- No task relaxes `resolveScopeBusinessId` or any entity-level scoping to make seeding or
  wiring easier — see §0.
- No task reintroduces a silent `localComposer.js` fallback on provider error/missing
  config — see T-E2E-01's explicit check.

---

**STATUS**

- **Proven:** Read `docs/product/prd-goal-based-agents-functional.md` in full, and
  `docs/specs/coverage-completion-plan.md`, `docs/architecture/security-scope-isolation.md`,
  `docs/architecture/current-state-map.md`, `docs/architecture/llm-provider-architecture.md` in full for context.
  Directly re-read against current repo state (2026-07-28) and confirmed with
  grep/read: `apps/server/src/auth.js`, the login/logout/me routes in `apps/server/src/app.js`
  (`app.js:104-132`), `apps/web/src/app/session.ts`, `apps/web/src/app/AppShell.tsx`,
  `db/migrations/*.sql` (all 5 files — no `user`/credential table, no `baseline_mode`/
  `growth_pct` columns), `apps/server/src/agent/router.js` in full (confirmed
  `resolveScopeBusinessId` and the deny-by-default rules are **already implemented**,
  contradicting the coverage plan's "blocked on SECURITY" framing for COV-08/09),
  `apps/server/src/agent/__tests__/router-scope.test.js` (confirmed exists and covers
  T1–T5), `apps/server/src/entities/businesses/__tests__/auditLog.test.js` (exists),
  `apps/server/src/entities/goals/__tests__/growthPctBaseline.test.js` (exists, but
  DB-backed columns don't exist yet), `apps/server/src/entities/goals/controller.js`
  (confirmed no confirm/dependents logic), `apps/web/src/features/plans/components/
  ReviewQueue.tsx` (confirmed `unacknowledgedOnly: false` still present at line 15),
  `apps/web/src/features/dashboard/` (confirmed no `__tests__/` directory),
  `apps/web/src/features/entities/goals/GoalsPage.tsx`/`__tests__/` (confirmed only
  `GoalForm.test.tsx` exists, no page-level dimension test),
  `apps/web/src/features/entities/productsActivities/` (confirmed only
  `ProductActivityForm.test.tsx` exists), `apps/server/src/bulk/` full file listing and
  confirmed `app.js` never `require`s it, and `apps/server/src/entities/goals/__tests__/`
  full listing. Wrote `docs/product/task-breakdown-goal-based-agents.md` with 20 tasks across
  six areas, explicit acceptance criteria, `dependsOn` wiring, a sequencing summary, and
  a coverage-gap quick-reference table cross-checked against directly-observed repo
  state rather than solely against the (partially stale) coverage plan.
- **Unproven:** This is a planning document only — no code was written, no migration
  applied, no test run in this session. The re-grounding corrections above (SECURITY
  already landed, COV-01/02 partially landed) are based on file existence and direct
  reads, not on running the test suites — e.g. `auditLog.test.js` and
  `growthPctBaseline.test.js` existing does not by itself prove they currently pass;
  each closing task's builder must run them and confirm before declaring the row closed.
  The exact directory name for "Products/Activities" backend (`entities/products/` vs.
  `entities/productsActivities/`) was not fully disambiguated for T-COV-07 — flagged
  in that task's acceptance criteria as "confirm the exact path before starting."
- **Open questions:** (1) T-AUTH-01's credential mechanism (password/scrypt) is a
  recommendation, not a mandate — PRD §7 Q1 leaves the mechanism open; confirm before
  building if Product has a different preference. (2) T-COV-07's exact server-side
  dependent-count status (already returned vs. needs adding) needs a fresh read of
  `entities/products*/` at build time. (3) Whether `/api/me` and `/api/logout` (old
  paths) should be removed or kept as deprecated aliases once `/api/v1/session` and
  `/api/v1/logout` exist (T-AUTH-03) is left to the builder, noted inline in that task.
