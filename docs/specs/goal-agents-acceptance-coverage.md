# Acceptance & Coverage — Make Goal-Based Agents Fully Functional

**Owner:** Product/QA, Eko Bharat Ventures
**Status:** Draft v1 — final acceptance checklist for this change
**Date:** 2026-07-28
**Type:** Acceptance document only. No code in this file, no code was written or run beyond
the read-only `node tools/coverage-check.js` re-run cited below.

**Builds on (read in full for this document):** `docs/product/goal-agents-auth-product-brief.md`
(six workstreams a–f), `docs/specs/goal-agents-auth-session-spec.md` (login/session/logout/login-UI
behavior spec, including the mandatory negative test), `docs/specs/coverage-and-e2e-closure.md`
(gap table + loop trace, re-confirmed against the repo 2026-07-28), `docs/specs/acceptance-criteria-and-coverage.md`
(the AC-codes and per-criterion test-to-add mapping this document indexes against),
`docs/runbooks/first-run-seed.md` (seed contents/idempotency), `docs/architecture/security-scope-isolation.md`,
and `docs/specs/integration-coverage-plan.md`.

**Coverage trace source — re-run live this session:** `node tools/coverage-check.js`
against `docs/specs/functional-spec.md` (universe) and `docs/product/tracks/*/test-report.md` (evidence):

```
universe : 50 numbered AC/CC criteria (§1.6 .. §10)
covered  : 27
not covered (evaluated, not a clean PASS): 10
not evaluated (no test-report evidence found): 13
coverage : 54% (27/50)
```

This matches the numbers already cited in `docs/specs/coverage-and-e2e-closure.md` §1 — no drift
since that doc's own re-run. All 23 not-covered rows are enumerated and mapped to a checkable
criterion in §2 below, each citing its trace id and evidence path.

**What this document is:** the single executable acceptance checklist — Given/When/Then,
ordered by workstream — that the build for this change is graded against, including every
row the live coverage trace currently flags. **What it is not:** an implementation spec (see
`docs/architecture/auth-session-architecture.md`, `docs/specs/auth-api-contract.md`,
`docs/architecture/frontend-session-integration.md`, `docs/runbooks/first-run-seed.md` for how) or a restatement of
WHY (see `docs/product/goal-agents-auth-product-brief.md` §1).

---

## 0. Coverage status legend

- **covered** — a passing test today exercises this exact criterion against real code.
- **partial** — a narrower guarantee is proven (e.g. resolver logic via an injected test
  actor, or UI copy only) but the criterion itself is not — the enforcement path is
  untestable (nothing mounted/persisted yet) or a real regression exists.
- **missing** — no test exists and the code path does not exist yet.

---

## 1. Workstream (a) — Server auth + session

**AC-A1 — Valid credential mints a session from the stored row, never the request**
- **Given** a `user` row with `email=admin@sample-business.example`, `password_hash` for
  `ChangeMe!Sample2026`, `role=business_admin`, `business_id=biz_sample`
- **When** a client `POST`s `/api/v1/login` with that email/password
- **Then** the response is `200` with `{"actor":{"role":"business_admin","businessId":"biz_sample","userId":"user_sample_admin"}}` and `Set-Cookie: session=<token>; HttpOnly; SameSite=Lax; Max-Age=604800`
- **And** any `role`/`businessId` fields in the request body are ignored — the response
  reflects only the stored row.

**AC-A2 — Invalid credential produces no session (login failure)**
- **Given** an email with no matching account, OR a matching email with the wrong password
- **When** `POST /api/v1/login` is called
- **Then** the response is `401 {"error":{"code":"invalid_credentials","message":"Incorrect email or password."}}`, byte-identical for both cases (no account-enumeration), with no `Set-Cookie`.

**AC-A3 — Malformed login request rejected before any lookup**
- **Given** a body missing `email`/`password`, non-string values, or malformed JSON
- **When** `POST /api/v1/login` is called
- **Then** the response is `400 {"error":{"code":"bad_request","message":"email and password are required."}}`, no `Set-Cookie`.

**AC-A4 — `GET /api/v1/session` reflects a valid cookie (session hydration source)**
- **Given** a valid, unexpired session cookie from a prior login
- **When** `GET /api/v1/session` is called
- **Then** the response is `200 {"actor":{"role":...,"businessId":...,"userId":...}}` — exactly `resolveActor`'s output, never a default identity.

