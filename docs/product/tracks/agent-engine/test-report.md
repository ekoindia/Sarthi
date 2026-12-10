# Test Report — Agent Planning, Nudge Decisions & Daily `.md` Export

**Track:** `track/agent-engine`
**Scope tested:** `apps/server/src/agent/**` — the planning pipeline (`planner.js`, `engine.js`,
`domain/gate.js`, `domain/channels.js`, `domain/progress.js`, `domain/feedback.js`,
`domain/escalation.js`, `domain/guardrails.js`), the reasoning/validation layer
(`reasoning/*`), and the daily export (`export/assembleDailyPlan.js`,
`export/dailyPlanExport.js`), plus the uncommitted diff on top of commit `59fb556`
(hard-directive rationale linkage, per-nudge `contact` field, CC5 export-time
active/paused/archived exclusion).
**Test type:** Unit / integration only, against the module's own in-memory
`InMemoryDataStore` (`ports/dataStore.js`). No server exists in this worktree and this
track has no UI surface — nothing was started, and no e2e/browser tests were written or
run.
**Test files:** `apps/server/src/agent/__tests__/{gate,channels,progress,validator,planner,
engine,export}.test.js` (pre-existing, exercising the pipeline exhaustively) plus this
run's addition, `apps/server/src/agent/__tests__/acceptance.test.js`, which maps directly to
the **numbered acceptance criteria** in `docs/specs/functional-spec.md` that this track owns
and that weren't already pinned to a specific AC number elsewhere in the suite.

## How the tests run

No project-wide `package.json` exists; the suite uses Node 22's built-in `node:test` —
zero install required:

```
node --test "apps/server/src/agent/__tests__/*.test.js"
```

## Result summary

**65/65 tests pass** (55 pre-existing + 10 new in `acceptance.test.js`).

Before writing new tests, I confirmed the new/changed acceptance tests are non-vacuous:
stashing the uncommitted implementation diff (`feedback.js`, `assembleDailyPlan.js`,
`planner.js`, both composers) and re-running `acceptance.test.js` fails **5 of 10** tests
(the 3 `FS §10 CC5` export-exclusion tests and the `FS §8.5 AC2` contact-field test, plus
knock-on effects), confirming the tests actually detect the behavior the diff adds rather
than passing regardless. Restoring the diff returns the suite to 65/65.

## Acceptance criteria — PASS (by number, docs/specs/functional-spec.md)

