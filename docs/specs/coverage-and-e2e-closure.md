# Coverage & E2E Closure — gap table, loop trace, and acceptance checklist

**Owner:** Architecture · **Date:** 2026-07-28
**Role of this doc:** the synthesis artifact for two of the seven PRD slices —
**(d) close the Verify coverage gaps** and **(e) end-to-end agent loop**. It does not
redesign anything; it is a QA/verification read of three already-written specs —
[`docs/architecture/auth-session-architecture.md`](../architecture/auth-session-architecture.md) (server auth+session),
[`docs/architecture/frontend-session-integration.md`](../architecture/frontend-session-integration.md) (real session in
`AppShell`), [`docs/runbooks/first-run-seed.md`](../runbooks/first-run-seed.md) (seed data) — plus the live
Verify coverage output and [`docs/specs/integration-coverage-plan.md`](integration-coverage-plan.md)'s
loop trace, re-confirmed against the current repo this session (2026-07-28) so nothing here
duplicates a task those three docs (or `docs/specs/coverage-completion-plan.md`,
`docs/specs/acceptance-criteria-and-coverage.md`) already own.

**Re-verified this session, directly against the repo (not just quoted from prior docs):**
- `node tools/coverage-check.js` → **50 criteria, 27 covered, 23 not covered** (10
  evaluated-FAIL/N/A, 13 not-evaluated) — output reproduced in §1.
- No `apps/server/src/entities/users/` directory, no `db/migrations/0006_users.sql`,
  `app.js` still serves `/api/login` (`:107`) and `/api/me` (`:130`) only — the v1
  auth surface does not exist yet.
- `apps/web/src/app/session.ts:26-35` still hard-codes `DEFAULT_SESSION` /
  `useShellSession()` returns it unconditionally.
- `grep -rn agent-plans apps/server/src/app.js apps/server/src/agent/*.js` → **no match** — the
  read routes the Plans UI calls (`apps/web/src/features/plans/api.ts:112-198`) are unmounted.
- `apps/server/src/agent/ports/dataStore.js:7-11` — the file's own header comment states plan/
  nudge/feedback writes are **not persisted** to the existing `agent_plan`/`nudge`/
  `agent_feedback` tables (`db/migrations/0002_entities_goals.sql:209,241,269` — tables exist,
  nothing writes to them from the request path).
- `apps/server/src/agent/router.js:61-201` — `hydrateStore`/`resolveScopeBusinessId` are present
  and already scope-safe; the SQL-backed adapter and the mount points around them are not.

Every gap and fix below cites the owning doc/task instead of re-specifying it, so a builder
opens exactly one file per unit of work.

---

## 1. Coverage gap table

Source: the live `node tools/coverage-check.js` run above (23 not-covered rows) plus the
14-row `docs/specs/coverage-completion-plan.md` trace (same underlying gaps, functional-spec
numbering — that document is the numbered-task source; this table is the status/closure
index, not a re-derivation).

**Legend — Status:** `FAIL` = code exists and contradicts the criterion · `N/A/unmounted` =
the feature module exists but isn't reachable through a mounted route · `NOT EVALUATED` = no
test-report evidence because the exercising surface (Plans read-side, Dashboard) doesn't
exist yet.

