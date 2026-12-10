# Test report — Products/Activities CRUD (entities-products track)

**Scope:** `apps/server/src/entities/products/` — manual CRUD + bulk-upload for the
ProductActivity entity, per `docs/specs/api-contract.md` §3 (and the §0 conventions it pulls
in: §0.2 tenant scoping, §0.3 by-ref addressing, §0.4 pagination, §0.5 filtering, §0.6
errors, §0.7 JSON Merge Patch, §0.9 idempotency, §6 shared bulk-upload mechanics).

**Note on source of acceptance criteria:** no `docs/acceptance-criteria.md` exists in
this repo. The numbered criteria below (AC1–AC10) are extracted verbatim from
`docs/specs/api-contract.md` §3/§0 and numbered here for traceability, since that document is
the authoritative spec for this endpoint group.

**How this was tested:** unit/integration tests only, run directly against the service
layer (`service.js`) and the SQL repository (`repository.js`) with a real in-memory
SQLite DB (`node:sqlite`), plus HTTP-shape route tests via a small Express-compatible
fake router. No live server was started and no e2e/browser test was run in this
worktree — per instructions, this is a headless environment and e2e specs are the
post-merge Verify step's job. No e2e spec was needed for this pass; the existing
`__tests__/routes.test.js` (written by the implementer) already covers the HTTP-shape
layer that a Playwright spec would otherwise re-verify at the wire level.

**Test files:**
- `apps/server/src/entities/products/__tests__/acceptance.test.js` — **new, written this
  pass** — one test (or small group) per numbered AC below.
- `apps/server/src/entities/products/__tests__/{service,repository,routes,validation}.test.js`
  — pre-existing (implementer-authored), re-run as part of this verification pass; not
  modified.

**Run command:** `cd apps/server/src/entities/products && node --test __tests__/*.test.js`

**Result:** `53 pass, 0 fail` (11 new acceptance tests + 42 pre-existing tests).

---

## Acceptance criteria → verdict

| # | Criterion (api-contract.md §) | Test | Verdict |
|---|---|---|---|
| AC1 | List is cursor-paginated with an **exact** `total_count` (§0.4) | `acceptance.test.js` — "list is cursor-paginated and total_count is exact across pages" | **PASS** |
| AC2 | List filters (`kind`, `is_active`, `default_metric`, `q`) are AND-combined (§0.5) | `acceptance.test.js` — "kind, is_active, default_metric and q filters AND-combine" | **PASS** |
| AC3 | `GET /{id}` returns the full object; unknown/out-of-scope id → 404 (§0.6) | `acceptance.test.js` — "get by id 404s for an unknown id and for an id outside tenant scope" | **PASS** |
| AC4 | `GET /by-ref/{external_ref}` resolves within the caller's Business, same tenant scoping as by-id (§0.3) | `acceptance.test.js` — "get by-ref resolves within the caller Business and 404s cross-tenant" | **PASS** |
| AC5 | Strict create: required fields enforced (422); duplicate `external_ref` in-Business → 409 (§0.9) | `acceptance.test.js` — "create requires ...and 409s on duplicate ref" | **PASS** |
| AC6 | `PATCH` is JSON Merge Patch — omitted unchanged, `null` clears nullable field, `kind` immutable → 422 (§0.7, §3) | `acceptance.test.js` — "PATCH leaves omitted fields unchanged, null clears description, kind is immutable" | **PASS** |
| AC7 | `DELETE` soft-deletes (`is_active→false`, `deleted_at` set); row disappears from list/get (§3) | `acceptance.test.js` — "DELETE sets is_active=false, deleted_at, and the row is gone from list/get" | **PASS** |
| AC8 | Multi-tenant scoping: admin pinned to own Business (403 on mismatch); operator has no unscoped list, `business_ids=all` expands server-side (§0.2) | `acceptance.test.js` — "business_admin write with a mismatched business_id is 403" + "operator list requires an explicit business_id/business_ids; business_ids=all expands server-side" | **PASS** |
| AC9 | `Idempotency-Key` replays verbatim on retry; same key + different body → 409 (§0.9) | `acceptance.test.js` — "Idempotency-Key replays the same response; same key + different body is 409" | **PASS** |
| AC10 | Bulk-upload: stage → per-row valid/invalid review → commit upserts on `external_ref`; partial failure reported per row (§3, §6) | `acceptance.test.js` — "bulk upload stages, reports per-row status, and commit upserts on external_ref" | **PASS** |

All 10 criteria: **PASS**.

## Notes / things verified beyond the AC table (already covered by the pre-existing suite, re-run here, not re-authored)

- Idempotent replay does not create a second row; same-key/different-body conflict.
- Kind-immutability also enforced at bulk-upload commit time (a re-upload changing
  `kind` fails per-row validation, not a silent overwrite).
- A Business Admin cannot bulk-upload against another Business's `business_id`.
- Discarding an import batch is a no-op once already committed (not an error).
- `validateCreate`/`validatePatch` field-level edge cases (name length bounds, enum
  rejection, description clearing).

## Bugs found

None in the implementation. Two bugs were found and fixed in the **new test file**
during authoring (not the implementation under test):
- An AC2 filter test initially soft-deleted a row to represent "inactive," which
  correctly removed it from every list result (soft-delete is filtered at the SQL
  layer regardless of the `is_active` query param) — rewritten to create the row with
  `is_active: false` directly instead, so the `is_active` filter itself is exercised.
- An AC5 required-field test omitted `name` from the request body but the expected
  field-error list didn't include it — corrected the expectation.

## Out of scope for this track (not tested here)

- The cross-track rule that an inactive ProductActivity blocks *new* Goal creation
  against it (api-contract §3, last paragraph) — this depends on the Goals track's
  create-time validation, which lives in a different entity folder and is not part of
  this track's scope.
- End-to-end/browser verification of the HTTP routes against a running server — no
  server is started in this worktree; `routes.test.js` covers the HTTP-shape contract
  via a fake router, and full e2e is the post-merge Verify step's responsibility.

---

**STATUS**
- **Proven:** All 10 numbered acceptance criteria for Products/Activities CRUD (derived
  from `docs/specs/api-contract.md` §3/§0) pass under unit/integration tests run against the
  service layer and a real in-memory SQLite DB. Full suite (53 tests: 11 new + 42
  pre-existing) run via `node --test` and confirmed green in this worktree just before
  this report was written.
- **Unproven:** No live HTTP server was started and no request was sent over a real
  socket; no browser/e2e test was executed (out of scope for this environment per
  instructions). Behavior under concurrent/parallel writes (e.g. two simultaneous
  creates racing on the same `external_ref`) was not tested — the current
  `findByExternalRef`-then-`insert` check in `createProduct` is not atomic and could
  race under real concurrent load; this is a correctness note for the merge step, not
  something this test pass could exercise meaningfully against a single-threaded
  in-process SQLite connection.
- **Open questions:** None specific to this track's numbered criteria. The
  cross-track Goal-blocking behavior noted above depends on work outside this folder's
  scope and should be verified once the Goals track is merged.
