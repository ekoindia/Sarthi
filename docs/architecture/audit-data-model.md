# Data Model — User/Role/Permission Audit Trail

**Owner:** Architecture · **Status:** Final for build — schema/migration spec
**Date:** 2026-07-30
**Scope:** schema, migration, and read-query indexing only. No controller/handler code, no
capture wiring into `adminController.js`/`repository.js`, no route, no frontend — all
downstream build work against this schema. Implements
[`docs/product/audit-trail-prd.md`](../product/audit-trail-prd.md) (product requirements); does not
redesign it.

---

## 0. Existing conventions this doc follows (read live, 2026-07-30)

| Piece | Where confirmed | Convention taken |
|---|---|---|
| DB engine | `docs/architecture/capabilities/database.md`; `better-sqlite3` in the runner snippet; `db/migrations/tests/helpers` use `node:sqlite`'s `DatabaseSync` for tests | SQLite. No ORM — hand-written SQL via prepared statements, one repository module per resource (`apps/server/src/entities/users/repository.js`). |
| Migration tool | `docs/architecture/capabilities/database.md` — numbered `.sql` files in `db/migrations/`, applied once each in its own transaction, recorded in a `_migrations` table by the runner in `getDb()`; **never edit an applied file** | Numbered-SQL, forward-only, no down-runner. Current set: `0001_init.sql` … `0007_user_roles_status.sql` (confirmed via `ls db/migrations/`). Next file is `0008`. |
| Table naming | `user`, `business`, `outbox`, `agent_plan`, `daily_plan_export`, `dashboard_segment` (`db/migrations/000*.sql`, `docs/architecture/data-architecture.md`) | Singular noun, `snake_case`. A table scoped to the `user` domain is prefixed `user_*` (no existing precedent table is prefixed this way yet, but `user` itself and its FK-bearing siblings establish the domain-prefix pattern used in `docs/architecture/data-architecture.md` for other entities, e.g. `daily_plan_export_nudge`). |
| Column naming/types | `db/migrations/0006_users.sql`, `0007_user_roles_status.sql` | `id TEXT PRIMARY KEY` (app-generated `crypto.randomUUID()`, no prefix — `apps/server/src/entities/businesses/repository.js:104`, reused by `entities/users/adminController.js#create`); timestamps are `INTEGER NOT NULL` epoch-milliseconds, **always supplied by the application as `Date.now()`** at write time — **no table in this schema uses a SQL-level `DEFAULT`/`CURRENT_TIMESTAMP` for a timestamp column**; enums are `TEXT NOT NULL CHECK (col IN (...))`, not a native `ENUM` (`docs/architecture/data-architecture.md` line 857: "No native `ENUM`/`ARRAY`/`JSONB` types — handled with `CHECK` constraints"). |
| `created_by`/`updated_by`-style actor columns | `docs/architecture/data-model-users.md` §1.4: "`AgentPlan.acknowledged_by` and every entity's `created_by`/`updated_by` store a `user.id` **by value, with no FK** to `user`" (confirmed: no migration file declares `FOREIGN KEY (... ) REFERENCES user(id)`) | An actor-id column referencing `user.id` is stored **by value, no FK** — a user being deactivated (never hard-deleted) can't orphan a reference, and this repo has no hard-delete path on `user` at all. |
| Old→new value storage | `docs/architecture/data-architecture.md` line 633, the bulk-upload `diff_preview` column: `` diff_preview TEXT, -- JSON: {field: {old, new}} for update rows, pre-commit `` | This is the **existing, direct precedent** for "old→new for a set of changed fields" — a JSON `TEXT` column shaped `{field: {old, new}}`. Reused verbatim, not reinvented (§0's `JSON` row: "Stored as serialized JSON... Never queried by shredding JSON in SQL for hot paths"). |
| Append-only ledger precedent | `docs/architecture/data-architecture.md` §4.3: `progress_event`, `agent_plan`, `nudge`, `daily_plan_export` are "treated as **append-only ledgers**... never soft-deleted"; line 465-467: "`daily_plan_export` rows are never updated or deleted — a re-trigger... inserts a **new** row" | The new table belongs on this side of the soft-delete-vs.-ledger split, not the mutable-current-state side (`user` itself). |
| Composite index convention for scoped list queries | `db/migrations/0007_user_roles_status.sql`: `idx_user_business_id_role ON user(business_id, role)`; `docs/architecture/data-architecture.md` §5: "every index... leads with `business_id`" | Every index on a business-scoped table leads with `business_id`, matching the query shape every handler actually issues (`WHERE business_id = :callerBusinessId AND ...`). |
| Pagination / filtering contract for the read endpoint | `docs/specs/api-contract.md` §0.4 (cursor `?limit=&cursor=`, `{data, page:{limit,next_cursor,total_count}}`, stable `created_at, id` ordering) and §0.5 (AND-combined query-param filters) | Indexes below are chosen to serve exactly this query shape — filtered scans ordered by `(created_at, id)`, not a full-table sort. |
| Migration test impact | `db/migrations/tests/migration-runner.test.js:11-21` hard-codes the file list `0001..0007` | Adding `0008` (and a rollback `0009`, if ever run) requires extending that array — flagged as build follow-up, not done in this doc, exactly as `docs/architecture/data-model-users.md` §3.5 flagged the same for `0007`. |

---

## 1. Table: `user_audit_log`

One row per successful mutation on M1 (`POST /api/v1/users` — create), M2 (`PATCH
.../:id {status:'deactivated'}` — deactivate), or M3 (`PATCH .../:id {status:'active'}` —
reactivate), per `docs/product/audit-trail-prd.md` §0.2/§3. A failed/refused mutation (`422`,
`403`, `404`, `409 last_admin`) writes nothing — enforced at the call site (repository
layer), not by this schema.

### 1.1 Full DDL

```sql
CREATE TABLE user_audit_log (
  id                 TEXT PRIMARY KEY,
  business_id        TEXT NOT NULL,
  actor_user_id      TEXT NOT NULL,
  actor_role         TEXT NOT NULL,
  target_entity_type TEXT NOT NULL DEFAULT 'user',
  target_entity_id   TEXT NOT NULL,
  action             TEXT NOT NULL,
  changes            TEXT NOT NULL,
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

### 1.2 Column-by-column

| Column | Type | Nullable | Default | Meaning |
|---|---|---|---|---|
| `id` | `TEXT` | NOT NULL (PK) | — | `crypto.randomUUID()`, generated by the application at write time — same convention as `user.id`/`business.id` (§0). |
| `business_id` | `TEXT` | NOT NULL | — | Tenancy anchor. **Always** `req.auth.businessId` of the calling `business_admin` — never client input, never derived from the target row (matches `docs/architecture/data-model-users.md` §5's "always bind `business_id` to the caller's own session value" rule). Every M1–M3 handler requires `business_admin`, and every `business_admin` session is pinned to exactly one non-null `business_id` (`apps/server/src/auth.js#createSession`, `db/migrations/0007_user_roles_status.sql`'s `CHECK`), so this column is safe as `NOT NULL` with no `operator`/platform-wide row ever produced by capture. `FOREIGN KEY REFERENCES business(id)` — safe because `business` is soft-deleted, never hard-deleted (`docs/architecture/data-architecture.md` §4.3), so this FK can never be orphaned by a business's own lifecycle. |
| `actor_user_id` | `TEXT` | NOT NULL | — | The authenticated caller who performed the mutation (`req.auth.userId`) — never a client-supplied "acting as" field (PRD §3, Actor row). Stored **by value, no FK to `user(id)`** — same convention as `created_by`/`updated_by` on `user` itself (§0), so a later deactivation of the actor's own account never orphans this reference. |
| `actor_role` | `TEXT` | NOT NULL | — | The actor's role *at the time of the action* (`req.auth.role`). Today this is always `'business_admin'` (only role permitted on M1–M3, `adminAuth.js#isBusinessAdmin`), but it is captured as its own column rather than assumed, per PRD §8's open recommendation ("capture the actor's role... for completeness when an actor's own role later changes") and so a future role-change/remove endpoint (§3.4) doesn't need a column added, only a value change. `CHECK` reuses the exact three-value `ROLES` enum (`apps/server/src/auth.js:16`, `db/migrations/0007`'s `role` `CHECK`) as a backstop against a bad value — same "app-layer allowlist, DB `CHECK` as backstop" pattern used throughout this codebase (`docs/architecture/data-model-users.md` §5.1). |
| `target_entity_type` | `TEXT` | NOT NULL | `'user'` | What kind of entity changed. Every M1–M3 event targets a `user` row (PRD §3: "always the `user` entity"), so this is `'user'` for every row this PRD's capture writes. Kept as its own column, `CHECK`-constrained to a single value today, so widening to a second entity type later (PRD explicitly scopes that out, §2.2) is a `CHECK`-widening migration — the same low-risk shape as `0007`'s `role` `CHECK` widening — rather than a new column. |
| `target_entity_id` | `TEXT` | NOT NULL | — | The target `user.id` (the user created, deactivated, or reactivated). Stored **by value, no FK** — same rationale as `actor_user_id`; a target user is never hard-deleted in this schema, but the no-FK convention is kept for symmetry and because this table must never block on `user` table shape changes. |
| `action` | `TEXT` | NOT NULL | — | One of `'create'`, `'deactivate'`, `'reactivate'` — one value per mutation path M1/M2/M3 (PRD §3.1–§3.3). `CHECK`-constrained now; PRD §3.4 flags `role-change`/`remove` as future values, added the same way `0007` widened `role`'s `CHECK` — a new migration, never an edit to this one. |
| `changes` | `TEXT` (JSON) | NOT NULL | — | Old→new values for the field(s) that changed, shaped `{"<field>": {"old": <value or null>, "new": <value>}}` — **reusing the existing `diff_preview` JSON convention** (`docs/architecture/data-architecture.md` line 633) rather than inventing a new shape. For `create` (M1): `{"role": {"old": null, "new": "standard_user"}, "status": {"old": null, "new": "active"}}`. For `deactivate`/`reactivate` (M2/M3): `{"status": {"old": "active", "new": "deactivated"}}` (or the reverse). Never contains `password`/`password_hash` in any form (PRD FR4, AC5) — the capture call site is responsible for this, not the schema, but it is called out here because it is the one column a careless capture call could leak credentials into. Small, per-row, never independently filtered/sorted → JSON `TEXT` is the correct choice per this repo's own rule (`docs/architecture/data-architecture.md` §0: "Never queried by shredding JSON in SQL for hot paths"); nothing in `changes` needs to be a query predicate — `action`, `target_entity_id`, `actor_user_id`, `business_id`, and `created_at` (all real columns, all indexed, §1.3) already cover every filter FR8 requires. |
| `created_at` | `INTEGER` | NOT NULL | — (app-supplied, not SQL `DEFAULT`) | Epoch-milliseconds, same `Date.now()` the mutation's own `updated_at` uses (`repository.js#changeStatus`/`#create`) — **written in the same transaction, from the same clock read**, so a record's timestamp and its mutation's timestamp never drift. "Server-side default" is enforced by the write path, not a SQL-level `DEFAULT CURRENT_TIMESTAMP`: this repo has **no precedent** for a SQL-level timestamp default anywhere in `db/migrations/0001`–`0007` (§0), and the capture call site (downstream of this doc) is the only code permitted to produce this table's `INSERT`, exactly as `password.js#hash` is the only producer of `password_hash` (§0) — so "server-controlled, never client-supplied" is achieved the same way every other timestamp in this schema already achieves it. |

