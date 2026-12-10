# Test Report — Deny-by-Default Business Scoping (Agent Router)

**Track:** `track/it2_security-scope-isolation`
**Scope tested:** `apps/server/src/agent/router.js` (`resolveScopeBusinessId`, `hydrateStore`,
and the `plan` / `sweep` / `daily-export` handlers). Spec: `docs/architecture/security-scope-isolation.md`.
**Test type:** Unit / integration only, against a real SQLite engine (`node:sqlite`, via
`apps/server/src/db.js#openDb` on a temp file with migrations applied) and a real Node
`http.Server` driven with `fetch()`. **No app server was started in this worktree** — per
task instructions this isolated worktree doesn't run the assembled app; e2e/browser tests
were neither written nor run for this change (the fix and its acceptance criteria are
fully exercisable at the router/unit level; no new UI surface was added).
**Test file:** `apps/server/src/agent/__tests__/router-scope.test.js` — already present on
this branch (commit `79dba95`), written alongside the implementation. Reviewed line-by-line
against `docs/architecture/security-scope-isolation.md` §5 (T1–T5) and independently re-run as the
Tester pass; the mapping to the mandated test matrix is exact and no gaps were found, so
no duplicate test file was added. Confirmed it is a real test (drives a live `http.Server`
+ real SQLite, not mocked) and exercises the actual exported `resolveScopeBusinessId`.

## How the tests run

```
node --test apps/server/src/agent/__tests__/router-scope.test.js   # this track's tests only
node --test "apps/server/src/agent/__tests__/*.test.js"            # full agent suite (regression)
npm test                                                        # full server + migrations suite
```

## Acceptance criteria → test mapping (docs/architecture/security-scope-isolation.md §5)

| # | Criterion | Test | Result |
|---|---|---|---|
| T1 | *(mandatory)* Operator cannot read another business's data via an explicit `businessId`, on all three endpoints (`/plan`, `/sweep`, `/daily-export`) | `T1: operator is denied an explicit cross-tenant businessId on all three endpoints` | **PASS** — all three return `403 forbidden`; response bodies contain no `goal-B` (foreign tenant) data |
| T2 | *(mandatory)* Operator cannot enumerate all businesses by omitting `businessId` (`null` must never mean "all") | `T2: operator omitting businessId is denied, never loaded platform-wide` | **PASS** — `/sweep` and `/daily-export` both return `403 business_scope_required`; no `planned`/`markdown` payload; response never references `biz-B` |
| T3 | business_admin scoped to own business (positive path, no regression) | `T3: business_admin plans its own goal with no businessId supplied` | **PASS** — `200`, plan/skip result returned for the admin's own goal |
| T4 | business_admin cannot escape its pin via request `businessId` (no regression) | `T4: business_admin cannot escape its pin via request businessId` | **PASS** — `403 forbidden`, no foreign-tenant data in the response |
| T5 | `resolveScopeBusinessId` unit table — all six (actor, requested) combinations from §5 | `T5: resolveScopeBusinessId deny-by-default table` | **PASS** — matches the table exactly (own-id echoed back, foreign id and null-for-operator both throw with the correct `code`) |

## Results

```
node --test apps/server/src/agent/__tests__/router-scope.test.js
  tests 5, pass 5, fail 0

node --test "apps/server/src/agent/__tests__/*.test.js"   (full agent-engine suite, regression check)
  tests 70, pass 70, fail 0

npm test   (full src/server + migrations suite, regression check)
  tests 378, pass 378, fail 0
```

No test was skipped, weakened, or deleted. No flakiness observed across the run.

## Additional verification (code read, not just tests)

- `hydrateStore` (`router.js:59-91`) throws `Error('hydrateStore requires a businessId')`
  on a falsy id and has no `.all()` / load-everything branch left — confirmed by reading
  the current file, not just the test pass. The load-all path is structurally unreachable
  from the router now, not merely untested.
- `daily-export`'s `scope` field is hardcoded to `'business'` (`router.js:169`) — the old
  `businessId ? 'business' : 'platform'` ternary that self-labelled cross-tenant exports
  is gone.
- `resolveScopeBusinessId` is exported from `module.exports` (`router.js:192`), so T5 unit
  tests call the real production function, not a re-implementation.

## Out of scope for this pass (by design)

- The wiring, LLM-provider, and coverage-completion Verify tasks (`docs/architecture/module-wiring.md`,
  `docs/architecture/llm-provider-architecture.md`, `docs/specs/coverage-completion-plan.md`) are separate
  tracks and untouched here, per `docs/architecture/security-scope-isolation.md` §7 non-goals.
- No user↔business membership table exists; operators (`businessId: null`) are correctly
  denied all agent-engine access under deny-by-default rather than granted a broader
  scope — restoring operator access requires a future, separately-audited opt-in
  membership mechanism (§2 of the spec), not a relaxation of this resolver.
- e2e/browser tests were not written for this change: the fix has no new UI surface, and
  this worktree does not run the assembled app (per task instructions); the router-level
  integration test already drives a real HTTP server + real SQLite, which is the
  appropriate depth for an authorization-logic fix.

## STATUS

**Proven:** `resolveScopeBusinessId` denies cross-tenant reads (T1) and platform
enumeration via null/absent `businessId` (T2) for `operator` actors, on all three agent
endpoints; `business_admin` positive path and pin-escape denial both still work (T3/T4);
the full unit decision table matches spec (T5). Full agent suite (70 tests) and full
server suite (378 tests) pass with zero regressions.

**Unproven:** Behavior of the fix inside the fully assembled/running app (this worktree
doesn't start a server) and any browser/e2e flow — deferred to the post-merge Verify step
per task instructions. No membership-table-based multi-business operator scenario exists
to test (out of scope, see above).

**Open questions:** None for this track's acceptance criteria. Cross-track items (C8/C10/C11
in `docs/specs/coverage-completion-plan.md`) that depend on this fix are explicitly follow-on work
for the COVERAGE track, not this one.
