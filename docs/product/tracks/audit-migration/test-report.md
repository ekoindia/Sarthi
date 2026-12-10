# Test report — Audit log DB migration (`0008_user_audit_log.sql`)

Scope note: this worktree ships **only** the migration (`db/migrations/0008_user_audit_log.sql`)
and its own test coverage. Capture wiring (`entities/users/{adminController,repository}.js`)
and the read-only admin API endpoint are downstream build work per the migration file's own
header comment — not present in this diff, so the acceptance criteria below are evaluated
**at the schema/migration level only**. `docs/product/audit-trail-prd.md` §7 is the source of the
numbered ACs; no `docs/acceptance-criteria.md` exists in this repo.

Tests run: `node --test` in `db/migrations/tests/` (no install needed — uses Node 22's built-in
`node:sqlite`, which this repo's existing migration tests already depend on).

## Result

```
tests 26
pass 26
fail 0
```

26/26 pass: 4 pre-existing runner tests (`migration-runner.test.js`, one line updated for the
new file, matches `0001..0008`), 14 pre-existing goal/entity tests (`entities-goals.test.js`,
unaffected — confirms no regression), 8 pre-existing schema/constraint/trigger tests
(`user-audit-log.test.js`, written alongside the migration), and 5 tests I added
(`user-audit-log-schema-design.test.js`) for coverage gaps described below.

## Acceptance criteria — migration-level scope

| AC | Status | Evidence |
|---|---|---|
| AC10 — Immutability | **PASS** | `user-audit-log.test.js`: `UPDATE`/`DELETE` against `user_audit_log` both raise `append-only` via `trg_user_audit_log_no_update`/`_no_delete`. Also confirmed by code inspection: the diff contains no `UPDATE`/`DELETE` statement targeting the table. |
| AC11 — Atomicity (schema half) | **PASS** (schema-level only) | Added test: a transaction `BEGIN`/insert/`ROLLBACK` leaves zero rows in `user_audit_log`, confirming the table itself has no autonomous-commit behavior that would defeat a wrapping transaction. The full AC (mutation + audit write in the *same* transaction, forced-rollback mid-write) requires the downstream `repository.js` wiring and is **not testable from this migration alone** — flagged as unproven. |
| AC13 — No UI shipped | **PASS** | `git show 5ef875e --stat` (the migration commit): 3 files changed, all under `db/migrations/`. No `apps/web/` paths touched. |
| AC5 — No credential leakage (schema half) | **PASS** (schema-level only) | Added test: no column name in `user_audit_log` matches `password\|passwd\|secret\|credential\|scrypt\|hash`. The full AC (no plaintext credential ever *written into* `changes` at runtime) depends on downstream capture-wiring code, not testable here. |
| AC1/AC2/AC3 — Create/deactivate/reactivate captured | **Not applicable to this diff** | No capture wiring shipped in this worktree; schema supports the required shape (`action` CHECK constrains to exactly `create`/`deactivate`/`reactivate`; `changes` holds the old→new JSON), verified by `user-audit-log.test.js`'s valid-insert and CHECK-constraint tests. |
| AC4 — Refused mutations produce no record | **Not applicable to this diff** | Requires application-level control flow (validation before insert); nothing in a migration can produce a false record on its own. |
| AC6/AC7 — Endpoint admin-only / read-only | **Not applicable to this diff** | No endpoint shipped in this worktree. |
| AC8/AC9 — Filtering / pagination | **Partially supported, not directly testable** | Added test confirms all 5 indexes from `docs/architecture/audit-log-migration.md` §3.3 exist with the exact designed column order (`business_id` leading on 4 of 5, platform-wide `(created_at, id)` on the 5th) — the indexes an admin-query implementation would need for AC8/AC9's filter+pagination shapes to be efficient. The query behavior itself ships with the endpoint, out of scope here. |
| AC12 — No regression | **PASS** | Full `db/migrations/tests/` suite (runner + goals/entities + audit log) passes: 26/26. The Team management UI journeys and `entities/users` app-level suite live outside `db/migrations/` and are out of this worktree's scope/write access — not run here. |

## Additional coverage added this pass (beyond the Coder's `user-audit-log.test.js`)

`db/migrations/tests/user-audit-log-schema-design.test.js` — verifies:
1. All five designed indexes exist with the correct column order.
2. The only FK on the table is `business_id → business(id)` — no FK to `user(id)`, matching the by-value convention (a deactivated/deleted-reference user id still inserts cleanly).
3. No column name suggests credential storage (AC5, schema level).
4. A transaction rollback leaves no partial audit row (AC11, schema level).

## Not run / out of scope for this worktree

- E2E/browser tests — per instructions, not run in this isolated worktree (no server here). If an e2e spec belongs with this track, it would live under `entities/users` or an admin-audit feature area once the endpoint exists, not under `db/migrations/`, which is this worktree's only write scope for code.
- `entities/users` app-level test suite and Team management UI journeys (AC12's other two legs) — outside `db/migrations/`, not present/runnable in this worktree.
- AC1–AC9's live-request-level behavior — depends on capture wiring and the read endpoint, neither of which ships in this diff.

## STATUS

**Proven:** `db/migrations/0008_user_audit_log.sql` applies cleanly via the existing runner (idempotent, transactional, correctly ordered after `0007`); the table's CHECK/FK/NOT NULL constraints and append-only triggers behave exactly as designed in `docs/architecture/audit-log-migration.md`; all 5 designed indexes exist; no credential-shaped column exists; a rolled-back transaction leaves no audit row; 26/26 tests pass with no regression to existing migration/entity tests; the commit touches only `db/migrations/` (no UI).

**Unproven:** AC1–AC4, AC6–AC9, and the application-level half of AC5/AC11/AC12 — all depend on downstream code (capture wiring in `entities/users/`, the read-only admin endpoint) not present in this worktree.

**Open questions:** none for this worktree's scope — the open items in `docs/product/audit-trail-prd.md` §8 (exact endpoint access model, etc.) are downstream-build questions, not migration-test questions.
