# Test report — Scheduled Context Refresh Job (`apps/server/src/jobs/contextRefresh/`)

**Scope of this report:** unit/integration tests only, against the code under
`apps/server/src/jobs/contextRefresh/`. The app is not served in this worktree, so no
browser/e2e tests were written or run. Acceptance criteria graded are AC1.1–AC1.13 from
`docs/product/changes/ACCEPTANCE-CHANGE.md` §1 (Capability 1 — Scheduled Context Refresh Job) — the
capability this track actually implements. Capabilities 2 (grounded rationale) and 3
(completeness gate UI/enforcement) are owned by other tracks and are out of scope here,
except where this module supplies the shared pure function (`completeness.check`) they
will call.

## How to run

```
node --test apps/server/src/jobs/contextRefresh/__tests__/*.test.js
```

60 tests, 0 failures, ~90ms.

## Criteria coverage (AC1.1–AC1.13)

| AC | Criterion | Verdict | Evidence |
|---|---|---|---|
| AC1.1 | Cadence off by default → no automatic run | **PASS** | `isDue.test.js`: `'cadence "off" is never due'`. Cadence storage/UI default is owned by the settings track (out of this module's scope); this module's own logic never runs a scheduled refresh for `cadence: 'off'`. |
| AC1.2 | Enabling a cadence schedules future runs | **PASS** | `isDue.test.js`: daily/weekly due-at-scheduled-time cases; `scheduler.test.js`: `'due tick runs the refresh and reports the finished run via onRun'` — a due tick actually triggers `runContextRefresh` and reports the run. |
| AC1.3 | Successful run updates freshness for every active partner | **PASS** | `runContextRefresh.test.js`: `'platform refresh: one ME builds a snapshot...'` — asserts `context_refresh_status: 'ok'`, `context_refreshed_at` set, and (via `freshness.test.js`) that a fresh `context_refreshed_at` renders the `fresh` badge state. |
| AC1.4 | Run history retains last 5 runs with counts | **N/A to this track** | Run-history *retention/listing* (querying "last 5") is a store/API-route concern, not this job's. This module persists every run via `store.insertContextRefreshRun`/`updateContextRefreshRun` with `refreshed_count`/`unchanged_count`/`failed_count`/`failed_me_ids` populated (`runContextRefresh.test.js`, all tests) — the data the history view needs — but the "keep exactly 5" query itself belongs to the persistence/store track. |
| AC1.5 | "Run now" triggers an out-of-band run; disabled mid-run | **Partial — job half PASS, UI half N/A** | The job half: `runContextRefresh` with `trigger: 'manual'` starts immediately regardless of schedule (`runContextRefresh.test.js`, several tests use `trigger: 'manual'`). Disabling the "Run now" *control* is a UI concern outside `apps/server/src/jobs/`. |
| AC1.6 | Overlapping triggers do not run concurrently | **PASS** | `runContextRefresh.test.js`: `'an overlapping in-progress run rejects with RefreshInProgressError'`; `scheduler.test.js`: `'a tick while a run is already active is a safe no-op, not a thrown error'` (covers both the manual and scheduled-fire overlap paths — `RefreshInProgressError` is caught and reported via `onTick`, never thrown out of the scheduler). |
| AC1.7 | Per-partner "Refresh now" updates only that partner | **PASS** | New test `runContextRefresh.test.js`: `'micro_entrepreneur scope refreshes only that partner, not others in the same business (AC1.7)'` — scope `micro_entrepreneur` refreshes `me-a` and leaves `me-b`'s snapshot untouched (`null`). Pre-existing `'business scope only enumerates that business\'s MEs'` test covers the analogous business-scope boundary. |
| AC1.8 | Total failure job-wide is visible and non-destructive | **PASS** | New test: `'an entirely failing run is recorded as failed, not partial, and prior freshness is preserved (AC1.8)'` — when the only ME in scope fails, `run.status === 'failed'` (not `'partial'`), and the snapshot's prior `current_progress_reading`/`performance_trend_label` are unchanged from before the failing run (never wiped to a false-fresh blank). |
| AC1.9 | Partial failure is distinguished from total failure | **PASS** | Pre-existing test: `'one ME failing does not abort the run — per-ME isolation'` — one of two MEs fails → `run.status === 'partial'`, the good ME's `refreshed_count` is 1, the bad one's `failed_count` is 1 and appears in `failed_me_ids`. |
| AC1.10 | Unchanged data still advances "last checked" | **PASS** | New test: `'an unchanged refresh still advances context_refreshed_at (last-checked) even though content is identical (AC1.10)'` — a second run with no new upstream data reports `unchanged_count: 1` yet the snapshot's `context_refreshed_at` strictly advances and `context_refresh_status` stays `'ok'`. |
| AC1.11 | Never-run/disabled state renders as unknown | **PASS** | `freshness.test.js`: `'never refreshed -> unknown'` (both `null` snapshot and a snapshot with `context_refreshed_at: null`) — never `'fresh'` or `'stale'`. |
| AC1.12 | Deactivated partner excluded from run | **PASS** | New test: `'a partner deactivated before a run is excluded entirely — no attempt, no change to their snapshot (AC1.12)'` — after `status` flips to `'inactive'`, a subsequent run's counts don't reference that ME at all (`failed_me_ids: []`, no refreshed/unchanged credit) and its snapshot is byte-identical to before. |
| AC1.13 | A refresh alone does not retroactively alter an already-generated plan | **PASS (structural)** | This module never reads or writes `agent_plan` rows — its only re-plan interaction is `engine.markDirty(goalId)` + `engine.drain(asOf)`, asserted in `runContextRefresh.test.js` (`engine.drainCalls`). Marking dirty only *queues* a future planning cycle via the injected engine; no plan content is mutated inline by this module, so an already-generated plan is left as-is until that next cycle runs (which is the (separately-owned) engine's concern, not this job's). |

**Summary:** 11 of 13 criteria fully PASS against this track's own code; AC1.4 and AC1.5
are correctly N/A/partial here because their remaining half (run-history list retention,
"Run now" button disabling) is UI/store surface owned by other tracks — this job supplies
everything those surfaces need (full run records, immediate `trigger: 'manual'` execution,
overlap rejection) but does not itself own the query or the button.

## Full test run

```
node --test apps/server/src/jobs/contextRefresh/__tests__/*.test.js
# tests 60
# pass 60
# fail 0
```

Breakdown: `completeness.test.js` (pre-existing, unmodified), `contextSnapshot.test.js`
(pre-existing, unmodified), `freshness.test.js` (pre-existing, unmodified), `isDue.test.js`
(pre-existing, unmodified), `scheduler.test.js` (pre-existing, unmodified),
`runContextRefresh.test.js` (pre-existing 12 tests + 4 new tests added this session for
AC1.7, AC1.8, AC1.10, AC1.12).

## Whole-repo regression check

Ran `npm test` (full `node:test` suite across `apps/server/src/**` and `db/migrations/**`, no
server started): **728 pass / 3 fail**, out of 731. All 3 failures are pre-existing and
outside this track's scope, confirmed unrelated to the changes made in this session:

1. `apps/server/src/agent/__tests__/pruneOrphans.test.js` — `build-check.js` reachability
   guard flags this track's 8 files (`apps/server/src/jobs/contextRefresh/*.js`) as unmounted.
   This is the **documented, expected** gap from this track's own commit message: wiring
   `apps/server/src/jobs/contextRefresh/index.js` into `apps/server/src/index.js` is explicitly the
   assembly step's job, not this track's — editing `apps/server/src/index.js` is outside this
   track's write scope (`apps/server/src/jobs/`).
2. `apps/server/src/agent/domain/__tests__/pruneBackend.test.js` — same root cause as above.
3. `apps/server/src/entities/achievements/__tests__/controller.test.js` — an unrelated
   pre-existing assertion mismatch (`200 !== 201`) in the achievements entity module, no
   relation to `apps/server/src/jobs/contextRefresh/` or this session's changes.

No previously-passing test was broken by the tests added in this session.

---

**STATUS**

- **Proven:** Ran `node --test apps/server/src/jobs/contextRefresh/__tests__/*.test.js` (60/60
  pass) and `npm test` (728/731 pass, whole repo) in this worktree. Added 4 new tests
  closing AC1.7, AC1.8, AC1.10, AC1.12, which were previously exercised only indirectly or
  not at all. Read every source file in `apps/server/src/jobs/contextRefresh/` and every
  existing test file before writing new ones; did not weaken, skip, or delete any test.
- **Unproven:** No e2e/browser test was written or run (out of scope per instructions —
  the app is not served in this worktree). AC1.1's "Settings shows cadence: Off" and
  AC1.4's "Settings → Context Refresh → run history" and AC1.5's "Run now control becomes
  disabled" are UI-rendering claims this track's job code cannot itself prove; they depend
  on tracks that own Settings UI and the run-history read route, not yet verified here.
  The 2 reachability-guard failures confirm this job is functionally correct but not yet
  mounted into the running app — planning behavior end-to-end (a real scheduled tick firing
  against a real SQL store inside the live server) is unproven until that assembly step
  lands and mounts `apps/server/src/jobs/contextRefresh/index.js` into `apps/server/src/index.js`.
- **Open questions:** None blocking this track. The assembly step (mounting this job's
  `index.js`, wiring `getCadenceConfig()` to the real `app_setting`-backed settings store,
  and supplying the real `agent/engine.js` instance) is explicitly out of this track's
  scope per its own commit message and remains for whichever track owns `apps/server/src/index.js`.
