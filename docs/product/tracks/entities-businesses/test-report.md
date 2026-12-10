# Test Report — Businesses (C2) CRUD Endpoints

**Track:** `track/it1_entities-businesses`
**Scope tested:** `apps/server/src/entities/businesses/**` (auth.js, controller.js, db.js,
enums.js, http.js, index.js, repository.js, server.js, validation.js).
**Test type:** Unit / integration only, against a real SQLite engine (Node's built-in
`node:sqlite`, in-memory or temp-file) and, for `http.test.js`, a real Node `http.Server`
driven with `fetch()`. **No app server was started in this worktree** — this isolated
worktree has no shared app bootstrap yet, so nothing beyond this module's own
self-contained dev server (`server.js`, unused by tests) exists to run. No e2e/browser
tests were run or written; see "Out of scope" below for why one isn't needed yet.
**Test files:**
- `apps/server/src/entities/businesses/__tests__/controller.test.js`,
  `repository.test.js`, `validation.test.js`, `http.test.js` — pre-existing, written by
  the implementer alongside the feature (commit `b35a205`). Reviewed and re-run as part
  of this pass; unmodified.
- `apps/server/src/entities/businesses/__tests__/acceptance.test.js` — **new, written by the
  Tester role**, independent of the implementer's tests, mapping directly to the
  numbered acceptance criteria below.

## How the tests run

No `package.json`/npm project exists yet in this workspace (same situation as the
`db-schema` track), so the suite uses Node 22's built-in `node:sqlite` and `node:test` —
zero install required:

```
node --test "apps/server/src/entities/businesses/__tests__/*.test.js"
```

## Result summary

**40/40 tests pass** (29 pre-existing + 11 new).

```
1..40
# tests 40
# suites 0
# pass 40
# fail 0
# cancelled 0
# skipped 0
# todo 0
```

## Acceptance criteria mapped and verified