**AC-A5 — `GET /api/v1/session` never 401s**
- **Given** no cookie, a malformed cookie, an invalid-HMAC cookie, or an expired cookie
- **When** `GET /api/v1/session` is called
- **Then** the response is `200 {"actor":null}` in every case — never `401`, never a distinguishing error.

**AC-A6 — Logout clears the session (logout)**
- **Given** a valid session cookie
- **When** `POST /api/v1/logout` is called, then `GET /api/v1/session` is called
- **Then** logout returns `200 {"ok":true}` with `Set-Cookie: session=; Max-Age=0`, and the subsequent session read returns `200 {"actor":null}`.
- **And** logout with no cookie, an expired cookie, or a tampered cookie is also `200 {"ok":true}` (idempotent, no error).

**AC-A7 — Old unversioned auth routes removed**
- **Given** the deployed server
- **When** a request hits `POST /api/login`, `POST /api/logout`, or `GET /api/me`
- **Then** none exist (404) — exactly one auth surface (`/api/v1/*`).

**AC-A8 — Unauthenticated deny-by-default unchanged (regression gate)**
- **Given** no session cookie
- **When** any existing entity/agent endpoint is called
- **Then** the same `401` deny-by-default result as before this change, unchanged.

**AC-A9 — A structurally-invalid admin row fails closed at mint**
- **Given** a `business_admin` row with `business_id=NULL`
- **When** its credentials are used at login
- **Then** `createSession` throws → `500 internal_error`, never a `200` with a null-scoped session.

**AC-A10 — Session `iat`/`exp` enforced**
- **Given** a cookie whose signed `exp` is in the past
- **When** any route reads it via `attachAuth`/`resolveActor`
- **Then** it is treated as "no cookie" (401 on protected routes; `{actor:null}` on session read).

| Criterion | Given/When/Then anchor | Current coverage | Test to add |
|---|---|---|---|
| AC-A1 | login success | missing | `apps/server/src/entities/users/__tests__/loginRoute.test.js` |
| AC-A2 | login failure | missing | same file |
| AC-A3 | login failure (malformed) | missing | same file |
| AC-A4 | session hydration | missing | `apps/server/src/__tests__/sessionRoute.test.js` |
| AC-A5 | session hydration (never 401) | missing | same file |
| AC-A6 | logout | missing | `apps/server/src/__tests__/logoutRoute.test.js` |
| AC-A7 | regression | missing | same suite |
| AC-A8 | regression | partial (proven pre-change by existing `entities/*/__tests__/http.test.js`) | re-run unmodified after (a) lands |
| AC-A9 | login failure (fail-closed) | missing | `loginRoute.test.js` |
| AC-A10 | session hydration (expiry) | missing | `apps/server/src/__tests__/auth.expiry.test.js` |

---

## 2. Workstream (b) — Login UI + real session in AppShell

**AC-B1 — Unauthenticated redirect**
- **Given** no valid session cookie
- **When** a user navigates to any shell route (`/`, `/dashboard`, `/plans/abc`, ...)
- **Then** the login screen renders — never the dashboard or any authenticated view.

**AC-B2 — Session hydration replaces the hard-coded default (business_admin)**
- **Given** a successful login as the seeded `business_admin`
- **When** the user visits Dashboard, Entities, Plans, Settings
- **Then** every screen reflects `biz_sample`'s data only — never the old hard-coded
  `Platform Operator` shape (`DEFAULT_SESSION` in `apps/web/src/app/session.ts:26-35`), and never
  another business's rows.

**AC-B3 — Session hydration replaces the hard-coded default (operator, no implicit scope)**
- **Given** a successful login as the seeded `operator` (`businessId:null`)
- **When** the user visits any business-scoped screen
- **Then** the UI reflects the server's deny-by-default response (empty/denied state) —
  never a merged cross-business view as a side effect of having no scope.

**AC-B4 — Logout is visible and functional**
- **Given** any authenticated session
- **Then** `data-testid="sign-out"` is visible in the shell header
- **When** activated
- **Then** `POST /api/v1/logout` is called and the app navigates to `/login`; a subsequent
  session read confirms `actor:null`.

**AC-B5 — Refresh preserves the session**
- **Given** an authenticated session (cookie present)
- **When** the browser is fully reloaded
- **Then** the shell re-authenticates via `GET /api/v1/session` and renders the same
  authenticated state — not held only in in-memory JS state.

