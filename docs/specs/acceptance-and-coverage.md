# Acceptance Criteria & Coverage Trace — per task, real auth / seed / coverage / e2e loop

**Owner:** Product, Eko Bharat Ventures
**Status:** Draft v1
**Date:** 2026-07-28
**Builds on:** `docs/specs/product-spec-real-auth.md` (the task breakdown this document traces
against — read that first; this doc does not restate its prose). Also reconciled against
`docs/specs/acceptance-criteria-and-coverage.md` (the prior full-detail GWT set, still the source
of the exact wire-level assertions reused below), `docs/specs/integration-coverage-plan.md` §3
(the live Verify coverage-check trace), `docs/specs/functional-spec.md` (the numbered `AC`/`CC`
universe `tools/coverage-check.js` grades against), and the four merged tracks' own
`docs/product/tracks/{auth-session-server,first-run-seed,coverage-backend,login-ui-frontend}/test-report.md`.

**What this document is:** a per-task acceptance checklist (§1) plus a coverage trace
matrix (§2) mapping every criterion to the Verify gap it closes and the test that proves
it, plus an explicit ledger of what this change does **not** close (§3). **What it is
not:** it does not re-derive WHY (see the PRD docs) or restate spec prose — every row
cites its source instead of repeating it.

**Method note — coverage-check.js was not re-executed in this session.** This is a
product/QA session with no shell access; §2's "current coverage" column is reconciled from
the most recent *recorded* runs already in the repo:
- `docs/product/tracks/rerun-coverage-check/test-report.md` — the last live run of
  `node tools/coverage-check.js`: **27/50 = 54%** covered, 10 evaluated-non-pass, 13
  not-evaluated, computed from 38 evidenced verdicts.
- That run predates the `coverage-backend` track (which added explicit `§4.7 AC1` /
  `§10 CC4` evidence rows) and the three other newly-merged tracks — **so 27/50 is stale**,
  not the current true number. `tools/coverage-check.js` keys evidence purely by
  `section#type+num` regardless of which module produced it (its own comment block:
  "an explicit FAIL anywhere always wins... otherwise covered if any row is a clean PASS"),
  so `coverage-backend`'s `§4.7 AC1` / `§10 CC4` PASS rows should already flip those two
  keys to COVERED on a fresh run even before any task in this spec starts. **Action item,
  not assumed:** re-run `node tools/coverage-check.js` before grading this spec's Verify
  pass — do not reuse the 27/50 figure as a baseline without re-running it.
- A **known ambiguity in the coverage-check tool itself**, flagged per the task instruction
  to surface where the coverage output is ambiguous: `§4.7 AC1` in `functional-spec.md` is
  the **entity/API-level** guarantee (creating a Monthly goal via the entity API with
  `baseline_mode=growth_pct` and no prior period). `coverage-backend`'s PASS row proves the
  same key (`§4.7 AC1`) for the **bulk-upload** path only (`apps/server/src/bulk/domain/entities/goal.js`).
  Because `coverage-check.js` has no sub-key for "which surface," a bare re-run **may
  already report `§4.7 AC1` as COVERED** even though the entity/API path (`T-COV-02` below)
  has not been built yet — a false-positive risk called out explicitly in
  `docs/specs/product-spec-real-auth.md` (d)'s `T-COV-02` entry. Treat `T-COV-02`'s own test
  (`growthPctBaseline.test.js` passing against real migrated columns) as the actual gate for
  this criterion, not the coverage-check percentage alone.

---

## 1. Acceptance criteria per task

Each table is a numbered Given/When/Then set. Where a criterion already has a stable ID in
`docs/specs/acceptance-criteria-and-coverage.md`, that ID is reused (traceability into the tests
already scaffolded against it); new criteria this document adds get a fresh ID in the same
style.

### Task T-WIRE-AUTH-01 — Mount the real auth module; delete the old client-trusting routes