| Criterion | Status (live check) | Closing action | Owning task |
|---|---|---|---|
| §1.6 AC2 — Business Admin denied write, "and is logged" | FAIL (audit unverified) | Write a `permission_denied` audit row in `entities/businesses/auth.js` on every 403; test asserts the row | **INT-COV-01** (`docs/specs/integration-coverage-plan.md` §5.3) |
| §1.6 AC3 — CSV, 5 invalid `timezone` rows commit the valid ones | FAIL — not implemented (bulk unmounted) | Mount `apps/server/src/bulk/` on a scoped route; e2e test through the running app | **INT-COV-11** |
| §1.6 AC4 — re-upload with existing `business_code` updates, no dup | FAIL — same unmounted-bulk cause | Same bulk route; natural-key upsert e2e case | **INT-COV-11** |
| §1.6 AC5 — excluding `call` blocks the agent from selecting Call | N/A to entity module; PASS (enforcement lives in the agent, untested against real SQL) | Integration test: exclude `call` via the real entity module, run `dailySweep` through the SQL-backed store, assert no Call plan | **INT-COV-10** (needs `INT-LOOP-01`) |
| §2.5 AC3 — bulk update with blank `tier` doesn't clear the value | N/A for this track (bulk unmounted) | Bulk ME update test through the mounted route | **INT-COV-11** |
| §3.5 AC1 — Product without `unit_of_sale` rejected | NOT EVALUATED | Add a validation test (server or `ProductsActivitiesPage.test.tsx`) | **INT-COV-07** |
| §3.5 AC2 — bulk change of Product/Activity `type` rejected | NOT EVALUATED | Bulk products test | **INT-COV-11** |
| §3.5 AC3 — deactivating Product/Activity with ≥1 active Goal shows confirmation+count | NOT EVALUATED (backend can return the count; no UI enforces it) | UI confirm step + page test | **INT-COV-07** |
| §3.5 AC4 — deactivated Products don't appear in the select list | NOT EVALUATED | Component test on the product/activity select | **INT-COV-07** |
| §4.7 AC1 — Monthly goal `baseline_mode=growth_pct`, no prior period → reject/fallback+warn | FAIL (unchanged) — no `baseline_mode`/`growth_pct` columns exist | New migration adds the two columns; reject/fallback rule in `entities/goals/validation.js`; retarget `growthPctBaseline.test.js` | **INT-COV-02** |
| §4.7 AC2 — One-time goal auto-`Expired` day after deadline | FAIL — not implemented (no scheduler) | Add `expireOverdueGoals(db, asOf)` sweep in `entities/goals/`; unit test flips `status`, blocks edits except Notes | **INT-COV-03** |
| §4.7 AC3 — bulk `target` change on Active Monthly goal doesn't alter mid-period | N/A — no bulk endpoint exists | Bulk goal-update test through the mounted route | **INT-COV-11** |
| §4.7 AC5 — pausing a Goal removes it from the agent's active planning set | (not in live 23-row list; `coverage-completion-plan.md` C13) partial — enforcement untested against real SQL | Extend the `INT-COV-10` integration test: pause a goal, assert `dailySweep` enqueues 0 plans | **INT-COV-10** |
| §6.7 AC1 — default review queue shows unacknowledged first; ack removes it | NOT EVALUATED — blocked on Plans read route having data | Fix `ReviewQueue.tsx` `DEFAULT_FILTERS.unacknowledgedOnly` to `true`; test the default-mounted queue | **INT-COV-06** (needs `INT-LOOP-02`) |
| §6.7 AC4 — admin can't submit feedback/read plans beyond own business | NOT EVALUATED — no `agent-feedback` route mounted yet | Mount `agent-feedback` scoped via `resolveScopeBusinessId`; cross-business-denied test | **INT-LOOP-02** + **INT-SEC-01** |
| §6.7 AC5 — "Call requires approval" guardrail withholds Call until approved | NOT EVALUATED | Agent guardrail test against the SQL-backed store | **INT-COV-10** |
| §7.5 AC1 — dashboard pre-scoped to own business, can't be changed | NOT EVALUATED — enforced client-side only | Server-side test rejecting a forged `business_id`; `DashboardPage.test.tsx` asserts client never sends an unscoped filter | **INT-COV-09** |
| §7.5 AC2 — "Parked" filter never shows a failed plan | NOT EVALUATED — blocked on Plans read route | Filter assertion once the route exists | **INT-LOOP-02** |
| §7.5 AC3 — earnings-trend + goal-achievement-rate metrics render | NOT EVALUATED | `DashboardPage.test.tsx` with seeded data | **INT-COV-09** |
| §7.5 AC4 — pending-ack count matches the queue length | NOT EVALUATED — directly blocked by plans-persistence gap | Assert count == `GET /api/v1/agent-plans` queue length once persisted | **INT-LOOP-02** + **INT-COV-09** |
| §7.5 AC5 — nudge-fatigue guardrail indicator reflects the guardrail | NOT EVALUATED | Dashboard indicator test | **INT-COV-09** |
| §7.5 AC6 — Business+Channel+Plan-status segments compose | NOT EVALUATED | Dashboard segment-compose test | **INT-COV-09** |
| §10 CC2 — no bulk upload ever partially commits a row | N/A (unmounted); proven at unit level (`bulk/__tests__/importBatch.test.js`) | Same bulk route as §1.6 AC3; e2e partial-commit assertion | **INT-COV-11** |
| §10 CC3 — deactivating an object with dependents surfaces a confirmation | FAIL — not implemented (Goals `remove()` has no `confirm` param; Products UI has no confirm step) | Port the Businesses `confirmation_required`/`dependents`/`confirm=true` pattern to Goals + Products | **INT-COV-04** (goals) + **INT-COV-07** (products) |