**AC-B6 — No silent fallback to the hard-coded default on error**
- **Given** `GET /api/v1/session` fails (network error, non-200, malformed body)
- **When** `useShellSession()` handles the failure
- **Then** the state is `anon` (→ redirect to login), never `DEFAULT_SESSION` — and
  `DEFAULT_SESSION` is unreachable from the shipped `useShellSession()` path at all.

| Criterion | Given/When/Then anchor | Current coverage | Test to add |
|---|---|---|---|
| AC-B1 | unauthenticated redirect | missing | `apps/web/src/app/__tests__/AppShell.test.tsx` |
| AC-B2 | session hydration | missing | same file / manual E2E |
| AC-B3 | session hydration (operator) | missing | same file |
| AC-B4 | logout | missing | same file |
| AC-B5 | session hydration (refresh) | missing | `apps/web/src/app/__tests__/session.test.ts` |
| AC-B6 | session hydration (no fallback) | missing | same file + static check |

---

## 3. Workstream (c) — First-run seed data

**AC-C1 — A fresh install produces a working `business_admin` login on the first try**
- **Given** a completely empty database (zero rows in `business`)
- **When** the seed step runs (`npm start`'s `prestart`, or `npm run seed`)
- **Then** logging in with `admin@sample-business.example` / `ChangeMe!Sample2026` at
  `POST /api/v1/login` succeeds (`200`, cookie set), no manual DB editing.

**AC-C2 — Post-login screens show the seeded business's non-empty data**
- **Given** a successful login as the seeded admin
- **When** the user visits Dashboard, Entities, Plans
- **Then** each screen shows non-empty rows: **≥3 micro-entrepreneurs** (4 seeded: Rekha,
  Ramesh, Sunita, Arvind), **≥2 products/activities** (3 seeded: AePS Cash-out, KYC Doc,
  Onboarding Training), **≥1 goal** (4 seeded) — not an empty, correctly-denied UI.

**AC-C3 — Both goal lifecycle types are seeded**
- **Given** the seeded data
- **Then** ≥1 goal has `goal_type=monthly_recurring` (G1 `goal_rekha_aeps`, G3
  `goal_sunita_training`) and ≥1 has `goal_type=one_time` (G2 `goal_ramesh_kyc`, G4
  `goal_arvind_aeps`), both visible in the Goals screen.

**AC-C4 — Non-trivial achievement history**
- **Given** the seeded data
- **Then** ≥1 goal's computed `progress_pct`/`pace_status` is non-zero/non-default (G1
  `goal_rekha_aeps` at ~68% / `at_risk`) — not all seeded goals sitting at 0%.

**AC-C5 — Re-running the seed is idempotent**
- **Given** an already-seeded database
- **When** the seed runs again (`npm run seed`, or a second `npm start`)
- **Then** row counts for business/admin/micro-entrepreneurs/products/goals/achievements are
  unchanged — every write is a per-row find-or-create against a stable natural key
  (`external_ref` / email), never an unconditional `INSERT`, per `docs/runbooks/first-run-seed.md` §2.

**AC-C6 — A seeded operator carries no implicit scope and is clearly labeled**
- **Given** the seed also creates an `operator` sample credential
  (`operator@sample-business.example`)
- **Then** its `business_id` is `NULL` (no implicit scope from being seeded), and both
  sample credentials are printed to console on first run only, documented in source as
  dev/demo, never presented as a production secret.

| Criterion | Given/When/Then anchor | Current coverage | Test to add |
|---|---|---|---|
| AC-C1 | fresh install → login | missing | `apps/server/src/__tests__/seed.test.js` |
| AC-C2 | fresh install → seeded data | missing | same file / manual E2E |
| AC-C3 | fresh install → goal types | missing | `seed.test.js` |
| AC-C4 | fresh install → achievement history | missing | `seed.test.js` |
| AC-C5 | fresh install → idempotency | missing | `seed.test.js` (call `seedSampleData(db)` twice) |
| AC-C6 | fresh install → operator labeling | missing | `seed.test.js` |

---

## 4. Workstream (d) — Closing the Verify coverage gaps

Every row below is a criterion the **live** `node tools/coverage-check.js` run (§0 header,
reproduced verbatim) currently flags as **not covered** (FAIL/N/A) or **not evaluated**. Each
is restated as a checkable Given/When/Then and mapped to its trace id, its evidence path (as
reported by the script), and the test/fix that closes it. This table is the complete list —
all 23 not-covered rows from the live run are present (10 evaluated-non-pass + 13
not-evaluated = 23).

