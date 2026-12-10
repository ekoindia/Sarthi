# Test report — Context-Grounded Plan Generation Pipeline

**Scope tested:** the backend-only commit `0564ecb` (Completeness gate, cited rationale,
context-refresh job) inside `apps/server/src/agent/`. Acceptance criteria are the numbered ACs in
`docs/product/changes/ACCEPTANCE-CHANGE.md`. Unit/integration tests only — this worktree is isolated and has
no running server, so no browser/e2e tests were written or run.

**New test file:** `apps/server/src/agent/__tests__/contextGrounding.test.js` (26 tests, all
passing). Uses the existing `InMemoryDataStore` + fixture-builder pattern already established
by `acceptance.test.js` / `gate.test.js` — no new test infrastructure.

**Test run:**
```
node --test "apps/server/src/**/*.test.js" "db/migrations/**/*.test.js"
# 697 tests, 696 pass, 1 fail (pre-existing, unrelated — see "Out-of-scope finding" below)
```

## Capability 1 — Scheduled Context Refresh Job

| AC | Result | Evidence |
|---|---|---|
| AC1.1 (cadence off by default, UI) | **Not tested** | UI-only; Settings screen doesn't exist in this commit (`apps/web/` untouched). `config.js` confirms `contextRefresh.cadence` defaults `'off'` and `contextRefreshJob.isDue` returns `false` for `'off'` (exercised by AC1.2 test). |
| AC1.2 | **PASS** | `isDue`/`nextRunAt` pure cadence math: off never schedules; a daily 03:00 cadence computes a future run, is not due before it and due at/after it, and the following run advances by exactly one day. |
| AC1.3 | **PASS** | `AgentEngine#refreshContext` on 2 active partners → run `succeeded`, `refreshed_count=2`, both partners get a populated, timestamped snapshot. |
| AC1.4 | **PASS** | 6 sequential runs → `listContextRefreshRuns({limit:5})` returns exactly 5, each carrying refreshed/unchanged counts. |
| AC1.5 / AC1.6 | **PASS** | A run-now completes; with a `running` row already present the engine's overlap guard rejects a second trigger with `code: 'refresh_in_progress'` — never runs concurrently. (The UI "disabled control" half of AC1.5 is not testable here — no UI in this commit.) |
| AC1.7 | **PASS** | Per-partner refresh (`meId: 'M1'`) updates only M1's snapshot; M2 and the run-history table are otherwise untouched. |
| AC1.8 | **PASS** | Forcing `store.listAllGoals` to throw for every partner → run `status: 'failed'`, `refreshed_count: 0`, prior snapshot data preserved unchanged, badge status flips to `'failed'` (never a false fresh). |
| AC1.9 | **PASS** | Forcing one partner's event lookup to throw → run `status: 'partial'`, `failed_me_ids: ['M2']`, the other partner still shows fresh. |
| AC1.10 | **PASS** | Re-running with identical data → `unchanged_count` (not `failed_count`) increments and `context_refreshed_at` still advances. |
| AC1.11 | **PASS** | `getContextSnapshot` returns `null` before any run — an explicit unknown state, not a fabricated fresh/stale. |
| AC1.12 | **PASS** | Deactivating a partner before a platform run excludes them entirely — no snapshot, no refresh attempt. |
| AC1.13 | **PASS** | A refresh alone (no `drain()`) leaves the already-generated plan's version and rationale untouched; only an explicit planning cycle would pick up the new context. |

## Capability 2 — Context-Grounded Plan Generation with Rationale

| AC | Result | Evidence |
|---|---|---|
| AC2.1 | **PASS** | A populated profile + one progress reading yields ≥1 typed `EvidenceChip` and a `cited_signal` on the nudge. |
| AC2.2 (UI rendering) | **Not tested — see gap below** | `RationaleCard.tsx` does not yet reference `grounded_in`/`cited_signal`/`grounded_count` — the consuming UI hasn't been wired to this backend in this commit, so there's no DOM to drive an e2e test against yet. |
| AC2.3 | **PASS** | Two readings + a full profile → `grounded_count` equals the distinct-signal count of `grounded_in`, and the nudge's `cited_signal` is one of those same signals (not an extra one). |
| AC2.4 | **PASS** | A profile with `tier`/`geo_*`/`tenure_start`/achievement all null → none of those chip types appear; only fact-backed chips (from real progress data) do. |
| AC2.5 | **PASS** | `buildEvidenceChips` with `event_count: 1` (no prior reading) → the trend chip's `delta` is `null` and its label carries no movement figure. |
| AC2.6 | **PASS** | Business policy `generic` + a below-threshold-but-partially-populated profile (tier/location/tenure ARE set) → `is_generic_fallback: true`, zero `grounded_in`, rationale text contains "Generic plan" — confirms the zero-citation rule holds even when some fields exist. |
| AC2.7 | **PASS** | A plan row inserted without `grounded_in`/`is_generic_fallback` (simulating a pre-change row) defaults to `[]` / `false` — no fabricated citations, original rationale preserved. |
| AC2.8 | **PASS** | A grounded plan's `nudge.why` still cites the real progress figure — citations are additive, not a substitute. |

## Capability 3 — Context Completeness Gate

