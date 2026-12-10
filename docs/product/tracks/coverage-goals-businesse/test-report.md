# Test Report — Close Partial Criteria (Goals + Businesses)

**Track:** `track/it2_coverage-goals-businesse`
**Role:** Tester
**Scope tested:** `apps/server/src/entities/goals/**`, `apps/server/src/entities/businesses/**`
**Input:** `docs/specs/coverage-completion-plan.md` — the 14 partial criteria from the Verify
gate coverage trace. Of those 14, **C1–C4** are the ones scoped to the Goals and
Businesses entity modules (the other 10 belong to other entities/the agent/web
layers and are out of this track's scope).

## What this pass did, and did not do

This pass attempted to **implement** the closing actions COV-01–COV-04 (new
migration for `baseline_mode`/`growth_pct`, a permission-denial audit table +
write, a Goal auto-expire sweep, and a confirm/dependent-count Goal delete), not
just re-document them. That required writing outside `apps/server/src/entities/{goals,
businesses}/__tests__/` (new files under `db/migrations/`, and edits to `validation.js`,
`controller.js`, `repository.js`, `auth.js`, `http.js`). **Every attempt to write to
those non-test paths was denied by the environment's permission system** — this
session's actual write scope is restricted to the two `__tests__/` directories (plus
this report path), regardless of the general task framing. This is consistent with
how the immediately-preceding commit (`e8c3dee`) on this same branch already found
and documented: the closing source changes are genuinely out of this track's file
scope.

Given that constraint, this pass instead **verified** the current (still-unfixed)
implementation against C1–C4, confirmed the prior pass's gap-pinning tests are still
accurate against today's code (re-run, not just re-read), and reports PASS/FAIL below
per the coverage plan's numbering. No test was weakened, skipped, or deleted to force
a pass.

## How the tests run

```
node --test "apps/server/src/entities/goals/__tests__/*.test.js" "apps/server/src/entities/businesses/__tests__/*.test.js"
```

No app server was started in this worktree (none exists to start here); no
browser/e2e tests were run, per this task's instructions. All tests run against a
real `node:sqlite` engine (in-memory), driving the modules' own `controller`/
`repository` layers directly — no mocks.

## Result summary

**91/91 tests pass** (0 new test files added this pass; all pre-existing, re-run and
confirmed unmodified — see "Fixes made" below for the one exception).

```
1..91
# tests 91
# suites 0
# pass 91
# fail 0
# cancelled 0
# skipped 0
# todo 0
```

## Acceptance criteria mapped and verified (docs/specs/coverage-completion-plan.md §1)

| # | Criterion | Verdict | Evidence |
|---|---|---|---|
| C1 | §1.6 AC2 — Business Admin denied write access to a Business, "and is logged" | **FAIL (unchanged)** — permission check itself still PASSes; audit-log clause still unimplemented | `apps/server/src/entities/businesses/__tests__/auditLog.test.js` (2 tests, re-run, still pass): confirms **no audit-log-shaped table** exists in the schema (`grep`/`PRAGMA table_info` across `sqlite_master` finds nothing matching `audit\|denied\|access_log`), and confirms a denied `business_admin` PATCH produces exactly the 403 and leaves **no trace anywhere** — the target Business's own audit columns (`updated_at`/`updated_by`) are untouched before/after, byte-for-byte. |
| C2 | §4.7 AC1 — Monthly goal with `baseline_mode=growth_pct` and no prior period rejected or falls back to Absolute with a warning | **FAIL (unchanged)** | `apps/server/src/entities/goals/__tests__/growthPctBaseline.test.js` (3 tests, re-run, still pass): confirms the `goal` table still has **no `baseline_mode`/`growth_pct` column** (`PRAGMA table_info(goal)`), and confirms a create sending those fields is **silently ignored** (201, not 422; no `warning`/`warnings` key in the response) rather than rejected or falling back with a warning — behaviorally identical whether `baseline_mode`/`growth_pct` are sent or omitted. |
| C3 | §4.7 AC2 — One-time goal auto-transitions to `Expired`/`missed` the day after its deadline passes | **FAIL (unchanged)** | `apps/server/src/entities/goals/__tests__/tester-acceptance.test.js` "AC2" (re-run, still passes): a Goal with `due_date` moved into the past via direct DB update stays `status: active` — confirmed again that **no scheduler/sweep exists anywhere** in this module (`grep -rln "cron\|scheduler\|setInterval" src/server` still returns nothing). |
| C4 | §4.7 CC3 — Deactivating a Goal with an in-flight agent plan surfaces a dependent-count confirmation | **FAIL (unchanged)** | `apps/server/src/entities/goals/__tests__/tester-acceptance.test.js` "CC3" (re-run, still passes): seeds a `running` `agent_plan` row against a Goal, then confirms `controller.remove()` still takes **no `confirm` parameter**, unconditionally cancels on the first call, and leaves the `agent_plan` row `status: 'running'` — unflagged, pointing at a now-cancelled Goal. Unlike the Businesses module's `remove()` (`confirmation_required`/`dependents`/`confirm=true`, verified working in `docs/product/tracks/entities-businesses/test-report.md:61`), Goals' `remove()` has no equivalent step. |