| Trace id | Coverage status (live check) | Evidence path | Given/When/Then to close the gap | Test/fix to add |
|---|---|---|---|---|
| §1.6 AC2 | FAIL (unchanged) | `docs/product/tracks/coverage-goals-businesse/test-report.md:63` | **Given** a Business Admin denied a write, **when** the 403 is returned, **then** a `permission_denied` audit row is written | `entities/businesses/__tests__/auditLog.test.js` — assert the row is written on every 403 |
| §1.6 AC3 | FAIL — not implemented | `docs/product/tracks/entities-businesses/test-report.md:58` | **Given** a CSV of 100 rows with 5 invalid `timezone` values, **when** it is bulk-uploaded through a mounted route, **then** the 95 valid rows commit and the 5 invalid rows are rejected individually | `apps/server/src/__tests__/bulkIntegration.test.js` — e2e through the mounted `apps/server/src/bulk/` route |
| §1.6 AC4 | FAIL — not implemented | `docs/product/tracks/entities-businesses/test-report.md:59` | **Given** a re-upload with an existing `business_code`, **when** it is bulk-uploaded, **then** the existing row is updated, not duplicated | same `bulkIntegration.test.js` — natural-key upsert case |
| §1.6 AC5 | N/A to this module; PASS | `docs/product/tracks/entities-businesses/test-report.md:60` | **Given** `default_channels_allowed` excludes `call`, **when** the agent plans through the real SQL-backed store, **then** no Call plan is ever selected | `apps/server/src/agent/__tests__/realStoreEnforcement.test.js` |
| §2.5 AC3 | N/A for this track | `docs/product/tracks/entities-micro-entrepren/test-report.md:49` | **Given** a bulk-update row with a blank `tier` cell, **when** it is applied through the mounted bulk route, **then** the existing `tier` value is not cleared | `bulkIntegration.test.js` — bulk ME update case |
| §3.5 AC1 | NOT EVALUATED | — (no test-report evidence) | **Given** a Product create with no `unit_of_sale`, **when** it is submitted, **then** it is rejected; an Activity is unaffected | `apps/web/src/features/entities/productsActivities/__tests__/ProductsActivitiesPage.test.tsx` or server validation test |
| §3.5 AC2 | NOT EVALUATED | — | **Given** a bulk-upload row changing an existing Product/Activity's `type`, **when** applied, **then** it is rejected | bulk products test (`bulkIntegration.test.js`) |
| §3.5 AC3 | NOT EVALUATED | — | **Given** deactivating a Product/Activity with ≥1 active Goal referencing it, **when** the action is submitted, **then** a confirmation dialog with the dependent count blocks the action until confirmed | `ProductsActivitiesPage.test.tsx` |
| §3.5 AC4 | NOT EVALUATED | — | **Given** a deactivated Product/Activity, **when** the "select Product/Activity" list is rendered, **then** it does not appear | component test on the product/activity select |
| §4.7 AC1 | FAIL (unchanged) | `docs/product/tracks/coverage-goals-businesse/test-report.md:64` | **Given** a Monthly goal with `baseline_mode=growth_pct` and no prior period, **when** created, **then** it is rejected or falls back with a warning | `entities/goals/__tests__/growthPctBaseline.test.js` — retarget once `baseline_mode`/`growth_pct` columns exist |
| §4.7 AC2 | FAIL — not implemented (no scheduler) | `docs/product/tracks/entities-goals/test-report.md:64` | **Given** a One-time goal past its deadline, **when** a day passes, **then** its status auto-transitions to `Expired` and edits are blocked except Notes | new `entities/goals/__tests__/expireOverdueGoals.test.js` |
| §4.7 AC3 | N/A to this module — no bulk-upload endpoint | `docs/product/tracks/entities-goals/test-report.md:65` | **Given** a bulk `target` change for an Active Monthly goal, **when** applied, **then** the current period is not altered mid-period | bulk goal-update test (`bulkIntegration.test.js`) |
| §4.7 AC5 | partial (`docs/specs/coverage-completion-plan.md` C13) | `docs/specs/coverage-completion-plan.md` §1 | **Given** a Goal is paused, **when** `dailySweep` runs against the real SQL-backed store, **then** it enqueues 0 plans for that goal | extend `realStoreEnforcement.test.js` |
| §6.7 AC1 | NOT EVALUATED (blocked on Plans read route) | — | **Given** an unacknowledged plan, **when** the Review Queue's default view loads, **then** it appears first; acknowledging it removes it from the default view | fix `ReviewQueue.tsx`'s `DEFAULT_FILTERS.unacknowledgedOnly` to `true`; `apps/web/src/features/plans/__tests__/ReviewQueue.test.tsx` |
| §6.7 AC4 | NOT EVALUATED (no `agent-feedback` route mounted) | — | **Given** a Business Admin for business A, **when** they submit feedback or read plans for business B, **then** the request is denied | extend `plansRoutes.test.js` with a feedback-route scoping case |
| §6.7 AC5 | NOT EVALUATED | — | **Given** a Business with "Call requires approval" enabled, **when** the agent plans, **then** Call is withheld until approved | agent guardrail test against the SQL-backed store (`realStoreEnforcement.test.js`) |
| §7.5 AC1 | NOT EVALUATED (enforced client-side only) | — | **Given** a Business Admin's dashboard, **when** a forged `business_id` is sent directly to the data route, **then** the server independently rejects it (not just the UI omitting the control) | `apps/web/src/features/dashboard/__tests__/DashboardPage.test.tsx` (client) + server-side forged-id rejection test |
| §7.5 AC2 | NOT EVALUATED (blocked on Plans read route) | — | **Given** the Plans filter is set to "Parked", **when** results render, **then** no plan that actually failed to send appears | `plansRoutes.test.js` filter assertion once the route exists |
| §7.5 AC3 | NOT EVALUATED | — | **Given** seeded data, **when** the dashboard renders, **then** the month-on-month earnings trend and goal-achievement-rate metrics render correctly | `DashboardPage.test.tsx` with seeded data |
| §7.5 AC4 | NOT EVALUATED (blocked on plans-persistence gap) | — | **Given** plans exist, **when** the dashboard renders, **then** the "pending acknowledgment" count equals the actual queue length from `GET /api/v1/agent-plans` | `DashboardPage.test.tsx` — assert count equality once the route exists |
| §7.5 AC5 | NOT EVALUATED | — | **Given** a nudge-fatigue guardrail is active, **when** the dashboard renders, **then** the indicator reflects it | `DashboardPage.test.tsx` indicator test |
| §7.5 AC6 | NOT EVALUATED | — | **Given** Business + Channel + Plan-status filters are all applied, **when** the dashboard renders, **then** the segments compose correctly (not independently) | `DashboardPage.test.tsx` segment-compose test |
| §10 CC2 | N/A (unmounted); proven at unit level | `docs/product/tracks/entities-goals/test-report.md:75` | **Given** any of the five bulk-upload capabilities, **when** a batch partially fails, **then** no row is ever partially committed, end to end through a mounted route | `bulkIntegration.test.js` — same guarantee, e2e |
| §10 CC3 | FAIL — not implemented | `docs/product/tracks/entities-goals/test-report.md:76` | **Given** deactivating an object (Business/Product/Goal) with downstream dependents, **when** the action is submitted, **then** a confirmation showing the dependent count is required | `entities/goals/__tests__/removeConfirm.test.js` + `ProductsActivitiesPage.test.tsx` |