There is no `updated_at`/`updated_by` — an append-only row is never updated, so those
columns would always be null/unused (§2).

### 1.3 Index rationale, one per FR8 filter plus ordering

| Index | Serves |
|---|---|
| `idx_user_audit_log_business_created (business_id, created_at, id)` | The default list query — every read is scoped to a business (`FR7`), ordered most-recent-first with the stable `(created_at, id)` secondary key `docs/specs/api-contract.md` §0.4 requires, and a `from`/`to` time-range filter (FR8) is a range scan on this same index's trailing columns. Also backs cursor pagination directly: the opaque cursor decodes to `(created_at, id)`, and `WHERE business_id = ? AND (created_at, id) < (:cursor_created_at, :cursor_id)` is a single index seek. |
| `idx_user_audit_log_business_target (business_id, target_entity_id, created_at)` | FR8's "filter by the affected user" — "show me everything that happened to user X," always AND-combined with the tenancy scope. |
| `idx_user_audit_log_business_actor (business_id, actor_user_id, created_at)` | FR8's "filter by the acting user" — "show me everything admin Y did." |
| `idx_user_audit_log_business_action (business_id, action, created_at)` | FR8's "filter by action type" — e.g. "show only deactivations." |
| `idx_user_audit_log_created (created_at, id)` | PRD §8 leaves open whether the endpoint is `operator`-only platform-wide or also `business_admin`-scoped. If `operator` access is unscoped (no `business_id` predicate), every `business_id`-led index above is useless for that query shape; this index keeps a platform-wide "most recent across all businesses" scan (and its own time-range filter) off a full table scan regardless of how §8 is resolved. If the resolution is "always scoped, even for `operator`," this index is simply unused, not harmful — it costs write-amplification on every `INSERT`, which is priced into §4 below. |