**New surfaces this PRD adds (auth, login UI, seed, loop persistence) — outside the live
50-criterion universe because the code doesn't exist yet, tracked in full as AC-A/B/C/E/SEC
in `docs/specs/acceptance-criteria-and-coverage.md` §2.1 — not restated here.** That table already
maps every one of those to a named test file; this document does not duplicate it.

**Sequencing (unchanged from `docs/specs/integration-coverage-plan.md` §5.4 — cited, not
re-derived):** `INT-COV-01/02/03/04/07/11` have no dependency and can start immediately;
`INT-COV-06/09/10` are blocked on `INT-LOOP-01`/`INT-LOOP-02` (below) because their criteria
are structurally un-evaluable until plans persist and the read route exists.

---

## 2. End-to-end agent-loop trace — provider → plan → Plans UI → `.md` export

**The chain (PRD §4(e)):** provider selected in Settings → `business_admin` plans a goal →
plan appears in Plans UI → today's `.md` export includes it → all of it running on a real
authenticated session (not the hard-coded operator) on the subscription engine.

### 2.1 Link-by-link status

| # | Link | Status | Evidence (re-confirmed this session) |
|---|---|---|---|
| 1 | Provider selected in Settings persists (`app_setting` key `llm.provider`), keys in the secret store, threaded into the agent as `reasoningDeps`, fails loud when unconfigured | ✅ **working** | `agent/config.js:8-18`, `app.js:97`, `agent/router.js:114-124` |
| 2 | `business_admin` triggers `POST /api/v1/agent/plan {goalId}` → scoped via `resolveScopeBusinessId`, hydrates real SQL rows, runs the real planner through the selected provider | ✅ **working** *for the resolver/planner logic itself* — ⚠️ **not provable as a real user yet**, see #6 | `agent/router.js:141-201` (`hydrateStore`, `resolveScopeBusinessId`) |
| 3 | The produced plan is **persisted** so it can be read back | ❌ **BROKEN** | `hydrateStore` builds a fresh `InMemoryDataStore` per request (`router.js:62`); `agent/ports/dataStore.js:7-11`'s own comment says plan/nudge/feedback writes are **not** persisted here; nothing writes to the existing `agent_plan` table (`db/migrations/0002:209`) |
| 4 | Plan **appears in the Plans UI** — client calls `GET /api/v1/agent-plans`, `/agent-plans/:id`, `/agent-plans/:id/acknowledge`, `/agent-feedback` | ❌ **BROKEN** | `apps/web/src/features/plans/api.ts:112-198` calls these paths; `grep -rn agent-plans apps/server/src/app.js apps/server/src/agent/*.js` (non-test) → **no match**, confirmed this session — no server route exists to answer them |
| 5 | Today's **`.md` export** includes the plan | ⚠️ **works standalone, but not from persisted state** | `agent/router.js:170-183` calls `engine.dailySweep(planDate)` inline on every export call and renders `daily-plan.v1` — correct output shape, but it re-plans rather than reading what was actually reviewed/acknowledged |
| 6 | The whole loop runs under a **real authenticated session**, not the hard-coded operator, and the actor authorizes the planner call | ❌ **BROKEN** — no such session exists yet | `apps/web/src/app/session.ts:26-35` (`DEFAULT_SESSION`, `role:'operator'`, unconditional); `app.js` has no `/api/v1/login\|session\|logout` (only legacy `/api/login`, `/api/me` at `:107,:130`); no `user` table (`db/migrations/` has none, confirmed `ls db/migrations/*.sql` → 0001–0005 only) |

### 2.2 What each BROKEN link means concretely