**AC-D1 — All previously-partial/missing criteria above move to covered**
- **Given** the closing changes in the table above land
- **When** `node tools/coverage-check.js` is re-run
- **Then** every row above is re-verified as covered against the current repo state (not
  assumed from this table alone).

**AC-D2 — The re-verify checklist passes in full**
- **Given** the closing changes land
- **Then** the cross-tenant security test passes (§6 below); `node tools/build-check.js`
  reports zero orphans; the agent uses the real configured provider by default with no
  silent local-composer fallback; the live coverage trace reports a materially improved
  ratio over 27/50, with 0 criteria left "not evaluated" for want of a wired path.

**AC-D3 — No regression to the 27 already-covered criteria**
- **Given** the closing changes land
- **When** the full existing test suite (`npm test`) runs
- **Then** no previously-passing test starts failing as a side effect of this work.

---

## 5. Workstream (e) — End-to-end agent loop

The chain (PRD §4(e)): **provider selected in Settings → business_admin plans a goal → plan
appears in Plans UI → today's `.md` export includes it → all under a real authenticated
session on the subscription engine.** Per `docs/specs/coverage-and-e2e-closure.md` §2.1, three
links in this chain are currently **broken** and must be wired for this acceptance to pass:

- **Link 3 — persistence:** `hydrateStore` builds a fresh `InMemoryDataStore` per request
  (`agent/router.js:62`); nothing writes to the existing `agent_plan`/`nudge`/
  `agent_feedback` tables (`db/migrations/0002_entities_goals.sql:209,241,269`). **Must wire:**
  a SQL-backed `DataStore` adapter (`apps/server/src/agent/ports/sqlDataStore.js`) implementing
  the existing `ports/dataStore.js` interface.