| AC | Result | Evidence |
|---|---|---|
| AC3.1 | **PASS** | A 6-of-8-with-both-hard-fields profile under `block` policy passes the completeness check silently; the five-rule park/proceed gate governs the outcome as before. |
| AC3.2 | **PASS** | A near-empty profile under `block` → `decision: 'failed'`, `withheldReason: 'context_incomplete'`, `nudge: null`, `context_incomplete: true`. |
| AC3.3 | **PASS** | Same near-empty profile under `generic` → proceeds, `is_generic_fallback: true`, zero citations, rationale labelled generic. |
| AC3.4 | **PASS** | 7/8 fields present but no consented contactable channel → `hard_missing` includes `contactable_channel` and the plan is blocked despite the high count. |
| AC3.5 (Plans/Dashboard filter UI) | **Not tested — see gap below** | Dashboard/Plans-list filtering is UI-only; no `apps/web/` surface exists yet for the new `blocked`/`generic` slices in this commit. |
| AC3.6 (Entities meter UI) | **Not tested — see gap below** | Same — Entities-row rendering is UI-only, not part of this backend commit. |
| AC3.7 (Dashboard KPI UI) | **Not tested — see gap below** | Same — Dashboard KPI tiles are UI-only. |
| AC3.8 | **PASS** | Fixing a blocked partner's profile + adding a progress reading, then re-planning the next cycle, proceeds normally and grounded — no separate unblock call needed. |
| AC3.9 | **FAIL — feature not implemented** | See "Confirmed gap" below. |
| AC3.10 | **PASS** | One ME, two Goals, one with its own sufficient progress readings and one without — the sufficient Goal proceeds grounded, the insufficient one is blocked, independently, with no cross-contamination. |
| AC3.11 | **PASS** | `completeness.derivePresence`/`evaluate` take no freshness input at all — an all-fields-present profile reads complete regardless of any refresh timestamp. |
| AC3.12 | **PASS** | `achievement_state: 'none yet'` counts as present; an ME with no achievement/award/summary field set at all does not. |
| AC3.13 (rollout-day comms) | **N/A** | Not a code behavior — a communication/process criterion, nothing to test. |

## Confirmed gap: AC3.9 (one-time generic override)

AC3.9 requires that an operator can click "Generate a generic plan instead" on ONE blocked
plan and have only that instance regenerate as generic, leaving the Business's default
`block` policy untouched for every other blocked plan. I searched `router.js`, `plansRouter.js`,
and `planGoal`'s options for any per-call policy override — **none exists**. `resolveCompletenessPolicy`
in `planner.js` reads only from `business.context_completeness_policy` / the platform config;
there is no per-plan/per-call override parameter or route. This is a genuine, unimplemented
gap against the acceptance criteria, not a test-authoring issue. I did not invent this feature
myself (route + override plumbing is a product-scoped addition beyond "fix the existing code
until the test passes," and the write scope for this run is testing, not new feature design) —
flagging it here instead so it's tracked before Phase 1 pilot sign-off (§6.3 of
`ACCEPTANCE-CHANGE.md` already lists this as a real exit criterion).

## Out-of-scope finding (discovered incidentally, not part of this track)

Running the full suite surfaced one pre-existing, unrelated failure:
`apps/server/src/entities/achievements/__tests__/controller.test.js` — "AC3: a value lower than a
later-dated record surfaces a non-blocking warning" (expects HTTP 201, gets 200). Confirmed
this fails in isolation on the unmodified tree (no file in this track touches
`apps/server/src/entities/achievements/`), so it predates and is unrelated to the context-grounding
work. Left unfixed — outside this track's write scope (`apps/server/src/agent/`) and outside the
Completeness gate / rationale-grounded plan generation scope of this test pass.

---

**STATUS**

**Proven:** 26 new unit/integration tests written and run against the real
`apps/server/src/agent/` domain/engine/planner code (`node --test`), covering AC1.2–AC1.13 (except
the UI half of AC1.1/AC1.5), AC2.1/AC2.3–AC2.8, and AC3.1–AC3.4/AC3.8/AC3.10–AC3.12 — all 26
PASS. Full existing agent+migration suite re-run: 696/697 pass, the one failure is
pre-existing and unrelated (see above). No test was weakened, skipped, or deleted to force a
pass.

**Unproven:** AC1.1 and AC1.5's UI-visible half, AC2.2, AC3.5, AC3.6, AC3.7 — all UI-rendering
criteria with no corresponding `apps/web/` change in this commit yet, so no DOM exists to drive an
e2e test against; not run, not faked. No server was started and no browser/e2e test was
executed in this environment, per the run's explicit constraint. AC3.13 is a process/communication
criterion, not a code behavior.

**Open questions:** AC3.9 (one-time generic-plan override) has no implementation anywhere in
`apps/server/src/agent/` — is this deferred to a later phase, or a gap that should block Phase 1
pilot sign-off per `ACCEPTANCE-CHANGE.md` §6.3? When the Plans/Entities/Dashboard UI track
lands and wires `grounded_in`/`is_generic_fallback`/`context_completeness`/freshness badges
into `apps/web/src/features/plans` and `apps/web/src/features/dashboard`, the UI-only ACs above (AC1.1,
AC1.5, AC2.2, AC3.5, AC3.6, AC3.7) need real Playwright specs against that UI — none exist yet
because there is nothing to select against.
