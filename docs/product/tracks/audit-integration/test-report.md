# Test report — user/role/permission change recorder (`apps/server/src/users/`)

Scope of this track: `apps/server/src/users/` only (`recorder.js` + `index.js`) — the module that
composes M1 (create)/M2/M3 (deactivate/reactivate) audit records and calls the already-built
`apps/server/src/audit` writer. Per the module's own header comments and
`docs/product/audit-trail-prd.md`, wiring this recorder into `entities/users/repository.js`'s two DML
sites and mounting the read endpoint into `app.js` is a separate assembly step **not** part of
this track's file scope — so ACs that depend on that wiring (AC4, AC6–AC9, AC12's "run live
against a running instance") are **not testable from this module** and are out of scope here.
No server was started in this worktree (per instructions); all tests are unit/integration
against an in-memory SQLite DB with the real migrations applied.

Test files:
- `apps/server/src/users/__tests__/recorder.test.js` (pre-existing, written by the implementer — reviewed and re-run, not modified)
- `apps/server/src/users/__tests__/recorder.additional.test.js` (added this pass — independent tester coverage)

Command: `npm test` (full repo suite, 651 tests) and `node --test "apps/server/src/users/**/*.test.js"` (15 tests, this module only).

## Results by acceptance criterion (`docs/product/audit-trail-prd.md` §7)

| AC | Description | Verdict | Evidence |
|---|---|---|---|
| AC1 | Create is captured (actor, entity, action=create, old=null, new=role+active, timestamp≈now) | **PASS** | `recorder.test.js`: "recordCreate writes one row with action=create..."; `recorder.additional.test.js`: "created_at is a real epoch-ms timestamp close to call time" |
| AC2 | Deactivate is captured (old=active, new=deactivated) | **PASS** | `recorder.test.js`: "recordStatusChange(active -> deactivated) writes action=deactivate..."; `recorder.additional.test.js`: "created_at reflects call time" |
| AC3 | Reactivate is captured, symmetric to AC2 | **PASS** | `recorder.test.js`: "recordStatusChange(deactivated -> active) writes action=reactivate..." |
| AC4 | Refused mutations (422/404/409 last_admin) produce zero records | **NOT TESTABLE HERE** | This module only records what it's told to; the decision to *not* call it on a refused mutation lives in `entities/users/repository.js`, which is out of this track's file scope (not yet wired — confirmed by `grep -n "recordCreate\|recordStatusChange" apps/server/src/entities/users/repository.js` returning nothing). Must be verified once assembly wiring lands. |
| AC5 | No credential leakage across AC1–AC3 | **PASS** | `recorder.test.js`: "recordCreate never includes a password/hash field even if the caller tries to pass one"; `recorder.additional.test.js`: "recordCreate always writes exactly the {role, status} keys, regardless of extra caller fields" |
| AC6 | Endpoint is admin-only | **OUT OF SCOPE** | Belongs to the read API (`apps/server/src/audit`), not this module. Endpoint is not yet mounted in `app.js`. |
| AC7 | Endpoint is read-only | **OUT OF SCOPE** | Same as AC6. |
| AC8 | Filtering AND-combines | **OUT OF SCOPE** | Same as AC6 — a read-API concern, already covered by `apps/server/src/audit/__tests__` per the audit-core track's own report. |
| AC9 | Pagination matches convention | **OUT OF SCOPE** | Same as AC6. |
| AC10 | Immutability — no UPDATE/DELETE targets the audit table anywhere in the diff | **PASS** (module scope) | `recorder.additional.test.js`: "neither recorder.js nor index.js contains an UPDATE or DELETE statement" (automated code-inspection check) + "two recordStatusChange calls for the same user produce two rows, not one overwritten row". The table-level guarantee (triggers rejecting UPDATE/DELETE at the engine layer) is covered by the audit-migration track's own tests, not re-verified here. |
| AC11 | Atomicity — mutation + audit write commit/rollback together | **PASS** | `recorder.test.js`: three atomicity tests replicating the real BEGIN/mutation/COMMIT-or-ROLLBACK shape against the real (unmodified) `entities/users/repository.js` and `password.js` — commit path, mid-transaction rollback, and recorder-throws-mid-transaction all verified to keep the user row and audit row in lockstep. |
| AC12 | No regression — full existing suites pass, run live | **PARTIAL** | Ran the full repo suite (`npm test`, 651 tests): 648 pass, 3 fail. All 3 failures pre-date this track's commit (confirmed via `git log` on the failing test files, both from earlier merged tracks) and are unrelated to `apps/server/src/users/`: two are `tools/build-check.js` orphan-reachability failures caused by the audit endpoint not yet being mounted in `app.js`, one is a stale `entities/businesses/auditLog.test.js` assertion that no audit table exists (now false since migration 0008 landed). Neither touches this module. The "run live against a running instance" half of AC12 (Team UI journeys J1–J4) was **not run** — no server/browser in this isolated worktree per instructions; defer to the post-merge e2e Verify step. |
| AC13 | No UI shipped | **PASS** | `git show --stat` on the track's commit (`f4e7c36`) shows only `apps/server/src/users/*` — no `apps/web/` files. |

