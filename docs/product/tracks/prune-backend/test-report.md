# Test report — Delete superseded agent/domain + adapters modules (prune-backend)

**Scope tested:** `apps/server/src/agent/domain/*`, `apps/server/src/adapters.js`, `apps/server/src/adapters.d.ts`.
**Environment:** isolated worktree, server NOT started. Unit/integration tests only, run
with `node --test`. No e2e/browser test was needed — this track's requirement is a
deletion/wiring decision, not new HTTP-visible behavior.
**Test added:** `apps/server/src/agent/domain/__tests__/pruneBackend.test.js` (5 tests, AC1–AC5
below) — a combined check of both named module sets together, complementing the
already-merged single-set suites (`apps/server/src/agent/__tests__/pruneOrphans.test.js`,
`apps/server/src/__tests__/adapters.test.js`, `apps/server/src/__tests__/appAdaptersWiring.test.js`).

## Requirement under test

> "Prune the dead backend: delete the `apps/server/src/agent/domain/*` modules and
> `apps/server/src/adapters.js` that the newer reasoning/providers subsystem superseded (keep
> anything still imported)."

## What the code in this worktree actually does

No deletion was made in this worktree (working tree is clean, no diff to review). The
prior verdict, recorded in `docs/product/backend-prune-plan.md` (dated the same day, same HEAD),
is that **the delete set for the two named candidates is empty**: every one of the 9
named files (`adapters.js` + the 8 `agent/domain/*` modules) is still `require()`d by
live, entry-reachable code, so none qualifies as "superseded" — deleting any of them
would break a live feature. The modules the reasoning/providers subsystem *actually*
superseded (`agent/reasoning/reasoningClient.js`, `agent/reasoning/anthropicComposer.js`)
were already deleted in an earlier commit (`1d63481`). This report independently
re-verifies that decision with tests, rather than re-reading the plan doc as truth.

## Acceptance criteria and verdicts

| # | Criterion | Verdict | Evidence |
|---|---|---|---|
| AC1 | Every `agent/domain/*` module (`channels`, `dates`, `enums`, `escalation`, `feedback`, `gate`, `guardrails`, `progress`) is present and required by live (non-test) code | **PASS** | `pruneBackend.test.js` AC1 — asserts the exact 8-file set exists, each is `require`d from `engine.js`/`planner.js`/`index.js`/`export/assembleDailyPlan.js`, and each loads without throwing |
| AC2 | `adapters.js` + `adapters.d.ts` are present and reached only via `payments.js`/`messaging.js`, which `app.js` mounts | **PASS** | `pruneBackend.test.js` AC2 — file-existence + source-text checks of the require edges |
| AC3 | The modules the reasoning/providers subsystem genuinely superseded (`reasoningClient.js`, `anthropicComposer.js`) remain deleted, with zero dangling references anywhere under `src/` | **PASS** | `pruneBackend.test.js` AC3 — confirms both files absent and a recursive scan of `src/` finds no live `require(...)` of either |
| AC4 | `adapters.js` is not required by any file in `agent/reasoning/providers/*` — proving it is a distinct (payments/messaging) seam the reasoning/providers subsystem never touched, so it was correctly excluded from the prune | **PASS** | `pruneBackend.test.js` AC4 — scans every file in `reasoning/providers/` for a require of `./adapters`/`../adapters`; none found |
| AC5 | The whole-app reachability guard (`tools/build-check.js`) reports zero orphans with both named sets present | **PASS** | `pruneBackend.test.js` AC5 — runs `node tools/build-check.js`, asserts `build-check: ok` and no `not reachable` lines |

These 5 tests specifically verify the **combined** decision (both named sets treated as
one requirement). The two sets were already covered individually by tests merged into
this worktree from earlier tracks:

| Prior suite | Covers |
|---|---|
| `apps/server/src/agent/__tests__/pruneOrphans.test.js` (6 tests) | `agent/domain/*` retained + reachable; `reasoningClient.js`/`anthropicComposer.js` deleted; `agent/index.js` public surface; build-check 0 orphans |
| `apps/server/src/__tests__/adapters.test.js` (10 tests) | `adapters.js`'s own exports (`mockProvider`, `paymentProvider`, `outboxSender`, `messageSender`, `render`, `TEMPLATES`) behave correctly in isolation |
| `apps/server/src/__tests__/appAdaptersWiring.test.js` (8 tests) | `app.js → payments.js/messaging.js → adapters.js` is live and reachable; full HTTP round-trip through `/api/checkout`, `/api/refund`, `/api/orders`, `/api/messages`, `/api/outbox` |

All three were re-run in this session (see below) and still pass — confirming the
combined verdict isn't just a fresh assertion but holds across the whole existing suite.

## Regression check

- `npm test` (`node --test "apps/server/src/**/*.test.js" "db/migrations/**/*.test.js"`) —
  **502/502 pass** (497 pre-existing + 5 new in `pruneBackend.test.js`), 0 fail.
- `node tools/build-check.js` — `build-check: ok — all server modules load, the app
  composes, and every src/ module is reachable from the entry`, exit 0, 0 orphans.

## Out of scope / not verified here

- No code was fixed or changed — all 5 new tests passed against the code as found, which
  matches the plan doc's conclusion that the delete set is empty and no changes are
  required.
- No e2e/browser spec was written or run. Per instructions, the app is not served in
  this isolated worktree; this track's requirement (a deletion/reachability decision on
  server modules) has no new user-facing flow for a browser spec to drive, so none was
  needed here.
- Frontend compose/serve (the other two assembly sub-tasks named in the parent
  requirement) are out of this track's file scope and untouched by this report.

---

## STATUS

- **Proven (ran in this session):** `node --test apps/server/src/agent/domain/__tests__/pruneBackend.test.js` → 5/5 pass, verifying AC1–AC5 above. Full suite `npm test` → 502/502 pass, 0 fail. `node tools/build-check.js` → 0 orphans, exit 0. No code changes were needed — the existing "keep everything named, both sets" decision holds under direct test.
- **Unproven:** No server was booted and no browser/e2e check ran in this worktree (out of scope per instructions); frontend compose/serve sub-tasks are untested here.
- **Open questions:** None blocking this track. Whether/when the frontend-compose and serve-frontend sub-tasks land (making `agent/domain/*` and `adapters.js` reachability visible end-to-end at `localhost:3000`) is tracked separately and outside this track's scope.