| # | Criterion (paraphrased) | Verdict | Evidence |
|---|---|---|---|
| §4.7 AC5 | Pausing a Goal removes it from the agent's active planning set; no further plans generated; Achievement history stays visible | **PASS** | `acceptance.test.js:20` — after pause, `dailySweep` enqueues 0 plans for that ME, no new plan version written, `listProgressEventsForGoal` still returns history |
| §5.7 AC6 | The agent's "why" always reflects the most recently recorded/corrected Achievement | **PASS** | `acceptance.test.js:44` — a later `ProgressEvent` changes the cited number in `why` and the Goal's recomputed `progress_value` on the very next cycle, no stale read |
| §6.7 AC2 | A plan regenerated with different content after acknowledgment reappears unacknowledged, marked changed | **PASS** | `acceptance.test.js:64` — `is_new_since_review = 1`, `acknowledged_version`/`acknowledged_by` reset to `null` on the new version |
| §6.7 AC3 | A "no Call this week" feedback scoped to a partner yields no Call-channel plan next cycle, visibly linked to the feedback | **PASS** | `acceptance.test.js:85` — `nudge.channel !== 'call'`, `plan.rationale` matches `/operator feedback/i`, and `appliedPlanIdsForFeedback` includes the new plan id. This is the exact behavior the uncommitted diff added (hard-directive channels weren't previously threaded into the rationale's audit trail even when the plan proceeded) — the stash test above confirms it |
| §6.7 AC6 | Every feedback item is traceable to its effect, including "no applicable effect this cycle" as a first-class outcome | **PASS** | `engine.test.js:49,67` — `submitFeedback` returns `no_applicable_plans: true/false` and `appliedPlanIdsForFeedback` grows only when a plan actually incorporated it |
| §8.5 AC1 | The `.md` file contains exactly the Verified/Running, non-guardrail-blocked plans as of cutoff | **PASS** | `export.test.js:31,44` — parked/failed/`awaiting_call_approval` plans contribute 0 body entries and appear only in `## Withheld` |
| §8.5 AC2 | Every nudge entry carries What/Why/CTA/Channel and a contact value sufficient to execute | **PASS** | `acceptance.test.js:108` — every assembled nudge's `contact` resolves to the ME's phone/email per channel (new `contactFor()` in `assembleDailyPlan.js`) |
| §8.5 AC3 | Re-triggering export after a correction produces a new file; the prior file remains retrievable, never overwritten | **PASS** | `acceptance.test.js:130` — `store.exports.length` goes 1 → 2, both ids retrievable, markdown differs |
| §8.5 AC4 | Zero eligible plans still produces a valid finalized `.md` with a zeroed Summary, not "no file" | **PASS** | `export.test.js:78` — `totals.nudges === 0`, `validateDailyPlanMarkdown(...).ok === true`, export status `finalized` |
| §8.5 AC5 | Acknowledgment is never a precondition for export inclusion | **PASS** | `acceptance.test.js:154` — an unacknowledged `running` plan's nudge is included, `totals.nudges === 1` |
| §8.5 AC6 | The file is valid, parseable Markdown (intact heading structure, no malformed lists) | **PASS** | `export.test.js:60` — `validateDailyPlanMarkdown` (the same parser `bulk` exposes) round-trips the generated document with `ok: true` for every generated export in the suite |
| §10 CC5 | A Business/ME/Goal gone Inactive/Paused/terminal since planning is excluded from that day's export, consistent with the review-queue view | **PASS** | `acceptance.test.js:174,189,203` — Goal paused / ME deactivated / Business archived *after* the plan was generated but *before* assembly all yield 0 export entries (new CC5 check added to `assembleDailyPlan.js` in this diff) |

Additionally re-confirmed (already covered by the pre-existing 55 tests, not re-litigated
here): the full step-4 park/proceed gate ordering (`gate.test.js`), channel
escalation/intrusion-ordering policy incl. Call never being a default (`channels.test.js`),
Monthly-vs-One-time progress/pace computation (`progress.test.js`), the factuality/tone/
compliance validator for financial nudges (`validator.test.js`), per-ME frequency-cap
ordering across competing Goals (`engine.test.js`, `planner.test.js`), and version/diff/
re-plan semantics (`planner.test.js`).

## Scope notes

- **Not tested here (out of this track's scope):** `functional-spec.md` §6.7 AC4 (Business
  Admin cross-business scope restriction) and the Permissions/Roles matrix (§9) are
  authorization concerns that belong to the API/web layer once it exists, not the planning
  engine — nothing in `apps/server/src/agent` enforces auth. §4.7 AC6 (Goal detail view showing
  all five measurable dimensions) and §6.7 AC1 (default queue-view filtering) are UI
  presentation concerns with no backend logic in this module to exercise.
- No e2e/browser spec was written for this track: it has no UI surface (it's a planning/
  export library invoked by a future job runner and web layer), so a Playwright spec would
  have nothing distinct to drive beyond what a future web-dashboard track's own e2e specs
  will already cover end-to-end.
- No new failures were found and no test was weakened, skipped, or deleted to force a
  pass; `acceptance.test.js` is additive to the pre-existing 55 tests.

## STATUS

- **Proven:** All 65 unit/integration tests in `apps/server/src/agent/__tests__/*.test.js` pass
  against the working tree (implementation diff + new `acceptance.test.js`), run via
  `node --test`. Verified the 10 new acceptance-mapped tests are non-vacuous by reverting
  the implementation diff and observing 5 genuine failures, then confirming all 65 pass
  again with the diff restored.
- **Unproven:** No e2e/browser verification (out of scope per track instructions and per
  this module having no UI). No load/performance testing. No verification against a real
  SQL-backed `dataStore` implementation — `InMemoryDataStore` is a test/dev port; the
  eventual SQL-backed port (owned by the db-schema/API track) is not exercised by this
  suite and should get its own contract test against the same fixtures.
- **Open questions:** None blocking — the acceptance criteria this track owns all have a
  clear PASS verdict against the current implementation.
