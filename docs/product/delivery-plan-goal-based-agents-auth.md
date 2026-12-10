# Delivery Plan — Make Goal-Based Agents Fully Functional (Auth, Seed, Coverage, E2E Loop)

**Owner:** Product, Eko Bharat Ventures
**Status:** Draft v1 — ready for build; not yet implemented
**Date:** 2026-07-28
**Derived from:** `docs/product/prd-goal-based-agents-functional.md` (approved PRD — WHAT/WHY).
**Consolidates (do not re-author, re-cite):** `docs/product/task-breakdown-goal-based-agents.md`,
`docs/architecture/auth-session-architecture.md`, `docs/specs/auth-api-contract.md`, `docs/runbooks/first-run-seed.md`,
`docs/specs/integration-coverage-plan.md`, `docs/specs/coverage-completion-plan.md`. This document's
job is to be the single ordered, small-batch build sequence a builder follows — the
architecture docs above own the *design* detail (wire contracts, cookie scheme, seed row
values); this plan owns *what task, in what order, closing which acceptance criterion,
checked how*.

**Re-grounded against the live repo (2026-07-28), not just the plans above:** confirmed by
direct read/grep this session — `db/migrations/` has exactly 5 files, no `user`/credential
table exists; `apps/server/src/app.js:107-132` still has the old client-trusting
`/api/login`/`/api/logout`/`/api/me`; `apps/web/src/app/session.ts:26-36` still returns the
hard-coded `DEFAULT_SESSION` operator; `grep -rn "agent-plans\|agent-feedback"
src/server` (non-test) returns nothing; `grep -n "require.*\./bulk" apps/server/src/app.js`
returns nothing. Every fact the five architecture docs assert as current-state is still
true today — nothing has been built yet.

**One correction to the earlier task-breakdown, carried through this plan:**
`docs/product/task-breakdown-goal-based-agents.md`'s `T-E2E-01` frames end-to-end loop work as
"verification + targeted fix if something's broken." `docs/specs/integration-coverage-plan.md`,
written after a live `node tools/coverage-check.js` run and a direct read of
`apps/server/src/agent/router.js` / `ports/dataStore.js`, found the loop is **not** merely
unverified — it is **actually broken**: agent plans are produced into a per-request
in-memory store and discarded (`ports/dataStore.js:7-14` says so itself), and the
`GET /api/v1/agent-plans*` / `agent-feedback` routes the Plans UI already calls are not
mounted anywhere. This is real, multi-file build work, not a verification pass — so this
plan splits it into four session-sized tasks (**INT-LOOP-01..04**) instead of one, per the
task-sizing rule below. This also means the live coverage trace (50 criteria, 27
covered / 10 non-pass / 13 not-evaluated) supersedes the PRD's/coverage-completion-plan's
older "40 criteria / 14 partial" framing for anything downstream of the Plans/Dashboard
surfaces — both trace numbers are cited in §4 below so nothing is silently dropped.

---

## 0. Global invariants — gate every task, not a task themselves

**(A) Tenancy — non-negotiable, restated from PRD §3/§5 and `docs/architecture/security-scope-isolation.md` §3:**

> A user only ever sees their own business's data. An absent or null scope never means "all."

No task below may introduce a code path where an omitted/null `businessId` resolves to
"all businesses." No task may weaken `resolveScopeBusinessId` (`apps/server/src/agent/router.js`)
or any `entities/*/auth.js` scoping to make wiring/seeding/testing easier. Any new
endpoint or UI surface reading business-scoped data (this plan adds several: session read,
Plans read routes, bulk-upload route) must state in its own acceptance criteria how it is
scoped, and that scoping is checked in review against this rule before merge.

**(B) Subscription-engine constraint — non-negotiable, restated from PRD §2.1/§4(f):**