| # | Given | When | Then |
|---|---|---|---|
| AC-A1 | A seeded `user` row (`admin@sample-business.example` / `ChangeMe!Sample2026`, `role=business_admin`, `business_id=biz_sample`) | `POST /api/v1/login` with that email/password, plus a body also claiming `role:'operator',businessId:'biz_other'` | `200` + `Set-Cookie`; response `actor` reflects the **stored row only** — spoofed body fields ignored |
| AC-A2 | No matching row, or wrong password | `POST /api/v1/login` | `401 invalid_credentials`, byte-identical for both cases (no enumeration), no `Set-Cookie` |
| AC-A3 | Missing/non-string `email`/`password`, or malformed JSON | `POST /api/v1/login` | `400 bad_request` before any DB lookup, no `Set-Cookie` |
| AC-A4 | A valid, unexpired session cookie | `GET /api/v1/session` | `200 {"actor":{role,businessId,userId}}` exactly matching `resolveActor` |
| AC-A5 | No / malformed / bad-HMAC / expired cookie | `GET /api/v1/session` | `200 {"actor":null}` in every case — **never** `401` |
| AC-A6 | A valid session cookie | `POST /api/v1/logout`, then `GET /api/v1/session` | Logout `200 {"ok":true}` + cookie-clear header; subsequent session read is `{"actor":null}`; logout is idempotent (no/expired/tampered cookie all still `200 {"ok":true}`) |
| **AC-A7** | The deployed server, post-wiring | `POST /api/login`, `POST /api/logout`, `GET /api/me` | All three **404** — exactly one login surface (`/api/v1/*`), old routes deleted not aliased |
| AC-A8 | No session cookie | Any existing entity/agent endpoint (`GET /api/v1/goals`, `POST /api/v1/agent/plan`) | Same deny-by-default `401` as before this change — regression gate, zero new code path grants access without `req.auth` |
| AC-A9 | A `user` row with `role=business_admin`, `business_id=NULL` (corrupt-seed case) | That row's credentials used at `POST /api/v1/login` | `createSession` throws → `500 internal_error`, **never** a `200` with a null-scoped admin session |
| AC-A10 | A session cookie whose signed `exp` is in the past | Any read via `attachAuth`/`resolveActor` | Treated identically to "no cookie" (`401` on protected routes; `{actor:null}` on session read) |
| **AC-SEC1** (🔒 critical) | A real `operator` session from `POST /api/v1/login` (not synthetic `x-test-auth`) | `POST /api/v1/agent/plan`\|`/sweep`, or `GET /api/v1/agent/daily-export`, each with `businessId:'biz-B'` (not the operator's own) | `403 {"error":{"code":"forbidden"}}`; response body contains **no** `biz-B` data |
| **AC-SEC2** (🔒 critical) | Same real operator session | Same three endpoints, **no** `businessId` supplied | `403 business_scope_required` — never a platform-wide result; absent scope never means "all" |
| **AC-SEC3** (🔒 critical) | A real `business_admin` session for `biz-A` | Same three endpoints with `businessId:'biz-B'` | `403 forbidden` — same guarantee as AC-SEC1, proven for the other role, even on an *explicit* foreign id |
| AC-SEC4 | Same real `biz-A` admin session | `GET /api/v1/goals?business_id=biz-B` | Denied/empty per `entities/goals/auth.js` — the real-login seam doesn't bypass entity-level scoping either |
| AC-SEC5 | Any of AC-SEC1–4 | Driven via raw `fetch`/`curl` with a real cookie, bypassing the served UI | Same denial holds — enforced server-side, not just "the UI doesn't offer it" |

*(AC-SEC1–3 are the requirement's own explicit ask: "Add a test proving an authenticated
operator still cannot read another business's data." Test: `apps/server/src/__tests__/loginTenancy.test.js`.)*

### Task T-VERIFY-LOGIN-UI-01 — Run the already-written Playwright spec against the wired app

| # | Given | When | Then |
|---|---|---|---|
| AC-B1 | No valid session cookie | Navigate to any shell route (`/`, `/dashboard`, `/plans/abc`) | Login screen renders — never the dashboard |
| AC-B2 | Login as seeded `business_admin` | Visit Dashboard, Entities, Plans, Settings | Every screen reflects `biz_sample`'s data only — never `Platform Operator`, never another business's rows |
| AC-B3 | Login as seeded `operator` (`businessId:null`) | Visit any business-scoped screen | UI reflects the server's deny-by-default empty/denied state — never a merged cross-business view |
| AC-B4 | Any authenticated session | Activate the visible `data-testid="sign-out"` control | `POST /api/v1/logout` called; app navigates to `/login`; a subsequent session read confirms `actor:null` |
| AC-B5 | An authenticated session (cookie present) | Full browser reload (not client nav) | Shell re-authenticates via `GET /api/v1/session` and renders the same authed state |
| AC-B6 | `GET /api/v1/session` fails (network error, non-200, malformed body) | `useShellSession()` handles the failure | State resolves to `anon` → login; **never** the old `DEFAULT_SESSION`/`Platform Operator` shape, which is unreachable from the shipped path |
| **AC-B7** (new — this task's own reviewable outcome) | `apps/web/src/app/e2e/login.spec.ts` (already authored, never run per the spec's own note) and a served app + seeded DB, post-T-WIRE-AUTH-01 | The Playwright suite is run for real | Passes end to end, or the task reports the exact minimal fix for whatever it finds broken — not a re-author of the spec |

### Task T-FIX-TEST-GLOB-01 — Include `scripts/**/*.test.js` in `npm test`

| # | Given | When | Then |
|---|---|---|---|
| **AC-TEST-01** (new) | `package.json`'s `"test"` script currently globs only `apps/server/src/**/*.test.js` and `db/migrations/**/*.test.js` | The glob is widened to include `scripts/**/*.test.js` | `npm test` from repo root now runs `tools/__tests__/{seedData,seedAcceptance,build-check,coverage-check}.test.js` alongside existing suites, with zero prior-passing tests broken |

*(First-run seed itself needs no new code task — carried here as the slice's remaining
acceptance surface, since the "fresh install shows real data" criterion the requirement
asks for lives in seed, not in this housekeeping task.)*

**Fresh-install / seed acceptance (slice c, code complete — verification-only from here):**

| # | Given | When | Then |
|---|---|---|---|
| **AC-C1** (🌱 fresh-install criterion) | A completely empty database | The seed step runs (`npm start`'s `prestart` or `npm run seed`) | `admin@sample-business.example` / `ChangeMe!Sample2026` logs in successfully at `POST /api/v1/login` with no manual DB editing |
| **AC-C2** (🌱 fresh-install criterion) | A successful login as the seeded admin | Visit Dashboard, Entities, Plans | Each screen shows non-empty rows: ≥3 micro-entrepreneurs, ≥2 products/activities, ≥1 goal — real seeded data, not an empty (if correctly denied) UI |
| AC-C3 | The seeded data | — | ≥1 goal is `goal_type=monthly_recurring` and ≥1 is `goal_type=one_time`, both visible in Goals |
| AC-C4 | The seeded data | — | ≥1 goal's `progress_pct`/`pace_status` is non-zero/non-default (e.g. `at_risk` ~60–68%) — not all goals at 0% |
| AC-C5 | An already-seeded database | The seed runs again | Row counts for business/admin/ME/product/goal/achievement are unchanged — no duplicates |
| AC-C6 | The seed also creates an `operator` sample credential | — | That user's `business_id` is `NULL`; the credential is documented as dev/sample, never presented as a backdoor |

### (d) Coverage-gap tasks

**T-COV-01 — Verify (not necessarily rebuild) the Business audit log on denial**

| # | Given | When | Then |
|---|---|---|---|
| **AC-COV1** (functional-spec §1.6 AC2) | A denied write to a Business (403) | The denial occurs | A `permission_denied` audit row (actor, action, timestamp) is actually written — not just that the 403 was returned. **Confirm-first**: the spec flags this test file's pass/fail state as not independently re-verified this session — treat "does `entities/businesses/__tests__/auditLog.test.js` already assert the row write" as the first check, not an assumption. |

**T-COV-02 — Goal growth-% baseline: migration + entity-level validation**

| # | Given | When | Then |
|---|---|---|---|
| **AC-COV2** (functional-spec §4.7 AC1, entity/API path) | A Monthly goal created via the entity API with `baseline_mode=growth_pct` and no prior-period Achievement data | `POST`/entity-level create | Rejected, or falls back to Absolute mode with an explicit warning — never a silently-computed null-baseline target. Requires new `db/migrations/0007_goal_baseline_mode.sql` (adds `baseline_mode`/`growth_pct` columns — none exist today) + `entities/goals/validation.js` |

**T-COV-03 — Goal auto-expire sweep**

| # | Given | When | Then |
|---|---|---|---|
| **AC-COV3** (functional-spec §4.7 AC2) | A One-time goal past its deadline | `expireOverdueGoals(db, asOf)` is called directly (no scheduler wiring in scope) | `status` flips to `Expired`; further edits are blocked except Notes |

**T-COV-04 — Goal delete requires confirm + dependent count**

| # | Given | When | Then |
|---|---|---|---|
| **AC-COV4** (functional-spec §10 CC3, goals) | A Goal with a `running` `agent_plan` referencing it | First `remove()` call with no `confirm` | Returns `confirmation_required` + dependent count, does not delete |
| AC-COV4b | Same precondition | Second `remove()` call with `confirm=true` | Deletes — ports the same pattern already proven in `entities/businesses/` |

**T-COV-05 — Goal detail view surfaces all five dimensions**

| # | Given | When | Then |
|---|---|---|---|
| **AC-COV5** (functional-spec §4.7 AC6) | A fixture goal | `GoalsPage.tsx` renders its detail view | Metric, Target, Unit, Period/Deadline, and Baseline all render together — new `GoalsPage.test.tsx` (confirmed this session: file doesn't exist yet) |

**T-COV-06 — Fix review-queue default filter**

| # | Given | When | Then |
|---|---|---|---|
| **AC-COV6** (functional-spec §6.7 AC1, default-view half) | `ReviewQueue.tsx`'s `DEFAULT_FILTERS.unacknowledgedOnly` (currently `false` at line 15) | Flipped to `true` | A freshly-mounted queue's first fetch requests `acknowledged: false` — new `ReviewQueue.test.tsx` asserts this. *(§6.7 AC1's second half — "ack removes a plan from the default view" — needs live plan data from INT-LOOP-02 to assert against; not fully provable by this task alone, see §3.)* |

**T-COV-07 — Product/Activity deactivation confirmation**

| # | Given | When | Then |
|---|---|---|---|
| **AC-COV7** (functional-spec §3.5 AC3) | A Product/Activity with ≥1 active Goal referencing it | A deactivation is requested | UI blocks until an explicit confirm, showing the affected-Goal count. *Directory-name ambiguity flagged in the spec itself (`entities/products/` vs. `entities/productsActivities/`) — confirm at build time.* |

**T-COV-09 — Dashboard scoping: client filter + server-side rejection test**

| # | Given | When | Then |
|---|---|---|---|
| **AC-COV9a** (functional-spec §7.5 AC1, server half) | A `business_admin` session | A forged `business_id` reaches whatever route feeds the dashboard | Rejected/ignored server-side — new server-side test, no `__tests__/` exists under `dashboard/` today |
| AC-COV9b (§7.5 AC1, client half) | `DashboardPage.tsx` | Any data fetch it issues | Always includes the caller's own `business_id`, never omits it — new `DashboardPage.test.tsx` |

**T-MOUNT-BULK-01 — Mount `apps/server/src/bulk/` on a real route**

| # | Given | When | Then |
|---|---|---|---|
| **AC-COV10** (functional-spec §10 CC2, this task's own cited scope) | A `POST` through the running app with a mix of valid and invalid rows, guarded by the same session + business-scope pattern as every other route | The bulk route runs | Valid rows commit, invalid rows are reported — no bulk upload ever partially commits a row. `node tools/build-check.js` still reports zero orphans afterward. New `apps/server/src/__tests__/bulkIntegration.test.js`. **Scope flag:** the task's own "Intent" line names only §10 CC2; §1.6 AC3/AC4, §2.5 AC3, and §4.7 AC3 (also currently "missing" solely because the bulk route is unmounted) are **not explicitly committed to** by this task's reviewable outcome — see §3. |

### (e) End-to-end agent loop tasks

**INT-LOOP-01 — SQL-backed DataStore adapter**

| # | Given | When | Then |
|---|---|---|---|
| **AC-E2** (plan persists & is readable) | A plan produced via `planGoal` | Read back directly from the SQL table (not through a route) | The plan is there — proving durable write, not per-request discard |
| **AC-E6** (durable, not per-request-ephemeral) | A plan produced via `POST /api/v1/agent/plan` | The server handles a second, unrelated request afterward | The plan is still retrievable via `GET /api/v1/agent-plans/:id` — written to `agent_plan`, not an in-memory store |
| AC-E2c (unique-constraint respected) | A goal is re-planned | The new plan supersedes the old | `ux_agent_plan_current_per_goal` is respected — supersede, not duplicate |

**INT-LOOP-02 — Mount the Plans read-side routes**

| # | Given | When | Then |
|---|---|---|---|
| **AC-E2** (route exists, scoped) | A logged-in `business_admin` | `GET /api/v1/agent-plans` | Returns only that business's persisted plans |
| **AC-E3** (plan invisible cross-business) | A second business's admin | `GET /api/v1/agent-plans` or `/agent-plans/:id` for `biz_sample`'s plan id | Denied/omitted (empty list / 403/404) — never `biz_sample`'s data |
| AC-COV6-dep (§6.7 AC4) | A `business_admin` | Submits feedback scoped beyond their own business, or reads another business's plans via the feedback route | Denied — **flagged ambiguous**, see §3: the task's file list doesn't explicitly name mounting `agent-feedback`, only `agent-plans`, even though the problem statement lists both as unmounted |

**INT-LOOP-03 — Point daily export at persisted plans**

| # | Given | When | Then |
|---|---|---|---|
| **AC-E4** (export includes the plan) | A plan produced today via INT-LOOP-01's path | `GET /api/v1/agent/daily-export` for today | Response includes that plan's nudge in the unchanged `daily-plan.v1` structure — no re-planned duplicate |

**INT-LOOP-04 — Full-loop verification (runs last)**

| # | Given | When | Then |
|---|---|---|---|
| **AC-LOOP-E2E** (🔁 the required full end-to-end criterion) | `claude_cli` selected as provider in Settings for `biz_sample`; a real, seeded `business_admin` session | The admin plans a seeded goal, opens Plans UI, then requests today's `.md` export | Planning does not return `provider_not_configured` and is not a silent `localComposer` fallback (AC-E1/AC-F1); the plan appears in the Plans UI scoped to `biz_sample` (AC-E2); the day's export includes it (AC-E4) |
| AC-E5 (fail-loud, no provider) | A business with no LLM provider configured | A `business_admin` triggers planning | `provider_not_configured` / "Connect an LLM provider in Settings" surfaces — never a silent fallback to a working plan |
| AC-F2 (zero orphans, final gate) | All changes in this spec land | `node tools/build-check.js` | Zero orphaned files, including the newly-added `sqlDataStore.js`, `plansRouter.js`, and `apps/server/src/bulk/` |

---

## 2. Coverage trace matrix

Columns: criterion → the requirement it satisfies → the Verify-flagged gap it closes
(with its prior status) → the test that proves it.

| Criterion | Requirement | Gap closed (prior Verify status → now) | Test |
|---|---|---|---|
| AC-A1–A6, A9, A10 | Real credential-checked login/session/logout | **Previously missing** (no `user` table/routes reachable — `docs/specs/product-spec-real-auth.md` confirms code exists but is unmounted) → **now covered** at module level per `docs/product/tracks/auth-session-server/test-report.md` (PASS); **still open at the assembled-app level** until T-WIRE-AUTH-01 wires `app.js` | `apps/server/src/entities/users/__tests__/{loginRoute,sessionEdgeCases,sessionToken}.test.js` |
| AC-A7 (old routes removed) | Exactly one login surface | **Previously missing/FAIL** — `auth-session-server` track's own report marks this **FAIL at the assembled-app level** (`app.js:107-132` still live) → closes to covered only once T-WIRE-AUTH-01 lands | New assertion in the wiring task's own test pass; `app.js` diff itself |
| AC-A8 | Deny-by-default regression gate | **Previously partial** (proven pre-change by existing `entities/*/__tests__/http.test.js`, not re-verified post-wiring) → re-run, not re-built | Existing `entities/*/__tests__/http.test.js` suites, zero new failures |
| AC-SEC1–5 | Cross-tenant denial via the **real** login path (the requirement's explicit security ask) | **Previously partial** — resolver logic (`resolveScopeBusinessId`) proven only via synthetic `x-test-auth` injection (`router-scope.test.js`) → **now covered** at module level per `docs/product/tracks/auth-session-server/test-report.md` (PASS, real cookie, not synthetic); **still gated on T-WIRE-AUTH-01** for the assembled-app proof | `apps/server/src/__tests__/loginTenancy.test.js` |
| AC-B1–B6 | Login UI + real session in AppShell | **Previously missing** → **now built and unit-tested** (40/40 per `docs/product/tracks/login-ui-frontend/test-report.md`); **e2e run against a live backend is the one remaining open half**, per that track's own flag | `apps/web/src/app/__tests__/{AppShell,session}.test.tsx`; **not yet run**: `apps/web/src/app/e2e/login.spec.ts` |
| AC-B7 | Live Playwright proof of AC-B2/B3 specifically | **Previously partial** — "could not be proven without a live backend," per the login-ui-frontend track's own report → closes once T-VERIFY-LOGIN-UI-01 runs the spec | `apps/web/src/app/e2e/login.spec.ts` |
| AC-C1–C6 | First-run seed produces real, working, idempotent sample data | **Previously missing** → **now built and unit-tested** (12/12 per `docs/product/tracks/first-run-seed/test-report.md`); the seed track's own report flags the seeded login "only holds when `entities/users` is exercised directly... not yet through the real running server" — **blocked on T-WIRE-AUTH-01**, not on the seed itself | `tools/__tests__/{seedData,seedAcceptance}.test.js` |
| AC-TEST-01 | `npm test` actually runs the seed/build-check/coverage-check suites | **Previously a silent gap** (glob excludes `scripts/`, confirmed this session in `package.json`) → closes with the one-line glob fix | `package.json` `"test"` script + a run of `npm test` showing the four `tools/__tests__/*.test.js` files execute |
| AC-COV1 (§1.6 AC2) | Denied Business write is audit-logged | **Previously partial** in the live trace (403 proven, audit-write unverified) → **unclear** — flagged "not independently re-verified this session" in the spec; T-COV-01's job is confirm-first | `entities/businesses/__tests__/auditLog.test.js` |
| AC-COV2 (§4.7 AC1, entity path) | Growth-% baseline guarded at create time via the entity API | **Previously missing** (no `baseline_mode`/`growth_pct` columns) → closes with the new migration + validation | `entities/goals/__tests__/growthPctBaseline.test.js` (exists, currently unrunnable — retarget once columns exist) |
| AC-COV3 (§4.7 AC2) | One-time goal auto-expiry | **Previously partial** (create-time guard passes, runtime transition has no sweep) → closes with `expireOverdueGoals` | New `entities/goals/__tests__/expireOverdueGoals.test.js` |
| AC-COV4/4b (§10 CC3, goals) | Goal delete confirm + dependent count | **Previously partial** (`remove()` has no `confirm` param) → closes by porting the Businesses pattern | New test under `entities/goals/__tests__/` |
| AC-COV5 (§4.7 AC6) | Goal detail shows all 5 dimensions together | **Previously partial** (UI exists, doesn't surface all five) → closes with the page fix | New `GoalsPage.test.tsx` |
| AC-COV6 (§6.7 AC1, filter half) | Review queue defaults to unacknowledged | **Previously partial** (code contradicts its own copy — `unacknowledgedOnly:false`) → closes with the one-line flip | New `ReviewQueue.test.tsx` |
| AC-COV7 (§3.5 AC3) | Product/Activity deactivation confirmation | **Previously partial** (backend can return the count; no UI enforces it) → closes with the UI confirm step | New test under `productsActivities/__tests__/` (path TBD) |
| AC-COV9a/9b (§7.5 AC1) | Dashboard pre-scoped, server-independent rejection | **Previously missing** (enforced client-side only, no test exists) → closes with both a client and a server-side test | New `DashboardPage.test.tsx` + server-side forged-`business_id` test |
| AC-COV10 (§10 CC2) | No bulk upload ever partially commits, reachable end to end | **Previously partial** (proven at unit level in `bulk/__tests__/importBatch.test.js`, unreachable — confirmed this session `app.js` never `require`s `./bulk`) → closes once mounted | New `apps/server/src/__tests__/bulkIntegration.test.js` |
| AC-E2, AC-E6 | Plans persist to SQL, survive across requests | **Previously missing/FAIL** — `dataStore.js`'s own header says plans are "NOT persisted here"; `hydrateStore` builds a fresh in-memory store per request (confirmed this session) → closes with the SQL-backed adapter | New `apps/server/src/agent/__tests__/sqlDataStore.test.js` |
| AC-E2 (route), AC-E3 | Plans UI has a real, scoped read route | **Previously missing** — `grep -rn agent-plans src/server` (non-test) returns zero hits (confirmed this session) → closes once mounted | New `apps/server/src/agent/__tests__/plansRoutes.test.js` |
| AC-E4 | Daily export reflects persisted plans, not a re-plan | **Previously partial** (`daily-export` renders correctly but re-plans inline, `router.js:170-183`) → closes once it reads persisted state | New `apps/server/src/agent/__tests__/dailyExportPersisted.test.js` |
| AC-E5 | Fail-loud with no provider configured | **Already covered** per `docs/product/tracks/agent-engine/test-report.md` — this spec only re-verifies, doesn't rebuild | Existing fail-loud test, re-run as a regression check |
| AC-F1 | `localComposer` reachable only via explicit `offline` | **Already covered** — re-verify post-integration | Existing provider-selection tests + one new assertion in `loopE2E.test.js` |
| AC-F2 | Zero orphans, final gate | **Currently true** (`docs/product/tracks/rerun-coverage-check/test-report.md`: 0 of 107 non-test modules orphaned) but must be **re-run after every new file this spec adds** (`sqlDataStore.js`, `plansRouter.js`, `bulk` mount, `users` mount) | `node tools/build-check.js`, run as the final gate in INT-LOOP-04 |
| AC-LOOP-E2E | The single required full loop: provider selected → plan a goal → Plans UI shows it → daily `.md` export produced | **Previously and currently NOT wired** — this is the one area `docs/specs/product-spec-real-auth.md` itself calls "needing real (if small) new build work, not just verification" → closes only once INT-LOOP-01/02/03 + T-WIRE-AUTH-01 all land | `apps/server/src/agent/__tests__/loopE2E.test.js` (server-level, real cookies) + one manual/E2E pass through the served UI, per the requirement's explicit "drive the actual served UI" ask |

---

## 3. Verify-flagged gaps this change does **not** close

Every one of these appears in `docs/specs/integration-coverage-plan.md` §3 (the live Verify trace)
but has **no task** in `docs/specs/product-spec-real-auth.md`'s breakdown, or has a task whose
stated scope does not fully cover it. Listed so nothing is silently dropped.

| Criterion | Verify status | Why it's not closed by this spec | Rationale |
|---|---|---|---|
| §1.6 AC5 — excluding `call` blocks the agent from ever selecting Call | N/A-to-module / partial (enforcement lives in the agent, untested against real SQL data) | No task in this spec's breakdown targets it. It was `INT-COV-10` in the prior `docs/specs/integration-coverage-plan.md`, dependent on `INT-LOOP-01`'s SQL store — but this spec's task list stops at `INT-LOOP-01/02/03/04` (persistence + read routes + export) and never adds the enforcement test. | Real gap. Once INT-LOOP-01 lands, the SQL store this test needs exists — but the test itself has no owner in this spec. Recommend a follow-up task (`T-COV-10` equivalent) after this spec ships. |
| §4.7 AC5 — pausing a Goal removes it from the agent's active planning set | partial (persistence half passes; enforcement untested against real SQL store) | Same root cause and same absence as §1.6 AC5 above — this spec's `T-COV-*` list has no `T-COV-05`-adjacent task for it (its own `T-COV-05` is the *unrelated* "Goal detail 5 dimensions" UI task; naming collision with the old plan's `INT-COV-10` cluster, not a task that exists here). | Real gap, same follow-up recommendation as above. |
| §6.7 AC5 — "Call requires approval" guardrail withholds Call until approved | missing (no test-report evidence) | Not referenced anywhere in this spec's task breakdown. | Real gap — no task claims it; flag for the next planning pass. |
| §3.5 AC1 — Product without `unit_of_sale` rejected | missing | `T-COV-07` in this spec is scoped only to **deactivation confirmation** (§3.5 AC3); AC1 (creation validation) is a different criterion in the same section and is not mentioned in `T-COV-07`'s intent or files. | Real gap — adjacent to but distinct from the task that does exist; do not assume `T-COV-07` closes it. |
| §3.5 AC2 — bulk change of Product/Activity `type` rejected | missing | Depends on the bulk mount (`T-MOUNT-BULK-01`), but that task's own "Intent" line cites only §10 CC2 — this criterion isn't named. | **Ambiguous, not confirmed dropped**: the domain logic may already exist and get exercised incidentally once `bulkIntegration.test.js` is written broadly, but the spec doesn't commit to it. Flag for the builder to confirm test coverage explicitly or track as still-open. |
| §3.5 AC4 — deactivated Products don't appear in the "select" list | missing | `T-COV-07` doesn't mention the select-list surface, only the deactivation-confirmation dialog. | Real gap — distinct UI surface, no task. |
| §1.6 AC3 — CSV with 5 invalid `timezone` rows commits the valid ones | missing (bulk unmounted) | Same as §3.5 AC2 above: depends on `T-MOUNT-BULK-01`, whose stated scope names only §10 CC2. | Ambiguous/likely-incidental — flag for explicit test-case confirmation in `bulkIntegration.test.js`. |
| §1.6 AC4 — re-upload with existing `business_code` updates only, no dup | missing (same cause) | Same as above. | Ambiguous/likely-incidental — same flag. |
| §2.5 AC3 — bulk update with blank `tier` doesn't clear the value | N/A-for-track (same cause) | Same as above. | Ambiguous/likely-incidental — same flag. |
| §4.7 AC3 — bulk `target` change on Active Monthly goal doesn't alter mid-period | missing (same cause) | Same as above. | Ambiguous/likely-incidental — same flag. |
| §6.7 AC4 — admin can't submit feedback beyond own business | missing (route unmounted) | `INT-LOOP-02`'s file list names only `agent-plans`/`plansRouter.js`; the problem statement text separately lists `agent-feedback` as also unmounted, but the task's own reviewable outcome only tests `agent-plans` cross-business scoping. | **Ambiguous** — flagged in §1's INT-LOOP-02 table too. Recommend the builder explicitly mount and scope-test `agent-feedback` as part of INT-LOOP-02, or split it into its own task; do not assume it's covered by the `agent-plans` test alone. |
| §7.5 AC2 — "Parked" filter never shows a failed plan | missing (blocked on Plans read route) | `T-COV-09` in this spec is scoped only to **scoping** (§7.5 AC1); the filter-correctness criterion (AC2) is untouched. | Real gap. |
| §7.5 AC3 — earnings-trend + goal-achievement-rate metrics render | missing | Same — `T-COV-09` doesn't touch metrics rendering. | Real gap. |
| §7.5 AC4 — pending-ack count matches the queue length | missing (blocked on plans-persistence) | Same — not in `T-COV-09`'s scope even though `INT-LOOP-02` would supply the data. | Real gap. |
| §7.5 AC5 — nudge-fatigue guardrail indicator | missing | Same. | Real gap. |
| §7.5 AC6 — Business+Channel+Plan-status segments compose | missing | Same. | Real gap. |

**Summary:** of the 13 "not-evaluated" + 4 "N/A" criteria in the live trace's §3.2/§3.3,
this spec's task list closes roughly half (the ones with a named task above §2's matrix);
the dashboard-metrics cluster (§7.5 AC2–AC6, 5 criteria) and the agent-enforcement cluster
(§1.6 AC5, §4.7 AC5, §6.7 AC5, 3 criteria) have **no owning task in this spec** at all —
this is a genuine, intentional-looking scope cut in `docs/specs/product-spec-real-auth.md`
(it never mentions them), not an oversight in this document. The four bulk-adjacent
criteria (§1.6 AC3/AC4, §2.5 AC3, §4.7 AC3) are ambiguous rather than cleanly open or
closed — flagged above for explicit confirmation.

---

## 4. Assumptions carried forward (flagging, not resolving)

1. **27/50 coverage-check.js baseline is stale** — re-run it before grading this spec; see
   the Method note above.
2. **`§4.7 AC1` key collision** between the bulk-domain and entity-API guarantees inside
   `coverage-check.js`'s flat `section#type+num` keying — treat `T-COV-02`'s own test as the
   real gate, not the tool's percentage. See Method note.
3. **T-COV-01's actual pass/fail state is unverified** (inherited from
   `docs/specs/product-spec-real-auth.md` §5) — treat as confirm-first.
4. **T-COV-07's backend directory name** (`entities/products/` vs.
   `entities/productsActivities/`) is undisambiguated — confirm at build time.
5. **INT-LOOP-02's `agent-feedback` mounting is ambiguous** — the task's file list names
   only `agent-plans`/`plansRouter.js`; recommend explicitly scoping this before marking
   §6.7 AC4 closed.
6. **The four bulk-adjacent criteria** (§1.6 AC3/AC4, §2.5 AC3, §4.7 AC3) depend on
   `T-MOUNT-BULK-01`'s test file `bulkIntegration.test.js` including cases beyond the one
   the task's "Intent" line names (§10 CC2) — not guaranteed by the spec as written.

---

**STATUS**

- **Proven:** Read in full `docs/specs/product-spec-real-auth.md`, `docs/specs/acceptance-criteria-and-coverage.md`,
  `docs/specs/integration-coverage-plan.md`, `docs/specs/functional-spec.md` (confirmed exact `AC`/`CC`
  numbering for §1.6, §2.5, §3.5, §4.7, §5.7, §6.7, §7.5, §8.5, §10 by direct grep this
  session), `tools/coverage-check.js` (read in full — confirmed its keying/merge logic,
  including the flat `section#type+num` key that creates the §4.7 AC1 ambiguity flagged
  above), and the four merged tracks' test reports (`auth-session-server`, `first-run-seed`,
  `coverage-backend`, `login-ui-frontend`) plus `rerun-coverage-check`'s own report (the
  27/50 live-run figure). Wrote `docs/specs/acceptance-and-coverage.md` with a per-task GWT table
  for every task in the spec's breakdown, a coverage trace matrix citing real file paths and
  real `docs/product/tracks/*/test-report.md` verdicts, and an explicit not-closed ledger built by
  diffing the live trace's §3.2/§3.3 rows against the spec's own task list.
- **Unproven:** `node tools/coverage-check.js` and `node tools/build-check.js` were
  **not re-run in this session** (attempted once via the available tooling; the run was not
  permitted in this session's context, and it was not re-attempted) — the "27/50, stale"
  claim and the "§4.7 AC1 key-collision" risk are both inferred from reading the script's
  logic and the test-report files, not from a live re-run's actual output. No code was
  written, no test was executed, no migration was applied. This is a planning/QA artifact
  only, same as its source documents.
- **Open questions:** (1) Whether coverage-check.js should be re-run and this document's §2
  "current coverage" column refreshed against a live number before Verify grades this spec —
  recommended before any task above is marked done. (2) Whether the agent-enforcement
  cluster (§1.6 AC5, §4.7 AC5, §6.7 AC5) and the dashboard-metrics cluster (§7.5 AC2/AC3/AC5/AC6)
  should be added as explicit follow-up tasks now or deferred to a later spec — flagged in
  §3, not decided here. (3) Whether `INT-LOOP-02` should be split so `agent-feedback`
  mounting/scoping has its own named reviewable outcome, given the ambiguity in §3/§4.