- **Link 3+4 are one root cause** (per `docs/specs/integration-coverage-plan.md` §2.2): the agent
  engine was built against the `ports/dataStore.js` interface with an in-memory store used
  for read projection; the SQL-backed adapter the interface's own comment anticipates was
  never built, and the read-side routes the UI already calls were never mounted. Fixing
  link 3 (persist) without link 4 (mount the reads) leaves the UI still calling routes that
  don't exist; fixing link 4 without link 3 gives the UI a route that reads an empty store.
  They close together — this is `INT-LOOP-01` + `INT-LOOP-02`.
- **Link 5** is downstream of link 3: once plans persist, `daily-export` should read them
  instead of re-planning inline, or the export and the Plans UI can silently disagree (the
  export shows a re-planned result, the queue shows the one the admin actually acknowledged).
- **Link 6** is the actual precondition for links 2–5 to mean anything as *this PRD's*
  acceptance criteria: today's `POST /api/v1/agent/plan` calls in the codebase's own tests
  are proven via the synthetic `x-test-auth` header (`agent/__tests__/router-scope.test.js`),
  not a real login. AC-E1–E6 in `docs/specs/acceptance-criteria-and-coverage.md` explicitly require
  "a real `business_admin` session," so link 6 gates whether links 1–5 can be exercised as
  the PRD actually asks, even though the resolver code they depend on (`resolveScopeBusinessId`)
  is already correct.

### 2.3 Minimal wiring to close each broken link

| Link | Fix | Files touched | Depends on | Owning task |
|---|---|---|---|---|
| 3 | SQL-backed `DataStore` adapter implementing the existing `ports/dataStore.js` interface; writes go to the **already-existing** `agent_plan`/`nudge`/`agent_feedback` tables instead of arrays; `hydrateStore` swaps `InMemoryDataStore` for it, still scoped to exactly one business | new `apps/server/src/agent/ports/sqlDataStore.js`; wire in `agent/router.js` | tables exist (migration 0002) — no new DDL | **INT-LOOP-01** |
| 4 | Mount `GET /api/v1/agent-plans`, `GET /api/v1/agent-plans/:id`, `POST /api/v1/agent-plans/:id/acknowledge`, `GET/POST /api/v1/agent-feedback`, guarded by the same session + `resolveScopeBusinessId` scoping every other route uses | `apps/server/src/app.js` + new `apps/server/src/agent/plansRouter.js` | INT-LOOP-01 | **INT-LOOP-02** |
| 5 | Point `daily-export` at persisted plans instead of an inline re-plan; `daily-plan.v1` schema unchanged, only its input source | `apps/server/src/agent/router.js`, `agent/export/*` | INT-LOOP-01 | **INT-LOOP-03** |
| 6 | Server: `POST /api/v1/login`, `GET /api/v1/session`, `POST /api/v1/logout` backed by a real `user` table + password hashing, replacing `/api/login`/`/api/me` (spec: `docs/architecture/auth-session-architecture.md`, full build checklist in its §6 — not restated here). Frontend: `useShellSession()` fetches the real session, `AppShell` gates on it, visible sign-out (spec: `docs/architecture/frontend-session-integration.md` §2/§7 — not restated here). Seed: a real `business_admin` login exists on a fresh install (spec: `docs/runbooks/first-run-seed.md` §3.2/§6 — not restated here) | see the three cited docs' own file checklists | none (can build in parallel with INT-LOOP-01/02/03) | **T-AUTH-01/02/03**, **INT-FE-01/02/03**, **T-SEED-01** |
| 6b | Prove link 6 doesn't silently bypass the tenancy boundary link 2 already enforces: a real-cookie test that an authenticated operator/admin still cannot read another business's plans/feedback/export | new `apps/server/src/__tests__/loginTenancy.test.js` (spec already written in full in `docs/architecture/auth-session-architecture.md` §5) | T-AUTH-02, INT-LOOP-02 | **INT-SEC-01** |
| — | Final verification: drive the whole chain on the served app (not a mocked provider) | targeted fixes only, no new feature | INT-FE-03, INT-LOOP-02/03, T-SEED-01, INT-SEC-01 | **INT-LOOP-04** / **T-E2E-01** |

**Each row above is sized for one short session** (per `docs/specs/integration-coverage-plan.md`
§5's own task sizing) — none combines a schema change, a route mount, and a UI change in one
task. The two natural split points if a builder needs to break a row down further:

- **Link 3 (`INT-LOOP-01`)** splits into (a) the adapter's write path (`planGoal`/`dailySweep`
  writes) and (b) its read path (list/detail/acknowledge queries) if a single session can't
  fit both — but they share one file and one test suite, so keep them together unless the
  adapter proves larger than expected.
