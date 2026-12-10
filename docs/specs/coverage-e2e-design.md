# Coverage-Gap Closure & E2E Agent-Loop Design

**Owner:** Architecture · **Date:** 2026-07-28
**Type:** Design/verification artifact — no code written or run beyond the read-only
commands cited below. This is the deliverable for PRD workstreams **(d) close the Verify
coverage gaps** and **(e) confirm/wire the end-to-end agent loop**, from
`docs/product/goal-agents-auth-product-brief.md`.

**Relationship to existing docs (read in full before writing this one; not re-derived,
only re-verified and turned into a single actionable design + task graph):**
[`docs/specs/coverage-and-e2e-closure.md`](coverage-and-e2e-closure.md),
[`docs/specs/goal-agents-acceptance-coverage.md`](goal-agents-acceptance-coverage.md),
[`docs/specs/integration-coverage-plan.md`](integration-coverage-plan.md),
[`docs/specs/coverage-completion-plan.md`](coverage-completion-plan.md),
[`docs/specs/acceptance-criteria-and-coverage.md`](acceptance-criteria-and-coverage.md),
[`docs/specs/auth-session-contract.md`](auth-session-contract.md) /
[`docs/architecture/auth-session-architecture.md`](../architecture/auth-session-architecture.md),
[`docs/specs/goal-agents-auth-session-spec.md`](goal-agents-auth-session-spec.md),
[`docs/architecture/frontend-session-integration.md`](../architecture/frontend-session-integration.md),
[`docs/runbooks/first-run-seed.md`](../runbooks/first-run-seed.md),
[`docs/product/task-breakdown-goal-based-agents.md`](../product/task-breakdown-goal-based-agents.md),
[`docs/architecture/llm-provider-architecture.md`](../architecture/llm-provider-architecture.md),
[`docs/architecture/security-scope-isolation.md`](../architecture/security-scope-isolation.md).

**Re-verified live against the repo this session (commands run, not quoted from a prior
doc):**
- `node tools/coverage-check.js` → **50 criteria, 27 covered, 23 not covered** (10
  evaluated FAIL/N/A, 13 not-evaluated) — full list reproduced verbatim in §1.1. Identical
  to the numbers already cited in the docs above — **no drift**.
- `ls db/migrations/*.sql` → `0001_init.sql … 0005_app_settings.sql` — no `user` table, no
  `0006_users.sql`.
- `ls apps/server/src/entities/users` → does not exist.
- `grep "'/api/login'\|'/api/logout'\|'/api/me'\|/api/v1/login\|/api/v1/session\|/api/v1/logout" apps/server/src/app.js`
  → only `/api/login` (:107), `/api/logout` (:122), `/api/me` (:130). No `/api/v1/*` auth
  surface exists.
- `grep -rn agent-plans apps/server/src/app.js apps/server/src/agent/*.js` → **no match** — the
  routes `apps/web/src/features/plans/api.ts` calls are unmounted.
- `sed -n '1,45p' apps/web/src/app/session.ts` → `useShellSession()` returns the module-level
  `DEFAULT_SESSION` (`role:'operator'`) unconditionally.
- `sed -n '1,20p' apps/server/src/agent/ports/dataStore.js` → header comment: the SQL-backed
  adapter is anticipated ("with no engine change") but does not exist; only an in-memory
  implementation ships.
- `sed -n '55,95p' apps/server/src/agent/router.js` → `hydrateStore(db, businessId)` builds a
  **fresh `agent.InMemoryDataStore()` per call** — reads real `business`/`micro_entrepreneur`/
  `product_activity`/`goal`/`progress_event` rows from SQL (read side is real), but every
  write (`insertPlan`, `insertNudge`, `insertFeedback`, `setPlanAck`, …) lands in that
  disposable in-memory object and is discarded when the request ends.
- `sed -n '95,201p' apps/server/src/agent/router.js` → `POST /api/v1/agent/plan`,
  `POST /api/v1/agent/sweep`, `GET /api/v1/agent/daily-export` all require `req.auth` (401
  if absent) and route every read/write through `resolveScopeBusinessId(actor, requested)`
  — this function is correct and unchanged by anything in this document (§2.0).
- `grep -n CREATE\ TABLE db/migrations/0002_entities_goals.sql` → `agent_plan` (:209), `nudge`
  (:241), `agent_feedback` (:269), `agent_feedback_applied_plan` (:298) all **already
  exist** — the persistence fix below is additive, not a schema change.
- `grep -n "^  [a-zA-Z]*(" apps/server/src/agent/ports/dataStore.js` → the full port surface a
  SQL adapter must implement: `put*`/`get*` (read/hydrate), `insertPlan`, `supersedePlan`,
  `insertNudge`, `updateGoalRollup`, `insertFeedback`, `setFeedbackStatus`, `setPlanAck`,
  `linkAppliedFeedback`, `appliedPlanIdsForFeedback`, `insertExport`, `markNudgesIncluded`,
  `listCurrentPlansForDate`, `listPlansForGoal`, `getPlan`, `getCurrentPlan`,
  `countMeNudgesInWindow`, `channelsUsedForGoalInWindow`, `listActiveFeedback`,
  `getFeedback`, `maxVersionForGoal` (§2.3 sizes the adapter off this exact list).
- `sed -n '100,200p' apps/web/src/features/plans/api.ts` → the client already calls
  `GET /agent-plans`, `GET /agent-plans/:id`, `GET /agent-plans/:id/versions`,
  `POST /agent-plans/:id/acknowledge`, `POST /agent-plans/:id/guardrail-approval`,
  `GET/POST /agent-feedback`, `POST /agent-feedback/:id/revoke` — **7 endpoints**, not the
  4 a shallower read suggests; §2.3's route-mount task list is sized off this exact set.
