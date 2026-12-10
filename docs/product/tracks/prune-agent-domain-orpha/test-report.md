# Test report — prune superseded agent/domain modules

**Scope:** `apps/server/src/agent/**` only, unit/integration tests, no server started (isolated
worktree — e2e is out of scope here and deferred to the post-merge Verify step).
**Tests added:** `apps/server/src/agent/__tests__/pruneOrphans.test.js` (6 tests, AC1–AC6 below).
**Commit under test:** `1d63481` "refactor(agent): prune reasoning modules superseded by
providers subsystem" (deletes `reasoning/reasoningClient.js` + `reasoning/anthropicComposer.js`,
drops the `createReasoningClient` facade export from `agent/index.js`).

## Acceptance criteria and verdicts

| # | Criterion | Verdict | Evidence |
|---|---|---|---|
| AC1 | `reasoning/reasoningClient.js` and `reasoning/anthropicComposer.js` (superseded by the `reasoning/providers/*` subsystem) are deleted | **PASS** | `fs.existsSync` false for both paths — `pruneOrphans.test.js` test 1 |
| AC2 | `agent/index.js` drops the `createReasoningClient` facade export but keeps its real public surface (`AgentEngine`, `planGoal`, `generateDailyExport`, `assembleDailyPlan`, `InMemoryDataStore`, `computeGoalProgress`, `config`, `enums`) | **PASS** | test 2 — `'createReasoningClient' in agentIndex === false`; all 8 real exports present |
| AC3 | `localComposer.js` (used by the offline provider) and `validator.js` (used by the planner) are genuinely still used, not just present | **PASS** | test 3 — `offline.js` requires `../localComposer`, `planner.js` requires `./reasoning/validator`; both load without throwing |
| AC4 | `agent/domain/*` modules were **retained** (per the requirement's "wire in any that are genuinely still used" clause) and each one is reachable from a real caller, not dead weight | **PASS** | test 4 — all 8 files in `agent/domain/` (`channels`, `dates`, `enums`, `escalation`, `feedback`, `gate`, `guardrails`, `progress`) matched to a `require('./domain/<name>')` in `engine.js`, `planner.js`, or `index.js`, and each loads |
| AC5 | No dangling reference anywhere in `src/` or `apps/web/src` to the deleted modules or the dropped export | **PASS** | test 5 — recursive scan finds zero live `require(...reasoningClient)`, `require(...anthropicComposer)`, or `.createReasoningClient` usages (only historical mentions remain, inside comments) |
| AC6 | The whole-app reachability/build guard (`tools/build-check.js`) reports zero orphans after the prune | **PASS** | test 6 — `node tools/build-check.js` exits 0, stdout is `build-check: ok — all server modules load, the app composes, and every src/ module is reachable from the entry`, no `not reachable` lines |

## Regression check

- `npm run build` — passes (`setup` + `build-check.js`), 0 orphans.
- `npm test` (full suite: `apps/server/src/**/*.test.js` + `db/migrations/**/*.test.js`) — **479/479 pass**
  (473 pre-existing + 6 new in `pruneOrphans.test.js`), 0 fail. Matches the 473/473 the pruning
  commit itself claimed for the pre-existing suite.
- `node --test "apps/server/src/agent/**/*.test.js"` (agent track alone) — **102/102 pass**, matching
  the commit message's claim.

## Out of scope / not verified here

- **The `adapters.js` half of the original two-part requirement ("delete agent/domain/* and
  adapters.js modules superseded by the reasoning/providers subsystem") is not this worktree's
  concern.** `git log --all` shows a sibling commit `3787fa5` ("fix(adapters): retain
  payments/messaging seam, make its entry reachability explicit") on branch
  `track/it3_resolve-adapters-orphan` handling that half separately — `adapters.js` is the
  payments/messaging provider seam (required by `payments.js`/`messaging.js`), unrelated to the
  LLM reasoning seam, and was correctly *not* touched by the commit under test here.
- **The "requirements-coverage check … produce a real coverage number" half of the task
  requirement** refers to an external Verify-gate AC-coverage trace (see
  `docs/specs/coverage-completion-plan.md`) — there is no such script inside this repo
  (`scripts/reachability-check.js` described in `docs/architecture/module-wiring.md` §4 has not been added in
  this worktree either) and no server is started here, so it cannot be run or produced from
  inside this isolated worktree. The closest real, tool-verified numbers this report can offer are
  the reachability (0 orphans) and full-suite pass counts above.
- No e2e/browser spec was written — this track only touches `apps/server/src/agent/*` module wiring,
  with no new HTTP-visible behavior to drive through a browser.

---

**STATUS**

- **Proven:** `node tools/build-check.js` → 0 orphans (exit 0). `npm test` → 479/479 pass.
  `node --test "apps/server/src/agent/**/*.test.js"` → 102/102 pass. Confirmed by direct file-system
  check that `reasoningClient.js`/`anthropicComposer.js` no longer exist and `createReasoningClient`
  has zero live references left anywhere in `src/` or `apps/web/src`. Confirmed every `agent/domain/*`
  file has a live caller.
- **Unproven:** The external "requirements-coverage" / Verify-gate number referenced in the task
  requirement — no such script exists in this repo to run standalone, and no server runs in this
  isolated worktree to exercise it end-to-end.
- **Open questions:** Whether the "adapters.js" half of the original combined requirement is
  intended to land via the separate `track/it3_resolve-adapters-orphan` branch (as its own commit
  history suggests) or needs merging into this track before this work is considered fully closed —
  that decision is outside this Tester's scope (`apps/server/src/agent/` only).