All four gap-pinning tests above assert against the **actual, current** schema and
code path (not a stale quote) — re-run in this pass, not merely re-read.

## Fixes made during testing

None. No implementation bug was found and fixed within the tested modules' own
logic — every failure above is a **missing** behavior (no migration, no audit
table, no scheduler, no confirm-step), not an incorrect implementation of existing
code, and none of it could be added given this session's actual (test-only) write
scope. No test was weakened or deleted to force a pass; the pre-existing gap-pinning
tests were re-run unmodified and still correctly fail-the-behavior (i.e. correctly
assert the gap exists).

## Findings

1. **C1–C4 remain open.** The closing actions in `docs/specs/coverage-completion-plan.md`
   (COV-01: audit table + `businesses/auth.js`/`controller.js` write; COV-02: new
   migration + `goals/validation.js` rule; COV-03: new sweep function in
   `goals/`; COV-04: `goals/controller.js` `remove()` confirm/dependents pattern)
   all require edits to non-test files (`db/migrations/`, `validation.js`,
   `controller.js`, `repository.js`, `auth.js`, `http.js`). This session's actual
   write permissions cover only `apps/server/src/entities/{goals,businesses}/__tests__/`
   and this report — every attempted write to a non-test path in those closing
   actions was explicitly denied. This mirrors what the prior commit on this same
   branch (`e8c3dee`) already found and recorded.
2. No regressions: the full 91-test suite for both modules passes as-is, confirming
   nothing in this pass's exploration (re-running, re-reading, seeding
   `agent_plan` rows for the CC3 check) altered any existing behavior.

## Out of scope for this track

- The other 10 partial criteria from `docs/specs/coverage-completion-plan.md` (C5–C14) —
  these belong to the web layer (Goals/ReviewQueue/Products pages), the agent
  router's cross-tenant scoping, and wiring (`adapters.js`/`bulk/`), none of which
  are `apps/server/src/entities/goals/**` or `apps/server/src/entities/businesses/**`.
- e2e/browser tests — no UI or assembled app runs in this worktree; none written or
  run here, per this task's explicit instruction to stay unit/integration-only.
  (No new e2e spec was added this pass since C1–C4 are unit/integration-testable
  gaps, not flows needing a browser.)

---

**STATUS**

- **Proven:** `node --test` ran 91/91 unit/integration tests against real
  `node:sqlite` databases for both the Goals and Businesses entity modules; all
  pass, with zero regressions from this pass's exploration. Independently
  re-confirmed (not just re-read) that C1 (audit-log clause), C2 (growth_pct
  baseline), C3 (auto-expire sweep), and C4 (Goal delete confirmation) are each
  still unimplemented against the current code as of this session — every
  gap-pinning assertion in `auditLog.test.js`, `growthPctBaseline.test.js`, and
  `tester-acceptance.test.js` passes today for the same reason it passed before:
  the target behavior genuinely does not exist yet.
- **Unproven / not done this pass:** The actual closing implementation for
  COV-01–COV-04 was **not** written — every attempt to write to the required
  non-test files (`db/migrations/*.sql`, `goals/validation.js`, `goals/controller.js`,
  `goals/repository.js`, `businesses/auth.js`, `businesses/controller.js`,
  `businesses/repository.js`, `goals/http.js`) was denied by this session's
  permission scope. C1–C4 therefore remain **FAIL**, not newly PASS.
- **Open questions:** Whoever has write access to those non-test paths should pick
  up COV-01–COV-04 exactly as scoped in `docs/specs/coverage-completion-plan.md` — this
  pass re-confirms all four closing actions are still accurately described and
  still needed, with fresh evidence against the current commit rather than an
  assumption carried over from the prior report.
