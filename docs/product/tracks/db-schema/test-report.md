# Test Report — Entity & Goal Schema Migration (`db/migrations/0002_entities_goals.sql`)

**Track:** `track/db-schema`
**Scope tested:** `db/migrations/0001_init.sql` … `db/migrations/0004_outbox.sql`, with focus on
`0002_entities_goals.sql` (Business, MicroEntrepreneur, ProductActivity, Goal,
ProgressEvent and the downstream planning/reporting tables it also introduces).
**Test type:** Unit / integration only, against a real SQLite engine (Node's built-in
`node:sqlite`, in-memory). No server exists in this worktree, so nothing was started and
no e2e/browser tests were run or written — none were needed here, since this track has
no UI surface.
**Test files:** `db/migrations/tests/helpers.js`, `db/migrations/tests/migration-runner.test.js`,
`db/migrations/tests/entities-goals.test.js`

## How the tests run

No `package.json`/npm project exists yet anywhere in the repo, so rather than add
project scaffolding out of scope for a schema-only track, the suite uses Node 22's
built-in `node:sqlite` and `node:test` — zero install required:

```
node --test "db/migrations/tests/*.test.js"
```

`db/migrations/tests/helpers.js` implements a runner that mirrors the contract in
`docs/architecture/capabilities/database.md` (apply pending `*.sql` files in filename order, each in
a transaction, record in `_migrations`, idempotent), so the tests exercise the migration
files exactly the way the real app's boot-time runner will once it's implemented.

## Result summary

**12/12 tests pass.**

```
# tests 12
# suites 0
# pass 12
# fail 0
```

## Acceptance criteria mapped and verified

The migration file's own comments explicitly claim to enforce two functional-spec
acceptance criteria at the DB layer; both are verified:

| # | Criterion (source) | Verdict | Evidence |
|---|---|---|---|
| 1 | functional-spec §2.5 AC5 — "Two different Businesses can each have a Micro-entrepreneur with the same `me_code` value without collision (uniqueness is Business-scoped, not global)." | **PASS** | `entities-goals.test.js` — same `external_ref` in two Businesses succeeds; same `external_ref` twice in one Business raises `UNIQUE constraint failed` on `micro_entrepreneur(business_id, external_ref)`. |
| 2 | functional-spec §4.7 AC4 — "Attempting to create a second Active Goal for the same Micro-entrepreneur + Product/Activity + Metric combination is rejected, in both manual UI and bulk upload." | **PASS** (DB layer) | `entities-goals.test.js` — a second `active` Goal on the identical (ME, Product/Activity, metric) triple hits `ux_goal_active_triple` and raises `UNIQUE constraint failed`; a different metric, or a non-`active` status on the same triple, is correctly allowed to coexist. |
| 3 | functional-spec §5.7 AC2 — re-uploading the same (`goal_code`, `as_of_date`) overwrites rather than duplicates. | **PASS** (DB layer) | `entities-goals.test.js` — a second *live* `progress_event` row for the same `(goal_id, occurred_on)` is rejected by `ux_progress_event_natural_key`; once the first row is marked `superseded_at`, a corrected replacement inserts cleanly — matching the documented "supersede, don't duplicate" pattern. |
| 4 | functional-spec §4.7 AC6 — "The Goal detail view always displays all five measurable dimensions … never target alone." | **PASS** (schema precondition) | `entities-goals.test.js` — `metric`, `target_value`, and `unit` are `NOT NULL`/`CHECK`-constrained; a Goal cannot be persisted missing any of them. |
| 5 | functional-spec §4.1/§4.4 — Monthly goals carry a recurring Period and no Deadline; One-time goals carry a Deadline and no Period (the two lifecycle types are physically distinguished, not just labelled). | **PASS** | `entities-goals.test.js` — the cross-field `CHECK` on `goal` rejects `monthly_recurring` rows with a `due_date` set or `period` NULL, and rejects `one_time` rows with a `period` set or `due_date` NULL; valid combinations of each insert cleanly. |
| 6 | Multi-tenant isolation (data-architecture.md §6) — a Goal cannot silently attach to a nonexistent partner. | **PASS** | `entities-goals.test.js` — inserting a Goal referencing a nonexistent `micro_entrepreneur_id` raises `FOREIGN KEY constraint failed` (with `PRAGMA foreign_keys = ON`, matching the documented `getDb()` setup). |

## Migration-runner mechanics (`docs/architecture/capabilities/database.md` contract)

| Check | Verdict | Evidence |
|---|---|---|
| Migration files are numbered and applied in filename order | **PASS** | `migration-runner.test.js` |
| Every applied file is recorded in `_migrations` | **PASS** | `migration-runner.test.js` |
| Re-running the runner on an already-migrated DB is a no-op | **PASS** | `migration-runner.test.js` |
| A broken statement rolls back the whole file, not a partial apply | **PASS** | `migration-runner.test.js` |
| All four current migration files (`0001`–`0004`) apply cleanly together, in order, with no drift/collision between the schema-only track's file and the pre-existing payments/outbox capability-pack files | **PASS** | `migration-runner.test.js` |

## Explicitly out of scope (by design, not a gap)

`docs/architecture/data-architecture.md` states several rules are intentionally **not** DB
constraints and must be enforced by the application/service layer instead (e.g.
`product_activity.kind` immutability after create — functional-spec §3.5 AC2 — and
`is_active` cross-table checks when attaching a Goal). These require triggers or
service-layer logic that doesn't exist yet in this schema-only track, so they were not
tested here — they are the responsibility of whichever track implements the data-access
layer, and are called out so that track doesn't assume the DB already guards them.

## Fixes made during testing

None — every test passed against the migration files as committed. No changes were made
to `db/migrations/*.sql`.

---

**Proven:** `node --test` ran 12 integration tests against `node:sqlite` with all four
migration files applied end-to-end; all 12 pass, covering the migration's own claimed
acceptance criteria (§2.5 AC5, §4.7 AC4, §4.7 AC6, §5.7 AC2), the Monthly/One-time
cross-field integrity `CHECK`, FK-based tenant isolation, and the migration-runner
contract in `docs/architecture/capabilities/database.md` (ordering, idempotency, transactional
rollback).

**Unproven:** Every other numbered acceptance criterion in `docs/specs/functional-spec.md`
§1–§8 that depends on application/service-layer logic (validation messages, bulk-upload
diff previews, permission checks, agent planning behavior, dashboard rendering, `.md`
export generation) — none of that code exists in this worktree, so none of it was
exercised. Rules the architecture doc explicitly defers to a future trigger/service
layer (e.g. `product_activity.kind` immutability) were not tested since there is nothing
yet to test. No e2e/browser test was run (none was appropriate for this track); no e2e
spec was written either, since this track has no UI/API surface for one to drive.

**Open questions:** None blocking. Whoever implements the real `getDb()`/`migrate()`
runner (per `docs/architecture/capabilities/database.md`) and the service layer should port the
`db/migrations/tests/helpers.js` runner semantics (or point straight at the real one) so
this suite keeps testing the actual boot path instead of a parallel implementation.