- **Link 6** is already three separate docs/tasks (server auth, frontend session, seed) —
  do not attempt it as one task; `docs/architecture/auth-session-architecture.md` explicitly scopes T-AUTH
  to "one migration, one password helper, one users repository, three route handlers, one
  seed hook, one negative test" as its own one-session unit.

### 2.4 Subscription-engine confirmation

Every fix above stays inside the existing local-SQLite + single-Node-process shape:
auth is a stateless signed HttpOnly cookie (no Redis, no session table —
`auth-session-architecture.md` §2); the loop's LLM is the Settings-selected provider
(`app_setting` `llm.provider`, default `claude_cli` = Claude Subscription), fail-loud when
unconfigured (`agent/config.js:8-18`); the persistence fix (link 3) writes only to local
SQLite tables that already exist in `db/migrations/0002` — no new schema mechanism, no external
service. No task in §2.3 introduces SSO/MFA, a shared session store, a hosted LLM gateway, or
any cloud dependency — confirmed by re-reading `agent/config.js` and `app.js:97` this
session, not assumed.

---

## 3. Final acceptance checklist — proving the loop works after the fixes

Run in order against a fresh checkout, after **T-AUTH-01/02/03**, **T-SEED-01**,
**INT-FE-01/02/03**, and **INT-LOOP-01/02/03** have all landed. This is the same scenario
`docs/specs/acceptance-criteria-and-coverage.md` §3 specifies in full Given/When/Then form — this
checklist is its pass/fail summary, cross-referencing the AC codes it proves.

- [ ] **Fresh install boots with real data.** `npm start` → login screen renders at `/`
      (AC-B1); no manual DB edit was needed (AC-C1).
- [ ] **Real login, not the hard-coded operator.** Submitting
      `admin@sample-business.example` / `ChangeMe!Sample2026` returns `200` + `Set-Cookie`,
      navigates to `/dashboard` showing `biz_sample`'s seeded data — not the old
      `Platform Operator` shape (AC-A1, AC-B2, AC-C2, closes link 6).
- [ ] **Provider precondition holds.** Settings shows `claude_cli` ("Claude Subscription")
      selected for `biz_sample` (link 1, confirmed not re-selected as a workaround).
- [ ] **Plan produced via the real provider, as the real logged-in admin.** Triggering
      planning for the seeded `at_risk` goal (`goal_rekha_aeps`) returns a produced
      `AgentPlan` — not `provider_not_configured`, not a `localComposer` fallback result
      (AC-E1, AC-F1, closes link 2 as a real user).
- [ ] **Plan is durably persisted.** The plan is still retrievable via
      `GET /api/v1/agent-plans/:id` after the server has handled an unrelated request in
      between — proving no in-memory-only store was relied on (AC-E2, AC-E6, closes link 3).
- [ ] **Plan appears in the Plans UI, scoped correctly.** The Review Queue shows the plan
      for the seeded goal under `biz_sample`, in the default unacknowledged-first view
      (AC-E2, §6.7 AC1, closes link 4).
- [ ] **Cross-tenant denial holds through the real loop.** A second business's admin's
      Plans UI does not show the first plan and cannot retrieve it by id (AC-E3, AC-SEC1–5,
      closes link 6b).
- [ ] **Daily export includes the persisted plan.** `GET /api/v1/agent/daily-export` for
      today returns `daily-plan.v1` including the plan's nudge — assembled from the
      persisted plan, not a fresh re-plan producing a different result (AC-E4, closes
      link 5).
- [ ] **Fail-loud path still holds.** Triggering planning for a goal in a business with no
      provider configured surfaces `provider_not_configured` / "Connect an LLM provider in
      Settings" — proving the success path above isn't an always-succeeding fallback
      (AC-E5, AC-F1).
- [ ] **Sign-out works and re-denies.** Signing out returns the shell to `/login`; a
      subsequent direct navigation to `/dashboard` (or `GET /api/v1/session`) confirms
      `actor:null` (AC-A6, AC-B4).