Source: `docs/specs/functional-spec.md` §1.6 ("Businesses" AC1–AC6) and §10 (cross-cutting
CC1–CC5), cross-referenced against the wire contract in `docs/specs/api-contract.md` §1. (No
`docs/acceptance-criteria.md` file exists in this repository — the functional spec is
the numbered-AC source of truth, consistent with how the `db-schema` and `agent-engine`
tracks' test reports cite it.)

| # | Criterion | Verdict | Evidence |
|---|---|---|---|
| AC1 | Operator creates a Business with all required fields; it appears in the list, status `active`, within the same session. | **PASS** | `acceptance.test.js` "AC1" — creates with every field populated, confirms `status: 'active'` on the create response, the list response, and a follow-up `GET /{id}`. |
| AC2 | A Business Admin cannot create, edit identity fields of, or deactivate any Business (including their own) — permission error every time. | **PASS** (permission checks); **UNVERIFIABLE** (the "…and is logged" clause) | `acceptance.test.js` "AC2" — 403 on create, 403 on PATCH of each of the five identity fields (`name`, `status`, `default_currency`, `default_timezone`, `default_locale`) individually, 403 on archive attempt, and confirms no side effect occurred. No audit-log/event system exists anywhere in this module (`grep` for logging calls found none besides a dev-server `console.log`), so the "is logged" half of AC2 cannot be exercised — flagged as a gap, not silently assumed. |
| AC3 | Bulk CSV upload with 5/100 invalid rows commits the 95 valid rows and returns a per-row error list. | **FAIL — not implemented** | `acceptance.test.js` "AC3/AC4" — `POST /businesses/bulk-upload` has no dedicated route in `http.js`; the path segment after `/businesses/` is treated as a resource `{id}` ("bulk-upload"), and `POST` on an `{id}` path returns `405`, proving no bulk-import handler exists. This is expected for this track (see "Out of scope" below) but is a real, currently-unmet acceptance criterion for the Businesses capability as a whole. |
| AC4 | Re-uploading a CSV with an existing `business_code` upserts by that key instead of duplicating. | **FAIL — not implemented** | Same evidence as AC3 — no bulk-upload endpoint exists to upsert against. |
| AC5 | Excluding `call` from `default_channels_allowed` prevents the agent from ever selecting Call for that Business's partners. | **N/A to this module** (persistence half **PASS**) | `acceptance.test.js` "AC5" — this module's only obligation is to persist/return the field faithfully, verified by round-tripping a Business created with `call` excluded through create and get. The *enforcement* half of AC5 is agent-planning behavior owned by a different track/module that does not exist in this worktree, so it cannot be tested here. |
| AC6 | Deactivating a Business surfaces an accurate dependent-count confirmation, archives on confirm, excludes it from future planning, and preserves historical data. | **PASS** | `acceptance.test.js` "AC6" (×3 tests) — preview with real dependent rows returns `{ micro_entrepreneurs: 1, goals: 1 }` (not just the implementer's 0/0 case), confirms the Business is still `active` before confirmation, archives correctly on `confirm=true`, re-archiving an already-archived Business is idempotent (no error), and the archived record's fields remain fully readable (nothing is deleted). Reactivation (functional-spec §1.5) via `PATCH { status: 'active' }` also verified. |

### Cross-cutting criteria (§10) applicable to this entity

| # | Criterion | Verdict | Evidence |
|---|---|---|---|
| CC1 | Every create/edit/deactivate records who performed it and when, visible on the object. | **PASS** | `acceptance.test.js` "CC1" — distinct actors for create/edit/archive; `created_by` stays fixed across edits while `updated_by`/`updated_at` change each time, all visible on the returned object. |
| CC2 | No bulk upload ever partially commits a row. | **N/A** | No bulk upload exists in this module (see AC3/AC4) — nothing to verify yet. |
| CC3 | Deactivating an object with dependents always surfaces a dependent-count confirmation first. | **PASS** | Covered by AC6's non-zero-dependent test above (stronger than the implementer's existing 0/0-dependent case). |
| CC4 | Business-scoping is enforced identically everywhere, never UI-only/bypassable. | **PASS** | `acceptance.test.js` "CC4" — a Business Admin cannot widen their list via `business_id`/`business_ids` query params (server-side pin wins); `GET`/`DELETE` on another Business's id are correctly not-found/forbidden, matching the create/patch checks in AC2 (no inconsistency between endpoints). |
| CC5 | Dashboard/queue/export status consistency at export time. | **N/A** | No dashboard, queue, or export exists in this module. |

### Supporting wire-contract checks (`docs/specs/api-contract.md` §1, beyond the numbered ACs)

| Check | Verdict | Evidence |
|---|---|---|
| `POST` with a duplicate `external_ref` is `409` strict-create (not silent upsert) | **PASS** | Pre-existing `controller.test.js`. |
| `PATCH` to an `external_ref` that collides with a *different* Business is `409` | **PASS** | New `acceptance.test.js` test — not previously covered (the implementer's suite only tested the create-time collision). |
| JSON Merge Patch semantics: omitted = unchanged, explicit `null` clears a nullable field, `null` on a non-nullable field is `422` | **PASS** | Pre-existing `controller.test.js`/`validation.test.js`. |
| Unauthenticated request is `401`; unauthorized-but-authenticated is `403`; out-of-tenant existence is hidden (`404`, not `403`) for in-scope-role callers | **PASS** | Pre-existing `controller.test.js`/`http.test.js`, reinforced by `CC4` above. |
| `GET` list filtering by `status` | **PASS** | Pre-existing `repository.test.js` (`status`/`q`) plus new `acceptance.test.js` check that `status=archived` correctly excludes active rows post-archive. |
| End-to-end request/response over real HTTP (body parsing, query parsing, status codes) | **PASS** | Pre-existing `http.test.js`, boots a real `http.Server` and drives it with `fetch()`. |

## Fixes made during testing

One bug was found and fixed **in the new test file itself**, not in the implementation:
an early draft of the `status=archived` filter test used `external_ref: 'A1'` (2
characters), which correctly fails this module's own `external_ref` validation
(3–32 chars) — the test was asserting against an object that was never created. Fixed by
using a valid 4-character ref. No production code (`controller.js`, `repository.js`,
`validation.js`, `auth.js`, `http.js`, `db.js`) was changed — every criterion the module
claims to implement passed as committed.

## Out of scope for this track (by design, not a hidden gap)

Per the requirement that split this work into 5 parallel per-entity tracks, this track
owns **only** `apps/server/src/entities/businesses/`. The following are consequently
untestable here and are the responsibility of other tracks/a later integration pass:

- **Bulk upload** (AC3/AC4) — no `POST /businesses/bulk-upload` route exists. This is a
  real gap against the full Businesses capability (functional-spec §1.4) and should be
  tracked as follow-up work, not assumed done.
- **Agent-plan channel enforcement** (AC5's enforcement half) — belongs to the
  agent-planning engine (a separate track), which is not part of this module.
- **Shared app bootstrap / real session auth** — this module assumes `req.auth` is
  already resolved upstream (documented in `auth.js`); `server.js` is a standalone dev
  launcher with a trivial `X-Auth` header reader, not production auth.
- **e2e/browser tests** — no UI exists yet and no assembled app runs in this worktree, so
  none were written; Playwright specs for the Businesses flows should be added once a
  UI and shared app bootstrap exist to drive.

---

**Proven:** `node --test` ran all 40 unit/integration tests (29 pre-existing +
11 written independently in this pass) against real `node:sqlite` databases and a real
`http.Server`; all 40 pass. This confirms AC1, AC2 (permission checks), AC6, CC1, CC3,
and CC4 for the Businesses CRUD module as committed, plus several wire-contract details
(409 on `external_ref` collision on both create and patch, JSON Merge Patch semantics,
401/403/404 discipline, status filtering).

**Unproven:**
- AC3 and AC4 (bulk CSV upload, partial-commit and upsert-by-ref) — confirmed **not
  implemented** in this module (no route exists), not merely untested.
- AC5's enforcement half (Call exclusion actually blocking the agent) — cannot be
  exercised without the agent-planning module.
- AC2's "…and is logged" clause — no audit-logging mechanism exists anywhere in this
  module to verify against.
- CC2 and CC5 — not applicable until bulk upload / dashboard-export modules exist.
- Everything that depends on a real authentication/session layer, a shared app
  bootstrap, or a UI — none of that exists in this isolated worktree.

**Open questions:** Whoever owns the eventual bulk-upload implementation for Businesses
(functional-spec §1.4, api-contract §1's `POST /businesses/bulk-upload`) should confirm
whether it lands in this same module/folder or a shared import-batch service, since
api-contract §6 describes shared mechanics across all five importable entities.
