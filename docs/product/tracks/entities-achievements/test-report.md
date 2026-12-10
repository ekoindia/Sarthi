# Test Report — Achievements / Progress Events (C2) CRUD Endpoints

**Track:** `track/it1_entities-achievements`
**Scope tested:** `apps/server/src/entities/achievements/**` (auth.js, controller.js, db.js,
enums.js, http.js, index.js, repository.js, rollup.js, server.js, validation.js).
**Test type:** Unit / integration only, against a real SQLite engine (Node's built-in
`node:sqlite`, in-memory or a temp file) and, for `http.test.js`, a real Node
`http.Server` driven with `fetch()`. **No app server was started in this worktree** —
this isolated worktree has no shared app bootstrap, so nothing beyond this module's own
self-contained dev server (`server.js`, unused by tests) exists to run. No e2e/browser
tests were run (none exist for this module yet — see "Out of scope").

**Test files** (all under `apps/server/src/entities/achievements/__tests__/`):
- `repository.test.js`, `rollup.test.js`, `testFixtures.js` — committed by the
  implementer alongside the feature (commit `5e14c63`). Re-run unmodified.
- `controller.test.js`, `http.test.js` — present but **uncommitted** at the start of
  this pass; reviewed line-by-line, one bug found and fixed (see "Fixes made" below),
  then committed as part of this testing pass. These map directly to the numbered
  acceptance criteria.

## How the tests run

No `package.json`/npm project exists yet in this workspace (same situation as the other
four entity tracks), so the suite uses Node 22's built-in `node:sqlite` and `node:test` —
zero install required:

```
node --test "apps/server/src/entities/achievements/__tests__/*.test.js"
```

## Result summary

**33/33 tests pass** (23 pre-existing in repository/rollup + 10 new in controller/http,
1 fixed).

```
1..33
# tests 33
# suites 0
# pass 33
# fail 0
# cancelled 0
# skipped 0
# todo 0
```

## Fixes made during testing