> Reasoning stays on the operator-selected LLM provider (`claude_cli` / "Claude
> Subscription" as the non-local default), fail-loud when unconfigured. The deterministic
> `localComposer.js` path is reachable **only** via explicit `offline` provider selection —
> never an automatic fallback on provider error or missing config.

No task below touches `agent/config.js`'s provider-selection/fail-loud logic except to
verify it (T-E2E-01/INT-LOOP-04). Any task that appears to need a fallback for
testability (e.g. seeding, coverage tests) must mock/stub the provider explicitly in its
own test, never relax the app's runtime fallback behavior.

**(C) No task redesigns a screen/flow, changes the object model, the agent's planning
contract, or the `.md` export schema** (PRD §2.2 non-goals) — restated because two areas
below (D — seed, F — e2e loop) touch adjacent code and it is easy to scope-creep.

---

## 1. Task-sizing rule applied

Every task below is sized to finish inside one ~15-minute session: one concern, a
handful of files, an explicit test, explicit `dependsOn`. Two tasks that existing docs
sized larger were split here, each flagged inline:

- **T-E2E-01** (task-breakdown) → split into **INT-LOOP-01, INT-LOOP-02, INT-LOOP-03,
  INT-LOOP-04** (this plan), because the loop's persistence layer and read-side routes do
  not exist yet — this is four separate builds (adapter, routes, export-source-swap,
  verification), not one verification pass. See the correction note above.
- **T-COV-08/09** (task-breakdown) is kept as a single task here (renamed **T-COV-09**)
  because, per that doc's own re-grounding, the underlying scoping fix is already landed
  and only the dashboard-specific client+server test pair remains — small enough to stay
  one task. Flagged here in case a builder finds that assumption stale by the time they
  start (re-check `apps/server/src/agent/router.js` first, per that task's own note).

No other task from the five source docs needed splitting — each is already one
concern/handful-of-files/one-test.

---

## 2. Task list

Five areas, matching the requirement's own slicing. Each task cites: goal, files, `dependsOn`,
PRD acceptance criteria it satisfies, and a done-check. Task IDs are kept identical to the
architecture docs' own IDs (`T-*`, `INT-*`) wherever one already exists, so this plan does
not fork a second numbering system — see §5 for the doc-of-record for wire-level detail on
each.

### Area 1 — Auth + session (server)

#### T-AUTH-01 — `user` credential table + password hashing helper
**Goal:** persist real, verifiable credentials — today no `user`/credential table exists.
**Files:** new `db/migrations/0006_users.sql` (`user`: id, business_id nullable, role, email
unique, password_hash, created_at/by, updated_at/by); new
`apps/server/src/auth/password.js` (`hash`/`verify` over `node:crypto` scrypt, no new dependency).
**dependsOn:** none — foundational, start immediately.
**PRD AC satisfied:** §4(a) "a valid credential produces a session whose role/businessId
reflect the authenticated user's actual assignment" (this is the row that assignment reads
from).
**Done-check:** migration applies cleanly on a fresh DB; `password.js` unit test proves
correct-password verifies true, incorrect verifies false, stored value is never plaintext
(grep-checked in the test itself).

#### T-AUTH-02 — `POST /api/v1/login` verifies credentials against the `user` table
**Goal:** replace the self-declared-role session mint with real verification; remove the
old client-trusting mint entirely.
**Files:** `apps/server/src/app.js` (replace `/api/login` block at `app.js:107-121`, delete
`/api/logout`/`/api/me` at `app.js:122-132` per T-AUTH-03 below), new
`apps/server/src/entities/users/repository.js` (`findByEmail`), reuses `auth.js`'s
`createSession` unchanged.
**dependsOn:** T-AUTH-01.
**PRD AC satisfied:** §4(a) bullets 1–2 — valid credential → session from stored row;
invalid credential → no session, no fallback, clear `401`.
**Done-check:** `apps/server/src/__tests__/loginRoute.test.js` (or under `entities/users/`)
asserts (a) correct email+password → `200` + `Set-Cookie` with `role`/`businessId` from the
stored row, request-body `role`/`businessId` fields are not read at all; (b) unknown email
or wrong password → `401 invalid_credentials`, **no** `Set-Cookie` header present; (c) old
unversioned `/api/login` route no longer exists (404 or removed from router entirely).

#### T-AUTH-03 — `GET /api/v1/session` + `POST /api/v1/logout`
**Goal:** expose current-session read and explicit sign-out at the versioned paths the
frontend depends on.
**Files:** `apps/server/src/app.js` (add `/api/v1/session`, `/api/v1/logout`; remove the old
`/api/logout`/`/api/me`, per `docs/specs/auth-api-contract.md` §0 — no dual-mounted parallel
path).
**dependsOn:** T-AUTH-02.
**PRD AC satisfied:** §4(a) bullets 3–5 — session read returns actor-or-explicit-none,
never a default identity; logout invalidates such that a subsequent session read reports
unauthenticated; every existing entity/agent endpoint's deny-by-default is unchanged for an
unauthenticated caller.
**Done-check:** one test drives the exact sequence login → `GET /api/v1/session` (returns
`{actor:{role,businessId,userId}}`) → `POST /api/v1/logout` → `GET /api/v1/session` (returns
`{actor:null}`); re-run every existing `entities/*/__tests__/http.test.js` and confirm zero
new failures (regression check).

---

### Area 2 — Tenancy proof through the real login path (mandatory, PRD §5)

#### T-SEC-01 — Authenticated operator cannot read another business's data via real login
**Goal:** prove PRD §5's hard requirement through the **real** `POST /api/v1/login` →
cookie → request path — not synthetic `req.auth` injection (the existing
`router-scope.test.js` already proves the resolver logic via injected `x-test-auth`; this
proves the new login seam is not a bypass of it).
**Files:** new `apps/server/src/__tests__/loginTenancy.test.js`.
**dependsOn:** T-AUTH-01, T-AUTH-02 (needs real users + real login to log in as).
**PRD AC satisfied:** §5 in full — the single hardest requirement in the PRD.
**Done-check:** seeds two businesses + a `business_admin` (biz-A) + an `operator`, real
rows (not injected); logs in as operator via real `POST /api/v1/login`, uses the real
`Set-Cookie` on follow-up calls; asserts `POST /agent/plan|/sweep|/daily-export` with
`businessId:'biz-B'` → `403 forbidden`; the same three with **no** `businessId` → `403
business_scope_required` (never a platform-wide result); logs in as the biz-A admin,
asserts naming `biz-B` explicitly is also denied; asserts `GET /api/v1/goals?business_id=biz-B`
as the biz-A admin is denied by the entity-level scoping too (cross-surface, not just the
agent router). Test must fail if a future change lets a client-supplied `businessId` leak
into the session — this is the canary the whole task exists for.

---

### Area 3 — Login UI + real session driving AppShell

#### T-LOGIN-UI-01 / INT-FE-02 — Login screen component
**Goal:** a login form, isolated from shell wiring, ported from the already-drawn
`prototype/login.html` screen 1.
**Files:** new `apps/web/src/app/LoginPage.tsx` (+ css if needed).
**dependsOn:** T-AUTH-02 for the real integration target; can be built/tested now against
the documented contract (`docs/specs/auth-api-contract.md` §1) with a mocked fetch.
**PRD AC satisfied:** §4(b) — login screen exists; failure shows inline error, does not
navigate.
**Done-check:** `apps/web/src/app/__tests__/LoginPage.test.tsx` — mocked `200` → `onSuccess`
fires; mocked `401` → inline error shown, `onSuccess` not called. Fields carry
`data-testid="login-email"`/`login-password`/`login-submit"`.

#### T-LOGIN-UI-02 / INT-FE-01 — Replace hard-coded `useShellSession()` with real `GET /api/v1/session`
**Goal:** `apps/web/src/app/session.ts`'s `useShellSession()` (today `DEFAULT_SESSION`, a
hard-coded `Platform Operator`, confirmed still present at `session.ts:26-36` this session)
fetches and reflects the real session; no silent fallback on error.
**Files:** `apps/web/src/app/session.ts` (rewrite as a `loading|authed|anon` hook; adapters at
`session.ts:39-56` unchanged, per non-goal C).
**dependsOn:** T-AUTH-03.
**PRD AC satisfied:** §4(b) — real session flows through; "does not silently fall back to
the old hard-coded default."
**Done-check:** `apps/web/src/app/__tests__/session.test.ts` mocks the fetch, asserts the hook's
value matches; asserts a fetch **error** resolves to `anon`, never to the old
`Platform Operator` shape. `DEFAULT_SESSION` is deleted from the shipped path (or demoted
to a test-only fixture, unreachable from `useShellSession()`).

