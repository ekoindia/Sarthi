# Migration Spec — `user_audit_log`

**Owner:** Architecture · **Status:** Final for build — migration spec
**Date:** 2026-07-30
**Type:** CHANGE to the existing goal-based-agents app. One new migration file. No existing
table is touched.

## What this document is

The concrete, ready-to-apply migration for the audit trail table, in this repo's exact
migration style. It is the single source of truth for the DDL, index set, and rollback —
consolidating and finalizing the schema already drafted in
[`docs/architecture/audit-data-model.md`](audit-data-model.md) §1–§3 so the build has one file to
implement against. It does not redesign anything: table name (`user_audit_log`), column
names, and migration number (`0008`) are unchanged from that draft, because
[`docs/architecture/audit-trail-architecture.md`](audit-trail-architecture.md) and
[`docs/specs/audit-api-contract.md`](../specs/audit-api-contract.md) already reference them by those exact
names — renaming here would break two already-approved sibling docs.

Product requirements: [`docs/product/audit-trail-prd.md`](../product/audit-trail-prd.md) (FR1–FR11,
AC1–AC13). Read contract this table must serve: [`docs/specs/audit-api-contract.md`](../specs/audit-api-contract.md).
Capture wiring (where the `INSERT` is called from): [`docs/architecture/audit-trail-architecture.md`](audit-trail-architecture.md).

---

## 1. Migration framework, detected and matched

Read live from `docs/architecture/capabilities/database.md`, `db/migrations/*.sql`, and
`db/migrations/tests/migration-runner.test.js` (2026-07-30):

