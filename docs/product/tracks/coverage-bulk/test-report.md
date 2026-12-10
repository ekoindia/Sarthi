# Test Report — Coverage: Bulk import/export (Tester verification)

**Scope:** independently verify the work landed in commit `99aa670` ("close CC2/CC4
coverage gaps in bulk import/export") against `docs/specs/functional-spec.md` §10's
cross-cutting acceptance criteria CC2 and CC4, and `docs/specs/coverage-completion-plan.md`'s
C14 row, for `apps/server/src/bulk/**` — the platform's shared bulk-upload/-export library.

**Method:** read `docs/specs/functional-spec.md` §10, `docs/specs/coverage-completion-plan.md`,
and every production file under `apps/server/src/bulk/` (importBatch.js, businessScope.js,
failedRowsExport.js, diff.js, the five `domain/entities/*.js` validators). Re-read the
existing tests added by the prior commit rather than assuming they're correct, grepped
the whole `apps/server/src/entities/` tree for anything that actually calls into
`apps/server/src/bulk`, then added new tests that exercise a real SQLite-backed commit path
(not just the pure-function `validateRow` unit tests already present), ran the full
suite once as a baseline, and re-ran after the new tests were added.

---

## Results by criterion

### CC2 — "No bulk upload across any of the five capabilities ever partially commits a row — each row fully commits or is fully rejected, never partially-applied"

**Unit level (all five entity types: business, micro_entrepreneur, product_activity, goal, progress_event) — PASS.**
`buildImportBatch()` (`apps/server/src/bulk/importBatch.js`) validates every row independently
via each entity module's `validateRow()` and never mutates shared state across rows
(confirmed by reading the function — `results = rows.map(...)`, no early return, no
shared accumulator besides the goal-specific in-batch duplicate-active-Goal check,
which only ever *flips a row from valid to invalid*, never causes cross-row commits).
`apps/server/src/bulk/__tests__/importBatch.test.js` (`AC3: a file with some invalid rows
commits the valid ones and reports the rest per-row, not all-or-nothing`) proves this
at the staging level for `business`; the prior commit's `businessScope.test.js` and
`failedRowsExport.test.js` correctly extended direct coverage of the two previously
zero-coverage helpers (`checkBusinessRefMatchesScope`, `exportFailedRowsCsv`) — verified
by re-reading both against their production code; they hold, no changes needed.

**Integration/persistence level — PASS for `product_activity`, the only entity type with
a reachable commit path; unreachable (confirmed structural gap, not just untested) for
the other four.**

Grepped the whole `apps/server/src/entities/` tree: `grep -rln "require('../../bulk')"
apps/server/src/entities/*/*.js` returns exactly one file —
`apps/server/src/entities/products/service.js`. Businesses, Goals, Micro-entrepreneurs, and
Achievements have **no** bulk-upload route or service function that calls into
`apps/server/src/bulk` at all (confirmed no `bulk` require in any of their `service.js` /
`routes.js` / `router.js` / `http.js`; `achievements/http.js:18` even comments
"bulk-upload staging by `apps/server/src/bulk/**`" without ever wiring to it). So for those
four entity types, CC2 is provable only at the `validateRow` unit level shown above —
there is no persistence layer to prove "never partially applied" against, because
nothing ever writes their bulk-staged rows to a table. This is the same root cause
`docs/specs/coverage-completion-plan.md`'s C14 names, and closing it fully requires adding an
HTTP route + service + repository-level commit path for each of those four entities —
a feature-wiring task, out of this track's test-only scope (`apps/server/src/bulk/__tests__/`).

For `product_activity`, the one entity type that **is** wired end-to-end
(`apps/server/src/entities/products/service.js#commitImportBatch` →
`apps/server/src/entities/products/repository.js#upsert`, mounted on the running app via
`apps/server/src/productsAdapter.js` → `apps/server/src/app.js`), added new independent coverage
(not a re-run of the implementer's own `apps/server/src/entities/products/__tests__/
service.test.js`, which already covers the "invalid rows don't block valid ones"
happy path but does not check the DB table directly or name CC2/CC4 explicitly):

- `apps/server/src/bulk/__tests__/endToEndCommit.test.js`
  - `CC2: a mixed valid/invalid file, committed end-to-end through the real DB, leaves
    invalid rows out of product_activity entirely — never a half-written row` — stages
    a 3-row file (2 valid, 1 invalid `kind`) through the real `openDb(':memory:')`
    SQLite database (migrations applied), commits it, and asserts directly against
    `SELECT * FROM product_activity WHERE external_ref = 'P2'` that the invalid row
    left **zero** trace in the table, not just that the API response omitted it.
    **PASSES.**
  - Confirmed `repository.js#upsert()` performs exactly one `INSERT` or one `UPDATE`
    statement per row (single `db.prepare(...).run()` call, no multi-statement write
    split across two calls) — so a mid-row crash cannot leave a half-populated row for
    this entity type either; this is a structural read of the code, not just an
    assumption.

### CC4 — "Business scoping is enforced identically across manual UI, bulk uploads, dashboard views, and the plan review queue"

**Unit level — PASS** for all four non-Business entity types. Each of
`goal.js`, `microEntrepreneur.js`, `productActivity.js`, `progressEvent.js` calls
`checkBusinessRefMatchesScope` before any other validation (confirmed by
`grep -n checkBusinessRefMatchesScope apps/server/src/bulk/domain/entities/*.js`), and each
has its own `'business_ref column, if present, must match the upload scope'` test
(re-read all four; each is correct — a mismatched `business_ref` produces a per-row
`invalid` result, never a file-level rejection, matching functional-spec §2.1). Business
uploads are correctly exempt (`business_ref` scoping doesn't apply to the entity that
defines Businesses themselves — confirmed via `importBatch.js`'s own comment, "ignored
for entityType='business'").

**Integration level — PASS for `product_activity`** (added, not previously covered by
name): `endToEndCommit.test.js`'s two new CC4 tests prove (a) a `business_ref` column
naming a different, real Business is rejected per-row while a same-file, correctly
scoped row still commits, verified against the real DB with two real Business rows so
the check can't accidentally no-op on a missing `businessExternalRef`; and (b) the
service-layer entry point the running app actually calls
(`service.startBulkUpload`) itself rejects (403) a Business Admin staging a file with a
different Business's id in `businessIdField` — i.e., CC4 holds both at the per-row
`business_ref` check *and* at the upload-scope-selection step, for the one reachable
path. Unreachable (same reason as CC2) for the other four entity types beyond the
existing unit-level coverage.

---

## Full-suite run

```
npm test
...
# tests 468
# pass 466
# fail 2
```

The 2 failures are pre-existing and out of this track's scope — unrelated to
`apps/server/src/bulk/`:
- `migration files are numbered and sorted 0001, 0002, 0003, 0004` (`db/migrations/tests/`)
  — fails because a 5th migration (`0005_app_settings.sql`) now exists; a stale test
  name/assertion from an earlier migration count, owned by the `db-schema`/settings
  tracks.
- `CC3: deactivating a Micro-entrepreneur with active dependent Goals requires
  confirmation and does not delete on the first call` (`apps/server/src/entities/
  microEntrepreneurs/__tests__/deactivationConfirmation.test.js`) — a known, previously
  documented gap (`docs/product/tracks/coverage-achievements-mi/test-report.md`) owned by that
  track, left failing and unweakened per that report's own record.

Both were confirmed pre-existing (present before this session's new test file was
added) and neither touches `apps/server/src/bulk/`.

---

**STATUS**

- **Proven:** Ran `npm test` (full suite, 466/468 passing, the 2 failures pre-existing
  and out-of-scope as documented above) both before and after adding
  `apps/server/src/bulk/__tests__/endToEndCommit.test.js`. All 3 new tests pass, exercising a
  real SQLite-backed commit (not a mock), and independently confirm CC2 and CC4 hold for
  the one bulk-upload entity type (`product_activity`) that is actually reachable from
  the running app. Re-read every existing test in `apps/server/src/bulk/__tests__/` against
  its production code and confirmed the prior commit's CC2/CC4 unit-level claims for all
  five entity types are correct and unweakened.
- **Unproven:** CC2 and CC4 for `business`, `micro_entrepreneur`, `goal`, and
  `progress_event` bulk uploads beyond the `validateRow` unit level — no HTTP route or
  service/repository commit path exists for these four entity types
  (`grep -rln "require('../../bulk')" apps/server/src/entities/*/*.js` returns only
  `products/service.js`), so there is no persistence layer to test an end-to-end
  guarantee against. This is a real, structural gap matching
  `docs/specs/coverage-completion-plan.md`'s C14 and requires adding a bulk-upload
  route/service/repository for each of those four entities — feature work, out of this
  test-only track's scope (`apps/server/src/bulk/__tests__/`). No e2e/browser spec was
  written for this reason: the four unwired entity types have no UI trigger to drive
  yet, and the one reachable entity (`product_activity`)'s bulk-upload UI is already
  owned by, and tested under, the Products/Activities track
  (`apps/server/src/entities/products/__tests__/`), not this one.
- **Open questions:** None blocking. Whether `product_activity`'s existing end-to-end
  coverage should be considered sufficient to mark C14 fully closed, or whether the
  Verify gate's C14 requires all five entity types wired, is a scoping call for
  Architecture — the coverage-completion-plan's own C14 row names "bulk-upload" singular
  without specifying which entity type(s) constitute closure.
