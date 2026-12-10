# Test report — frontend-coverage-ui (dashboard scoping + UI confirmations)

Scope tested: `apps/web/src/features/dashboard/**`, `apps/web/src/features/plans/**` — unit/integration
only (Vitest + Testing Library). No server was started in this worktree; no e2e/browser tests
were run here per instructions.

## What changed in this worktree

- Committed (`0ace077`): `DashboardPage`/`DashboardApp` accept an optional `viewer` session prop
  and otherwise self-resolve via `useDashboardSession` (`GET /api/v1/session`); `FilterBar` takes
  `session`/`businesses` as props instead of reading shell-level context; `ReviewQueue`'s default
  filter flips `unacknowledgedOnly` from `false` to `true`.
- Uncommitted at run start (now verified and left in place): `useDashboardData.ts`'s `useAsync`
  gained an `enabled` flag, and `DashboardPage` passes `!!session` into every one of its data
  hooks (`useDashboardSummary`/`Plans`/`Goals`/`Trend`), so no fetch fires until the real session
  has resolved.

## Acceptance criteria covered

| Criterion | Result | Evidence |
|---|---|---|
| **AC-COV9a / §7.5 AC1 — server half** (forged `business_id` rejected server-side) | Out of scope for this track (server route, not touched by this diff) | Not tested here — see `docs/specs/acceptance-and-coverage.md` AC-COV9a, owned by a backend track |
| **AC-COV9b / §7.5 AC1 — client half**: every dashboard data fetch always carries the caller's own `business_id`, and a forged/foreign `business_ids`/`business_id` param on the URL never reaches the request | **PASS** | `DashboardPage.test.tsx`: "always includes the business_admin viewer's own business_id", "strips a foreign business_ids param injected via the URL", "never omits business_id even if the URL tries to clear it", "does not constrain business_ids for an operator viewer" |
| **AC-COV9b (extended) — no in-flight unscoped request before the session resolves**: none of summary/plans/goals/trend fetches may fire while `session` is still null, since `fixed` falls back to `{}` (unscoped) during that window | **PASS** (was failing before the worktree's uncommitted `enabled`-gating fix — confirmed by reverting it and re-running, see below) | `DashboardPage.test.tsx`: "shows a loading state... before the session resolves" (existing) + new test "issues no data fetch (summary/plans/goals/trends) while the self-fetched session is still in flight, then scopes every one of them once it resolves" (added this run) |
| **AC-COV6 / §6.7 AC1 — Review Queue default view**: the queue default-filters to unacknowledged plans on first mount with no user interaction | **PASS** | `ReviewQueue.test.tsx` (existing, unchanged): "requests acknowledged:false on first load", "never defaults to fetching acknowledged plans (regression guard for the flipped flag)" |

## Regression check on the uncommitted fix

Reverted `DashboardPage.tsx` + `useDashboardData.ts` to their pre-fix state (`git stash`) and
re-ran the dashboard suite: both the pre-existing "shows a loading state" test and the new
in-flight-request test failed with `getDashboardSummary` called once with an empty (unscoped)
filter object — confirming the fix closes a real client-side scope leak and that the new test
is not vacuous. Restored the fix; full suite is green with it applied.

## Result

- `apps/web/src/features/dashboard`: `npm test` → 6/6 passed (1 test added this run).
- `apps/web/src/features/plans`: `npm test` → 2/2 passed (no changes needed).
- No source changes were required to make tests pass — the dashboard-scoping fix already present
  (uncommitted) in the worktree was correct; one test was added to close a gap (async session
  resolution → gating transition) that the existing suite didn't exercise.

## STATUS

**Proven:** AC-COV9b (client-side dashboard business scoping, including the async
session-resolution → fetch-gating path) and AC-COV6 (Review Queue default-unacknowledged view)
pass via unit/integration tests run in this worktree (8/8 tests, 2 suites).

**Unproven:** AC-COV9a (server-side forged-`business_id` rejection) — no server route in this
track's scope, not exercised. §7.5 AC2–AC6 (Parked filter, earnings/achievement-rate trend
rendering, pending-ack count vs. queue length, nudge-fatigue indicator, segment composition) —
outside this track's diff, not evaluated here. No e2e/browser verification was performed in this
isolated worktree (by design — deferred to the post-merge Verify step).

**Open questions:** none blocking; AC-COV9a's server-side test and the remaining §7.5 AC2–AC6
rows are tracked separately per `docs/specs/acceptance-and-coverage.md`.