| Convention | Rule | Applied here |
|---|---|---|
| Engine | SQLite via `better-sqlite3` (runtime) / `node:sqlite` `DatabaseSync` (tests). No ORM. | DDL is hand-written SQL. |
| File naming | `NNNN_description.sql`, zero-padded 4-digit sequence, `snake_case` description — `0001_init.sql` … `0007_user_roles_status.sql`. | Next file: **`0008_user_audit_log.sql`**. |
| Apply model | Runner (`getDb()` → `migrate()`) reads `db/migrations/*.sql` sorted by filename, applies each pending file **once**, in its own transaction, and records it in `_migrations (name, applied_at)`. Forward-only — **no down-runner**. | New table ships as one forward file; "rollback" is a second forward-numbered file (§5), matching the `0007`/would-be-`0008_rollback_user_roles_status.sql` precedent in `docs/architecture/data-model-users.md` §3.4. |
| Never edit an applied file | Rule 4 in `docs/architecture/capabilities/database.md`. | `0008` is new; `0001`–`0007` are untouched. |
| Test contract | `db/migrations/tests/migration-runner.test.js:11-21` hard-codes the expected file list and asserts every file applies cleanly on a fresh `:memory:` DB and is idempotent on re-run. | §7 below states the one-line change this test needs — not made by this doc (schema/migration-content only, mirroring how `docs/architecture/audit-data-model.md` scoped itself). |
| Header comment style | Every existing file opens with a `--`-comment naming the file, what it's for, and the invariants it establishes/preserves (`0006_users.sql`, `0007_user_roles_status.sql`). | `0008`'s header (§4) follows the same shape. |
| Table naming | Singular noun, `snake_case`; a domain-scoped table is prefixed with its domain (`docs/architecture/data-architecture.md`). | `user_audit_log` — scoped to the `user` domain, singular. |
| Column types | `id TEXT PRIMARY KEY` (app-generated `crypto.randomUUID()`); timestamps `INTEGER NOT NULL` epoch-ms, **always app-supplied `Date.now()`**, never a SQL `DEFAULT`; enums `TEXT NOT NULL CHECK (col IN (...))`, no native `ENUM`. | All followed verbatim (§3, §4). |
| Actor/target id columns | `created_by`/`updated_by`-style columns store a `user.id` **by value, no FK** (`docs/architecture/data-model-users.md` §1.4 — no migration file anywhere declares `FOREIGN KEY ... REFERENCES user(id)`). | `actor_user_id`, `target_entity_id` are by-value, no FK (§3). |
| JSON columns | No native `JSONB`; a JSON blob is stored as `TEXT`, precedent: bulk-upload `diff_preview TEXT -- JSON: {field: {old, new}}` (`docs/architecture/data-architecture.md` line 633). | `changes TEXT` reuses this exact shape (§2). |
| Composite indexes | Every index on a business-scoped table leads with `business_id` (`docs/architecture/data-architecture.md` §5, `db/migrations/0007_user_roles_status.sql`'s `idx_user_business_id_role`). | All five indexes below lead with `business_id` except the one platform-wide index, which is justified separately (§3.3). |

**Net:** this migration introduces nothing structurally new to the framework except SQLite
`TRIGGER`s (§2) — a standard SQLite feature requiring no runner change, since a migration
file is arbitrary SQL executed as-is.

---

## 2. Old→new value storage: JSON `TEXT`, not separate `old_value`/`new_value` columns

**Decision: one JSON `TEXT` column, `changes`, shaped `{"<field>": {"old": <v|null>, "new": <v>}}` — not two scalar columns `old_value`/`new_value`.**

The task framing asks for "old_value and new_value" columns; this schema deliberately
does **not** implement that literally. Reasoning, and the two options actually weighed:

**Option A — two scalar columns per row: `old_value TEXT`, `new_value TEXT`.**
Works only if each audit row represents a change to exactly *one* field. It does not fit
this table's own data: **M1 (`create`) changes two fields in one mutation** — `role`
(`null` → assigned role) and `status` (`null` → `'active'`) — captured as one row per
PRD §3.1/§0.2 ("one row per successful mutation," not one row per changed field). Modeling
that with scalar `old_value`/`new_value` forces a choice this schema shouldn't have to
make: either (a) emit two audit rows for one mutation, which breaks "one row per mutation"
and doubles pagination/count semantics for no product benefit, or (b) add a third column,
`field_name`, and still only support one changed field per row, permanently boxing in any
future multi-field mutation (e.g. a hypothetical combined role+status change). Neither is
acceptable for a schema meant to be stable under PRD §3.4's stated forward-compatibility
requirement.

**Option B (chosen) — one `changes TEXT` (JSON) column, `{field: {old, new}}`, one or more
keys per row.** Matches the mutation shape exactly — M1 writes two keys in one row's
`changes`; M2/M3 write one key (`status`) in one row's `changes` — with no schema branch
between them. This is not a new pattern invented for this table: it is the **existing,
direct precedent** already in this codebase, `diff_preview TEXT -- JSON: {field: {old,
new}}` on the bulk-upload table (`docs/architecture/data-architecture.md` line 633), reused verbatim
rather than re-decided. It also matches this repo's stated JSON-column policy
(`docs/architecture/data-architecture.md` §0): "stored as serialized JSON... never queried by shredding
JSON in SQL for hot paths." `changes` is never a query predicate here — every filter the
API contract offers (`action`, `entity_id`, `actor_user_id`, `business_id`, `created_at`
range, §3 of this doc) is a **real, indexed column**, so `changes` only needs to be
selected and returned to the client as-is, never parsed inside a `WHERE`. SQLite has no
native `JSONB` type (`docs/architecture/data-architecture.md` line 857: "No native
`ENUM`/`ARRAY`/`JSONB` types"), so `TEXT` is the only column type available for this data
regardless of shape chosen — the decision is JSON-shaped-`TEXT` vs. scalar columns, not
`TEXT` vs. some other native JSON type.

`changes` is `NOT NULL` — every mutation this table captures (create/deactivate/reactivate)
changes at least one field by definition; a row with no diff would indicate a capture bug,
not a valid state, so there is no "empty diff" case to make nullable.

---

## 3. Table: `user_audit_log`

### 3.1 Full DDL (as it will exist after migration `0008`)

```sql
CREATE TABLE user_audit_log (
  id                 TEXT PRIMARY KEY,
  business_id        TEXT NOT NULL,
  actor_user_id      TEXT NOT NULL,
  actor_role         TEXT NOT NULL,
  target_entity_type TEXT NOT NULL DEFAULT 'user',
  target_entity_id   TEXT NOT NULL,
  action             TEXT NOT NULL,
  changes            TEXT NOT NULL,             -- JSON: {field: {old, new}}
  created_at         INTEGER NOT NULL,
  FOREIGN KEY (business_id) REFERENCES business(id),
  CHECK (actor_role IN ('operator', 'business_admin', 'standard_user')),
  CHECK (target_entity_type IN ('user')),
  CHECK (action IN ('create', 'deactivate', 'reactivate'))
);
```

### 3.2 Column-by-column

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `id` | `TEXT` | NOT NULL (PK) | — | `crypto.randomUUID()`, app-generated at write time — same convention as `user.id`/`business.id`. |
| `business_id` | `TEXT` | NOT NULL | — | Tenancy anchor — always `req.auth.businessId` of the calling `business_admin`, never client input. `FOREIGN KEY REFERENCES business(id)`; safe because `business` is soft-deleted, never hard-deleted, so this FK can never orphan. |
| `actor_user_id` | `TEXT` | NOT NULL | — | The authenticated caller who performed the mutation. **By-value, no FK to `user(id)`** — same convention as `user.created_by`/`updated_by` — so a later deactivation of the actor's own account never orphans this reference. |
| `actor_role` | `TEXT` | NOT NULL | — | The actor's role *at the time of the action*. `CHECK` reuses the exact 3-value enum already defined on `user.role` (`db/migrations/0007_user_roles_status.sql`). |
| `target_entity_type` | `TEXT` | NOT NULL | `'user'` | What kind of entity changed. `CHECK`-constrained to a single value today (only `user` mutations are captured); widening to a second entity type later is a `CHECK`-widening migration, same low-risk shape as `0007`'s `role` widening. |
| `target_entity_id` | `TEXT` | NOT NULL | — | The target `user.id`. **By-value, no FK** — same rationale as `actor_user_id`. |
| `action` | `TEXT` | NOT NULL | — | One of `'create'` / `'deactivate'` / `'reactivate'` — one value per mutation path M1/M2/M3. `role_change`/`remove` are flagged future values (PRD §3.4), added by a future `CHECK`-widening migration, never by editing this file. |
| `changes` | `TEXT` (JSON) | NOT NULL | — | `{"<field>": {"old": <v \| null>, "new": <v>}}` — see §2 for type justification. Never contains `password`/`password_hash` in any form (enforced at the capture call site, not the schema — PRD FR4/AC5). |
| `created_at` | `INTEGER` | NOT NULL | — (app-supplied) | Epoch-ms, `Date.now()` read in the same transaction and from the same clock call as the mutation's own `updated_at` — no SQL-level `DEFAULT`, matching this schema's universal timestamp convention (§1). |

There is no `updated_at`/`updated_by` — an append-only row is never updated (§6), so those
columns would always be unused.

**Correlation id — not added.** The repo has no request/correlation-id concept anywhere
today: `req` carries no such field in `apps/server/src/app.js`/`auth.js`, and no other table in
`db/migrations/0001`–`0007` has a correlation-id-shaped column. Adding one here would be
speculative — a column with no producer and no consumer. If a platform-wide correlation id
is introduced later, it is a single nullable `INTEGER`/`TEXT` column added via a new
migration (`ALTER TABLE user_audit_log ADD COLUMN correlation_id TEXT`), which SQLite
supports without a table rebuild for a nullable, no-`CHECK`, no-`DEFAULT`-expression
column — purely additive, not sketched further here because there is nothing in the
current codebase for it to reference (flagged, not built — same treatment PRD §8 gives
retention/volume).

### 3.3 Indexes — one per admin query shape, plus pagination

| Index | Leading columns | Serves |
|---|---|---|
| `idx_user_audit_log_business_created` | `(business_id, created_at, id)` | The default list query (`GET /api/v1/audit-log`, business-scoped) — most-recent-first ordering with the stable `(created_at, id)` tiebreak the API contract's cursor requires, and the `from`/`to` time-range filter as a range scan on the trailing columns. Cursor pagination is a direct index seek: `WHERE business_id = ? AND (created_at, id) < (:cursor_created_at, :cursor_id)`. |
| `idx_user_audit_log_business_target` | `(business_id, target_entity_id, created_at)` | "By entity" admin query — `?entity_id=` in the API contract, "show everything that happened to user X," always AND-combined with tenancy scope. |
| `idx_user_audit_log_business_actor` | `(business_id, actor_user_id, created_at)` | "By actor" admin query — `?actor_user_id=`, "show everything admin Y did." |
| `idx_user_audit_log_business_action` | `(business_id, action, created_at)` | "By action type" admin query — `?action=`, e.g. "show only deactivations." |
| `idx_user_audit_log_created` | `(created_at, id)` | Platform-wide time-range scan for an unscoped `operator` request (no `business_id` filter, per `docs/specs/audit-api-contract.md` §2.3's resolution that `operator` access is platform-wide by default). Without this index, an unscoped operator query would force a full-table scan regardless of how well the other four indexes serve business-scoped callers. |

Five indexes plus the PK on an insert-only table is deliberate — there is no `UPDATE` cost
to weigh against it (§6), and each of the four independently-filterable admin query shapes
(entity, actor, action, time range) needs its own leading composite to stay a seek rather
than a scan as row count grows. Write amplification (one B-tree insert per index per row)
is priced against a table that is low-frequency-write by construction (§8).

---

## 4. Forward migration — `db/migrations/0008_user_audit_log.sql`

```sql
-- 0008_user_audit_log.sql — append-only audit trail for user/role/permission changes.
-- See docs/architecture/audit-log-migration.md (this file's design doc), docs/architecture/audit-data-model.md
-- (original schema draft), and docs/product/audit-trail-prd.md (product requirements). Adds ONE
-- new table; no existing table is touched.
--
--   - One row per successful create/deactivate/reactivate on `user`
--     (docs/product/audit-trail-prd.md §0.2, §3). Capture wiring into
--     entities/users/{adminController,repository}.js is downstream build work, not this
--     file — see docs/architecture/audit-trail-architecture.md.
--   - Append-only by construction: the (downstream) repository module for this table
--     exposes an insert/append function only, and the two triggers below reject any
--     UPDATE/DELETE attempt at the engine layer regardless of which code path tries it.
--   - `business_id` carries an FK to business(id) (business is soft-deleted, never
--     hard-deleted, so this FK can never orphan). `actor_user_id`/`target_entity_id` are
--     captured by value, no FK to user(id) — same convention as user.created_by/updated_by
--     (docs/architecture/data-model-users.md §1.4), so deactivating a user never orphans a reference to
--     them here.

CREATE TABLE user_audit_log (
  id                 TEXT PRIMARY KEY,
  business_id        TEXT NOT NULL,
  actor_user_id      TEXT NOT NULL,
  actor_role         TEXT NOT NULL,
  target_entity_type TEXT NOT NULL DEFAULT 'user',
  target_entity_id   TEXT NOT NULL,
  action             TEXT NOT NULL,
  changes            TEXT NOT NULL,             -- JSON: {field: {old, new}}
  created_at         INTEGER NOT NULL,
  FOREIGN KEY (business_id) REFERENCES business(id),
  CHECK (actor_role IN ('operator', 'business_admin', 'standard_user')),
  CHECK (target_entity_type IN ('user')),
  CHECK (action IN ('create', 'deactivate', 'reactivate'))
);

CREATE INDEX idx_user_audit_log_business_created
  ON user_audit_log(business_id, created_at, id);
CREATE INDEX idx_user_audit_log_business_target
  ON user_audit_log(business_id, target_entity_id, created_at);
CREATE INDEX idx_user_audit_log_business_actor
  ON user_audit_log(business_id, actor_user_id, created_at);
CREATE INDEX idx_user_audit_log_business_action
  ON user_audit_log(business_id, action, created_at);
CREATE INDEX idx_user_audit_log_created
  ON user_audit_log(created_at, id);

CREATE TRIGGER trg_user_audit_log_no_update
BEFORE UPDATE ON user_audit_log
BEGIN
  SELECT RAISE(ABORT, 'user_audit_log is append-only: rows are never updated');
END;

CREATE TRIGGER trg_user_audit_log_no_delete
BEFORE DELETE ON user_audit_log
BEGIN
  SELECT RAISE(ABORT, 'user_audit_log is append-only: rows are never deleted');
END;
```

**Why this needs no `create-copy-drop-rename` dance** (unlike `0007`, which rebuilt
`user`): this is a brand-new `CREATE TABLE`. SQLite's `ALTER TABLE` limitation that forced
`0007`'s rebuild only applies to adding a `CHECK` to an *existing* table — a new table has
no such restriction.

**Runs inside the runner's existing per-file transaction** (`docs/architecture/capabilities/database.md`)
— if any statement fails, the whole file rolls back and `_migrations` never records it. No
existing table's FK references `user_audit_log` (it doesn't exist before this file runs),
and this file's own `FOREIGN KEY (business_id) REFERENCES business(id)` cannot fail against
rows that don't exist yet.

---

## 5. Rollback — `db/migrations/0009_rollback_user_audit_log.sql`

The runner is forward-only with no down-runner (§1). "Rollback" is a second
forward-numbered migration, the same pattern used for `0007` (`docs/architecture/data-model-users.md`
§3.4 sketched `0008_rollback_user_roles_status.sql` for the equivalent role/status change,
never created since it was never needed).

```sql
-- 0009_rollback_user_audit_log.sql — reverses 0008_user_audit_log.sql. Only apply if 0008
-- must be backed out before any code depending on it has shipped/run.
--
-- THIS IS A LOSSY, DESTRUCTIVE ROLLBACK: dropping user_audit_log permanently discards
-- every captured audit record. There is no data-preserving "undo" for an append-only
-- ledger's own table — the table's entire purpose is to be the only copy of this history.
-- Safe only if no audit record written since 0008 shipped has any value that must be
-- retained (e.g. immediately after 0008 lands, before any real create/deactivate/
-- reactivate has occurred). If real audit history exists, back it up out-of-band (export
-- the table) before running this file, as a manual, reviewed operational step — this
-- migration does not do that for you.

DROP TABLE user_audit_log;
```

The two triggers and all five indexes are dropped implicitly with the table — SQLite
requires no separate `DROP INDEX`/`DROP TRIGGER` before `DROP TABLE`.

**Operational precondition, stated plainly:** `0009` must never run against a database with
real audit history without a business/security owner explicitly accepting the loss of that
history first. This is a materially higher-stakes decision than a typical rollback in this
repo, because unlike `0007` (which "merely" re-widened an access enum), this one deletes
the accountability record the whole feature exists to produce. **`0009` is specified here
for completeness but is not created under `db/migrations/` by this document** — same posture
`docs/architecture/audit-data-model.md` §3.2 already took, and consistent with this doc's own §7 not
adding an unused file to the runner's applied set.

---

## 6. Append-only guarantee and write constraints

Three independent layers, matching this codebase's "allowlist + `CHECK`-backstop"
discipline rather than relying on any single one:

1. **No `UPDATE`/`DELETE` is ever written against this table, anywhere in the codebase, by
   construction of the downstream repository module.** The (out-of-scope-here) repository
   for `user_audit_log` exposes exactly one write function — `append`/`insert` — and no
   `update`/`delete` export, mirroring `entities/users/repository.js` exposing
   `create`/`changeStatus` but never a hard `DELETE FROM user`. A reviewer confirms this by
   code inspection: there is no function to call (PRD AC10).
2. **Engine-level enforcement via `BEFORE UPDATE`/`BEFORE DELETE` triggers** (§4) — new to
   this repo's migration set (no existing `db/migrations/*.sql` declares a `TRIGGER`) but a
   standard SQLite feature requiring no runner change. Each unconditionally
   `RAISE(ABORT, ...)`s, so even a future bug that *did* attempt an `UPDATE`/`DELETE`
   against this table fails loudly — the whole transaction rolls back per the runner's
   per-file transaction wrapping — rather than silently succeeding. Defense-in-depth on top
   of (1), not a replacement for it.
3. **No endpoint ever exposes `PATCH`/`PUT`/`DELETE` on this resource** — structural at the
   API layer (`docs/specs/audit-api-contract.md` §6): the resource module exports a single
   controller function (`list`), so there is no write route to wire even by mistake.

**Who can write, and how.** The only writer of `user_audit_log` is `audit.append(db,
record)` — a single parameterized `INSERT`, called from inside the same open transaction as
the `user`-table mutation it accompanies (`repository.create` for M1,
`repository.changeStatus` for M2/M3 — `docs/architecture/audit-trail-architecture.md` §3). This makes
the mutation and its audit record atomic: both commit or both roll back, never one without
the other. There is no other call site, no admin "backfill" tool, and no seed-time writer —
`tools/setup.js`'s bootstrap `create()` call passes no audit context, so it writes no
record (PRD FR5).

This places `user_audit_log` on the append-only-ledger side of this codebase's existing
soft-delete-vs.-ledger split (`docs/architecture/data-architecture.md` §4.3), alongside `agent_plan` and
`daily_plan_export` — but goes one step further than those precedents (which rely on
discipline alone, no triggers) because an audit trail's integrity guarantee is the entire
point of the feature, not an incidental design choice.

---

## 7. Confirmation: this migration is purely additive

- **`0008_user_audit_log.sql` contains exactly one statement group: one `CREATE TABLE`,
  five `CREATE INDEX`, two `CREATE TRIGGER` — all net-new objects.** It contains no
  `ALTER TABLE`, no `DROP`, no `UPDATE`/`DELETE`, and touches no existing table
  (`user`, `business`, `outbox`, `agent_plan`, `daily_plan_export`, `dashboard_segment`, or
  any other table from `0001`–`0007`).
- **No existing column, `CHECK`, index, or FK on any current table changes.** `user`'s
  shape (as rebuilt by `0007`) is untouched; `business`'s shape is untouched. The only
  cross-table reference this migration adds is `user_audit_log.business_id`'s outbound FK
  *to* `business(id)` — nothing points *at* `user_audit_log` from an existing table, so no
  existing table's constraints are affected.
- **No existing request/response contract changes.** This is a schema-only file — it wires
  to nothing at the application layer by itself. The capture call sites
  (`entities/users/{adminController,repository}.js`) and the new read endpoint
  (`GET /api/v1/audit-log`) are separate, already-specified build steps
  (`docs/architecture/audit-trail-architecture.md`, `docs/specs/audit-api-contract.md`) that consume this
  table — until they land, `0008` alone is inert: an empty table with no reader or writer,
  applied automatically by the unchanged runner on next startup, exactly as `0006`/`0007`
  were.
- **No regression risk to running features.** Because the migration adds a table and
  nothing else, every existing query in the codebase — which references `user`, `business`,
  and the other pre-existing tables by name — compiles and runs identically before and
  after `0008` applies. The runner's transactional, idempotent apply (§1) means a failed
  partial apply cannot leave the schema in a half-migrated state either.

---

## 8. Volume note (flagged, not decided — matches PRD §2.2/§8)

Growth is strictly append-only and unbounded by construction (§6) — this table's row count
is monotonic in the number of create/deactivate/reactivate actions ever taken, platform-wide,
for the product's life, unlike `user` itself (bounded by headcount). Write volume is low
relative to this schema's read-hot tables (`progress_event`, business-activity-driven) since
capture fires only on user-management actions. No retention period, row cap, or archival
mechanism is specified or implied by this migration — that remains the explicit open
decision `docs/product/audit-trail-prd.md` §8 flags. If retention work begins later, the shape this
codebase already uses for a comparable problem (`daily_plan_export`'s append-then-freeze
pattern) is the more plausible fit than in-place deletion, which this migration deliberately
makes impossible via the triggers in §6 without a further migration that first drops them.

---

## 9. Test-suite impact (build follow-up, not made by this document)

- `db/migrations/tests/migration-runner.test.js:11-21`'s hard-coded expected file list —
  currently `['0001_init.sql', ..., '0007_user_roles_status.sql']` — must gain
  `'0008_user_audit_log.sql'` once that file is created under `db/migrations/`. `0009` is not
  added to that list unless/until it is actually created and run.
- A new test asserting the two triggers reject `UPDATE`/`DELETE` (and that a normal
  `INSERT` still succeeds) is recommended alongside whatever suite the capture-wiring build
  step adds — concrete test target for PRD AC10/AC11, not written here (this document is
  migration spec only).

---

## STATUS

- **Proven (read/confirmed live 2026-07-30):** `docs/architecture/capabilities/database.md` (runner
  contract — numbered files, one transaction each, `_migrations` bookkeeping, forward-only);
  `db/migrations/0001_init.sql`–`0007_user_roles_status.sql` (current file set, confirming
  `0008` is the next unclaimed number and no existing file declares a `TRIGGER`);
  `db/migrations/tests/migration-runner.test.js` (hard-coded `0001..0007` file-list assertion
  and the idempotent/transactional-apply tests this new file must satisfy);
  `docs/architecture/data-architecture.md` (JSON-as-`TEXT` policy, `diff_preview` precedent, no native
  `ENUM`/`JSONB`, append-only-ledger vs. soft-delete split, business_id-leading index
  convention); `docs/architecture/data-model-users.md` (no-FK-to-user convention for actor/target
  columns, `0007`'s rebuild-vs-new-table rationale); `docs/architecture/audit-trail-architecture.md` and
  `docs/specs/audit-api-contract.md` (both already reference `user_audit_log`'s table name and
  column names verbatim — confirmed consistent with this doc, not re-decided here).
- **Unproven:** No SQL was executed against a real or in-memory database in this task.
  `0008_user_audit_log.sql` and `0009_rollback_user_audit_log.sql` are specified here but
  **not created** under `db/migrations/`, and neither was run through
  `db/migrations/tests/migration-runner.test.js` or any other harness — the triggers'
  `UPDATE`/`DELETE`-rejection behavior follows documented SQLite semantics but is
  unverified by an actual test run in this task. No application code (capture wiring, read
  endpoint, auth guard, repository module) was written or modified — those remain separate
  build steps per `docs/architecture/audit-trail-architecture.md` and `docs/specs/audit-api-contract.md`.
- **Open questions:** None blocking this migration's shape. Carried forward, unresolved by
  design (not this doc's job): retention/volume policy (§8, PRD §2.2); a platform-wide
  correlation id, if ever introduced, is additive per §3.2's stated mechanism. The read
  access model (operator + own-business business_admin) is already resolved in
  `docs/specs/audit-api-contract.md` §2.3 and does not affect this schema either way.