## Module-level checks added this pass (`recorder.additional.test.js`)

1. `users/index` re-exports exactly `recordCreate`/`recordStatusChange`, nothing else.
2. `created_at` on both `recordCreate` and `recordStatusChange` rows is a real epoch-ms value generated at call time (not caller-suppliable) — direct evidence for the "timestamp ≈ the request time" clause of AC1/AC2.
3. Automated code-inspection test that `recorder.js`/`index.js` contain no `UPDATE`/`DELETE` statement (AC10, module scope).
4. Repeated status-change calls append two distinct rows rather than mutating one (immutability from the caller's observable behavior).
5. `changes` always contains exactly `{role, status}` keys even when the caller passes extraneous fields like `email`/`apiToken`.

## Summary

- **15/15** tests pass for `apps/server/src/users/` (9 pre-existing + 6 added).
- **648/651** pass repo-wide; the 3 failures are pre-existing and outside this track's scope (see AC12 row above).
- In-scope ACs for this module — **AC1, AC2, AC3, AC5, AC10, AC11, AC13 — all PASS.**
- Out-of-scope-for-this-module ACs — **AC4, AC6, AC7, AC8, AC9** depend on the assembly-step wiring (repository.js call sites + app.js endpoint mount) that this track deliberately does not include; they need re-verification once that wiring lands.
- **AC12** partially verified (unit/integration only); the live/e2e half is deferred to the post-merge Verify step, consistent with this run's "no server, no browser tests" constraint.

## STATUS

**Proven:** `apps/server/src/users/recorder.js` and `index.js` correctly produce audit records for
create/deactivate/reactivate (AC1–AC3), never leak credential material (AC5), are immutable by
construction at the module level (AC10), are atomic with the caller's transaction (AC11), and
ship no UI (AC13) — all verified by running 15 real unit/integration tests against an in-memory
SQLite DB with the actual numbered migrations (0001–0008) applied. The full repo suite
(651 tests) was run once; 648 pass, and the 3 pre-existing failures were independently traced
to unrelated, already-merged tracks (unwired audit endpoint, stale schema-absence test).

**Unproven:** AC4 (refused mutations produce no record) and AC6–AC9 (admin-only, read-only,
filtering, pagination) cannot be exercised from this module — they require the
`entities/users/repository.js` call-site wiring and `app.js` endpoint mount, which are out of
this track's file scope and not yet present in this worktree. The live-instance half of AC12
(Team UI journeys J1–J4) was not run — no server or browser was started in this isolated
worktree, per instructions.

**Open questions:** none for this module's own scope. For the overall feature: confirm the
assembly step (wiring `recordCreate`/`recordStatusChange` into `entities/users/repository.js`
and mounting `GET /api/v1/audit-log` in `app.js`) is scheduled, since AC4/AC6–AC9/AC12(live)
all depend on it and none of it exists in the codebase yet.