- **Link 4 — Plans UI read routes:** the client already calls
  `GET /api/v1/agent-plans`, `/agent-plans/:id`, `/agent-plans/:id/acknowledge`,
  `/agent-feedback` (`apps/web/src/features/plans/api.ts:112-198`), but no server route answers
  them (confirmed: `grep -rn agent-plans apps/server/src/app.js apps/server/src/agent/*.js` → no
  match). **Must wire:** mount these routes, scoped via the existing
  `resolveScopeBusinessId`.
- **Link 6 — real session:** the whole loop must run under a real authenticated actor, not
  the hard-coded operator — this is workstream (a)+(b)+(c)'s own deliverable, and is this
  workstream's precondition, not something (e) builds itself.

Link 5 (the `.md` export) works standalone today but re-plans inline (`agent/router.js:170-183`)
instead of reading persisted plans — once link 3 lands, it must be pointed at persisted
state so the export and the Plans UI cannot silently disagree.

**AC-E1 — A configured provider lets the business_admin obtain a plan**
- **Given** `claude_cli` ("Claude Subscription") is selected in Settings for `biz_sample`,
  and a real `business_admin` session for that business
- **When** the admin triggers planning for one of their seeded goals
  (`POST /api/v1/agent/plan {goalId}`)
- **Then** the response is a produced `AgentPlan` — not `provider_not_configured`, not a
  plan from the deterministic `localComposer.js` fallback.

**AC-E2 — The plan persists and is readable, scoped to the business**
- **Given** AC-E1's plan was produced
- **When** the same admin calls `GET /api/v1/agent-plans` (the Plans UI's read route)
- **Then** the plan appears in the list — proving it was written to durable (SQL-backed)
  storage. *(Requires link 3 + link 4 wired.)*

**AC-E3 — The plan is invisible to a different business's admin**
- **Given** a second business `biz_other` with its own admin
- **When** that admin calls `GET /api/v1/agent-plans` or `/agent-plans/:id` for
  `biz_sample`'s plan id
- **Then** the response denies or omits it (empty list / `403`/`404`) — never
  `biz_sample`'s plan data. *(Requires link 4 wired.)*

**AC-E4 — The day's `.md` export includes the plan**
- **Given** AC-E1's plan was produced today
- **When** `GET /api/v1/agent/daily-export` is called for `biz_sample` for today
- **Then** the response includes that plan's nudge in the existing `daily-plan.v1`
  structure, assembled from the persisted plan, not a fresh re-plan. *(Requires link 3 + 5
  wired.)*

**AC-E5 — Fail-loud path holds when no provider is configured**
- **Given** a business with no LLM provider configured in Settings
- **When** a business_admin triggers planning for one of their goals
- **Then** the response/UI surfaces `provider_not_configured` / "Connect an LLM provider in
  Settings" — never a silent fallback to a locally-composed plan. *(Already covered today —
  `agent/config.js:8-18` — re-run as a regression check, not a new build.)*

**AC-E6 — Produced plans are durably persisted, not per-request ephemeral**
- **Given** a plan is produced via `POST /api/v1/agent/plan`
- **When** the server handles a second, unrelated request afterward
- **Then** the plan is still retrievable via `GET /api/v1/agent-plans/:id` — written to the
  `agent_plan` SQL table, not an in-memory store discarded after the response. *(Requires
  link 3 wired.)*

