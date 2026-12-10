# Test Report — Micro-entrepreneurs CRUD (`apps/server/src/entities/microEntrepreneurs/`)

**Track:** `track/it1_entities-micro-entrepren`
**Scope tested:** `apps/server/src/entities/microEntrepreneurs/{handlers,router,db,auth,repository}.js`
and `domain/{validation,validationHelpers,serialize,enums}.js` — the CRUD surface for
`api-contract.md` §2 (`GET/POST /micro-entrepreneurs`, `GET/PATCH/DELETE
/micro-entrepreneurs/{id}`, `GET /micro-entrepreneurs/by-ref/{external_ref}`).
**Test type:** Unit / integration only. No server entrypoint exists in this worktree, so
nothing was started standalone for this report — the integration tests below boot a real
`node:http` server bound to an in-memory SQLite DB *inside the test process* and drive it
with `fetch()`; no external process, no browser. No e2e/browser spec was written: this
track has no UI, and per api-contract §2 the CRUD surface is exercised end-to-end by the
node:http integration tests below, which is the equivalent coverage for an HTTP-only API.
**Test files:** `__tests__/auth.test.js`, `__tests__/repository.test.js`,
`__tests__/validation.test.js`, `__tests__/http.integration.test.js`, `__tests__/testDb.js`
(helper). Two integration tests were added this run (see "Fixes/additions" below); all
other test files existed already from implementation and were verified, not rewritten.

## How the tests run

No `package.json` exists anywhere in the repo. As with the `db-schema` track, the suite
uses Node 22's built-ins only (`node:test`, `node:sqlite` via `db.js`'s `getDb`) — zero
install required:

```
node --test "apps/server/src/entities/microEntrepreneurs/__tests__/*.test.js"
```

## Result summary

**48/48 tests pass** (46 pre-existing + 2 added this run to close an AC1 coverage gap).

```
# tests 48
# suites 0
# pass 48
# fail 0
# cancelled 0
# skipped 0
# todo 0
```

## Acceptance criteria mapped and verified (functional-spec §2.5)

| # | Criterion | Verdict | Evidence |
|---|---|---|---|
| AC1 | "A Business Admin can only create/view/edit Micro-entrepreneurs within their own Business; attempting to reference another Business's `me_code` returns 'not found,' not a permission-revealing error." | **PASS** | `auth.test.js` (`scopeForRow`: cross-Business row → 404 not 403), `http.integration.test.js` ("404 (not 403) when a Business Admin reaches for another Business's ME by id", "Business Admin session is implicitly scoped; cannot list another Business" → 403 on an explicit cross-Business `business_id` query). **Added this run:** "403 when a Business Admin tries to create a ME under another Business" (write-path enforcement, api-contract §0.2's "never silently overridden or ignored") and "404 (not found) when looking up another Business's me_code by-ref" (closes the by-ref/`me_code` half of AC1's wording specifically, not just id-based access). |
| AC2 | "Creating a Micro-entrepreneur with `sms_consent=true` and no valid phone number is rejected with a clear validation error, both in manual form and bulk upload." | **PASS (manual-form half only — see note)** | `validation.test.js` (`sms_opt_in=true` + no `phone_e164` → `phone_e164` field error; same for `email_opt_in`/`email`; invalid E.164 format rejected), `http.integration.test.js` ("422 when creating with sms_opt_in=true and no phone"). **Note:** the *bulk-upload* half of this AC is out of scope for this track — bulk upload for all five entities is a separate, already-existing shared module (`apps/server/src/bulk/`, with its own `__tests__/microEntrepreneur.test.js`), not part of the CRUD endpoints built here. This track's job (per the requirement — "CRUD endpoints... one per entity") is the manual-form half, which is what was verified. |
| AC3 | "Bulk-uploading an update row with a blank `tier` cell does not clear a previously-set tier value; uploading `__CLEAR__` does." | **N/A for this track** | Bulk upload is not part of this track's scope (see AC2 note) — no `bulk-upload` route exists in `router.js`/`handlers.js`, by design. The equivalent JSON-side semantics *are* covered here: `validation.test.js` confirms an **omitted** PATCH field leaves the value unchanged while an **explicit `null`** clears it (api-contract §0.7's JSON-Merge-Patch analogue of the CSV `__CLEAR__` sentinel), but the CSV-specific behavior belongs to and is tested in `apps/server/src/bulk`. |
| AC4 | "Deactivating a Micro-entrepreneur does not delete their historical Achievement or plan history; it stops future plan generation for them." | **PASS (storage half)** | `repository.test.js` ("softDelete sets status=inactive and deleted_at, but the row remains readable"), `http.integration.test.js` ("Soft-deleted row is still readable... functional-spec §2.5 AC4" — DELETE returns `status:'inactive'` + non-null `deleted_at`, and a subsequent GET still returns 200, not 404). The "stops future plan generation" half depends on the agent-planning track (§5/§7) reading `status`, which is outside this CRUD track's code — not exercised here, consistent with `db-schema`'s test-report precedent of scoping ACs to what the track's own code claims. |
| AC5 | "Two different Businesses can each have a Micro-entrepreneur with the same `me_code` value without collision (uniqueness is Business-scoped, not global)." | **PASS** | `repository.test.js` ("external_ref uniqueness is scoped per Business, not global" — same `external_ref` in two Businesses both succeed; `findByExternalRef` correctly scopes lookups per Business). |