#### T-LOGIN-UI-03 / INT-FE-03 — AppShell: unauth redirect + visible sign-out
**Goal:** wire the login screen + real session into `AppShell.tsx` — redirect
unauthenticated visitors, add sign-out, touch nothing else in the shell's adapter logic.
**Files:** `apps/web/src/app/AppShell.tsx` (guard around `<Routes>` at `AppShell.tsx:53-77`;
sign-out control in `<header>` at `AppShell.tsx:32-50`), `apps/web/src/main.tsx` if the login
route needs to sit outside the authenticated shell.
**dependsOn:** T-LOGIN-UI-01, T-LOGIN-UI-02.
**PRD AC satisfied:** §4(b) — unauthenticated → login, not dashboard; sign-out visible and
reachable whenever logged in, ends session; refresh preserves the session (cookie-backed).
**Done-check:** unauthenticated visit to any shell route redirects to `/login`; after
`LoginPage`'s `onSuccess`, app navigates to `/dashboard` showing the real session's data;
`data-testid="sign-out"` button calls `POST /api/v1/logout` then redirects to `/login`; a
page refresh while logged in re-fetches `GET /api/v1/session` and stays logged in (not
JS-memory-only). No changes to `toEntitiesSession`/`toSettingsViewer`/`toPlansViewer` or any
mounted feature component's own code.

---

### Area 4 — First-run seed data

#### T-SEED-01 — Seed script: sample business, business_admin, partners, products, goals
**Goal:** a fresh install has real data to log in and look at — today `tools/setup.js`'s
`seed(db)` inserts exactly one `business` row and nothing else (confirmed, `setup.js:36-45`).
**Files:** new `apps/server/src/seed.js` (`seedSampleData(db)` — fresh-install detection,
per-entity find-or-create idempotency, exact seed values per `docs/runbooks/first-run-seed.md` §1–§3);
modify `tools/setup.js` to call it; new `tools/seed.js` (`npm run seed` standalone
entry); `apps/server/src/entities/users/repository.js` gains a `create` if T-AUTH-01 didn't
already add one.
**dependsOn:** T-AUTH-01 (needs the `user` table to seed a `business_admin` row into).
**PRD AC satisfied:** §4(c) in full — fresh install produces a working login on first try;
seeded business_admin sees non-empty data; both a Monthly and a One-time goal exist; at
least one goal's progress is non-trivial (not all-zero); re-running is idempotent; any
seeded operator credential is clearly labeled dev/sample and carries no implicit scope.
**Done-check:** `apps/server/src/__tests__/seed.test.js` runs `seedSampleData(db)` twice against
a fresh DB and asserts row counts for business/user/micro_entrepreneur/product_activity/
goal/progress_event are identical after the second call; asserts at least one seeded
goal's computed `pace_status` is non-zero/non-trivial (not hand-set — read back through the
real rollup path).

---

### Area 5 — Coverage-gap closures