- [ ] **Regression gate.** `npm test` passes in full; `node tools/build-check.js` reports
      zero orphans, including the new `sqlDataStore.js`, the mounted `agent-plans`/
      `agent-feedback` routes, and `apps/server/src/bulk/` (AC-D3, AC-F2).
- [ ] **Coverage re-run.** `node tools/coverage-check.js` shows a materially improved
      ratio over this session's baseline (27/50 covered, 23 not-covered) with 0 criteria
      left "not evaluated" for want of a wired path (AC-D2).

**Test to add that exercises this checklist mechanically:**
`apps/server/src/agent/__tests__/loopE2E.test.js` (server-level, real HTTP + real cookies) plus
one manual/E2E pass through the served UI, per PRD §4(e)'s explicit requirement to verify
"by driving the actual served UI... not just a unit test with a mocked provider." This is
task **INT-LOOP-04** / **T-E2E-01** — already scoped in `docs/specs/integration-coverage-plan.md`
§5.2, not re-specified here.

---

## STATUS

- **Proven (verified with tools this session, 2026-07-28):** Read in full
  `docs/architecture/auth-session-architecture.md`, `docs/architecture/frontend-session-integration.md`,
  `docs/runbooks/first-run-seed.md`, `docs/specs/acceptance-criteria-and-coverage.md`,
  `docs/specs/coverage-completion-plan.md`, `docs/specs/integration-coverage-plan.md`. Ran
  `node tools/coverage-check.js` live this session — output: 50 criteria, 27 covered, 23
  not covered (10 evaluated FAIL/N/A, 13 not-evaluated), reproduced verbatim in §1. Directly
  grepped/read the current repo to confirm every "broken link" claim in §2 still holds as of
  this session (not just quoted from the source docs): no `apps/server/src/entities/users/`
  directory exists; `db/migrations/` contains only `0001`–`0005` (no `0006_users.sql`);
  `app.js` still defines `/api/login` (`:107`) and `/api/me` (`:130`), not `/api/v1/*`;
  `apps/web/src/app/session.ts:26-35` still hard-codes `DEFAULT_SESSION`; `grep -rn agent-plans
  apps/server/src/app.js apps/server/src/agent/*.js` returns no match (route unmounted, confirmed
  distinct from the test-only references); `agent/ports/dataStore.js:7-11`'s own comment
  confirms plans are not persisted; `db/migrations/0002_entities_goals.sql:209,241,269`
  confirms the `agent_plan`/`nudge`/`agent_feedback` tables already exist (so the fix is
  additive, not a schema change); `apps/web/src/features/plans/api.ts:112-198` confirms the
  client already calls the unmounted routes. No code was written or modified in this
  session — this document is a planning/QA synthesis only, per the Architecture process
  scope of this task.
- **Unproven:** This document does not itself implement or run any of the closing actions
  in §1 or the wiring fixes in §2.3 — the coverage ratio and loop status cited above are
  this session's live baseline, not a post-fix re-run (there is no post-fix state to
  re-run against yet). The exact numeric coverage improvement after `INT-COV-*` lands is
  therefore a projection consistent with `docs/specs/integration-coverage-plan.md` §3's own
  claim ("§2 unblocks 7 of 13 not-evaluated"), not independently re-verified. Whether
  persisting plans surfaces any latent constraint in the `agent_plan` unique index
  (`ux_agent_plan_current_per_goal`, `db/migrations/0002:234`) was not exercised — flagged
  already in `docs/specs/integration-coverage-plan.md`'s own STATUS, carried over here since it
  bears directly on `INT-LOOP-01`.
- **Open questions:** Carried over, unresolved, from the three source docs — not
  re-litigated here: (1) whether the daily `.md` export should render acknowledged plans
  only or all current plans once it reads from persisted state (`integration-coverage-plan.md`
  open question 1 — affects `INT-LOOP-03`'s exact query); (2) whether the seeded `operator`
  account is worth keeping (`first-run-seed.md` §9 open question 2); (3) whether
  `GET /api/v1/session`/`POST /api/v1/login` should also return a display name/email in
  `actor` (`frontend-session-integration.md` §6, open question 1) — none of these block
  starting the `INT-*` tasks in §2.3/§1, they're implementation-detail decisions each
  owning task's builder should confirm against its own doc before writing code.