## Additional coverage exercised (not separately numbered, but load-bearing)

- **Auth/tenant scoping** (`auth.test.js`, 13 tests): fails closed on missing/unrecognized
  role (never defaults to operator), Business Admin pin is never accepted from request
  input (`403` on mismatch), Operator `business_ids=all` expansion, row-level 404 vs.
  403 split matches api-contract §0.2/§0.6 exactly.
- **Full HTTP lifecycle** (`http.integration.test.js`): `201` create → `409` duplicate
  `external_ref` (strict-create semantics, api-contract §0.9) → `200` get/list with the
  pagination envelope shape (`data`/`page.limit`/`page.next_cursor`/`page.total_count`)
  → `200` PATCH (JSON Merge Patch, partial + explicit-null-clears) → `422` cross-field
  PATCH rejection → `200` soft-delete → malformed JSON `400` → unknown route `404`.
- **Repository/query layer** (`repository.test.js`): tag round-trip and replace-on-patch,
  partial-patch column isolation, cursor pagination (no overlap across pages, correct
  `total_count`), filter combinations (`business_id`, `status`/`tier` equivalents, `tag`).
- **Validation/domain layer** (`validation.test.js`, 21 tests): field bounds (`full_name`
  2–120 chars), enum validation (`preferred_channel`, `status`), tag de-dup/trim, and the
  full JSON-Merge-Patch contract (omit = unchanged, `null` = clear where nullable,
  immutable `external_ref`, non-nullable fields reject `null`).

## Fixes/additions made during testing

No implementation bugs were found — every pre-existing test passed against the code as
committed, and the two tests added this run (cross-Business `403` on create, cross-Business
`404` on by-ref lookup) also passed on the first run with no code changes needed. They
were added purely to close a gap: the existing suite verified AC1 thoroughly for id-based
access and list-scoping, but not for the write path or for the `me_code`
(`external_ref`)-based lookup the AC's wording calls out specifically.

## Explicitly out of scope (by design, not a gap)

- **Bulk upload** (AC2's bulk half, all of AC3) — built and tested separately in
  `apps/server/src/bulk/` (`__tests__/microEntrepreneur.test.js`), not part of this CRUD track.
- **e2e/browser tests** — no UI exists for this track; the HTTP-level integration tests
  above are the practical equivalent for a pure API surface. No Playwright spec was
  written since there is no UI flow to drive (a spec that only hits raw HTTP endpoints
  with no DOM would just duplicate `http.integration.test.js` with slower tooling).
- **Downstream consumers of `status=inactive`** (AC4's "stops future plan generation"
  half) — that behavior lives in the agent-planning track, not in this entity's own code.

---

**Proven:** `node --test` ran 48 unit/integration tests against this track's own code
(auth scoping, repository/SQL layer, validation/domain layer, and full HTTP
request/response cycles against a real in-memory SQLite DB) — all 48 pass, covering
functional-spec §2.5 AC1, AC2 (manual-form half), AC4 (storage half), and AC5 in full.

**Unproven:** AC2's bulk-upload half and all of AC3 (both live in `apps/server/src/bulk`, a
different track — not re-verified here). AC4's "stops future plan generation" half
(depends on the agent-planning track reading `status`, code not present here). Anything
requiring a running app-shell/server process, a real auth/session system (S1, not yet
built — this track's `auth.js` uses an explicit dev/test header shim by documented
design), or a browser (no UI exists for this track).

**Open questions:** None blocking. Whoever wires this router into the real app-shell
should confirm the real session middleware sets `req.actor = { role, businessId }`
before this router runs (per the comment at the top of `auth.js`), since the
`x-role`/`x-business-id` header shim used by every test here is explicitly documented as
dev/test-only and must not reach production traffic.