- `sed -n '1,40p' apps/server/src/agent/config.js` → provider selection is **not** env-gated;
  it is read from `app_setting` key `llm.provider` (operator-selected in Settings) plus the
  encrypted secret store, fails loud when unconfigured — confirms leg 1 of the loop (§2.1)
  is genuinely wired already, not something this document needs to touch.
- `grep -n "require(...)\|attachAuth\|handleAgent" apps/server/src/app.js` → `auth.attachAuth(req)`
  runs on every request (`:166`), and `handleAgent` is dispatched when
  `p.startsWith(AGENT_PREFIX)` (`:173`) — confirms the mount point/pattern the new
  `agent-plans`/`agent-feedback` routes must follow (§2.3).

---

## Part 1 — Coverage gap closure

### 1.1 The live trace (source of truth, not invented)

`node tools/coverage-check.js` against `docs/specs/functional-spec.md` (universe) and
`docs/product/tracks/*/test-report.md` (evidence), run this session:

```
universe : 50 numbered AC/CC criteria (§1.6 .. §10)
covered  : 27
not covered (evaluated, not a clean PASS): 10
not evaluated (no test-report evidence found): 13
coverage : 54% (27/50)
```

All 23 not-covered rows, exactly as printed (nothing added, nothing dropped):

| # | Trace id | Verdict (verbatim) | Evidence path |
|---|---|---|---|
| 1 | §1.6 AC2 | FAIL (unchanged) | `docs/product/tracks/coverage-goals-businesse/test-report.md:63` |
| 2 | §1.6 AC3 | FAIL — not implemented | `docs/product/tracks/entities-businesses/test-report.md:58` |
| 3 | §1.6 AC4 | FAIL — not implemented | `docs/product/tracks/entities-businesses/test-report.md:59` |
| 4 | §1.6 AC5 | N/A to this module; PASS | `docs/product/tracks/entities-businesses/test-report.md:60` |
| 5 | §10 CC2 | N/A | `docs/product/tracks/entities-goals/test-report.md:75` |
| 6 | §10 CC3 | FAIL — not implemented | `docs/product/tracks/entities-goals/test-report.md:76` |
| 7 | §2.5 AC3 | N/A for this track | `docs/product/tracks/entities-micro-entrepren/test-report.md:49` |
| 8 | §3.5 AC1 | NOT EVALUATED | — (no test-report evidence) |
| 9 | §3.5 AC2 | NOT EVALUATED | — |
| 10 | §3.5 AC3 | NOT EVALUATED | — |
| 11 | §3.5 AC4 | NOT EVALUATED | — |
| 12 | §4.7 AC1 | FAIL (unchanged) | `docs/product/tracks/coverage-goals-businesse/test-report.md:64` |
| 13 | §4.7 AC2 | FAIL — not implemented (no scheduler) | `docs/product/tracks/entities-goals/test-report.md:64` |
| 14 | §4.7 AC3 | N/A to this module — no bulk endpoint | `docs/product/tracks/entities-goals/test-report.md:65` |
| 15 | §6.7 AC1 | NOT EVALUATED | — |
| 16 | §6.7 AC4 | NOT EVALUATED | — |
| 17 | §6.7 AC5 | NOT EVALUATED | — |
| 18 | §7.5 AC1 | NOT EVALUATED | — |
| 19 | §7.5 AC2 | NOT EVALUATED | — |
| 20 | §7.5 AC3 | NOT EVALUATED | — |
| 21 | §7.5 AC4 | NOT EVALUATED | — |
| 22 | §7.5 AC5 | NOT EVALUATED | — |
| 23 | §7.5 AC6 | NOT EVALUATED | — |

**Legend:** `FAIL` = code exists and contradicts the criterion. `N/A` = the trace's own
module-scoping verdict — the feature module correctly declines to own this criterion
because the exercising surface (bulk upload, the agent) lives elsewhere; closed by a
cross-surface test, not a new feature in that module. `NOT EVALUATED` = no test-report row
exists because the surface that would exercise it (Plans read-side, Dashboard) isn't wired
yet — 7 of these 13 (rows 15–17, part of 18–22) are directly unblocked by Part 2's loop
fixes; the rest (8–11, most of 18–23) are independent UI/validation gaps.

Not restated here (owned in full by `docs/specs/goal-agents-acceptance-coverage.md` and
`docs/specs/auth-session-contract.md`/`docs/runbooks/first-run-seed.md`): the **new** AC-A/B/C/E/SEC
criteria this PRD change itself introduces (auth, login UI, seed, loop persistence) — those
don't exist in the 50-criterion universe above because the code doesn't exist yet, so
`coverage-check.js` can't flag them. Part 2 of this document is where the AC-E/AC-SEC set
gets its design.

### 1.2 Closing design — one row per flagged criterion

Every row states: current state (why flagged, cited), the specific test and/or code change
that closes it, files touched, and the owning task (§3 sequences these).

