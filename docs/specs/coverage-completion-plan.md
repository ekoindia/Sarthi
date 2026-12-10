# Coverage Completion Plan — closing the 14 partial acceptance criteria

**Owner:** Architecture · **Date:** 2026-07-26
**Input:** Verify gate coverage trace — 40 acceptance criteria tracked, 26 covered, 14
partial, 0 fully missing. Target for re-verify: ≥34/40 covered, 0 missing, ≥70%.
**AC numbering:** `§X.Y ACn` / `§X.Y CCn` refers to `docs/specs/functional-spec.md`, the
repo's established numbered-AC source of truth (used consistently by every track's
`docs/product/tracks/*/test-report.md`).
**Method:** Each of the 14 rows below was re-derived against the current repo state
(not just quoted from a prior report) — grep/read confirmed against `apps/server/src/**`,
`apps/web/src/**`, and the existing track test-reports on 2026-07-26. Evidence and closing
actions cite real, existing paths only.

---

## 1. The 14 partial criteria

| # | Criterion (functional-spec) | Current status | Why only partial — evidence | Closing action | Target task | Depends on |
|---|---|---|---|---|---|---|
| C1 | §1.6 AC2 — Business Admin denied write access to a Business, "and is logged" | Permission checks PASS; audit clause unverifiable | `docs/product/tracks/entities-businesses/test-report.md:57` — 403s are proven, but "no audit-log/event system exists anywhere in this module (grep for logging calls found none besides a dev-server `console.log`)." Still true: `grep -rl audit_log src/server` finds only `entities/achievements/repository.js`. | Add a minimal `permission_denied` audit record (reuse achievements' `progress_event_correction_log` pattern) written in `businesses/auth.js` on every 403, plus a test asserting the row exists after a denied call. | COV-01 | none |
| C2 | §4.7 AC1 — Monthly goal with `baseline_mode=growth_pct` and no prior period rejected or falls back to Absolute with a warning | Narrower guarantee proven; the growth-% path itself untestable | `docs/product/tracks/entities-goals/test-report.md:63` — `baseline_mode`/`growth_pct` have **no column** in `db/migrations/0002_entities_goals.sql` (only `baseline_value`/`baseline_as_of` exist); confirmed still true — `grep -n growth_pct db/migrations/0002_entities_goals.sql` returns nothing. | Add `baseline_mode`/`growth_pct` columns via a new migration, implement the reject/fallback rule in `apps/server/src/entities/goals/validation.js`, and add a test in `apps/server/src/entities/goals/__tests__/`. | COV-02 | none |
| C3 | §4.7 AC2 — One-time goal auto-transitions to `Expired` the day after its deadline passes, without manual action | Create-time guard PASS; runtime transition FAIL | `docs/product/tracks/entities-goals/test-report.md:64` — `tester-acceptance.test.js` "AC2" moves `due_date` into the past and the Goal stays `active`; confirmed no scheduler exists anywhere (`grep -rln "cron\|scheduler\|setInterval" src/server` → no results). | Add an `expireOverdueGoals()` sweep function in `apps/server/src/entities/goals/` (module-level, callable from a job or on-read), wired to nothing yet beyond a direct test, plus a unit test proving it flips `status` to `expired` and blocks further edits except Notes. | COV-03 | none |
| C4 | §4.7 CC3 — Deactivating a Goal with an in-flight agent plan surfaces a dependent-count confirmation, never silently orphans the plan | FAIL — confirmed broken, not just untested | `docs/product/tracks/entities-goals/test-report.md:76` — `controller.remove()` takes **no `confirm` parameter** and unconditionally soft-deletes on the first call, unlike Businesses' `remove()` (`confirmation_required` pattern). Verified the Businesses precedent exists: `docs/product/tracks/entities-businesses/test-report.md:61`. | Port the Businesses `confirmation_required`/`dependents`/`confirm=true` pattern into `apps/server/src/entities/goals/controller.js`'s `remove()`, add a test seeding a `running` `agent_plan` row and proving the first call without `confirm` returns the dependent count and does not delete. | COV-04 | none |
| C5 | §4.7 AC6 — Goal detail view always shows all five measurable dimensions together (Metric, Target, Unit, Period/Deadline, Baseline) | UI exists but the row/detail view doesn't surface all five together | `apps/web/src/features/entities/goals/GoalsPage.tsx` list row only formats `progress_value`/`target_value`/`unit` (`fmt()` at line 14, used at line 130) — no Metric label, Baseline, or Deadline rendered per row, and there is no separate Goal detail component (only `GoalsPage.tsx` + `GoalForm.tsx` exist in that directory). | Add a detail expansion (or dedicated row block) in `GoalsPage.tsx` rendering all five dimensions together, plus a component test in `apps/web/src/features/entities/goals/__tests__/` (mirroring the existing `GoalForm.test.tsx` harness). | COV-05 | none |
| C6 | §6.7 AC1 — Default review queue shows unacknowledged plans first; acknowledging removes a plan from that default | UI's own copy claims this; the code contradicts it | `apps/web/src/features/plans/components/ReviewQueue.tsx:15` — `DEFAULT_FILTERS` sets `unacknowledgedOnly: false`, while the same file's own descriptive text at line 91 says the queue is "default-filtered to unacknowledged." No test file exists under `apps/web/src/features/plans/` to have caught this. | Fix `DEFAULT_FILTERS.unacknowledgedOnly` to `true` in `ReviewQueue.tsx`, add `apps/web/src/features/plans/__tests__/ReviewQueue.test.tsx` asserting the default-mounted queue only requests `acknowledged: false`. | COV-06 | none |
| C7 | §3.5 AC3 — Deactivating a Product/Activity with ≥1 active Goal referencing it shows a confirmation listing the affected Goal count | Backend can return the count; no UI enforces the confirmation step | `apps/web/src/features/entities/productsActivities/` has a form test (`ProductActivityForm.test.tsx`) but no page-level test exercising deactivation; the products track's own test report (`docs/product/tracks/entities-products/test-report.md`) scopes ACs to its own AC1–AC10 numbering (pagination/filtering/tenant-scoping) and never asserts a dependent-count confirmation exists at all. | Add a dependent-count confirmation step to the Products/Activities page (mirroring the Businesses pattern already proven server-side), plus a test in `apps/web/src/features/entities/productsActivities/__tests__/`. | COV-07 | none |
| C8 | §6.7 AC4 — A Business Admin cannot submit agent feedback or read plans scoped beyond their own Business; cross-business scope options aren't even presented | FAIL in practice — direct instance of the Verify security finding | `apps/server/src/agent/router.js:75-78` — `scopeBusinessId(actor, requested)` returns `requested \|\| null` for any non-`business_admin` role, and an absent `businessId` resolves to `null`, which `hydrateStore` reads as "all businesses." This is the exact bug the SECURITY workstream fixes. | Once `scopeBusinessId` is fixed (SECURITY workstream), add `apps/server/src/agent/__tests__/scoping.test.js` proving: (a) a `business_admin` requesting another business's id is denied/ignored, not silently granted; (b) an absent `businessId` for a non-admin role never resolves to "all businesses." | COV-08 (grouped, see §2) | **SECURITY** |
| C9 | §7.5 AC1 — A Business Admin's dashboard is pre-scoped to their Business and cannot be changed to view another Business's data | Enforced client-side only; no test proves the server independently rejects an override | `apps/web/src/features/dashboard/DashboardPage.tsx:33` computes `{} : {business_id: session.businessId}` client-side based on `session.role`, but the server-side call this feeds ultimately goes through the same `scopeBusinessId` bug (C8) — a modified/compromised client can still request another business's id and the server honors it. No test file exists under `apps/web/src/features/dashboard/`. | Once SECURITY lands: add a server-side test proving a `business_admin` dashboard request with a forged `business_id` is rejected/ignored, plus a `DashboardPage.test.tsx` asserting the client never sends an unscoped filter for a non-operator session. | COV-09 (grouped, see §2) | **SECURITY** |
| C10 | §9 Permissions matrix — "own Business only" scoping is enforced at the API/action level for agent-plan actions (view queue, acknowledge, submit feedback), not just UI | Enforced correctly for the five entity CRUD modules (proven — `CC4` below and each entity's own 403/404 tests); **not** enforced for agent-plan actions | Same root cause as C8: `apps/server/src/agent/router.js` has its own scoping function, separate from the proven `entities/*/auth.js` pattern (e.g. `businesses/auth.js`'s scoping, confirmed clean in `docs/architecture/security-review.md`). | Once SECURITY lands: extend `scoping.test.js` (COV-08) to cover `POST /agent-feedback`, `GET` review-queue/plan-detail routes in `router.js`, proving each obeys the same own-Business-only rule the entity modules already do. | COV-08 (grouped, see §2) | **SECURITY** |
| C11 | §10 CC4 — Business-scoping is enforced identically across manual UI, bulk uploads, dashboard views, and the plan review queue — never UI-only/bypassable via a different entry point | Proven for entity CRUD (`docs/product/tracks/entities-businesses/test-report.md:70`, CC4 PASS); broken specifically at the agent/plan-review entry point | Same `scopeBusinessId` bug as C8/C10 — it is the one entry point in the platform where Business scoping is not enforced identically to the rest of the system, which is precisely what CC4 forbids. | Once SECURITY lands: add a cross-surface test (or extend COV-08) that scopes the same actor through an entity endpoint and an agent endpoint in the same test, asserting identical scoping behavior. | COV-08 (grouped, see §2) | **SECURITY** |
| C12 | §1.6 AC5 — Excluding `call` from a Business's `default_channels_allowed` prevents the agent from ever selecting Call for that Business's partners | Persistence half PASS; enforcement half untestable — the agent has no reachable path to real Business data | `docs/product/tracks/entities-businesses/test-report.md:60` — "the *enforcement* half of AC5 is agent-planning behavior owned by a different track/module that does not exist in this worktree." Still true today: `apps/server/src/app.js` never `require`s `./adapters` (the bridge that would let the agent's `hydrateStore` read real SQL-backed Business/Goal rows), and `apps/server/src/adapters.js` exists but is orphaned. | Once WIRING lands (adapters.js reachable): add an integration test in `apps/server/src/agent/__tests__/` that creates a Business with `call` excluded via the real entity module, then runs `dailySweep`/`planGoal` through the wired SQL-backed store and asserts no Call-channel plan is ever produced. | COV-10 (grouped, see §2) | **WIRING** |
| C13 | §4.7 AC5 — Pausing a Goal immediately removes it from the agent's active planning set | Persistence half PASS; enforcement half untestable for the same reason as C12 | `docs/product/tracks/entities-goals/test-report.md:AC5` — "the *enforcement* half...belongs to the agent-engine track...and cannot be exercised here." Same orphaned-`adapters.js` root cause as C12. | Once WIRING lands: extend the COV-10 integration test to pause a Goal via the real entity module and assert `dailySweep` enqueues 0 plans for it, against the real SQL-backed store (not just the `InMemoryDataStore` fixture `agent-engine`'s existing suite uses). | COV-10 (grouped, see §2) | **WIRING** |
| C14 | §10 CC2 — No bulk upload ever partially commits a row; each row fully commits or is fully rejected and reported | Proven at the unit level; unreachable from the running app | `apps/server/src/bulk/__tests__/importBatch.test.js:14` (`"AC3: a file with some invalid rows commits the valid ones..."`) passes today, but `apps/server/src/app.js` never `require`s `./bulk` — the module isn't mounted on any route, so this guarantee cannot be exercised end-to-end through the actual application. | Once WIRING lands (bulk module mounted in `app.js`): add an HTTP-level integration test (e.g. `apps/server/src/__tests__/bulkIntegration.test.js` or under `tests/e2e/`) driving a real `POST .../bulk-upload` through the running app and asserting the same partial-commit behavior end-to-end. | COV-11 | **WIRING** |

---

## 2. Small, separately-committable tasks

Grouped by whether they can start now or must wait on another workstream. Each task is
scoped to finish in one session and touches one area only.

### Can start immediately (no dependency)

| Task | Closes | Real paths touched |
|---|---|---|
| **COV-01** — Audit-log Business permission denials | C1 | `apps/server/src/entities/businesses/auth.js`, new `apps/server/src/entities/businesses/__tests__/auditLog.test.js` |
| **COV-02** — Goal growth-% baseline schema + validation | C2 | new migration in `db/migrations/`, `apps/server/src/entities/goals/validation.js`, `apps/server/src/entities/goals/__tests__/` |
| **COV-03** — Goal auto-expire sweep | C3 | `apps/server/src/entities/goals/` (new sweep function), `apps/server/src/entities/goals/__tests__/` |
| **COV-04** — Goal delete requires confirm + dependent count | C4 | `apps/server/src/entities/goals/controller.js`, `apps/server/src/entities/goals/__tests__/` |
| **COV-05** — Goal view surfaces all 5 dimensions | C5 | `apps/web/src/features/entities/goals/GoalsPage.tsx`, new `apps/web/src/features/entities/goals/__tests__/` |
| **COV-06** — Fix review-queue default filter | C6 | `apps/web/src/features/plans/components/ReviewQueue.tsx`, new `apps/web/src/features/plans/__tests__/ReviewQueue.test.tsx` |
| **COV-07** — Product/Activity deactivation confirmation | C7 | `apps/web/src/features/entities/productsActivities/`, its `__tests__/` |

### Blocked on SECURITY workstream (`scopeBusinessId` fix in `apps/server/src/agent/router.js`)

| Task | Closes | Real paths touched |
|---|---|---|
| **COV-08** — Agent/plan-review cross-tenant scoping tests | C8, C10, C11 | new `apps/server/src/agent/__tests__/scoping.test.js` |
| **COV-09** — Dashboard scoping test (client + server) | C9 | `apps/web/src/features/dashboard/DashboardPage.tsx`, new `apps/web/src/features/dashboard/__tests__/DashboardPage.test.tsx` |

Rationale for grouping C8/C10/C11 into one task: all three close via the same fixed
`scopeBusinessId` function and the same new test file, exercised against different
routes/actions of the same router — writing them separately would just be three near-
identical files with no independent value.

### Blocked on WIRING workstream (`apps/server/src/adapters.js` + `apps/server/src/bulk/` mounted in `app.js`)

| Task | Closes | Real paths touched |
|---|---|---|
| **COV-10** — Agent enforcement against real SQL-backed data (Call-exclusion, paused-Goal exclusion) | C12, C13 | new integration test in `apps/server/src/agent/__tests__/` |
| **COV-11** — Bulk-upload reachability + partial-commit, end-to-end | C14 | new `apps/server/src/__tests__/bulkIntegration.test.js` (or `tests/e2e/bulk.spec.ts`) |

### Sequencing

1. COV-01 → COV-07 have no dependency — start now, any order, each its own commit.
2. COV-08, COV-09 cannot be written meaningfully (would test the *broken* behavior) until
   the SECURITY task fixes `scopeBusinessId`. Land SECURITY first, then COV-08/COV-09.
3. COV-10, COV-11 need `adapters.js` and `apps/server/src/bulk/` reachable from `app.js`
   (the WIRING task). Land WIRING first, then COV-10/COV-11.
4. COV-08/09 and COV-10/11 are independent of each other and can proceed in parallel
   once their respective upstream workstream lands.

This yields 11 tasks closing all 14 criteria — 26 covered + 14 closed = 40/40, exceeding
the ≥34/40 target, provided SECURITY and WIRING land first as scoped.

---

## 3. Re-verify checklist

Run after SECURITY, WIRING, PROVIDER, and this coverage plan's tasks have all landed:

- [ ] **Security test passes** — `apps/server/src/agent/__tests__/scoping.test.js` (COV-08)
      proves an operator/business_admin cannot read another business's data and cannot
      trigger the "no businessId → all businesses" fallback.
- [ ] **Reachability check reports no orphans** — a reachable-from-entry scan of `src/`
      starting at `apps/server/src/index.js` → `app.js` lists zero orphaned files, in
      particular `apps/server/src/adapters.js` and everything under `apps/server/src/agent/domain/`
      and `apps/server/src/bulk/`.
- [ ] **Agent uses the real model path by default** — a fresh checkout with a
      Settings-configured provider (Anthropic API / OpenRouter / Claude Subscription)
      routes reasoning through that provider; the deterministic `localComposer.js` only
      runs when explicitly selected as the "offline/test" option, never silently.
- [ ] **Coverage ≥ 70% with 0 missing** — re-run the Verify coverage trace; confirm
      ≥34/40 covered (this plan closes all 14 previously-partial criteria to PASS,
      assuming SECURITY/WIRING/PROVIDER land first per the dependencies above) and 0
      criteria remain in the "missing" bucket.
- [ ] `npm test` (covers `apps/server/src/**/*.test.js` and `db/migrations/**/*.test.js`) passes
      in full, including every new test file added by COV-01 through COV-11.

---

**STATUS**

- **Proven:** Read `docs/specs/functional-spec.md` (all 10 sections, full AC numbering) and
  every `docs/product/tracks/*/test-report.md` in full. Cross-checked each of the 14 claimed
  gaps against the current repo state on 2026-07-26 via direct grep/read of
  `apps/server/src/agent/router.js`, `apps/server/src/app.js`, `apps/server/src/adapters.js`,
  `apps/server/src/bulk/**`, `apps/server/src/entities/goals/**`, `db/migrations/0002_entities_goals.sql`,
  `apps/web/src/features/plans/components/ReviewQueue.tsx`,
  `apps/web/src/features/dashboard/DashboardPage.tsx`, and
  `apps/web/src/features/entities/goals/GoalsPage.tsx` — every "current status" and "gap"
  cell in the table above reflects what these files actually contain right now, not a
  stale quote from an old report. Confirmed no audit-log mechanism exists outside
  `entities/achievements/`, no scheduler exists anywhere in `src/server`, and `app.js`
  does not `require` either `./adapters` or `./bulk`.
- **Unproven:** This document does not itself implement any of the 11 tasks or run any
  test — it is a plan only. The exact numeric AC universe the Verify gate scored against
  (40 total) was supplied as a given premise, not independently re-derived; the 14 rows
  above were selected and evidenced against the repo's own established `docs/specs/functional-spec.md`
  numbering because that is what every existing track test-report already cites as the
  source of truth, but no `docs/acceptance-criteria.md` or machine-readable trace file
  exists in the repo to byte-for-byte confirm this plan's 14 against the Verify gate's
  original 14.
- **Open questions:** None blocking — COV-01 through COV-07 can start immediately;
  COV-08/09 and COV-10/11 are explicitly sequenced behind the SECURITY and WIRING
  workstreams respectively, as required by the source task.
