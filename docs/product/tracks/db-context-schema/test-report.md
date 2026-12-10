# Test report — Context refresh & rationale schema (`db/migrations/0009_context_refresh.sql`)

**Scope tested:** `db/migrations/0009_context_refresh.sql` only — the DB schema for context
refresh (`me_context_snapshot`, `context_refresh_run`) and plan/nudge rationale citations
(`agent_plan.grounded_in`/`is_generic_fallback`, `nudge.cited_signal`). No app code (refresh
job, completeness function, planner grounding) exists yet — this is schema-only, per
`docs/product/changes/DATA-MODEL-CHANGE.md`'s stated scope.

**No `docs/acceptance-criteria.md` exists in this repo.** This track's own spec doc,
`docs/product/changes/DATA-MODEL-CHANGE.md` (§1–§5), is the numbered source of truth the migration file
itself cites ("Source of truth: docs/product/changes/DATA-MODEL-CHANGE.md (§1-§5) — this file implements
that spec verbatim"), so criteria below are mapped to its sections instead.

Tests live in `db/migrations/tests/context-refresh.test.js` (pre-existing, written alongside
the migration) — I added 4 tests to close gaps found while cross-checking the spec
(index existence on both new tables, FK enforcement on `context_refresh_run`, and a real
`nudge.cited_signal` insert/update round-trip) and re-ran the whole `db/migrations/` suite.

## Results — by spec section

| § | Criterion | Verdict | Evidence |
|---|---|---|---|
| §1 | `me_context_snapshot` has exactly the documented columns | PASS | `context-refresh.test.js:62` |
| §1 | Minimal never-refreshed row inserts with documented defaults (`score/total=0`, `refreshed_at=NULL`, `status='never_run'`, `source='in_app'`, `awards=NULL`) | PASS | `:88` |
| §1 | `micro_entrepreneur_id` is PK — one snapshot row per ME | PASS | `:104` |
| §1 | `micro_entrepreneur_id`/`business_id` are FK-enforced | PASS | `:115` |
| §1 | `awards` distinguishes `NULL` (not checked) from `'[]'` (checked, none found) | PASS | `:129` |
| §1 | `context_refresh_status` constrained to `never_run/ok/partial/failed` | PASS | `:145` |
| §1 | `context_refresh_source` constrained to `in_app/system_feed` | PASS | `:161` |
| §1 | `performance_trend_label` constrained to `improving/flat/declining`/NULL | PASS | `:171` |
| §1 | Date-shaped columns reject non-`YYYY-MM-DD` values | PASS | `:183` |
| §1 | Both documented composite indexes exist (`ix_me_context_snapshot_business_refreshed`, `..._completeness`) | PASS | `:194` (added this run) |
| §2 | `context_refresh_run` has exactly the documented columns | PASS | `:207` |
| §2 | `scope='platform'` requires `business_id`/`micro_entrepreneur_id` both NULL | PASS | `:227` |
| §2 | `scope='business'` requires `business_id` set, `micro_entrepreneur_id` NULL | PASS | `:236` |
| §2 | `scope='micro_entrepreneur'` requires both set | PASS | `:256` |
| §2 | `trigger`/`status` enums constrained | PASS | `:281` |
| §2 | `status` defaults to `running` while `finished_at` is NULL | PASS | `:294` |
| §2 | `business_id`/`micro_entrepreneur_id` are FK-enforced (not just CHECK-shaped) | PASS | `:302` (added this run) |
| §2 | Documented `(scope, business_id, started_at)` index exists | PASS | `:319` (added this run) |
| §3.1 | `agent_plan` gains `grounded_in` (JSON, nullable) and `is_generic_fallback` (0/1, default 0, CHECK-enforced), old-row defaults are `NULL`/`0` | PASS | `:337` |
| §3.2 | `nudge` gains `cited_signal`, defaults `NULL`, accepts a real JSON evidence-chip write | PASS | `:378` (insert/update round-trip added this run) |
| §5 | Migration is numbered `0009`, sorted after `0008`, applies cleanly in a transaction, and is idempotent on re-run | PASS | `db/migrations/tests/migration-runner.test.js` (generic runner test, exercises all 9 files incl. 0009) |
| §7 | Backfill is a no-op (new tables start empty, new columns default `NULL`/`0`) | PASS (implicit) | Covered by the §1/§3 default-value assertions above — no separate backfill SQL exists to test, matching the spec's "no UPDATE statement needed" |

**43/43 pre-existing `db/migrations/` tests + 4 added this run (3 new tests, 1 test extended
with a real insert) = 46/46 pass.**

```
node --test "db/migrations/**/*.test.js"
# tests 46, pass 46, fail 0
```

## Out of scope / not testable at the schema layer

- Refresh job behavior (cadence, `awards='[]'` write contract on "checked, none found"),
  completeness scoring (`domain/completeness.js`), and plan-generation grounding logic do
  not exist yet — DATA-MODEL-CHANGE.md itself scopes this migration to schema only. Nothing
  here was skipped; there is no code to test.
- `context_incomplete` withheld-reason token (§3.3) is a regex-vocabulary change in
  `sqliteDataStore.js`, not a schema change — out of this track's file scope
  (`db/migrations/`).

## Unrelated pre-existing failures observed

Running the full repo suite (`npm test`, not just `db/migrations/`) turns up 3 failing tests
outside this track's scope, in files this change never touches:

- `apps/server/src/entities/achievements/__tests__/controller.test.js` — "AC6/AC5: whole-app
  reachability guard reports zero orphans" (2 failures)
- `apps/server/src/agent/__tests__/pruneOrphans.test.js` — "AC3: a value lower than a later-dated
  record surfaces a non-blocking warning" (1 failure)

These belong to other tracks (entities/achievements, agent prune) and are unaffected by
`db/migrations/0009_context_refresh.sql`; left untouched per this track's file scope
(`db/migrations/`).

## STATUS

- **Proven:** All schema-level guarantees in `docs/product/changes/DATA-MODEL-CHANGE.md` §1, §2, §3, and §5
  that a `CREATE TABLE`/`ALTER TABLE`/`CHECK`/`FOREIGN KEY`/index can enforce, verified
  against a real in-memory SQLite DB with FKs on, via `node --test`. 46/46
  `db/migrations/**/*.test.js` tests pass.
- **Unproven:** Anything requiring application code (refresh job, completeness scoring,
  plan-grounding, the `context_incomplete` rationale regex) — none of it exists in this
  worktree to test. The 3 unrelated full-suite failures above were observed but not
  investigated further (out of this track's scope).
- **Open questions:** None for this track's scope — the schema-only surface is fully
  covered against its own spec doc.