| Trace id | Current state | Closing design (test + code) | Files | Task |
|---|---|---|---|---|
| §1.6 AC2 | 403 on a denied Business Admin write is proven; the audit row on denial is not | Write a `permission_denied` audit row inside the existing 403 path in `entities/businesses/auth.js`; new test asserts the row exists after a denied call | `apps/server/src/entities/businesses/auth.js`, new `entities/businesses/__tests__/auditLog.test.js` | INT-COV-01 |
| §1.6 AC3 | `apps/server/src/bulk/` implements CSV validation (`bulk/__tests__/importBatch.test.js` proves it at unit level) but `app.js` never `require`s it — unreachable from the running app | Mount `POST .../bulk-upload` in `app.js`, guarded by the same session + business-scoping pattern every route uses; e2e test: 100-row CSV, 5 invalid `timezone` rows, assert 95 commit and 5 are reported per-row | `apps/server/src/app.js`, new `apps/server/src/__tests__/bulkIntegration.test.js` | INT-COV-11 |
| §1.6 AC4 | Same unmounted-bulk root cause | Same mounted route; natural-key upsert case — re-upload with an existing `business_code` updates, no duplicate row | same `bulkIntegration.test.js` | INT-COV-11 |
| §1.6 AC5 | Trace's own verdict: N/A to the Businesses module; the rule is enforced in the agent, but only against `InMemoryDataStore` test fixtures, never the real SQL-backed read path | Integration test: exclude `call` via the real `entities/businesses/` module, run `dailySweep` through `hydrateStore`'s real SQL read (already wired, `router.js:61-93`), assert no Call plan is ever produced | new `apps/server/src/agent/__tests__/realStoreEnforcement.test.js` | INT-COV-10 |
| §2.5 AC3 | N/A — same unmounted-bulk root cause, for Micro-Entrepreneur bulk update | Bulk ME update case (blank `tier` cell doesn't clear the stored value) through the same mounted bulk route | `bulkIntegration.test.js` | INT-COV-11 |
| §3.5 AC1 | No test-report evidence; Product `unit_of_sale` validation state unconfirmed | Add a validation test: Product without `unit_of_sale` rejected, Activity unaffected; add the validation in `entities/products/validation.js` if missing (confirm first — may already exist and only lack a test) | `entities/products/validation.js` (if needed) + `apps/web/src/features/entities/productsActivities/__tests__/ProductsActivitiesPage.test.tsx` or a server validation test | INT-COV-07 |
| §3.5 AC2 | No evidence; bulk `type`-change rejection on Product/Activity unconfirmed | Bulk products test through the mounted route (INT-COV-11) asserting a `type`-change row is rejected | `bulkIntegration.test.js` | INT-COV-11 |
| §3.5 AC3 | No evidence; server may already return a dependent count on deactivation (mirrors Businesses' pattern) but no UI confirmation step exists | Verify/add server dependent-count return in `entities/products/`; add a confirmation dialog in `ProductsActivitiesPage.tsx` listing the affected Goal count, blocking until confirmed; page test exercises deactivation with ≥1 dependent Goal | `apps/web/src/features/entities/productsActivities/ProductsActivitiesPage.tsx`, `entities/products/` (only if the count isn't already returned), new page test | INT-COV-07 |
| §3.5 AC4 | No evidence; whether deactivated Products/Activities are filtered from the select list is unconfirmed | Component test on the product/activity select asserting a deactivated row is excluded; fix the select's query/filter if it isn't already excluding | the select component under `apps/web/src/features/entities/productsActivities/` (or wherever the shared select lives) | INT-COV-07 |
| §4.7 AC1 | FAIL — no `baseline_mode`/`growth_pct` columns exist on `goal` | New migration `0006` (or next free number) adds the two columns; reject-or-fallback+warn rule in `entities/goals/validation.js` for a Monthly goal with `baseline_mode=growth_pct` and no prior period; retarget the existing `growthPctBaseline.test.js` | new `db/migrations/000N_goal_baseline_mode.sql`, `entities/goals/validation.js`, `entities/goals/__tests__/growthPctBaseline.test.js` | INT-COV-02 |
| §4.7 AC2 | FAIL — no scheduler; a One-time goal past its `due_date` never auto-transitions | Add `expireOverdueGoals(db, asOf)` in `entities/goals/`; unit test flips `status` to `Expired` and blocks edits except Notes; call it from the daily sweep's own boot/cron point (no new infra — reuse the existing sweep trigger) | `entities/goals/expire.js` (new), `entities/goals/__tests__/expireOverdueGoals.test.js` | INT-COV-03 |
| §4.7 AC3 | N/A — no bulk-upload endpoint exists yet for goal `target` changes | Bulk goal-update test through the mounted bulk route (INT-COV-11): a `target` change on an Active Monthly goal does not alter the current mid-period value | `bulkIntegration.test.js` | INT-COV-11 |
| §6.7 AC1 | NOT EVALUATED — blocked on the Plans read route existing; also a real code bug: `ReviewQueue.tsx`'s `DEFAULT_FILTERS.unacknowledgedOnly` is `false` while its own copy claims `true` | Fix the one-line default; new `apps/web/src/features/plans/__tests__/ReviewQueue.test.tsx` asserts a freshly-mounted queue requests `acknowledged:false` by default | `apps/web/src/features/plans/components/ReviewQueue.tsx` | INT-COV-06 (needs INT-LOOP-02 to have real data to render against for a full e2e pass; the default-filter unit test itself has no such dependency and can land first) |
| §6.7 AC4 | NOT EVALUATED — no `agent-feedback` route mounted yet | Mount `agent-feedback` (§2.3) scoped via `resolveScopeBusinessId`; test: a Business Admin for business A cannot submit feedback or read plans scoped to business B | extend new `plansRoutes.test.js` | INT-LOOP-02 + INT-SEC-01 |
| §6.7 AC5 | NOT EVALUATED | Agent guardrail test ("Call requires approval" withholds Call until approved) against the real SQL-backed store | `realStoreEnforcement.test.js` | INT-COV-10 |
| §7.5 AC1 | NOT EVALUATED — dashboard scoping is enforced client-side only (`DashboardPage.tsx:33` computes its filter from `session.role`); no test proves the server independently rejects a forged `business_id` | Server-side test: a `business_admin` sending a forged/foreign `business_id` to the dashboard's data route is rejected, not honored; client test: `DashboardPage.test.tsx` asserts the request always includes the caller's own `business_id`, never an unscoped filter | `apps/web/src/features/dashboard/__tests__/DashboardPage.test.tsx` + a server-side rejection test on the dashboard's data route | INT-COV-09 |
| §7.5 AC2 | NOT EVALUATED — blocked on the Plans read route | Filter assertion ("Parked" never shows a plan that actually failed to send) once `GET /api/v1/agent-plans` exists | `plansRoutes.test.js` | INT-LOOP-02 |
| §7.5 AC3 | NOT EVALUATED | `DashboardPage.test.tsx` with seeded data: earnings-trend + goal-achievement-rate metrics render correctly | `DashboardPage.test.tsx` | INT-COV-09 |
| §7.5 AC4 | NOT EVALUATED — directly blocked on plans persistence | Assert the dashboard's "pending acknowledgment" count equals `GET /api/v1/agent-plans`'s actual queue length, once persisted | `DashboardPage.test.tsx` | INT-LOOP-02 + INT-COV-09 |
| §7.5 AC5 | NOT EVALUATED | Dashboard nudge-fatigue guardrail indicator test | `DashboardPage.test.tsx` | INT-COV-09 |
| §7.5 AC6 | NOT EVALUATED | Dashboard Business+Channel+Plan-status segment-compose test | `DashboardPage.test.tsx` | INT-COV-09 |
| §10 CC2 | N/A — unmounted bulk; proven at unit level only | Same mounted bulk route as §1.6 AC3; e2e assertion that no batch, across any of the five bulk capabilities, ever partially commits a row | `bulkIntegration.test.js` | INT-COV-11 |
| §10 CC3 | FAIL — Goals `remove()` has no `confirm` param; Products UI has no confirm step | Port the Businesses `confirmation_required`/`dependents`/`confirm=true` pattern to Goals (`entities/goals/controller.js`) and to Products/Activities' UI | `entities/goals/controller.js`, `entities/goals/__tests__/removeConfirm.test.js`, + INT-COV-07's Products confirmation | INT-COV-04 (goals) + INT-COV-07 (products) |

### 1.3 What proves each row closed

- **Given** the code/test change in the row above lands, **when**
  `node tools/coverage-check.js` is re-run, **then** that row's trace id is re-verified as
  `covered` against the current repo — not assumed from this table alone.
- **Regression gate:** `npm test` passes in full after every `INT-COV-*` task — no
  previously-passing test starts failing as a side effect (the same discipline
  `docs/specs/goal-agents-acceptance-coverage.md` AC-D3 already specifies).
- **Zero criteria left "not evaluated" for want of a wired path** is the closing bar for
  this part — after INT-LOOP-01/02 land (Part 2), the 6 rows currently blocked on them
  (§6.7 AC1/AC4, §7.5 AC2/AC4) become independently testable; the remaining rows have no
  such dependency and can close in any order.

### 1.4 Dependency shape for Part 1

`INT-COV-01/02/03/04/07/09/10/11` have **no dependency on the auth/session or seed stages**
and no dependency on each other — they touch `entities/*`, `bulk/`, and dashboard/product UI
code exclusively, none of it gated on a real login existing. They can start immediately,
in parallel, by any number of builders. Only `INT-COV-06`'s *e2e* pass (not its unit test)
and the §6.7/§7.5 rows tagged above wait on Part 2's `INT-LOOP-01/02`.

---

## Part 2 — End-to-end agent loop: provider → plan → Plans UI → `.md` export

### 2.0 What this does *not* touch (read this first)

`resolveScopeBusinessId` (`apps/server/src/agent/router.js`) and every `entities/*/auth.js` scope
check are already correct and deny-by-default (`docs/architecture/security-scope-isolation.md`). Nothing
in this part changes them. `hydrateStore`'s **read** side already loads real SQL rows,
scoped to exactly one business. The gap is narrower than "the loop doesn't work" — it is
specifically that **writes never survive the request**, and **the routes the UI needs to
read them back don't exist**.

### 2.1 Link-by-link trace (verified live this session)

| Link | Description | Status | Evidence |
|---|---|---|---|
| 1 | Provider selected in Settings persists (`app_setting.llm.provider`), keys live in the encrypted secret store, threaded into the agent as `reasoningDeps`, fails loud when unconfigured | ✅ **working** | `agent/config.js:8-18`, `app.js:97`, `agent/router.js:114-124` |
| 2 | `business_admin` triggers `POST /api/v1/agent/plan {goalId}` → scoped via `resolveScopeBusinessId`, hydrates real SQL rows, runs the real planner through the selected provider | ✅ **working**, but only provable today via the test-only `x-test-auth` header (`agent/__tests__/router-scope.test.js`), not a real login — see link 6 | `agent/router.js:135-152` |
| 3 | The produced plan is **persisted** so it can be read back later | ❌ **BROKEN** | `hydrateStore` builds a fresh `InMemoryDataStore` per request (`router.js:61`); `ports/dataStore.js`'s own header comment says the SQL-backed adapter is anticipated but not built; nothing writes to the existing `agent_plan`/`nudge`/`agent_feedback` tables (`db/migrations/0002:209,241,269`) |
| 4 | Plan **appears in the Plans UI** — client calls `GET /agent-plans`, `/agent-plans/:id`, `/agent-plans/:id/versions`, `POST /agent-plans/:id/acknowledge`, `POST /agent-plans/:id/guardrail-approval`, `GET/POST /agent-feedback`, `POST /agent-feedback/:id/revoke` | ❌ **BROKEN** | `apps/web/src/features/plans/api.ts:100-200` calls all 7; `grep -rn agent-plans apps/server/src/app.js apps/server/src/agent/*.js` (non-test) → no match — no server handler answers any of them |
| 5 | Today's **`.md` export** includes the plan | ⚠️ **works standalone, but not from persisted state** | `agent/router.js:170-183` calls `engine.dailySweep(planDate)` inline on every export call — correct `daily-plan.v1` output shape, but it re-plans rather than reading what was actually produced/reviewed/acknowledged earlier that day |
| 6 | The whole loop runs under a **real authenticated session**, not the hard-coded operator | ❌ **BROKEN** | `apps/web/src/app/session.ts:26-35` (`DEFAULT_SESSION`, `role:'operator'`, unconditional); `app.js` has no `/api/v1/login\|session\|logout` (only legacy unversioned routes); no `user` table exists |

### 2.2 Root cause, stated precisely

Two of the three broken links share one cause: the agent engine was built against the
`ports/dataStore.js` interface with an in-memory implementation used for tests/demo, and the
SQL-backed adapter that interface's own header comment anticipates ("wire the real SQLite
adapter... with no engine change") was never built, and the read-side routes the UI already
calls were never mounted. **Fixing persistence without mounting the read routes leaves the
UI calling routes that still don't exist; mounting the routes without persistence gives the
UI a route that always reads an empty store.** They must close together. Link 6 is a
precondition, not a fourth thing this part builds — it is workstreams (a)+(b)+(c)'s
deliverable (auth, login UI, seed), already fully specified in
`docs/specs/auth-session-contract.md`, `docs/architecture/frontend-session-integration.md`,
`docs/runbooks/first-run-seed.md`. Link 5 is downstream of link 3: once plans persist, the export
must read them, or the export and the Plans UI can silently disagree (export shows a
re-planned result; the queue shows what the admin actually acknowledged).

**Correction to a stale assumption:** `docs/product/task-breakdown-goal-based-agents.md`'s
**T-E2E-01** describes this part as "likely no new files if every prerequisite lands
cleanly" — a verification-only task. That assumption predates this session's live
re-verification and does **not** hold: links 3 and 4 are genuinely broken code, not merely
unverified. This document's `INT-LOOP-01/02/03` below are the actual build tasks; T-E2E-01
becomes the final verification pass that runs *after* they land, exactly as
`docs/specs/coverage-and-e2e-closure.md` and `docs/specs/integration-coverage-plan.md` already
concluded — restated here as the authoritative status, not re-litigated.

### 2.3 Minimal wiring to close each broken link

**Link 3 — SQL-backed DataStore adapter (INT-LOOP-01)**

- New `apps/server/src/agent/ports/sqlDataStore.js` implementing the exact same method surface as
  `InMemoryDataStore` (verified this session: `put*`/`get*`, `insertPlan`, `supersedePlan`,
  `insertNudge`, `updateGoalRollup`, `insertFeedback`, `setFeedbackStatus`, `setPlanAck`,
  `linkAppliedFeedback`, `appliedPlanIdsForFeedback`, `insertExport`, `markNudgesIncluded`,
  `listCurrentPlansForDate`, `listPlansForGoal`, `getPlan`, `getCurrentPlan`,
  `countMeNudgesInWindow`, `channelsUsedForGoalInWindow`, `listActiveFeedback`, `getFeedback`,
  `maxVersionForGoal`) — every write goes to `agent_plan`/`nudge`/`agent_feedback`/
  `agent_feedback_applied_plan` (all four tables already exist, `db/migrations/0002:209-306`;
  **no new DDL**).
- `hydrateStore` swaps `new agent.InMemoryDataStore()` for `new SqlDataStore(db, businessId)`
  — still built inside the existing single-business scoping path (`router.js:61`), so the
  deny-by-default hydration boundary is unchanged; the adapter itself never accepts an
  unscoped read/write (every query parameterized on the caller's resolved `businessId`).
- Respects `ux_agent_plan_current_per_goal` (`db/migrations/0002:234`, one current plan per
  goal — re-plans supersede via `supersedePlan`, they don't overwrite) — flagged as
  something to exercise under this task since it's the one latent constraint no prior doc
  has run against real writes yet.
- **Files:** new `apps/server/src/agent/ports/sqlDataStore.js`; one-line swap in
  `apps/server/src/agent/router.js`'s `hydrateStore`. **No engine change** (`agent/planner.js`,
  `agent/engine.js` untouched — they only ever call the port interface).

**Link 4 — Mount the Plans read/write routes (INT-LOOP-02, depends on INT-LOOP-01)**

- New `apps/server/src/agent/plansRouter.js`, mounted in `app.js` following the exact pattern
  `handleAgent` already uses (`auth.attachAuth(req)` runs first at `app.js:166`; dispatch on
  path prefix at `:173`). Routes, matching every call `apps/web/src/features/plans/api.ts` makes
  (verified this session, all 7):
  - `GET /api/v1/agent-plans` (list, filterable/paginated per the client's query params)
  - `GET /api/v1/agent-plans/:id`
  - `GET /api/v1/agent-plans/:id/versions`
  - `POST /api/v1/agent-plans/:id/acknowledge`
  - `POST /api/v1/agent-plans/:id/guardrail-approval`
  - `GET /api/v1/agent-feedback`, `POST /api/v1/agent-feedback`
  - `POST /api/v1/agent-feedback/:id/revoke`
- Every route: 401 if `!req.auth` (same floor as `handleAgent`), then
  `resolveScopeBusinessId(actor, requested)` before any read/write — a `business_admin`
  requesting another business's plan id gets `403`/empty, never that plan's data (this is
  the mandatory negative-test surface, §2.5's `AC-E3`/`AC-SEC*`).
- Reads/writes go through `SqlDataStore` (link 3) — no separate persistence mechanism.
- **Files:** new `apps/server/src/agent/plansRouter.js`; mount line in `apps/server/src/app.js`.

**Link 5 — Export reads persisted plans (INT-LOOP-03, depends on INT-LOOP-01)**

- `GET /api/v1/agent/daily-export` (`router.js:170-183`) stops calling
  `engine.dailySweep(planDate)` unconditionally and instead reads the business's already-
  persisted current plans for `planDate` via `SqlDataStore.listCurrentPlansForDate` (a
  method the port interface already defines), falling back to a sweep only if genuinely
  nothing has been planned yet for that date (see open question in §2.6). `daily-plan.v1`
  schema is unchanged — only the input source changes.
- **Files:** `apps/server/src/agent/router.js` (the `daily-export` handler only).

**Link 6 — Real session (owned by workstreams a/b/c; listed here only as the gating
precondition, not re-specified)**

- Server: `POST /api/v1/login`, `GET /api/v1/session`, `POST /api/v1/logout` backed by a
  new `user` table — full contract already written in `docs/specs/auth-session-contract.md`.
- Frontend: `useShellSession()` fetches the real session, `AppShell` gates on it, visible
  sign-out — full spec in `docs/architecture/frontend-session-integration.md`.
- Seed: a real `business_admin` login exists on a fresh install — full spec in
  `docs/runbooks/first-run-seed.md`.
- **This document does not re-derive any of the three** — it only asserts they are Part
  2's hard precondition (§2.4/§3 below), because `resolveScopeBusinessId`'s guarantees mean
  nothing as *this PRD's* acceptance criteria until the actor populating `req.auth` comes
  from a real credential check, not the legacy client-trusting `/api/login` or a synthetic
  test header.

### 2.4 Acceptance criteria for the loop (Given/When/Then)

Restated from `docs/specs/goal-agents-acceptance-coverage.md` §5 as the checkable design target
(that document owns the authoritative AC-E numbering; not re-numbered here):

- **AC-E1 — a configured provider lets the admin obtain a plan.** Given `claude_cli`
  selected in Settings and a real `business_admin` session, when the admin triggers
  planning for one of their goals, then the response is a produced `AgentPlan` — not
  `provider_not_configured`, not a `localComposer.js` fallback result.
- **AC-E2 — the plan persists and is readable, scoped to the business.** Given AC-E1's
  plan, when the same admin calls `GET /api/v1/agent-plans`, then it appears in the list.
  *(needs link 3 + 4)*
- **AC-E3 — the plan is invisible to a different business's admin.** Given a second
  business's admin, when they call `GET /agent-plans` or `/agent-plans/:id` for the first
  business's plan id, then the response denies or omits it — never that plan's data.
  *(needs link 4)*
- **AC-E4 — the day's `.md` export includes the plan.** Given AC-E1's plan was produced
  today, when `GET /api/v1/agent/daily-export` runs for today, then the response includes
  that plan's nudge in `daily-plan.v1`, assembled from the persisted plan, not a fresh
  re-plan. *(needs link 3 + 5)*
- **AC-E5 — fail-loud holds when unconfigured.** Given no provider configured, when a
  business_admin triggers planning, then `provider_not_configured` — already covered
  (`agent/config.js:8-18`); re-run as a regression check, not a new build.
- **AC-E6 — plans are durably persisted, not per-request ephemeral.** Given a plan is
  produced, when the server handles an unrelated request afterward, then the plan is still
  retrievable via `GET /agent-plans/:id`. *(needs link 3)*

Cross-cutting (mandatory, per `docs/specs/goal-agents-auth-session-spec.md` §5.3 — the single
most important negative test in this whole change): **AC-SEC1–5** — an authenticated
operator/business_admin, via a **real** login (not synthetic `x-test-auth`), cannot read
another business's plans/feedback/export, proven at the request level, not just "the UI
doesn't offer it."

### 2.5 The e2e acceptance test that proves the whole loop

New `apps/server/src/agent/__tests__/loopE2E.test.js` — real HTTP + real cookies, run against
the running app (not a mocked provider), the mechanical version of the checklist below:

1. Boot a fresh temp SQLite db; run migrations; run the seed (`seedSampleData(db)`,
   T-SEED-01) so `biz_sample` and its 4 goals exist.
2. `POST /api/v1/login` as `admin@sample-business.example` / `ChangeMe!Sample2026` → assert
   `200` + `Set-Cookie`; follow the cookie on every subsequent request (real session, not
   `x-test-auth`).
3. Confirm Settings shows `claude_cli` selected for `biz_sample` (seed/default
   precondition, link 1).
4. `POST /api/v1/agent/plan {goalId: 'goal_rekha_aeps'}` → assert a produced `AgentPlan`
   (AC-E1).
5. `GET /api/v1/agent-plans` → assert the plan from step 4 appears (AC-E2/E6).
6. Log in as a second seeded business's admin (or, if only one business is seeded, use
   T-SEC-01's tenancy test as the cross-tenant half) → `GET /api/v1/agent-plans/:id` for
   the plan from step 4 → assert denied/empty (AC-E3, AC-SEC1–5).
7. `GET /api/v1/agent/daily-export?date=<today>` as `biz_sample`'s admin → assert the
   plan's nudge is present in `daily-plan.v1` (AC-E4).
8. Trigger planning for a goal in a business with no provider configured → assert
   `provider_not_configured` (AC-E5, regression).
9. `POST /api/v1/logout` → `GET /api/v1/session` → assert `{actor:null}` (AC-A6/B4).

Plus one **manual/served-UI pass** through the real browser app (not this test file alone),
per PRD §4(e)'s explicit requirement to verify "by driving the actual served UI... not just
a unit test with a mocked provider" — this is `INT-LOOP-04`/`T-E2E-01`'s own deliverable,
evidence of the loop working, not just code that could theoretically work.

### 2.6 Subscription-engine confirmation

Every fix above stays inside the existing local-SQLite + single-Node-process shape: no
Redis, no session table, no hosted LLM gateway. Auth remains a stateless signed HttpOnly
cookie (`docs/specs/auth-session-contract.md` §5). The loop's LLM stays the Settings-selected
provider (`app_setting.llm.provider`, default `claude_cli`), fail-loud when unconfigured
(`agent/config.js:8-18`, re-confirmed this session). The persistence fix (link 3) writes
only to local SQLite tables that already exist in `db/migrations/0002` — no new schema
mechanism, no external service. Confirmed by re-reading `agent/config.js` and `app.js:97`
this session, not assumed.

**Open question carried forward (not resolved here, doesn't block starting the tasks
below):** whether `daily-export`'s fallback-to-sweep case (§2.3, link 5) should ever
re-plan automatically, or should instead surface "no plan exists yet for this date, run one
first" — affects the exact query in `INT-LOOP-03`; an implementer should confirm this
against `docs/specs/integration-coverage-plan.md`'s open question 1 before writing that handler.

---

## Part 3 — Task breakdown: session-sized units with explicit dependencies

Every row below is sized to land inside one subscription session — none combines a schema
change, a route mount, and a UI change together. Tasks already fully specified by other
docs (auth/session/seed) are listed as dependency inputs, not re-specified.

### 3.1 Coverage-closure tasks (Part 1) — no auth/session/seed dependency

| Task | Scope | Depends on |
|---|---|---|
| **INT-COV-01** | Audit log on Business permission denial (§1.6 AC2) | none |
| **INT-COV-02** | Goal `baseline_mode=growth_pct` migration + validation (§4.7 AC1) | none |
| **INT-COV-03** | Goal auto-expire sweep (§4.7 AC2) | none |
| **INT-COV-04** | Goal delete requires confirm + dependent count (§10 CC3, goals half) | none |
| **INT-COV-07** | Product/Activity: `unit_of_sale` validation, deactivation confirmation, deactivated-filtered-from-select (§3.5 AC1/AC3/AC4, §10 CC3 products half) | none |
| **INT-COV-09** | Dashboard: server-side forged-`business_id` rejection test + client-side scope assertion + metrics/segment/indicator tests (§7.5 AC1/AC3/AC5/AC6; AC4 needs INT-LOOP-02) | none, except AC4's e2e half → INT-LOOP-02 |
| **INT-COV-10** | Agent enforcement against real SQL-backed store: Call-exclusion + paused-goal exclusion + guardrail-approval withholding (§1.6 AC5, §4.7 AC5, §6.7 AC5) | none — `hydrateStore`'s read side is already real |
| **INT-COV-11** | Mount `apps/server/src/bulk/` on a real route + e2e partial-commit/upsert tests (§1.6 AC3/AC4, §2.5 AC3, §3.5 AC2, §4.7 AC3, §10 CC2) | none |
| **INT-COV-06** | Fix `ReviewQueue.tsx` default-filter one-liner + unit test (§6.7 AC1) | none for the unit test; the full e2e pass needs INT-LOOP-02 |

### 3.2 E2E loop tasks (Part 2)

| Task | Scope | Depends on |
|---|---|---|
| **INT-LOOP-01** | SQL-backed `DataStore` adapter (`sqlDataStore.js`); swap into `hydrateStore` | none — tables already exist (migration 0002) |
| **INT-LOOP-02** | Mount `agent-plans`/`agent-feedback` routes (all 7 endpoints, §2.3) | INT-LOOP-01 |
| **INT-LOOP-03** | Point `daily-export` at persisted plans | INT-LOOP-01 |
| **INT-LOOP-04** / **T-E2E-01** | Final e2e verification: `loopE2E.test.js` + one manual served-UI pass | INT-LOOP-01/02/03, **and** the auth/session/seed stage (T-AUTH-02/03, T-LOGIN-UI-03, T-SEED-01) — this task cannot run until a real login exists to drive it as |
| **INT-SEC-01** | Real-cookie cross-tenant negative test (AC-SEC1–5) — supersedes the synthetic `x-test-auth` proof in `router-scope.test.js` | T-AUTH-02 (needs a real login), INT-LOOP-02 (needs the routes it's testing against to exist) |

### 3.3 Explicit auth/session and seed dependencies (owned elsewhere, gating here)

This document does not build these — `docs/specs/auth-session-contract.md`,
`docs/architecture/frontend-session-integration.md`, and `docs/runbooks/first-run-seed.md` do, as
**T-AUTH-01/02/03**, **T-LOGIN-UI-01/02/03**, **T-SEED-01**. They gate exactly these tasks
in this document:

| This doc's task | Blocked on (auth/session/seed) | Why |
|---|---|---|
| INT-LOOP-04 / T-E2E-01 | T-AUTH-02, T-AUTH-03, T-LOGIN-UI-03, T-SEED-01 | needs a real logged-in `business_admin` with real seeded goal data to drive the loop as an actual user, not a synthetic actor |
| INT-SEC-01 | T-AUTH-02 | the mandatory negative test must be proven through a real `POST /api/v1/login` → cookie, not an injected identity (`docs/specs/goal-agents-auth-session-spec.md` §5.3) |
| INT-COV-09 (dashboard, full e2e) | T-SEED-01 (indirectly, for realistic seeded metrics) | `DashboardPage.test.tsx` can use fixtures independent of seed, but the described manual/e2e confirmation needs seeded data |

Everything else in §3.1/§3.2 (`INT-COV-01/02/03/04/07/10/11`, `INT-LOOP-01/02/03`) has
**zero** dependency on the auth/session or seed stages and can be built in full parallel
with them.

### 3.4 Dependency graph (waves)

```
Wave 1 — fully parallel, no dependency on anything in this document or on auth/session/seed:
  INT-COV-01, INT-COV-02, INT-COV-03, INT-COV-04, INT-COV-07, INT-COV-10, INT-COV-11,
  INT-COV-06 (unit-test half), INT-LOOP-01

Wave 2 — depends on INT-LOOP-01:
  INT-LOOP-02, INT-LOOP-03

Wave 3 — depends on INT-LOOP-02 (and, for full e2e passes, real seeded data from the
          parallel seed stage):
  INT-COV-06 (e2e half), INT-COV-09 (AC4 e2e half), the §6.7/§7.5 rows blocked in §1.2

Wave 4 — depends on Waves 1–3 in this document AND on T-AUTH-02/03 + T-SEED-01 (separate
          workstream, tracked in docs/product/task-breakdown-goal-based-agents.md):
  INT-SEC-01, INT-LOOP-04 / T-E2E-01   ← run last
```

**Sizing note:** if `INT-LOOP-01` proves larger than one session, split it at its own
seam — (a) the write path (`insertPlan`/`insertNudge`/`insertFeedback`/`setPlanAck`) vs.
(b) the read path (`listCurrentPlansForDate`/`listPlansForGoal`/`getPlan`/`getFeedback`) —
but keep them in one file/one test suite unless forced apart, since `INT-LOOP-02`'s routes
need both halves to exist to be testable at all.

---

## Final acceptance checklist — run after all tasks land

Cross-referencing the AC codes each line proves (from
`docs/specs/goal-agents-acceptance-coverage.md`):

- [ ] `npm start` → login screen renders; no manual DB edit needed (AC-B1, AC-C1).
- [ ] Real login as `admin@sample-business.example` returns `200` + cookie, shows
      `biz_sample`'s seeded data — not the old hard-coded operator shape (AC-A1, AC-B2,
      AC-C2, closes link 6).
- [ ] Settings shows `claude_cli` selected for `biz_sample` (link 1).
- [ ] Triggering planning for `goal_rekha_aeps` returns a produced `AgentPlan` — not
      `provider_not_configured`, not a `localComposer` result (AC-E1, closes link 2 as a
      real user).
- [ ] The plan is retrievable via `GET /api/v1/agent-plans/:id` after an unrelated request
      in between (AC-E2, AC-E6, closes link 3).
- [ ] The Review Queue shows the plan under `biz_sample`, unacknowledged-first by default
      (AC-E2, §6.7 AC1, closes link 4).
- [ ] A second business's admin cannot see or fetch the first plan (AC-E3, AC-SEC1–5,
      closes link 6b).
- [ ] `GET /api/v1/agent/daily-export` for today includes the plan's nudge, assembled from
      the persisted plan (AC-E4, closes link 5).
- [ ] Triggering planning for a goal with no provider configured surfaces
      `provider_not_configured` (AC-E5, AC-F1 — success path isn't an always-succeeding
      fallback).
- [ ] Sign-out returns to `/login`; a subsequent `GET /api/v1/session` confirms
      `actor:null` (AC-A6, AC-B4).
- [ ] `npm test` passes in full; `node tools/build-check.js` reports zero orphans,
      including `sqlDataStore.js`, the mounted `agent-plans`/`agent-feedback` routes, and
      `apps/server/src/bulk/` (AC-D3, AC-F2).
- [ ] `node tools/coverage-check.js` shows a materially improved ratio over this
      session's baseline (27/50), with 0 criteria left "not evaluated" for want of a wired
      path (AC-D2).

---

## STATUS

- **Proven (verified with tools this session, 2026-07-28):** Read in full every doc listed
  at the top of this document. Ran `node tools/coverage-check.js` live — 50 criteria, 27
  covered, 23 not covered, all 23 rows reproduced verbatim in §1.1, matching every prior
  doc's citation exactly (no drift). Directly grepped/read the live repo to confirm every
  claim in §0's bullet list and §2.1's link table: no `apps/server/src/entities/users/`
  directory; `db/migrations/` contains only `0001`–`0005`; `app.js` defines only `/api/login`
  (:107), `/api/logout` (:122), `/api/me` (:130) — no `/api/v1/*` auth surface;
  `apps/web/src/app/session.ts:26-35` hard-codes `DEFAULT_SESSION`; `grep -rn agent-plans
  apps/server/src/app.js apps/server/src/agent/*.js` returns no match; `agent/ports/dataStore.js`'s
  header comment confirms the SQL adapter is anticipated but unbuilt; `hydrateStore`
  (`router.js:61-93`) confirmed to build a fresh in-memory store per call while its read
  queries are real SQL; `db/migrations/0002_entities_goals.sql` confirmed `agent_plan`
  (:209), `nudge` (:241), `agent_feedback` (:269), `agent_feedback_applied_plan` (:298)
  already exist; the full `ports/dataStore.js` method list (21 methods) was enumerated by
  grep, sizing §2.3's adapter scope precisely; `apps/web/src/features/plans/api.ts` was read in
  full (not just grepped) to confirm the client calls **7** endpoints, not 4 — a correction
  and precision improvement over a shallower prior read; `agent/config.js` confirmed
  provider selection is `app_setting`-based and fail-loud, not env-gated; `app.js`'s
  `attachAuth`/`handleAgent` dispatch pattern (:166, :173) was read to ground the exact
  mount point `plansRouter.js` must follow. No code was written or modified this session —
  this document is a planning/design synthesis, per the Architecture process scope of this
  task.
- **Unproven:** This document does not itself implement or run any closing action in Part
  1 or any wiring fix in Part 2 — the coverage ratio and loop status cited are this
  session's live baseline, not a post-fix re-run (no post-fix state exists yet to re-run
  against). The projected post-fix coverage improvement is consistent with, not
  independently re-verified beyond, the same claim in `docs/specs/integration-coverage-plan.md`
  §3. Whether persisting plans surfaces a latent conflict with
  `ux_agent_plan_current_per_goal` (`db/migrations/0002:234`) was not exercised — flagged in
  §2.3, carried over from `docs/specs/coverage-and-e2e-closure.md`'s own STATUS since it bears
  directly on `INT-LOOP-01`. Whether the §3.5 AC1/AC3 server-side validation/dependent-count
  already exists for Products (vs. needing new code) was not independently re-confirmed in
  this session — §1.2 flags each such row as "verify first."
- **Open questions:** (1) Whether `daily-export`'s no-plan-yet-for-today case should
  auto-sweep or surface an explicit "run a plan first" state — affects `INT-LOOP-03`'s
  exact query (§2.6, carried from `docs/specs/integration-coverage-plan.md` open question 1). (2)
  Whether the seeded `operator` account is worth keeping (`docs/runbooks/first-run-seed.md` §9).
  (3) Whether `GET /api/v1/session`/`POST /api/v1/login` should return a display
  name/email in `actor` (`docs/architecture/frontend-session-integration.md` §6). None of these block
  starting Part 3's `INT-*` tasks — each owning task's builder should confirm against its
  own doc before writing code.
