# Test report — Coverage: growth-% + backend data scoping (bulk-domain)

Scope tested: `apps/server/src/bulk/domain/` (goal growth-% target resolution, deny-by-default
business scoping), plus a check that `apps/server/src/agent/domain/` has no related scoping
code of its own (confirmed — the agent-side scope gate lives in `apps/server/src/agent/router.js`,
out of this track's surface). No server was started; all tests are unit/integration tests
run directly against domain modules with `node --test`.

## Acceptance criteria under test

1. **functional-spec §4.7 AC1** — Creating a Monthly goal with `baseline_mode=growth_pct`
   for a Micro-entrepreneur with no prior-period Achievement data is rejected or falls
   back to Absolute mode with an explicit warning, rather than silently computing a
   target off a null baseline.
2. **functional-spec §10 CC4 / security-scope-isolation §5 T2** — Business-scoping is
   enforced identically across every non-Business bulk upload entry point; an
   absent/blank scope is a hard rejection, never a platform-wide fan-out ("null must
   never mean all").

## Test files

- `apps/server/src/bulk/domain/__tests__/goalGrowthPct.test.js` (pre-existing, written with the
  implementation) — 11 tests covering the growth_pct fallback, happy-path derivation,
  fractional percentages, field validation (required/cap/one_time-rejection), and the
  update-with-existing-baseline case.
- `apps/server/src/bulk/domain/__tests__/scopeGuard.test.js` (pre-existing, written with the
  implementation) — 10 tests covering `requireBusinessScope` directly and its wiring into
  all four non-Business validators (goal, micro_entrepreneur, product_activity,
  progress_event).
- `apps/server/src/bulk/domain/__tests__/growthPctAndScopeGaps.test.js` (**added this pass**) —
  4 tests closing gaps the above suites left unexercised:
  - AC1 on the **update** path when the *existing* goal also has no `baseline_value` (the
    prior suite only exercised the no-baseline case on create).
  - AC1 cap boundary: `growth_pct` exactly at the configured cap (500) is accepted, not
    just the over-cap rejection.
  - CC4/T2: an empty-string `businessId` reaching the row validator (not just the gate
    unit) is denied identically to an absent one.
  - CC4 regression guard: an unscoped context and a mismatched `business_ref` both surface
    as independent errors — tightening the new scope gate doesn't swallow the pre-existing
    cross-business `business_ref` check.

## Results

Ran `node --test` against `apps/server/src/bulk/**/*.test.js` and `apps/server/src/agent/domain/**/*.test.js`:

```
127 tests, 126 pass, 1 fail
```

The one failure (`pruneBackend.test.js` / `pruneOrphans.test.js` — "whole-app reachability
guard reports zero orphans") is **pre-existing and out of this track's scope**: it flags
`apps/server/src/entities/users/*` files as unwired from `apps/server/src/index.js`, left over from
the `auth-session-server` track (commit `bfd4f09`), not from the growth-%/scoping commit
(`d043bad`) tested here. It does
not touch `bulk/domain` or `agent/domain` scoping/growth-pct code and was already failing
before this pass. Confirmed via `git show d043bad --stat` that the auth-session-server
commit predates and is independent of the bulk-domain change under test.

## Verdict by acceptance criterion

| # | Criterion | Result | Evidence |
|---|---|---|---|
| 1 | §4.7 AC1 — growth_pct with no prior baseline falls back to Absolute + warning (create and update paths, cap boundary honored) | **PASS** | `goalGrowthPct.test.js` (create-path fallback, happy path, field rules) + `growthPctAndScopeGaps.test.js` (update-path fallback, cap boundary) — all green |
| 2 | §10 CC4 / T2 — absent/blank business scope is a hard rejection on every non-Business bulk entity, never a platform-wide fan-out | **PASS** | `scopeGuard.test.js` (all 4 entities, null/undefined/blank/whitespace businessId) + `growthPctAndScopeGaps.test.js` (empty-string businessId at row level, coexistence with the pre-existing `business_ref` check) — all green |

Both criteria for this track's scope (growth-% + backend data scoping in
`apps/server/src/bulk/domain/`) **PASS**. No implementation changes were needed — all newly
added tests passed on first run.

## STATUS

- **Proven:** `apps/server/src/bulk/domain/entities/goal.js`'s growth_pct → target_value
  resolution and its "no baseline → fallback + warning" guarantee (§4.7 AC1, create and
  update paths, cap boundary); `requireBusinessScope` deny-by-default wiring across all
  four non-Business bulk validators (§10 CC4 / T2), including the empty-string edge case
  and coexistence with the pre-existing cross-business `business_ref` check. 127
  unit/integration tests run directly against the domain modules, 126 passing.
- **Unproven:** End-to-end behavior through the actual HTTP upload route, UI diff-preview
  rendering of the growth-pct warning, and any interaction with a real SQL-backed resolver
  — none of these were exercised (no server was started in this worktree, per instructions).
  The pre-existing `entities/users` orphan-wiring failure is unproven/unfixed here as it is
  outside this track's scope.
- **Open questions:** None for this track's two acceptance criteria. The orphan-wiring
  failure should be tracked and closed by whichever track owns `apps/server/src/entities/users/`
  wiring into `apps/server/src/index.js`.