One bug was found and fixed, **in the test file itself, not the implementation**:
`controller.test.js`'s AC3 test ("a value lower than a later-dated record surfaces a
non-blocking warning") had its fixture dates/values in the wrong direction — it created
an earlier-dated, lower-value record after a later-dated, higher-value one, which never
triggers the warning under any reading of the rule. The implementation's
`repository.findLaterLowerValue()` (self-consistently exercised and passing in
`rollup.test.js`'s "findLaterLowerValue surfaces a backward-progress warning candidate")
looks for an existing **later**-dated live record with a **lower** value than the new
one being written — i.e. cumulative progress would have had to fall between the new
row's (earlier) date and the existing (later) date, which is the "progress appears to
have gone backward" case functional-spec §5.4 describes. The test fixture was corrected
to that direction (existing record: today, value 100; new record: 2 days back, value
500) and now passes. No production code (`controller.js`, `repository.js`,
`validation.js`, `auth.js`, `http.js`, `db.js`, `rollup.js`) was changed.

## Acceptance criteria mapped and verified

Source: `docs/specs/functional-spec.md` §5.7 ("Achievements Ingestion" AC1–AC6), cross-referenced
against the wire contract in `docs/specs/api-contract.md` §5. (No `docs/acceptance-criteria.md`
file exists in this repository — the functional spec is the numbered-AC source of truth,
consistent with the other entity tracks' reports.) §5.7's AC1/AC5/AC6 are entity-level and
map directly; AC2/AC3/AC4 are phrased for **CSV bulk upload**, which this module does not
own (see "Out of scope") — tested here as single-record **analogues** against the same
upsert/warning/rejection logic, which is shared by both paths per api-contract §5's closing
note ("every valid row goes through the same upsert-or-supersede logic as a single POST").

| # | Criterion | Verdict | Evidence |
|---|---|---|---|
| AC1 | Recording an Achievement for an Active Monthly Goal immediately updates that Goal's visible progress % and pace status, synchronously. | **PASS** | `controller.test.js` "AC1" — `POST /achievements` for a Goal with `target_value=1000` and a new Achievement `value=400` returns `201` and the Goal row's `progress_value=400`, `progress_pct=40`, `pace_status` is one of the valid enum values, read back in the same call/transaction (no polling/delay). |
| AC2 (analogue) | Re-submitting the same natural key (`goal_id`/`goal_code`, `as_of_date`) with a different value overwrites in place; no duplicate record. | **PASS** (single-record path) | `controller.test.js` "AC2 analogue" — `POST` then re-`POST` with the same `(goal_id, occurred_on)` returns `201` then `200` with the same `id` and the new value; `SELECT COUNT(*)` confirms exactly one row. Also independently verified at the repository layer (`repository.test.js` "upsert: re-posting the same (goal_id, occurred_on) updates in place, does not sum") and over real HTTP (`http.test.js`). The CSV-specific half of AC2 (pre-commit diff preview) is bulk-upload UI/pipeline territory, out of scope here. |
| AC3 (analogue) | A value lower than an existing later-dated record for the same Goal is not silently committed — flagged with a visible warning. | **PASS** (single-record path, non-blocking warning) | `controller.test.js` "AC3" (fixed, see above) — `POST` still returns `201` (this module treats it as a non-blocking warning, matching "requires explicit confirmation in the **bulk pre-commit** step" being a bulk-only UX; the single-record API surfaces the same signal via a `warning` field on the response body instead) whose text matches `/progress appears to have gone backward/`, naming the conflicting later date/value. Confirmed at the repository layer too (`repository.test.js` "findLaterLowerValue surfaces a backward-progress warning candidate"). |
| AC4 (analogue) | Attempting to record an Achievement for a Goal in a terminal/non-open status (Achieved/Expired/Cancelled) is rejected with a clear error, not silently ignored. | **PASS** (single-record path) | `controller.test.js` "AC4 analogue" — `POST` against a Goal with `status: 'achieved'` returns `422 validation_error` naming the Goal's status. The bulk-upload variant of this same rule is independently covered in `apps/server/src/bulk/__tests__/progressEvent.test.js` "AC4: bulk-uploading an Achievement for a terminal Goal is rejected, not silently ignored" (a different track/module, confirmed present, not re-tested here). |
| AC5 | A Business Admin cannot invoke the Historical Correction path; only a Platform Operator can, and every correction is separately audit-logged with a mandatory reason. | **PASS** | `controller.test.js` "AC5" and `http.test.js` "…corrections is operator-only…" — a `business_admin` (including one scoped to the record's own Business) gets `403` on `POST /achievements/{id}/corrections`; an `operator` call succeeds (`201`), returns `superseded_event`/`new_event`/`correction_log_id`, and the original row is marked `superseded_at` (never overwritten in place — confirmed by a follow-up `GET` in `http.test.js`). `repository.test.js` "correct: supersedes the old row, inserts a new corrected row, and writes an audit log entry" confirms the `progress_event_correction_log` row itself, including the mandatory `reason`. `validation.validateCorrection` rejects a missing `reason` (exercised transitively — `correct()` calls it before writing). |
| AC6 | The Goal's "why" context (most recently recorded Achievement, including corrections) is always current. | **PASS** | `rollup.test.js` "recomputeGoalRollup: end-to-end against a real goal row" and "…only aggregates live (non-superseded) events in the current period" — every write recomputes the Goal's rollup columns synchronously in the same transaction, and superseded (pre-correction) rows are excluded from the live aggregate, so a `GET`/rollup read always reflects the latest live/corrected value, never a stale or double-counted one. |

### Supporting wire-contract checks (`docs/specs/api-contract.md` §5 and §0, beyond the numbered ACs)

| Check | Verdict | Evidence |
|---|---|---|
| No `DELETE` — `progress_event` is append-only; `DELETE` is `405` | **PASS** | `http.test.js` — `DELETE /achievements/{id}` over real HTTP returns `405`. |
| `PATCH` on a closed-period row is `409 period_closed`, naming `/corrections` as the alternative; value unchanged | **PASS** | `controller.test.js` "PATCH on a closed-period Achievement is 409 period_closed" — confirmed unchanged via a follow-up `GET`. |
| `PATCH` on an open-period row succeeds and recomputes the rollup; `goal_id`/`occurred_on` are immutable record identity (`422` if present in the PATCH body) | **PASS** | `controller.test.js` "PATCH on an open-period Achievement succeeds; goal_id/occurred_on are immutable". |
| `/corrections` on an already-superseded row is `409`; attempting `/corrections` on a still-open record is `409 period_open` (must use `PATCH` instead) | **PASS** | `controller.test.js` "correction: already-superseded row is 409; correcting a still-open record is rejected". |
| Tenant scoping (§0.2): cross-tenant `goal_id` on create is `404` (existence hidden); own-Goal + mismatched `business_id` body is `403` (pin never silently overridden); cross-tenant `GET` is `404` | **PASS** | `controller.test.js` "tenant scoping…" and `http.test.js` "401 no auth, 404 cross-tenant goal, 403 own-Goal + mismatched business_id…". |
| List requires explicit `business_id`/`business_ids` scoping for an Operator (no unscoped list); implicit pin for a Business Admin | **PASS** | `controller.test.js` "list: operator must pass business scoping…" — unscoped Operator list is `400`; scoped Operator and implicit Admin lists both return the correct row count. Filtering by business/goal/micro_entrepreneur/date range plus stable-cursor pagination independently verified in `repository.test.js`. |
| Exactly one of `goal_id`/`goal_ref` required (§0.3) — both or neither is `422` | **PASS** | `controller.test.js` "exactly-one-of goal_id/goal_ref". |
| Unauthenticated request is `401` on every route (list/get/create/patch/correct) | **PASS** | `controller.test.js` "unauthenticated calls are 401" and `http.test.js` "401 no auth". |
| Real HTTP round-trip: JSON body parsing, query parsing, routing, status codes | **PASS** | `http.test.js`, all 3 tests — boots a real `http.Server`, drives it with `fetch()`. |

## Out of scope for this track (by design, not a hidden gap)

Per the requirement that split this work into 5 parallel per-entity tracks, this track
owns **only** `apps/server/src/entities/achievements/`. The following are consequently
untestable or not re-tested here:

- **Bulk upload** (`POST /achievements/bulk-upload`, the CSV-specific halves of AC2/AC3/AC4)
  — owned by `apps/server/src/bulk/` (a separate track, already merged). Confirmed present via
  `apps/server/src/bulk/domain/entities/progressEvent.js` and
  `apps/server/src/bulk/__tests__/progressEvent.test.js`, which independently covers the
  per-row upsert/warning/rejection rules at the CSV layer; not duplicated here.
- **Agent planning "why" consumption** — this module guarantees the Goal rollup and
  latest-Achievement data is correct and current (AC6); whether the planning engine
  actually reads it is that engine's own test suite's responsibility.
- **Shared app bootstrap / real session auth** — this module assumes `req.auth` is
  already resolved upstream (documented in `auth.js`); `server.js` is a standalone dev
  launcher with a trivial `X-Auth`-style header reader, not production auth.
- **e2e/browser tests** — no UI exists yet and no assembled app runs in this worktree,
  so none were written; Playwright specs for the Achievements flows should be added once
  a UI and shared app bootstrap exist to drive them.

---

**Proven:** `node --test` ran all 33 unit/integration tests (23 pre-existing +
10 reviewed/fixed in this pass) against real `node:sqlite` databases and a real
`http.Server`; all 33 pass after fixing one test-fixture bug (not a production-code bug).
This confirms AC1, AC5, AC6, and the single-record analogues of AC2/AC3/AC4 for the
Achievements CRUD module as committed, plus the full set of wire-contract details in
api-contract.md §5 (no-DELETE, period-closed PATCH gating, correction supersede
semantics, tenant scoping, required-scoping on list, exactly-one-of ref addressing,
401/403/404/409/422 discipline).

**Unproven:**
- The CSV-specific presentation of AC2/AC3/AC4 (pre-commit diff preview UI, warning
  badge UI) — that's a bulk-upload/UI concern, not this module's.
- AC5's "…and is logged" clause beyond the `progress_event_correction_log` row itself —
  no broader platform audit-log/event system exists to verify against.
- Everything that depends on a real authentication/session layer, a shared app
  bootstrap, or a UI — none of that exists in this isolated worktree.

**Open questions:** None new beyond what the `entities-businesses`/`entities-micro-entrepren`
tracks already flagged about the eventual shared app bootstrap and auth layer.