Five indexes plus the PK on an insert-only table is deliberately generous — there is no
`UPDATE` cost to weigh against it (§2), and FR8's four independent filters each need
their own leading composite to stay a seek rather than a scan at volume (§4).

---

## 2. Immutability / append-only approach

Three layers, from weakest to strongest, matching this codebase's existing "allowlist +
`CHECK`-backstop" discipline (`docs/architecture/data-model-users.md` §5.1) rather than relying on any
single one:

1. **No `UPDATE`/`DELETE` is ever written against this table, anywhere in the codebase.**
   The (downstream, out-of-scope-here) repository module for this table exposes exactly
   one write function — an `insert`/`append` — and no `update`/`delete` export, mirroring
   `entities/users/repository.js` exposing `create`/`changeStatus` but never a hard
   `DELETE FROM user`. AC10 ("a reviewer confirms this by code inspection — no
   `UPDATE`/`DELETE` statement targets the new table anywhere in the diff") is satisfied
   structurally: there is no function to call.
2. **A `CHECK`-style backstop is not expressible for "no `UPDATE`/`DELETE`"** (a `CHECK`
   only validates row content, not statement type), so this doc adds the one SQLite
   mechanism that actually enforces it at the engine layer: the two `BEFORE
   UPDATE`/`BEFORE DELETE` triggers in §1.1 (`trg_user_audit_log_no_update`,
   `trg_user_audit_log_no_delete`), each `RAISE(ABORT, ...)` unconditionally. This is
   **new to this repo's migration set** — no existing `db/migrations/*.sql` file declares a
   `TRIGGER` (confirmed: no match for `TRIGGER` anywhere in the repo) — but it is a
   standard SQLite feature, requires no runner change (a migration file is arbitrary SQL,
   `docs/architecture/capabilities/database.md`), and directly satisfies §5.1's "this is the defining
   property of an audit trail (if it can be edited, it isn't one)": even a future bug that
   *did* write an `UPDATE`/`DELETE` against this table fails loudly (the whole transaction
   rolls back, per the runner's per-file transaction wrapping) rather than silently
   succeeding. This is defense-in-depth on top of (1), not a replacement for it — (1) is
   what a code reviewer checks per AC10; (2) is what stops the mistake (1) is trying to
   prevent from ever reaching production data.
3. **No endpoint ever exposes `PATCH`/`PUT`/`DELETE` on this resource** (PRD FR6, AC7) —
   an API-layer control, downstream of this doc, that (1) and (2) exist to back up, not
   duplicate.

This places `user_audit_log` unambiguously on the **append-only-ledger** side of this
codebase's existing soft-delete-vs.-ledger split (`docs/architecture/data-architecture.md` §4.3),
alongside `agent_plan`/`daily_plan_export` — but goes one step further than those tables'
precedent (which rely on discipline alone, no triggers) because an audit trail's integrity
guarantee is stronger by definition: those tables' "append-only" property is a design
choice for correctness; this table's is the entire point of the feature.

---

## 3. Migration

### 3.1 Forward — `db/migrations/0008_user_audit_log.sql`

```sql
-- 0008_user_audit_log.sql — append-only audit trail for user/role/permission changes.
-- See docs/architecture/audit-data-model.md (this migration's design doc) and docs/product/audit-trail-prd.md
-- (product requirements). Adds ONE new table; no existing table is touched.
--
--   - One row per successful create/deactivate/reactivate on `user`
--     (docs/product/audit-trail-prd.md §0.2, §3) — capture wiring into
--     entities/users/{adminController,repository}.js is downstream build work, not this
--     file.
--   - Append-only by construction: no UPDATE/DELETE statement anywhere in the
--     application is permitted to target this table (repository module exposes insert
--     only), backed at the engine layer by two triggers that reject any UPDATE/DELETE
--     attempt outright (docs/architecture/audit-data-model.md §2).
--   - `business_id`, `actor_user_id`, `target_entity_id` are captured by value; only
--     `business_id` carries an FK (business is soft-deleted, never hard-deleted, so this
--     FK can never orphan) — actor/target user ids follow this repo's existing
--     created_by/updated_by-style no-FK-to-user convention (docs/architecture/data-model-users.md §1.4).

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

Safety notes:
- A brand-new `CREATE TABLE`, not a rebuild — unlike `0007`, this needs no
  `create-copy-drop-rename` dance (that pattern exists solely because SQLite's `ALTER
  TABLE` can't add a table-level `CHECK` to an *existing* table, `docs/architecture/data-model-users.md`
  §3.1; a new table has no such restriction).
- Runs inside the one transaction the runner already wraps every migration file in
  (`docs/architecture/capabilities/database.md`) — if any statement fails, the whole file rolls back
  and `_migrations` never records it.
- No existing table's FK references `user_audit_log` (it doesn't exist yet), and this
  file's own `FOREIGN KEY (business_id) REFERENCES business(id)` cannot fail against an
  empty table.
- **Build follow-up, not done here:** `db/migrations/tests/migration-runner.test.js:11-21`'s
  hard-coded file-list assertion needs `'0008_user_audit_log.sql'` appended — the same
  one-line follow-up `docs/architecture/data-model-users.md` §3.5 flagged for `0007`.

### 3.2 Rollback — `db/migrations/0009_rollback_user_audit_log.sql`

This repo's runner is forward-only with no down-runner (§0) — "rollback" means a second
forward-numbered migration, the same pattern `docs/architecture/data-model-users.md` §3.4 used for
`0007`/`0008_rollback_user_roles_status.sql`.

```sql
-- 0009_rollback_user_audit_log.sql — reverses 0008_user_audit_log.sql. Only apply if
-- 0008 must be backed out before any code depending on it has shipped/run.
--
-- THIS IS A LOSSY, DESTRUCTIVE ROLLBACK: dropping user_audit_log permanently discards
-- every captured audit record — there is no data-preserving "undo" for an append-only
-- ledger's own table, by definition (the table's entire purpose is to be the only copy
-- of this history). Only safe if no audit record written since 0008 shipped has any
-- value that must be retained — e.g. immediately after 0008 lands, before any real
-- create/deactivate/reactivate has occurred against it. If real audit history exists,
-- back it up out-of-band (e.g. export the table) before running this file, as a manual,
-- reviewed operational step — this migration does not do that for you.

DROP TABLE user_audit_log;
```

The triggers (`trg_user_audit_log_no_update`, `trg_user_audit_log_no_delete`) and all
five indexes are dropped implicitly with the table — SQLite requires no separate `DROP
INDEX`/`DROP TRIGGER` before `DROP TABLE`.

**Operational precondition, stated plainly (mirroring `docs/architecture/data-model-users.md` §3.4's
same warning for `0008_rollback_user_roles_status.sql`):** `0009` destroys data with no
recovery path inside this migration system. It must never run against a database with
real audit history without a business/security owner explicitly accepting the loss of
that history first — which, for an audit trail, is a materially higher-stakes decision
than the `0008_rollback_user_roles_status.sql` precedent (that file "merely" re-widened
access; this one deletes the accountability record itself).

### 3.3 Test-suite impact (build follow-up, not done by this doc)

- `db/migrations/tests/migration-runner.test.js:11-21`'s hard-coded expected file list must
  gain `'0008_user_audit_log.sql'` (§3.1). `0009` is not added to that list unless/until
  it is actually created and run — per the `0007`/`0008_rollback_user_roles_status.sql`
  precedent, the rollback file is specified here but is not created under `db/migrations/`
  by this doc, exactly as `docs/architecture/data-model-users.md` did not create its own rollback file.
- A new test asserting the two triggers actually reject `UPDATE`/`DELETE` (and that a
  normal `INSERT` still succeeds) is recommended alongside whatever test suite the
  capture-wiring build step adds — out of scope to write here (this doc is schema/
  migration only, §0), but flagged so AC10/AC11 (`docs/product/audit-trail-prd.md` §7) have a
  concrete test target.

---

## 4. Retention / volume considerations (flagged, not decided — matches PRD §2.2/§8)

`docs/product/audit-trail-prd.md` §2.2 explicitly defers a retention/archival/purge policy as a
follow-on decision, and §8 flags it as open, not silently "keep forever." This doc does
not resolve it either — consistent with that deferral — but notes the volume-shape facts
a future retention decision needs, since they follow directly from this schema:

- **Growth is strictly append-only and unbounded by construction (§2)** — every table row
  this schema can ever produce stays forever unless a future, explicitly-reviewed
  migration prunes it. Unlike `user` itself (bounded by headcount) or `outbox` (transient,
  arguably prunable once delivered), this table's row count is monotonic in the number of
  create/deactivate/reactivate actions ever taken, platform-wide, for the life of the
  product.
- **Write volume is low relative to read-hot tables in this schema.** Capture fires only
  on M1–M3 (user-management actions), which are inherently low-frequency compared to,
  say, `progress_event` (business-activity-driven, `docs/architecture/data-architecture.md`) — so
  write amplification from five indexes plus two triggers (§1.3, §2) is not a
  near-term performance risk. It becomes one only at a scale (many businesses, each with
  frequent team churn, over years) this doc has no data to size today.
- **This is a single-file SQLite database** (`docs/architecture/capabilities/database.md`'s
  `DATABASE_FILE`) — there is no partitioning/sharding mechanism available the way a
  server-based engine might offer. If retention is ever needed, the shape this codebase
  already uses for a comparable problem is `daily_plan_export`'s pattern: an
  append-then-freeze external artifact, not in-place deletion. A future archival design
  (out of scope here) would more plausibly export old rows to cold storage and leave a
  smaller "recent window" in `user_audit_log`, rather than a `DELETE ... WHERE created_at
  < ?` against a table this migration deliberately makes impossible to `DELETE` from at
  all (§2) — any real purge would require a *new* migration that first drops the
  `trg_user_audit_log_no_delete` trigger, a deliberately hard-to-do-by-accident design
  property, not an oversight.
- **Index cost at scale:** the five indexes in §1.3 each cost roughly one B-tree entry
  per row on every `INSERT` — reasonable at the write volume above, but the first thing
  to revisit if retention policy work ever begins (e.g. whether
  `idx_user_audit_log_created`, needed only if `operator` access is ever unscoped per
  §8's open question, earns its keep once real query patterns are observed).

No specific retention period, row cap, or archival mechanism is specified or implied by
this schema — that remains the explicit open decision `docs/product/audit-trail-prd.md` §8 flags.

---

## 5. What's explicitly out of scope here

No capture-wiring code (`entities/users/adminController.js`/`repository.js` changes), no
read-endpoint route/controller/auth-guard module, no response payload shape, no frontend
— all downstream of this doc, left for the build (`docs/product/audit-trail-prd.md` §2.1/§6). No
resolution of PRD §8's open access-scope question (`operator`-only vs. `operator` +
`business_admin`-own-business) — §1.3's indexing covers either resolution, but this doc
does not pick one. No retention/archival mechanism (§4). No change to any existing table,
migration, or `entities/users/*` request/response contract.

---

**STATUS**

- **Proven (read/confirmed live on 2026-07-30):** `docs/product/audit-trail-prd.md` (full PRD,
  read in full); `db/migrations/0001`–`0007` (current file set and DDL, confirming `0008` is
  the next unclaimed number and no `TRIGGER` exists anywhere in the current migration
  set); `docs/architecture/capabilities/database.md` (migration runner contract — no runner change
  needed for a new table or for triggers); `db/migrations/tests/migration-runner.test.js`
  (hard-coded `0001..0007` file-list assertion, confirming the same follow-up pattern
  `docs/architecture/data-model-users.md` §3.5 already established for `0007`); `docs/data-model-
  users.md` (full read — `user` DDL/rebuild rationale, no-FK-to-user convention for
  actor-style columns, composite-index-leads-with-business_id convention);
  `docs/architecture/data-architecture.md` (append-only-ledger vs. soft-delete split §4.3; `diff_preview`
  JSON old/new convention, line 633; JSON-column usage rule, §0; no native `ENUM`/`JSONB`,
  line 857); `docs/specs/api-contract.md` §0.4–§0.5 (pagination/filtering conventions this
  table's indexes are built to serve); `apps/server/src/entities/users/{adminAuth,
  adminController,repository}.js` (confirmed the exact three mutation paths, that only
  `business_admin` sessions reach them, that every such session carries a non-null
  `business_id`, and the exact before/after state each mutation already reads —
  `repository.js#changeStatus`'s `target.status`/`targetStatus`).
- **Unproven:** No SQL was executed against a real or in-memory database in this task —
  `0008_user_audit_log.sql` and `0009_rollback_user_audit_log.sql` are specified here but
  **not created** under `db/migrations/`, and neither was run through
  `db/migrations/tests/migration-runner.test.js` or any other harness. The two triggers'
  actual `UPDATE`/`DELETE`-rejection behavior was not exercised against a live SQLite
  instance in this task — it follows documented SQLite `TRIGGER`/`RAISE(ABORT, ...)`
  semantics but is unverified by a test run here. No application code (capture wiring,
  read endpoint, auth guard) was written or modified. This document is schema, migration,
  and index design only — everything in §5 remains to be built.
- **Open questions:** carried forward from `docs/product/audit-trail-prd.md` §8 unresolved by
  this doc — (1) `operator`-only vs. `operator`+`business_admin`-own-business read access
  (§1.3's indexing serves either); (2) retention/volume policy (§4, explicitly flagged
  facts only, no policy chosen). Neither is a security ambiguity — append-only/immutability
  (§2) and the no-credential-leakage rule for `changes` (§1.2) are hard requirements
  regardless of how these are ultimately resolved.
