# Test report — Re-run reachability & coverage check

Scope tested: the two requirements for this track —
(1) the reachability check (`tools/build-check.js`) reports zero orphaned `src/` modules,
and (2) the requirements-coverage check (`tools/coverage-check.js`, added at HEAD)
runs cleanly and produces a real, re-derivable coverage number instead of being skipped.

Tests added: `tools/__tests__/build-check.test.js`, `tools/__tests__/coverage-check.test.js`
(12 tests total: 2 integration for build-check, 8 unit + 2 integration for coverage-check).
Run with `node --test "tools/__tests__/*.test.js"` (not wired into `npm test`, which is
scoped to `apps/server/src/**` and `db/migrations/**` — out of this track's file scope to change).

Minor in-scope change: `tools/coverage-check.js` now guards its `main()` call with
`require.main === module` and exports its pure functions (`loadUniverse`, `verdictSpans`,
`isCleanPass`, `hasFail`, `resolveEvidence`) so they're unit-testable. Behavior when run as
`node tools/coverage-check.js` is unchanged — verified by diffing output before/after.

## Requirement (1) — reachability check reports zero orphans

| Check | Verdict | Evidence |
|---|---|---|
| `node tools/build-check.js` exits 0 and reports every `src/` module reachable from `apps/server/src/index.js` | **PASS** | Live run: `build-check: ok — all server modules load, the app composes, and every src/ module is reachable from the entry`. No `not reachable` lines printed. |
| Regression test asserts exit code 0 | **PASS** | `tools/__tests__/build-check.test.js` — "build-check exits 0 (app composes, no orphans found)" |
| Regression test asserts zero-orphans message present, no orphan-list output | **PASS** | `tools/__tests__/build-check.test.js` — "build-check reports zero unreachable src/ modules" |

This confirms the prune-agent-domain-orpha + resolve-adapters-orphan tracks' deletions/rewiring
hold at HEAD: the reachability scanner walks `require()` edges from the real entry point and
finds all 107 non-test `src/` modules reachable — 0 orphans, down from the original 111.

## Requirement (2) — coverage check runs (not skipped) and produces a real number

| Check | Verdict | Evidence |
|---|---|---|
| `node tools/coverage-check.js` exits 0 (no transient error, not skipped) | **PASS** | Live run completes with `coverage-check: ok — computed from 50 criteria in docs/specs/functional-spec.md and 38 evidenced verdicts across docs/product/tracks/*/test-report.md` |
| Coverage number is real (derived from live docs, not hand-quoted) and internally consistent (`pct == round(covered/total*1000)/10`, `covered <= total`) | **PASS** | `tools/__tests__/coverage-check.test.js` — "coverage-check runs cleanly and prints a real, internally-consistent coverage number". Current computed result: **27/50 = 54%** covered, 10 evaluated-but-not-covered, 13 not yet evaluated. |
| Re-running is deterministic (addresses "skipped last pass by a transient error") | **PASS** | `tools/__tests__/coverage-check.test.js` — "coverage-check is deterministic across re-runs"; two consecutive runs against the same repo state produce byte-identical stdout. |
| Universe parser (`loadUniverse`) correctly extracts numbered AC/CC bullets keyed by spec section | **PASS** | Unit test against the real `docs/specs/functional-spec.md`: confirms `§1.6 AC1` present with expected section/type/text. |
| Verdict-span extraction (`verdictSpans`) picks up only bold PASS/FAIL/N-A/UNVERIFIABLE spans, ignores non-bold and unrelated bold text | **PASS** | 2 unit tests with synthetic table rows. |
| Clean-pass detection (`isCleanPass`) rejects mixed/partial verdicts (e.g. "PASS (half); N/A (half)") | **PASS** | Unit test — mixed spans correctly return `false`. |
| FAIL-wins merge logic (`resolveEvidence`): an explicit FAIL for a criterion in any track vetoes a PASS for the same criterion elsewhere; a clean PASS with no FAIL anywhere counts as covered; a lone mixed verdict does not count as covered | **PASS** | 3 unit tests covering each branch. |

## Full test run

- New tests: `node --test "tools/__tests__/*.test.js"` → **12/12 pass**.
- Full existing suite (regression check): `npm test` → **497/497 pass**, no regressions from the
  `require.main` guard added to `tools/coverage-check.js`.

## Not run here (by design)

- No e2e/browser tests were run — this worktree does not serve the app, per the tester's
  scope for this track. Both checked scripts are build-time/CI tooling, not runtime UI
  behavior, so no e2e spec is applicable for this track.

## Summary

Both parts of the requirement hold at HEAD and are now covered by regression tests:
0 orphaned `src/` modules (was 111), and the requirements-coverage check runs deterministically
and reports a real, formula-verified number — **27/50 (54%)** — instead of being skipped.