| Criterion | Current coverage | Link(s) it needs wired | Test to add |
|---|---|---|---|
| AC-E1 | partial — provider selection + planner call wired; "admin retrieves it as a real user" half missing | link 6 | `apps/server/src/agent/__tests__/loopE2E.test.js` |
| AC-E2 | missing | link 3, link 4 | `sqlDataStore.test.js` + `plansRoutes.test.js` |
| AC-E3 | missing (route doesn't exist) | link 4 | `plansRoutes.test.js` |
| AC-E4 | partial — export renders correctly today but re-plans inline | link 3, link 5 | `dailyExportPersisted.test.js` |
| AC-E5 | covered — `agent/config.js:8-18` | none | re-run existing test as regression check |
| AC-E6 | missing (same root cause as AC-E2) | link 3 | covered by `sqlDataStore.test.js` |

---

## 6. Security / tenancy — the required negative test (cross-cutting, all workstreams)

Per `docs/specs/goal-agents-auth-session-spec.md` §5.3, **this is the single most important
negative test in this change** and must be called out explicitly in any verification pass:
proving that an authenticated operator cannot read another business's data, through the
**real login path** — not a synthetic injected identity.

**AC-SEC1 — Authenticated operator denied on an explicit foreign business id, via the real login path**
- **Given** a real `operator` session obtained via `POST /api/v1/login` → `Set-Cookie` (not
  synthetic `x-test-auth`)
- **When** that session calls `POST /api/v1/agent/plan`, `POST /api/v1/agent/sweep`, or
  `GET /api/v1/agent/daily-export`, each with `businessId: 'biz-B'` (a business the operator
  is not scoped to)
- **Then** each call returns `403 {"error":{"code":"forbidden"}}`, and the response body
  contains no `biz-B` business/goal/plan data — not even a truncated or partial payload.

**AC-SEC2 — Absent scope never resolves to "all", via the real login path**
- **Given** the same real operator session
- **When** the same three endpoints are called with **no** `businessId` supplied
- **Then** each call returns `403 {"error":{"code":"business_scope_required"}}` — never a
  platform-wide result.

**AC-SEC3 — Authenticated business_admin denied on an explicit foreign business id, via the real login path**
- **Given** a real `business_admin` session for `biz-A` obtained via
  `POST /api/v1/login`
- **When** that session calls the same three endpoints with `businessId: 'biz-B'`
- **Then** `403 forbidden` — the same guarantee as AC-SEC1, proven from the other role.

**AC-SEC4 — Cross-surface: the boundary holds for entity routes too**
- **Given** the same real `biz-A` business_admin session
- **When** that session calls `GET /api/v1/goals?business_id=biz-B`
- **Then** denied/empty per `entities/goals/auth.js`'s existing scoping — the real-login
  seam does not bypass entity-level scoping either.

**AC-SEC5 — The guarantee holds at the API level, not just "the UI doesn't offer it"**
- **Given** any of AC-SEC1–4's scenarios
- **When** the request is made directly via HTTP (bypassing the served UI, e.g.
  `fetch`/`curl` with a real cookie)
- **Then** the same denial holds — enforced server-side, cannot be defeated by a modified
  or compromised client.

| Criterion | Current coverage | Test to add |
|---|---|---|
| AC-SEC1 | partial — resolver logic proven via injected `x-test-auth` (`agent/__tests__/router-scope.test.js` T1–T5); real-login seam unproven | `apps/server/src/__tests__/loginTenancy.test.js` (mandatory, PRD §5) |
| AC-SEC2 | partial — same as above | same file, additional assertion for the no-`businessId` case |
| AC-SEC3 | partial | same file, admin-role variant |
| AC-SEC4 | partial — entity-level scoping itself is covered, not proven through a real cookie | same file — `GET /api/v1/goals?business_id=biz-B` as `biz-A` admin |
| AC-SEC5 | partial — implied by AC-SEC1–4 once they pass | same `loginTenancy.test.js` suite |

---

## 7. Workstream (f) — Staying on the subscription engine

**AC-F1 — The local composer is reachable only via explicit `offline` selection**
- **Given** any state after all other changes in this document land
- **When** the provider is unconfigured, or a configured provider errors
- **Then** the response is the fail-loud `provider_not_configured` (or the provider's own
  error) — `localComposer.js` executes only when `offline` is the explicitly selected
  provider, never as an automatic fallback.

**AC-F2 — Reachability/build gate reports zero orphans**
- **Given** all changes in this document land (auth, seed, coverage closures, loop
  persistence)
- **When** `node tools/build-check.js` is run
- **Then** zero orphaned files, confirming the app composes end to end — including the
  newly-added `sqlDataStore.js`, the mounted `agent-plans`/`agent-feedback` routes, and
  `apps/server/src/bulk/`.

**Subscription-engine constraint, asserted:** every fix in this document stays inside the
existing local-SQLite + single-Node-process shape. Auth is a stateless signed HttpOnly
cookie — no Redis, no session table (`docs/architecture/auth-session-architecture.md` §2). The loop's
LLM remains the Settings-selected provider (`app_setting` key `llm.provider`, defaulting to
`claude_cli` = Claude Subscription), fail-loud when unconfigured (`agent/config.js:8-18`,
re-confirmed this session). The persistence fix (link 3, §5) writes only to local SQLite
tables that already exist in `db/migrations/0002` — no new schema mechanism, no external
service, no hosted LLM gateway. No workstream in this document introduces SSO/MFA, a shared
session store, or any cloud dependency.

| Criterion | Current coverage | Test to add |
|---|---|---|
| AC-F1 | covered today, re-verify after change | re-run existing provider-selection tests post-integration; add an assertion in `loopE2E.test.js` that a provider error does not fall through to `localComposer` output |
| AC-F2 | covered today, must re-run after every new file lands | re-run `node tools/build-check.js` as the final gate |

---

## 8. Ordering summary

| Order | Workstream | Depends on |
|---|---|---|
| 1 | (a) Server auth + session | none — foundational |
| 2 | (b) Login UI + real session | (a) |
| 3 | (c) First-run seed data | (a) — needs the `user` table to seed a credential into |
| 4 | (d) Close coverage gaps | mostly independent; §6.7/§7.5 rows depend on (e)'s links 3–4 |
| 5 | (e) End-to-end agent loop | (a), (b), (c) — verification pass over a real logged-in admin with real seeded data |
| 6 | (f) Subscription-engine confirmation | re-checked after (e) specifically |
| — | Security negative test (§6) | (a) — cannot be proven without the real login path |

---

## STATUS

- **Proven:** Read in full `docs/product/goal-agents-auth-product-brief.md`,
  `docs/specs/goal-agents-auth-session-spec.md`, `docs/specs/coverage-and-e2e-closure.md`,
  `docs/specs/acceptance-criteria-and-coverage.md`, `docs/runbooks/first-run-seed.md`,
  `docs/specs/integration-coverage-plan.md`, `docs/specs/coverage-completion-plan.md`, and
  `docs/architecture/security-scope-isolation.md`. Ran `node tools/coverage-check.js` live this session
  — output: 50 criteria, 27 covered, 23 not covered (10 evaluated FAIL/N/A, 13
  not-evaluated), reproduced verbatim in the header and mapped row-by-row in §4 — matches
  the number already cited in `docs/specs/coverage-and-e2e-closure.md` §1, confirming no drift.
  Wrote every Given/When/Then acceptance criterion in this document from the cited specs'
  own stated behavior/endpoint contracts/seed values (not invented), and mapped all 23
  not-covered trace rows to a checkable criterion, citing each row's evidence path as
  reported by the coverage script. No code was written or modified in this session — this
  is a planning/QA acceptance artifact only.
- **Unproven:** This document does not itself execute or pass any of the criteria it
  enumerates — every workstream (a)–(f) and the security negative test in §6 describe code
  that does not exist yet in this repo as of this session (confirmed via the cited docs'
  own grep/read evidence: no `user` table, no `/api/v1/login|session|logout`, no login
  screen, no real `useShellSession()`, no seed script, no SQL-backed plan persistence, no
  `agent-plans`/`agent-feedback` routes). The "current coverage" and "test to add" columns
  are recommendations consistent with this repo's existing test-file conventions
  (`__tests__/` alongside the module, `node:test` + `node:assert/strict` server-side,
  component tests client-side) — they do not yet exist and their exact assertions are not
  guaranteed to match what a builder ultimately writes.
- **Open questions:** (1) Whether `daily-export` should render acknowledged plans only or
  all current plans once it reads persisted state — affects AC-E4's exact query
  (`docs/specs/integration-coverage-plan.md` open question 1). (2) Whether the seeded `operator`
  account (AC-C6) is worth keeping post-launch (`docs/runbooks/first-run-seed.md` §9 open question
  2). (3) Whether `GET /api/v1/session`/`POST /api/v1/login`'s `actor` should also return a
  display name/email (`docs/architecture/frontend-session-integration.md` §6 open question 1) — none of
  these block using this document as the acceptance checklist; a build-time decision on any
  may add or drop one AC row above.