Each task closes one row from the live coverage trace (`docs/specs/integration-coverage-plan.md`
§3, re-run this session's tool-verified baseline: 50 criteria, 27 covered / 10 evaluated-
non-pass / 13 not-evaluated) — see §4's coverage matrix for the exact row↔task mapping,
including the older 40-criterion/14-row framing (`docs/specs/coverage-completion-plan.md`) for
continuity. Tasks with no `dependsOn` are independent of the entire auth/loop workstream and
can run any time, including in parallel with Areas 1–3.

#### T-COV-01 — Audit log on Business permission denial
**Goal:** §1.6 AC2 — a denied write to a Business is logged, not just rejected.
**Files:** `apps/server/src/entities/businesses/auth.js`; existing
`entities/businesses/__tests__/auditLog.test.js` (verify it passes; extend if the audit
write itself isn't wired).
**dependsOn:** none.
**Done-check:** `auditLog.test.js` passes and asserts a `permission_denied` row (actor,
action, timestamp) exists after a denied call.

#### T-COV-02 — Goal growth-% baseline: migration + validation wiring
**Goal:** §4.7 AC1 — Monthly goal, `baseline_mode=growth_pct`, no prior period → reject or
fall back to Absolute with a warning.
**Files:** new `db/migrations/0007_goal_baseline_mode.sql` (`baseline_mode`, `growth_pct`
columns on `goal` — confirmed absent from every migration by grep); `entities/goals/validation.js`;
existing `entities/goals/__tests__/growthPctBaseline.test.js` (retarget at the new columns).
**dependsOn:** none — schema-only.
**Done-check:** migration adds columns without editing a shipped migration file;
`growthPctBaseline.test.js` passes against the real DB-backed columns.

#### T-COV-03 — Goal auto-expire sweep
**Goal:** §4.7 AC2 — a One-time goal auto-transitions to `Expired` the day after its
deadline.
**Files:** new `entities/goals/expire.js` (`expireOverdueGoals(db, asOf)`); new test under
`entities/goals/__tests__/`.
**dependsOn:** none.
**Done-check:** unit test calls the function directly, asserts `status` flips to `expired`
past the deadline and further edits are blocked except Notes. No scheduler wiring required
by this task (none exists anywhere in `src/server` — confirmed by grep; out of scope here).

#### T-COV-04 — Goal delete requires confirm + dependent count
**Goal:** §4.7 CC3 — deactivating a Goal with an in-flight agent plan surfaces a
dependent-count confirmation, never silently orphans the plan.
**Files:** `entities/goals/controller.js` (`remove()` — confirmed today it takes no
`confirm` param); new test under `entities/goals/__tests__/`.
**dependsOn:** none.
**Done-check:** test seeds a `running` `agent_plan` row referencing the goal; first
`remove()` without `confirm=true` returns `confirmation_required` + dependent count and does
not delete; second call with `confirm=true` deletes.

#### T-COV-05 — Goal detail view surfaces all five dimensions
**Goal:** §4.7 AC6 — Metric, Target, Unit, Period/Deadline, Baseline shown together.
**Files:** `apps/web/src/features/entities/goals/GoalsPage.tsx`; new
`apps/web/src/features/entities/goals/__tests__/GoalsPage.test.tsx`.
**dependsOn:** none.
**Done-check:** component test asserts all five labels/values present for a fixture goal.

#### T-COV-06 — Fix review-queue default filter
**Goal:** §6.7 AC1 — default queue shows unacknowledged plans first; the code
(`unacknowledgedOnly: false` at `ReviewQueue.tsx:15`) currently contradicts the UI's own
copy claiming this default.
**Files:** `apps/web/src/features/plans/components/ReviewQueue.tsx`; new
`apps/web/src/features/plans/__tests__/ReviewQueue.test.tsx`.
**dependsOn:** none. (Fully evaluable **without** INT-LOOP-01/02, since the default-filter
request shape can be asserted against a mocked fetch; INT-LOOP-02 is only needed to prove
the queue shows *real* unacknowledged data end to end, which is T-E2E-01/INT-LOOP-04's job.)
**Done-check:** `DEFAULT_FILTERS.unacknowledgedOnly` is `true`; test asserts a
freshly-mounted queue's first request has `acknowledged: false`. Smallest task in the set —
do not scope-creep into other `ReviewQueue` behavior.

#### T-COV-07 — Product/Activity deactivation confirmation
**Goal:** §3.5 AC3 — deactivating a Product/Activity with ≥1 active Goal shows a
confirmation listing the affected Goal count.
**Files:** `apps/web/src/features/entities/productsActivities/ProductsActivitiesPage.tsx`; new
test under its `__tests__/`; confirm the exact backend directory name
(`entities/products/` vs `entities/productsActivities/`) before starting — flagged as
undisambiguated in the source task-breakdown.
**dependsOn:** none.
**Done-check:** UI shows a confirmation dialog listing the affected Goal count before
committing; only proceeds on explicit confirm; test exercises deactivation with ≥1
dependent Goal.

#### T-COV-09 — Dashboard scoping: client filter + server-side rejection test
**Goal:** §7.5 AC1 — with the SECURITY fix already landed in `router.js` (confirmed present
this session — do not re-implement), the remaining gap is specifically the dashboard
surface: `DashboardPage.tsx:33` computes its business filter client-side, and no test
proves the server independently rejects a forged `business_id`.
**Files:** `apps/web/src/features/dashboard/DashboardPage.tsx`; new
`apps/web/src/features/dashboard/__tests__/DashboardPage.test.tsx`; the dashboard's server-side
data route only if it does not already route through `resolveScopeBusinessId` or an
equivalent scoped check (verify first).
**dependsOn:** none for AC1 itself; **INT-LOOP-02** for AC4 (pending-ack count matching the
queue — needs the persisted-plans read route to exist first; see §4).
**Done-check:** server-side test proves a `business_admin` request with a forged
`business_id` is rejected/ignored; `DashboardPage.test.tsx` asserts the client never omits
its own `business_id`. Does not touch `router.js`'s `resolveScopeBusinessId` — re-verify
this remains true by reading the file before starting.

#### T-COV-10 — Agent enforcement against real SQL-backed data
**Goal:** §1.6 AC5 (Call-channel exclusion) and §4.7 AC5 (paused-goal exclusion), proven
against the real SQL store, not the `InMemoryDataStore` fixture.
**Files:** new `apps/server/src/agent/__tests__/realStoreEnforcement.test.js`.
**dependsOn:** **INT-LOOP-01** (needs the SQL-backed store the agent actually reads through
at test time — re-scoped from the older "blocked on WIRING" framing now that `hydrateStore`
reads real tables; this task specifically needs the *persisted* plan path INT-LOOP-01
adds so the test exercises the real write path, not just real reads).
**Done-check:** creates a Business with `call` excluded via the real entity module, runs
`planGoal`/`dailySweep` through the real store, asserts no Call-channel plan is ever
produced; extends to pause a Goal and assert `dailySweep` enqueues 0 plans for it.

#### T-COV-11 — Mount `apps/server/src/bulk/` on a real route + end-to-end partial-commit test
**Goal:** §10 CC2 — no bulk upload ever partially commits — proven at the unit level
(`bulk/__tests__/importBatch.test.js`) but unreachable from the running app (`app.js` never
`require`s `./bulk`, confirmed by grep this session, zero hits).
**Files:** `apps/server/src/app.js` (mount `POST .../bulk-upload` through `bulk/index.js`'s
existing exports, guarded by the same auth/scoping pattern every entity route uses — checked
explicitly against invariant (A), since this is a new business-scoped surface); new
`apps/server/src/__tests__/bulkIntegration.test.js`.
**dependsOn:** none — the "WIRING" prerequisite this row cites is exactly this task.
**Done-check:** integration test drives a real `POST` through the running app with some
valid and some invalid rows; valid rows commit, invalid rows are reported;
`tools/build-check.js`'s reachability check still reports zero orphans afterward.

---

### Area 6 — End-to-end agent loop (split from the source docs' single T-E2E-01 — see §1)

#### INT-LOOP-01 — SQL-backed DataStore adapter (persist plans/nudges/feedback)
**Goal:** stop discarding produced agent plans. Today `hydrateStore` builds a fresh
`InMemoryDataStore` per request (`router.js:62`) and nothing writes the result to the SQL
`agent_plan` table, which already exists (`db/migrations/0002_entities_goals.sql:209`) —
`ports/dataStore.js:7-14`'s own comment says plans are "NOT persisted here."
**Files:** new `apps/server/src/agent/ports/sqlDataStore.js` implementing the existing
`ports/dataStore.js` interface, writing to the existing `agent_plan`/`nudge`/
`agent_feedback` tables; wire into `agent/router.js`'s `hydrateStore`.
**dependsOn:** none — the tables already exist; no migration needed.
**PRD AC satisfied:** prerequisite for §4(e) bullet 1 (a triggered plan must persist to be
read back by anything downstream).
**Done-check:** a test triggers `planGoal`, then reads the same plan back from the SQL
table directly (not through any not-yet-built route) — confirms the write side actually
lands, still scoped to one business. Also confirm the write path respects
`ux_agent_plan_current_per_goal` (`db/migrations/0002:234`) — supersede, not duplicate, on
re-plan.

#### INT-LOOP-02 — Mount the Plans read-side routes
**Goal:** the Plans UI already calls `GET /api/v1/agent-plans`, `GET
/api/v1/agent-plans/:id`, `POST /api/v1/agent-plans/:id/acknowledge`, `GET/POST
/api/v1/agent-feedback` (`apps/web/src/features/plans/api.ts:112-172`) — none of these routes
are mounted anywhere in `src/server` (confirmed by grep this session).
**Files:** `apps/server/src/app.js`, new `apps/server/src/agent/plansRouter.js`, guarded by the same
session + `resolveScopeBusinessId` scoping every other route uses.
**dependsOn:** INT-LOOP-01 (nothing to read until plans persist).
**PRD AC satisfied:** §4(e) bullet 2 — plan appears in the Plans UI, scoped correctly.
**Done-check:** integration test drives a real `GET /api/v1/agent-plans` through the running
app as a logged-in business_admin and gets back that business's persisted plans; the same
call as a different business's admin returns none of the first business's plans; an
operator with no scope gets `403 business_scope_required`.

#### INT-LOOP-03 — Point daily export at persisted plans
**Goal:** `daily-export` currently re-plans inline on every call
(`agent/router.js:170-183`) instead of rendering what the admin actually reviewed that day;
switch its input source to the persisted store, `daily-plan.v1` format unchanged.
**Files:** `apps/server/src/agent/router.js`, `agent/export/*`.
**dependsOn:** INT-LOOP-01.
**PRD AC satisfied:** §4(e) bullet 3 — today's `.md` export includes the plan, existing
format.
**Done-check:** test seeds a persisted plan via INT-LOOP-01's path, calls
`GET /api/v1/agent/daily-export`, asserts the export's `daily-plan.v1` body includes that
plan's nudge with no format change from before this task.

#### INT-LOOP-04 / T-E2E-01 — Full-loop verification (runs last)
**Goal:** confirm — end to end, through the served UI or its real HTTP routes, not a
mocked-provider unit test — that: provider selected in Settings → business_admin plans a
seeded goal → plan appears in Plans UI scoped to that business → today's `.md` export
includes it; and separately, the fail-loud path with no provider configured still works.
**Files:** none expected if INT-LOOP-01/02/03 and T-SEED-01 land cleanly — this is a
verification task; fix only what's found broken.
**dependsOn:** T-AUTH-02, T-AUTH-03, T-LOGIN-UI-03, T-SEED-01, INT-LOOP-01, INT-LOOP-02,
INT-LOOP-03 (needs a real logged-in business_admin, real seeded goals, and a working
persist+read+export chain). Last task in the whole plan.
**PRD AC satisfied:** §4(e) in full and §4(f) (subscription-engine, invariant B) — the
"fully functional" claim's own proof.
**Done-check:** drive the actual served app (or the real HTTP routes it calls) with
`claude_cli` selected as provider and a seeded business_admin session: trigger planning on
a seeded goal → not `provider_not_configured`, not a silent `localComposer.js` fallback;
confirm the plan shows in the Plans UI for that business and not for a different seeded
business's admin; confirm the same day's export includes it. Then unset the provider and
confirm the fail-loud message still surfaces. Record in the task's own report which link
(if any) was found still broken and what was changed — this task's deliverable is evidence,
not new code.

---

## 3. Sequencing

```
Wave 1 (no dependencies — start immediately, fully parallel):
  T-AUTH-01, T-COV-01, T-COV-02, T-COV-03, T-COV-04, T-COV-05, T-COV-06, T-COV-07,
  T-COV-09 (AC1 portion only), T-COV-11, T-LOGIN-UI-01 (mockable against the
  documented contract), INT-LOOP-01 (tables already exist)

Wave 2 (depends on Wave 1):
  T-AUTH-02 (needs T-AUTH-01)           T-SEED-01 (needs T-AUTH-01)
  INT-LOOP-02 (needs INT-LOOP-01)       T-COV-10 (needs INT-LOOP-01)

Wave 3 (depends on Wave 2):
  T-AUTH-03 (needs T-AUTH-02)           T-SEC-01 (needs T-AUTH-01+02)
  INT-LOOP-03 (needs INT-LOOP-01)       T-COV-09 AC4 portion (needs INT-LOOP-02)

Wave 4 (depends on Wave 3):
  T-LOGIN-UI-02 (needs T-AUTH-03)

Wave 5 (depends on Wave 4):
  T-LOGIN-UI-03 (needs T-LOGIN-UI-01 + T-LOGIN-UI-02)

Wave 6 — last, pure verification over everything above:
  INT-LOOP-04 / T-E2E-01
```

All eleven `T-COV-*` tasks and `T-LOGIN-UI-01` are independent of the entire auth/loop
workstream (none touch `auth.js`, `session.ts`, the `user` table, or `ports/dataStore.js`)
and can be built by a separate track in parallel with Waves 1–6, in any order, except
`T-COV-10` (needs INT-LOOP-01) and `T-COV-09`'s AC4 slice (needs INT-LOOP-02).

---

## 4. Coverage matrix — every PRD acceptance criterion mapped to closing task(s)

### 4.1 PRD functional areas (§4 a–f) and the security requirement (§5)

| PRD area / criterion | Closing task(s) |
|---|---|
| §4(a) — real login verifies credential, never mints from client-supplied role/businessId | T-AUTH-01, T-AUTH-02 |
| §4(a) — `GET /api/v1/session` returns actor-or-none, never a default | T-AUTH-03 |
| §4(a) — `POST /api/v1/logout` invalidates session | T-AUTH-03 |
| §4(a) — existing deny-by-default unchanged for unauthenticated caller | T-AUTH-03 (regression check) |
| §4(b) — login screen exists, inline error on failure | T-LOGIN-UI-01 |
| §4(b) — real session replaces hard-coded default, no silent fallback | T-LOGIN-UI-02 |
| §4(b) — unauthenticated redirect to login | T-LOGIN-UI-03 |
| §4(b) — visible, working sign-out | T-LOGIN-UI-03 |
| §4(b) — refresh preserves session (cookie-backed) | T-LOGIN-UI-03 |
| §4(c) — fresh install produces a working login, no manual DB editing | T-SEED-01 |
| §4(c) — seeded admin sees non-empty data on dashboard/entities/plans | T-SEED-01 (data), INT-LOOP-04 (plans surface specifically) |
| §4(c) — both Monthly and One-time goal types seeded | T-SEED-01 |
| §4(c) — at least one goal's progress is non-trivial | T-SEED-01 |
| §4(c) — re-seed is idempotent | T-SEED-01 |
| §4(c) — any seeded operator credential is labeled, carries no implicit scope | T-SEED-01 |
| §4(d) — every coverage-trace row moves to covered | T-COV-01…11, INT-LOOP-02 (unblocks several — see §4.2/§4.3) |
| §4(d) — no previously-covered criterion regresses | every T-COV-* task's own done-check + full `npm test` at INT-LOOP-04 |
| §4(e) — provider selected → plan produced (not `provider_not_configured`, not silent fallback) | INT-LOOP-04 (verifies; provider-selection itself already wired per `docs/specs/integration-coverage-plan.md` §2.1) |
| §4(e) — plan persists and is readable | INT-LOOP-01, INT-LOOP-02 |
| §4(e) — plan appears in Plans UI scoped to the right business | INT-LOOP-02, T-SEC-01 (proves the negative case) |
| §4(e) — daily export includes the plan | INT-LOOP-03 |
| §4(e) — fail-loud with no provider configured still works | INT-LOOP-04 |
| §4(f) — subscription engine stays default; `localComposer` never an automatic fallback | INT-LOOP-04 (verification); invariant (B) gates every task |
| §5 — authenticated operator provably cannot read another business's data via real login | **T-SEC-01** (the PRD's own mandatory test) |
| §5 — business_admin provably cannot act on a different business even naming its id | T-SEC-01 |
| §5 — holds at API level, not just "UI doesn't offer it" | T-SEC-01 (drives real HTTP, not the UI) |

### 4.2 Live coverage trace (`docs/specs/integration-coverage-plan.md` §3 — 50 criteria, run this session against `docs/specs/functional-spec.md`)

| Criterion | Task(s) |
|---|---|
| §1.6 AC2 (audit on denial) | T-COV-01 |
| §1.6 AC3 (CSV partial-commit) | T-COV-11 |
| §1.6 AC4 (re-upload upserts, no dup) | T-COV-11 |
| §1.6 AC5 (Call-exclusion enforced by agent) | T-COV-10 |
| §4.7 AC1 (growth-% baseline reject/fallback) | T-COV-02 |
| §4.7 AC2 (auto-expire sweep) | T-COV-03 |
| §4.7 AC3 (bulk target-change mid-period) | T-COV-11 |
| §4.7 AC5 (paused goal excluded from planning) | T-COV-10 |
| §4.7 AC6 (5 dimensions shown together) | T-COV-05 |
| §10 CC2 (no bulk partial commit) | T-COV-11 |
| §10 CC3 (delete confirm + dependent count) | T-COV-04 |
| §2.5 AC3 (blank bulk field doesn't clear value) | T-COV-11 |
| §3.5 AC1 (Product without `unit_of_sale` rejected) | T-COV-07 |
| §3.5 AC2 (bulk type-change rejected) | T-COV-11 |
| §3.5 AC3 (deactivate confirmation w/ count) | T-COV-07 |
| §3.5 AC4 (deactivated Products absent from select) | T-COV-07 |
| §6.7 AC1 (default queue = unacknowledged) | T-COV-06 + INT-LOOP-02 (real data) |
| §6.7 AC4 (feedback cross-business denied) | INT-LOOP-02 + T-SEC-01 |
| §6.7 AC5 (Call-approval guardrail) | T-COV-10 |
| §7.5 AC1 (dashboard pre-scoped, unchangeable) | T-COV-09 |
| §7.5 AC2 ("Parked" filter excludes failed plans) | INT-LOOP-02 |
| §7.5 AC3 (dashboard metrics render) | T-COV-09 |
| §7.5 AC4 (pending-ack count matches queue) | INT-LOOP-02 + T-COV-09 |
| §7.5 AC5 (nudge-fatigue indicator) | T-COV-09 |
| §7.5 AC6 (segment composition) | T-COV-09 |

### 4.3 Older 40-criterion trace (`docs/specs/coverage-completion-plan.md`, dated 2026-07-26 — kept for continuity; superseded in scope by §4.2's live 50-criterion run where the two disagree)

| Row | Task |
|---|---|
| C1 | T-COV-01 |
| C2 | T-COV-02 |
| C3 | T-COV-03 |
| C4 | T-COV-04 |
| C5 | T-COV-05 |
| C6 | T-COV-06 |
| C7 | T-COV-07 |
| C8, C10, C11 | already closed by the landed SECURITY fix in `router.js` — nothing further to build; T-SEC-01 re-proves it through the real login seam |
| C9 | T-COV-09 |
| C12, C13 | T-COV-10 |
| C14 | T-COV-11 |

**Flag:** the PRD (§4(d)) cites "≥34/40 covered, 0 missing" as its target using the older
40-criterion trace. The live re-run found a larger universe (50 criteria) with a different
covered/non-pass/not-evaluated split. This plan targets **closing every row in §4.2's live
trace**, which is a superset of and consistent with §4.3's older rows — nothing from either
trace is orphaned (see the two tables above), but Product should confirm which trace's raw
percentage is the reported completion number before calling area (d) done, since "≥34/40"
and "all of §4.2's non-pass/not-evaluated rows closed" are not numerically the same target.

---

## 5. Doc-of-record for wire-level / row-level detail (not restated here)

- Cookie scheme, expiry hardening, CSRF posture, field-name trace into
  `resolveScopeBusinessId`: `docs/architecture/auth-session-architecture.md`.
- Exact request/response JSON for all three auth endpoints: `docs/specs/auth-api-contract.md`.
- Exact seed row values, idempotency mechanism, invocation point: `docs/runbooks/first-run-seed.md`.
- The full broken-link trace for the agent loop and why INT-LOOP-01/02/03 are the fix:
  `docs/specs/integration-coverage-plan.md` §2.
- Original per-row evidence for the 14-row trace: `docs/specs/coverage-completion-plan.md`.

---

## 6. Explicit non-goals (inherited from PRD §2.2/§6, restated for builders)

- No task redesigns any screen/flow in `docs/specs/functional-spec.md`/`docs/specs/product-ia.md`.
- No task changes the object model, the agent's planning contract, or the `.md` export
  schema.
- No task introduces SSO, MFA, password reset, or a user-management console.
- No task relaxes `resolveScopeBusinessId` or any entity-level scoping — invariant (A).
- No task reintroduces a silent `localComposer.js` fallback — invariant (B), checked
  explicitly by INT-LOOP-04.
- No task re-litigates any of the 26 (or, per §4.2, the already-covered) criteria the
  coverage trace already marks passing.

---

**STATUS**

- **Proven:** Read in full `docs/product/prd-goal-based-agents-functional.md`,
  `docs/product/task-breakdown-goal-based-agents.md`, `docs/architecture/auth-session-architecture.md`,
  `docs/specs/auth-api-contract.md`, `docs/runbooks/first-run-seed.md`, `docs/specs/integration-coverage-plan.md`,
  and the first ~120 lines of `docs/specs/coverage-completion-plan.md` (its 14-row table and
  task-grouping section) this session. Independently re-verified, by direct grep/read
  against the live repo (not by trusting the docs' own STATUS claims), that: `db/migrations/`
  contains exactly 5 files (`0001_init.sql`, `0002_entities_goals.sql`, `0003_payments.sql`,
  `0004_outbox.sql`, `0005_app_settings.sql`) with no `user`/credential table;
  `apps/server/src/app.js:107-132` still contains the old client-trusting `/api/login`,
  `/api/logout`, `/api/me`; `apps/web/src/app/session.ts:26-36` still returns the hard-coded
  `DEFAULT_SESSION` operator with the same "until an auth system (S1) exists" comment the
  PRD quotes; `grep -rn "agent-plans|agent-feedback" src/server` (excluding tests) returns
  no matches; `grep -n "require.*\./bulk" apps/server/src/app.js` returns no matches. Wrote
  `docs/product/delivery-plan-goal-based-agents-auth.md` consolidating all five source architecture
  docs into one ordered task list (24 tasks across six areas — Area 1 server auth, Area 2
  tenancy proof, Area 3 login UI, Area 4 seed, Area 5 coverage closures ×11, Area 6 e2e loop
  ×4), each with goal/files/dependsOn/PRD-AC/done-check, a sequencing wave diagram, and a
  three-part coverage matrix (PRD §4 a–f/§5, the live 50-criterion trace, and the older
  40-criterion trace) so no acceptance criterion from any of the three sources is orphaned.
- **Unproven:** This is a planning document only — no code was written, no migration
  applied, no test run, no `npm test`/`node tools/coverage-check.js` executed in this
  session. Every "done-check" below is a specification of what a future test run must show,
  not a report of a test that has already passed. The live coverage trace numbers (50
  criteria, 27/10/13 split) are taken from `docs/specs/integration-coverage-plan.md`'s own STATUS
  claim of having run `node tools/coverage-check.js` in *that* session — this plan did not
  re-run it independently to confirm the number is still current as of 2026-07-28 (no
  file changes have landed since that plan was written that would move it, per this
  session's own greps, but the tool itself was not re-invoked).
- **Open questions:** (1) Per §4.3's flag — Product should confirm whether "area (d) done"
  is measured against the older 40-criterion/"≥34 covered" target or the live 50-criterion
  trace's non-pass/not-evaluated rows all closing, since the two are not numerically
  identical. (2) T-AUTH-01's credential mechanism (password/scrypt) is a recommendation
  carried from `docs/architecture/auth-session-architecture.md`, not a Product mandate — flag if a
  different mechanism is preferred before T-AUTH-01 starts. (3) Whether the seeded
  `operator` credential (T-SEED-01) is worth seeding at all, given it has no default scope
  to view anything — carried as an open question from `docs/runbooks/first-run-seed.md` §9, unresolved
  here. (4) T-COV-07's exact backend directory name (`entities/products/` vs.
  `entities/productsActivities/`) needs a fresh read at build time, not assumed from this
  plan.
