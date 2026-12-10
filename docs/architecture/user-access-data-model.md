# User & Access Data Model — schema changes and migration

**Owner:** Architecture · **Status:** Draft v1 — schema/migration design for the build agent
**Date:** 2026-07-29
**Type:** Schema-level design for the CHANGE described in
[`docs/product/prd-user-access-management.md`](../product/prd-user-access-management.md),
[`docs/specs/roles-permissions-matrix.md`](../specs/roles-permissions-matrix.md), and
[`docs/specs/user-access-management-spec.md`](../specs/user-access-management-spec.md). This document is
**schema and migration only** — no route names, no payload shapes, no UI. Read those three docs
first for product/security intent; this doc is the concrete DDL/query-contract they deliberately
left unspecified (`user-access-management-spec.md` §5, "Schema and API design... is downstream
design work").

---

## 0. What exists today (read directly from the repo, not assumed)

| Fact | Where confirmed |
|---|---|
| `user` table, one migration, no active/deactivated column, no `standard_user` role | `db/migrations/0006_users.sql` |
| `ROLES = ['operator', 'business_admin']` | `apps/server/src/auth.js:16` |
| `user` repository exposes only `findByEmail`, `findById`, `create` — no list/deactivate/remove | `apps/server/src/entities/users/repository.js` |
| Password hashing: Node `crypto.scryptSync`, format `scrypt$<cost>$<saltB64>$<hashB64>`, random salt per hash, constant-time verify, dummy-salt timing burn on malformed/missing hash | `apps/server/src/entities/users/password.js` |
| Session actor shape `{ role, businessId, userId }`; `businessId` forced to `null` for `role='operator'`, forced to `String(businessId)` for everyone else at mint time | `apps/server/src/auth.js` (`createSession`) |
| Migration runner: numbered `.sql` files in `db/migrations/`, applied in filename order, each in one transaction, recorded in `_migrations(name, applied_at)`; **already-applied files are never edited, only superseded by a new numbered file**; no down/rollback runner exists | `docs/architecture/capabilities/database.md`, `db/migrations/tests/migration-runner.test.js` |
| Business-scope deny-by-default contract: present+member → allow; present+not-member → `403 forbidden`; absent+pinned(business role) → own business; absent+unpinned(operator) → `403 business_scope_required`, never "all" | `docs/architecture/security-scope-isolation.md` §3 |
| `entities/businesses/auth.js` pattern: a dedicated `auth.js` per resource with `isOperator`/`isAdminOwn`/scope-resolution helpers, no ad hoc checks in handlers | `apps/server/src/entities/businesses/auth.js` |
| Seeded users today: `user_sample_admin` (`business_admin`, `biz_sample`), `user_sample_operator` (`operator`, `business_id NULL`) | `docs/runbooks/first-run-seed.md` §3.2 |
| Migration test currently asserts the exact file list `0001..0006` | `db/migrations/tests/migration-runner.test.js:11-21` |

**Net:** the `user` table needs four column-level additions (role widened to include
`standard_user`, an active/status flag, and the role/tenancy invariants tightened with real
constraints) plus supporting indexes — no new table. Every existing row must remain valid and
loginable after migration; nobody is locked out.

---

## 1. Schema changes

### 1.1 `user` table — before / after

**Today** (`db/migrations/0006_users.sql`):

```sql
CREATE TABLE IF NOT EXISTS user (
  id            TEXT PRIMARY KEY,
  business_id   TEXT,                       -- NULL only for role='operator'
  role          TEXT NOT NULL,              -- 'operator' | 'business_admin'
  email         TEXT NOT NULL,
  password_hash TEXT NOT NULL,              -- scrypt, salted (never plaintext)
  created_at    INTEGER NOT NULL,
  created_by    TEXT NOT NULL,
  updated_at    INTEGER NOT NULL,
  updated_by    TEXT NOT NULL,
  FOREIGN KEY (business_id) REFERENCES business(id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_user_email ON user(lower(email));
```

**After** — same table, two new columns, plus constraints and indexes added via `ALTER TABLE`
(SQLite cannot add a `CHECK` constraint to an existing table via `ALTER TABLE ADD COLUMN`, so the
role/tenancy invariant is enforced by rebuilding the table — see §3.1 for why and exactly how):

| Column | Type | Nullable | Default | Meaning |
|---|---|---|---|---|
| `id` | TEXT | NOT NULL (PK) | — | unchanged |
| `business_id` | TEXT | NULL only for `role='operator'` | — | unchanged column; **tightened invariant** (§1.2) |
| `role` | TEXT | NOT NULL | — | unchanged column; **value set widened** to `'operator' \| 'business_admin' \| 'standard_user'` |
| `email` | TEXT | NOT NULL | — | unchanged |
| `password_hash` | TEXT | NOT NULL | — | unchanged; scrypt, salted, never plaintext (§4) |
| `status` | TEXT | NOT NULL | `'active'` | **new.** `'active' \| 'deactivated'` — see §1.3 |
| `created_at` / `created_by` / `updated_at` / `updated_by` | as today | NOT NULL | — | unchanged |

No `invited_at` / `invite_token` / separate invite-state column is added — see §1.4 for why, per
the PRD's explicit exclusion of email-delivered invites.

### 1.2 `business_id` invariant, tightened

Today's comment-only rule ("`business_id` is NULL only for `role='operator'`") becomes a real
`CHECK` constraint on the rebuilt table:

```sql
CHECK (
  (role = 'operator'      AND business_id IS NULL)
  OR
  (role IN ('business_admin', 'standard_user') AND business_id IS NOT NULL)
)
```

This is the DB-layer half of "the operator is a member of nothing, not everything" — the
application (`auth.js#createSession`) already enforces this at session-mint time; the constraint
means a bad row (e.g. a `business_admin` with `business_id = NULL`, or an `operator` with a
`business_id` set) can never be *written*, not just never *minted into a session*. `standard_user`
is pinned to exactly one business by the same mechanism `business_admin` already uses — per
`user-access-management-spec.md` §1, tenancy pinning is identical between the two roles; only
capability differs.

**How the operator is represented:** unchanged from today — a row with `role = 'operator'`,
`business_id = NULL`. There is no separate "platform" pseudo-business row and none is introduced;
`business_id IS NULL` *is* the operator representation, and the CHECK above is what makes that
representation the only one an `operator` row can ever have.

### 1.3 `status` column (active/deactivated)

- `status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deactivated'))`.
- Two values only — no `'pending'`/`'invited'` state (§1.4).
- **Login gate:** `POST /api/v1/login`'s `findByEmail` lookup must additionally filter or check
  `status = 'active'`; a `deactivated` row returns the same `401 invalid_credentials` as
  wrong-password or unknown-email (PRD §4.3, §3.6 — anti-enumeration; this doc does not restate
  the handler change, only the column it reads).
- **"Remove" semantics (PRD open question, resolved here at the schema layer):** this schema
  implements remove as **permanent deactivation** (`status = 'deactivated'`), never a hard
  `DELETE FROM user`. Reasons, stated once so downstream code doesn't have to re-derive them:
  1. `AgentPlan.acknowledged_by`, and every entity's `created_by`/`updated_by` (`docs/architecture/data-model.md`
     §0 "Audit fields") store a `user.id` by value, with **no foreign key** to `user` (confirmed:
     `db/migrations/0002_entities_goals.sql` and `0006_users.sql` — no table declares `FOREIGN KEY
     (created_by) REFERENCES user(id)`). A hard delete wouldn't be blocked by a DB constraint, but
     it would silently orphan every audit reference to that id, which the PRD explicitly
     prohibits (§3.2: "must not orphan or corrupt audit trails").
  2. A soft flag preserves `idx_user_email`'s uniqueness history and lets a business admin see
     *who* used to have access (list-with-status), which the PRD's "manage: deactivate/remove"
     framing implies is one screen, not two destructive-vs-nondestructive code paths.
  3. It is trivially reversible (re-activate by flipping the flag) if a removal was a mistake —
     hard delete is not.
  - Net: **"deactivate" and "remove" are the same DB operation** (`status = 'deactivated'`) in
    this schema. If the build wants a UI-level distinction (e.g. "removed" hides the row from the
    default list view while "deactivated" still shows it grayed-out), that is a query-filter
    choice on top of this one column, not a second column — flagged as an open question in §6 if
    the build wants that distinction; this doc does not mandate it.

### 1.4 Invited-vs-created state — not modeled

Per the PRD (§3.1 "Out of scope: Email-delivered invitations... no such capability exists"), an
"invite" in this feature is an admin-set initial credential, indistinguishable at the DB layer
from a normal created user. **No `invite_status`/`invited_at`/`invite_token` column is added.** A
row is either `active` or `deactivated` from the moment it's created — there is no third
"pending/not-yet-logged-in" state to track, because nothing in the product flow depends on
knowing whether the new teammate has logged in yet (the PRD's initial-credential handoff is
out-of-band, §3.1). If a future PRD adds real email invites, that is an additive column
(`invited_at`, `accepted_at`) on a later migration, not a retrofit of this one.

### 1.5 Full DDL — table shape after this change

```sql
CREATE TABLE user (
  id            TEXT PRIMARY KEY,
  business_id   TEXT,                                  -- NULL only for role='operator'
  role          TEXT NOT NULL,                          -- 'operator' | 'business_admin' | 'standard_user'
  email         TEXT NOT NULL,
  password_hash TEXT NOT NULL,                          -- scrypt$<cost>$<saltB64>$<hashB64>, never plaintext
  status        TEXT NOT NULL DEFAULT 'active',         -- 'active' | 'deactivated'
  created_at    INTEGER NOT NULL,
  created_by    TEXT NOT NULL,
  updated_at    INTEGER NOT NULL,
  updated_by    TEXT NOT NULL,
  FOREIGN KEY (business_id) REFERENCES business(id),
  CHECK (role IN ('operator', 'business_admin', 'standard_user')),
  CHECK (status IN ('active', 'deactivated')),
  CHECK (
    (role = 'operator' AND business_id IS NULL)
    OR
    (role IN ('business_admin', 'standard_user') AND business_id IS NOT NULL)
  )
);
CREATE UNIQUE INDEX idx_user_email ON user(lower(email));
CREATE INDEX idx_user_business_id ON user(business_id);
CREATE INDEX idx_user_business_id_role ON user(business_id, role);
```

---

## 2. Indexes and constraints that enforce tenancy at the DB layer

| Constraint / index | Enforces | Why it's DB-layer, not just app-layer |
|---|---|---|
| `CHECK` on `(role, business_id)` (§1.2) | Operator ⇔ `business_id IS NULL`; every business-scoped role ⇔ `business_id IS NOT NULL` | A bug in application code that tries to write a `business_admin` row with `business_id = NULL` (e.g. a bypassed `req.auth.businessId`) fails the `INSERT`/`UPDATE` outright, not just a code-review-dependent check |
| `CHECK (role IN (...))` | No fourth role value can ever be written, including `'operator'` sneaking in from a business-admin-authored payload that bypasses the app-layer allowlist | Defense-in-depth under PRD §4.2's "no privilege escalation" — the app-layer allowlist (`{business_admin, standard_user}` constructed in the handler, per PRD §4.2) is the primary control; this CHECK is the backstop if that allowlist is ever missed on a new code path |
| `idx_user_email` (unique, `lower(email)`) | Platform-wide email uniqueness — unchanged from today. **Important:** this index is **not** scoped by `business_id` — an email is unique across the whole platform, not per-business. This is an existing, deliberate design choice (`prd-user-access-management.md` §3.1: "creating a second user with an email that exists anywhere on the platform... fails") — this doc does not change it, only confirms the new create-user path must respect the same unique constraint the login path already relies on. | A duplicate-email `INSERT` fails at the DB layer regardless of which business the caller claims, closing the gap where an app-layer check could race or be skipped |
| `idx_user_business_id` | Fast `WHERE business_id = ?` — the shape every tenancy-scoped users-list query must use (§5) | Without it, a business's user-list query full-scans `user`; more importantly, its *existence* is a signal in code review that the query path was designed to always filter by `business_id`, never to scan unfiltered and filter in application code |
| `idx_user_business_id_role` | Composite index backing the **last-admin guardrail** query — `SELECT COUNT(*) FROM user WHERE business_id = ? AND role = 'business_admin' AND status = 'active'` (PRD §3.2's guardrail, `roles-permissions-matrix.md` row A14) | Keeps that count query — which must run on every deactivate/remove/role-downgrade — cheap regardless of table size |

**What is deliberately *not* a DB constraint:** the last-admin guardrail itself ("a business must
retain ≥1 active `business_admin`") is **not** expressible as a single-row `CHECK` (it's an
aggregate condition across rows) and is **not** implemented as a DB trigger in this schema — SQLite
triggers can enforce it, but doing so would put a security-critical business rule inside opaque
`.sql` DDL where it's harder to unit-test and harder for a security reviewer to read than a
guarded application function. The guardrail is therefore an **application-layer check backed by
the `idx_user_business_id_role` index above**, run inside the same transaction as the
deactivate/remove/role-change write (read-count-then-write, both under one transaction so a
concurrent request can't race past it). Flagged explicitly, per this doc's instructions, as a
place where "enforce at the DB layer" was considered and deliberately not chosen — not a silent
gap.

---

## 3. Migration

### 3.1 Why `ALTER TABLE ADD COLUMN` is not enough, and the rebuild is necessary

SQLite's `ALTER TABLE ... ADD COLUMN` cannot add a `CHECK` constraint, and cannot add a
table-level (multi-column) `CHECK` to an existing table at all. Two additive `ADD COLUMN`
statements would get `status` and (if unconstrained) a widened `role` string, but **not** the
`(role, business_id)` CHECK from §1.2 or the `status` value CHECK from §1.3 — leaving the new
invariants enforced only in application code, which is exactly the gap `security-scope-isolation.md`
already documents as the historical bug class this app has been burned by once (the pre-fix
`requested || null` defaulting). This migration therefore uses SQLite's standard
**rebuild-and-swap** pattern: create `user_new` with the full target schema, copy every row across
(backfilling `status` and validating `role`), drop the old table, rename. This is the same
mechanism the migration runner already supports unmodified (`docs/architecture/capabilities/database.md` — a
migration file is arbitrary SQL executed in one transaction) — no change to the runner itself.

### 3.2 Data backfill — how existing rows map onto the new shape

**Rule: every existing row gets `status = 'active'` and its `role` is left exactly as-is.** No
existing `business_admin` or `operator` row's `role` changes. This directly satisfies "default them
to business_admin so nobody is locked out": every business-scoped user in the table **today** is
already `role = 'business_admin'` (`docs/product/prd-user-access-management.md` §0: "There is no
standard/non-admin business role... every business-scoped user is currently a full
`business_admin`") — so "map existing single users onto the new roles, defaulting to
business_admin" requires **no row-level role reassignment at all**, because that is already every
existing business-scoped row's role. The migration's backfill step is therefore:

```sql
INSERT INTO user_new (id, business_id, role, email, password_hash, status,
                       created_at, created_by, updated_at, updated_by)
SELECT id, business_id, role, email, password_hash, 'active',
       created_at, created_by, updated_at, updated_by
FROM user;
```

`role` is carried through unchanged (`operator` stays `operator`, `business_admin` stays
`business_admin`) — there is no pre-existing `standard_user` row to backfill because that role did
not exist before this migration; the value only appears on rows created after this migration ships.
`status` is set to `'active'` for every pre-existing row so no current login is broken by the
migration itself (a row that could log in yesterday can still log in today).

**If a future non-`operator`/`business_admin` role value somehow already existed** (it cannot,
per `ROLES = ['operator', 'business_admin']` being the only values `createSession`/`resolveActor`
have ever accepted, `apps/server/src/auth.js:16`) the rebuild's `CHECK (role IN (...))` would reject the
copy and the whole migration transaction rolls back — a fail-closed backstop, not a silent
data-mangling path.

### 3.3 Forward migration — `db/migrations/0007_user_roles_status.sql`

Matches this repo's existing numbered-migration format exactly (see `0006_users.sql` for the
precedent this mirrors): a single `.sql` file, applied once in one transaction by the existing
runner, never edited after merge.

```sql
-- 0007_user_roles_status.sql — add the `standard_user` role and an active/deactivated
-- status flag to `user`, and turn the existing (comment-only) role/business_id invariant
-- into a real CHECK constraint. See docs/architecture/user-access-data-model.md §1-3 for the full
-- rationale; summary:
--   - New role value: 'standard_user' (business-scoped, same tenancy pin as
--     'business_admin', no user-management capability — enforced in application code,
--     not here; this migration only widens the allowed value set).
--   - New column: status ('active' | 'deactivated', default 'active'). A deactivated
--     user's login is rejected by the application layer (POST /api/v1/login), same
--     401 invalid_credentials as wrong-password (anti-enumeration, unchanged by this file).
--   - Existing rows: every row gets status='active'; role is carried through unchanged
--     (every existing business-scoped row is already 'business_admin', so no reassignment
--     is needed to satisfy "default existing users to business_admin").
--   - SQLite cannot ADD a table-level CHECK via ALTER TABLE, so this rebuilds the table
--     (create user_new -> copy -> drop -> rename), the standard SQLite migration pattern.
--     This is the ONLY schema change in this file; no other table is touched.

CREATE TABLE user_new (
  id            TEXT PRIMARY KEY,
  business_id   TEXT,
  role          TEXT NOT NULL,
  email         TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'active',
  created_at    INTEGER NOT NULL,
  created_by    TEXT NOT NULL,
  updated_at    INTEGER NOT NULL,
  updated_by    TEXT NOT NULL,
  FOREIGN KEY (business_id) REFERENCES business(id),
  CHECK (role IN ('operator', 'business_admin', 'standard_user')),
  CHECK (status IN ('active', 'deactivated')),
  CHECK (
    (role = 'operator' AND business_id IS NULL)
    OR
    (role IN ('business_admin', 'standard_user') AND business_id IS NOT NULL)
  )
);

INSERT INTO user_new (id, business_id, role, email, password_hash, status,
                       created_at, created_by, updated_at, updated_by)
SELECT id, business_id, role, email, password_hash, 'active',
       created_at, created_by, updated_at, updated_by
FROM user;

DROP TABLE user;
ALTER TABLE user_new RENAME TO user;

CREATE UNIQUE INDEX idx_user_email ON user(lower(email));
CREATE INDEX idx_user_business_id ON user(business_id);
CREATE INDEX idx_user_business_id_role ON user(business_id, role);
```

Notes on why this is safe under the existing runner (`docs/architecture/capabilities/database.md`):
- The whole file runs inside the one transaction the runner already wraps every migration file
  in — if the `INSERT ... SELECT` violates any `CHECK` (§3.2's fail-closed backstop), the entire
  file rolls back and `_migrations` never records `0007_user_roles_status.sql`, so the app is left
  on the pre-migration schema rather than half-migrated.
- `PRAGMA foreign_keys = ON` is already set by `db.js#getDb()` per `docs/architecture/capabilities/database.md`
  — `DROP TABLE user` while `business` rows reference nothing *from* `user` (the FK direction is
  `user.business_id → business.id`, not the reverse) is unaffected by this; nothing else in the
  schema declares a `FOREIGN KEY ... REFERENCES user(id)` (confirmed by reading `0001`–`0006`), so
  dropping and recreating `user` does not orphan any other table's FK.
- Index names are unqualified (`idx_user_email` etc.) and re-created after the rename, matching
  `0006`'s existing index-naming convention exactly.

### 3.4 Rollback

**This repo's migration runner has no down/rollback mechanism** — `docs/architecture/capabilities/database.md`
and `db/migrations/tests/migration-runner.test.js` confirm migrations are forward-only, numbered, and
never edited after being applied; there is no `migrate:down` runner to plug a reverse file into.
"Rollback, written to match the repo's existing migration tooling/format" therefore means: **a
second forward-numbered migration that reverses 0007's effect**, following the exact same
rebuild-and-swap shape, added and run like any other migration if a rollback is ever needed — not
a magic `down()` function, because the tooling has none.

```sql
-- 0008_rollback_user_roles_status.sql — reverses 0007_user_roles_status.sql, ONLY to be
-- applied if 0007 must be backed out before any application code that depends on it
-- (standard_user role, status column) has shipped/run. See docs/architecture/user-access-data-model.md
-- §3.4 for when this is (and is not) safe to run.
--
-- Reversal is NOT a plain drop of the two additions: any row with role='standard_user' or
-- status='deactivated' has no representation in the pre-0007 schema (role was constrained
-- to 'operator'|'business_admin' only; there was no status column at all, i.e. every user
-- was implicitly always-active). This file makes that lossiness explicit and fails closed
-- rather than silently reassigning roles or reviving deactivated accounts:
--   - Any 'standard_user' row is downgraded to 'business_admin' (the least-surprising
--     mapping — reusing this doc's own "existing single users default to business_admin"
--     rule from §3.2, since a rollback effectively un-introduces the two-tier distinction
--     within a business) rather than blocking the rollback outright.
--   - Any 'deactivated' row is left OUT of the rebuilt table entirely is NOT done (that
--     would be a silent data loss); instead the status column is simply dropped and every
--     row — including previously-deactivated ones — becomes an ordinary pre-0007 row with
--     no status at all, i.e. implicitly re-activated. THIS IS A SECURITY-RELEVANT SIDE
--     EFFECT: rolling back re-enables login for every user who had been deactivated. A
--     rollback is therefore only safe if no deactivation has been relied upon in
--     production since 0007 shipped, or if deactivated users are manually re-deactivated
--     by other means (e.g. deleting their rows) immediately after this file runs. This
--     tradeoff is stated here, not hidden, because the pre-0007 schema has no column to
--     preserve that state in.

CREATE TABLE user_new (
  id            TEXT PRIMARY KEY,
  business_id   TEXT,
  role          TEXT NOT NULL,
  email         TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  created_by    TEXT NOT NULL,
  updated_at    INTEGER NOT NULL,
  updated_by    TEXT NOT NULL,
  FOREIGN KEY (business_id) REFERENCES business(id)
);

INSERT INTO user_new (id, business_id, role, email, password_hash,
                       created_at, created_by, updated_at, updated_by)
SELECT id, business_id,
       CASE WHEN role = 'standard_user' THEN 'business_admin' ELSE role END,
       email, password_hash,
       created_at, created_by, updated_at, updated_by
FROM user;

DROP TABLE user;
ALTER TABLE user_new RENAME TO user;

CREATE UNIQUE INDEX idx_user_email ON user(lower(email));
```

`idx_user_business_id` / `idx_user_business_id_role` are simply not recreated on rollback (they
were purely additive performance/legibility aids, not correctness-bearing in the pre-0007 schema).

**Operational precondition for using 0008, stated plainly:** this rollback is a **data-lossy,
security-relevant** operation (it re-activates every deactivated account and collapses every
`standard_user` into `business_admin`, i.e. it *grants* privilege, not revokes it) — it must never
be run against a database that has real deactivated users or real `standard_user` accounts without
the business/security owner explicitly accepting that consequence first. This is why it is written
as an explicit, reviewable migration file rather than an automatic "undo" — the same
measure-twice discipline this repo's own risk guidance already asks for around destructive
operations.

### 3.5 Test-suite impact (flagged, not fixed here)

`db/migrations/tests/migration-runner.test.js:11-21` hard-codes the expected file list as
`['0001_init.sql', ..., '0006_users.sql']`. Adding `0007_user_roles_status.sql` will fail that
assertion until the test is updated to include it — a one-line change to the expected array, left
for the build (this doc is schema-only, per its stated scope).

---

## 4. Password hashing — reused, not reinvented

No new hashing code. `entities/users/password.js`'s existing `hash()`/`verify()` (scrypt,
`N=16384`, 16-byte random salt, 32-byte derived key, constant-time compare, dummy-salt timing burn
on malformed input) is unchanged by this schema and must be the **only** function that ever
produces a `password_hash` value — including for the new create-user path this feature adds. The
new column added by this migration (`status`) carries no credential material; `password_hash`
remains the sole credential column, unchanged in format (`scrypt$<cost>$<saltB64>$<hashB64>`).
**Never plaintext:** no column, log line, or index in this schema stores or derives from a
plaintext password — `idx_user_email` indexes `lower(email)`, not any password-related value.

---

## 5. Query-level implication of deny-by-default: every user query must filter by `business_id`

This is the concrete, schema-facing restatement of PRD §4.1 / `roles-permissions-matrix.md` rows
A11–A15's "structurally incapable of returning rows across businesses" requirement, translated
into what a query against this table must look like.

**The rule:** every query against `user` issued on behalf of a `business_admin` (list, create,
deactivate, remove, or the last-admin-guardrail count) **must** include `WHERE business_id = ?`
bound to `req.auth.businessId` — never an unfiltered `SELECT * FROM user`, never a `business_id`
sourced from client input. There is no scope value that means "all businesses" for a
`business_admin`; an absent/omitted filter is a bug, not a valid "show everything" state.

**Concretely, per action** (mirrors `roles-permissions-matrix.md` rows A11–A15; this doc states
the query shape, not the route):

| Action | Required query shape | What must be structurally impossible |
|---|---|---|
| List users | `SELECT id, business_id, role, email, status, created_at, updated_at FROM user WHERE business_id = :callerBusinessId` | A query with no `WHERE business_id` clause, or one where `:callerBusinessId` is taken from a request parameter instead of `req.auth.businessId` — **`password_hash` is never selected into this result set at all** (§4; PRD §4.3 "no password ever appears in an API response" — enforced here by never including the column in the `SELECT` list, not by stripping it after the fact) |
| Create user | `INSERT INTO user (..., business_id, ...) VALUES (..., :callerBusinessId, ...)` where `:callerBusinessId` is always `req.auth.businessId`, never a payload field | An `INSERT` that accepts a client-supplied `business_id` for a `business_admin` caller — if a request names a foreign `business_id`, the write must not happen at all (reject before the `INSERT`, not insert-then-check) |
| Deactivate / remove | `UPDATE user SET status = 'deactivated', updated_at = ?, updated_by = ? WHERE id = :targetUserId AND business_id = :callerBusinessId` | An `UPDATE ... WHERE id = ?` alone (no `business_id` predicate) — the `business_id` predicate in the same statement is what makes a foreign-business target id silently affect zero rows (safe no-op) rather than requiring a separate, skippable existence check first |
| Last-admin guardrail read | `SELECT COUNT(*) FROM user WHERE business_id = :callerBusinessId AND role = 'business_admin' AND status = 'active'` | Same discipline — always scoped, backed by `idx_user_business_id_role` (§2) |
| Operator-facing (if ever built — not required by this change, per PRD §3.5/§5) | Would require an **explicit** `business_ids = [...]` / `business_ids = 'all'` opt-in parameter, mirroring the pattern already used elsewhere in this codebase for operator cross-business reads (`security-scope-isolation.md` §3's `resolveScopeBusinessId`) | An implicit "operator sees everyone" default — `business_id IS NULL` (the operator's own row) must never be interpreted as "match every row" in a query built from it |

**Why this is a query-shape rule and not (only) an app-layer `if` check:** the existing
`entities/businesses/auth.js` pattern this doc's sibling specs point to (`isAdminOwn`,
`listScopeBusinessId`, `canReadId`) already establishes the convention of a small, dedicated,
**testable** function that *returns* the scoping predicate the query must use, rather than a query
being written unscoped and filtered after the fact. The same convention applies to `user`: a
`entities/users/auth.js`-style module (out of this doc's scope to design — flagged as the
downstream consumer of this schema, per `roles-permissions-matrix.md` §5 row A11–A15) should
expose the equivalent of `listScopeBusinessId(auth)` for the users resource, and every
list/create/deactivate/remove query must be built from its return value, never independently
re-derived per call site. This document guarantees the schema (indexes in §2) makes that scoped
query cheap and correct; it does not write that module.

---

## 6. Open questions this document surfaces (schema-level, not blocking)

1. **"Deactivate" vs "remove" as one column vs two** (§1.3): this schema models them identically
   (`status = 'deactivated'`). If product/UX wants a visible distinction (e.g. "removed" users
   disappear from the default list, "deactivated" ones stay visible but grayed out), that's a
   `WHERE status = 'active'` vs. no-filter choice in the list query, not a schema change — flagged
   in case the build wants to special-case it, but not required by anything read in the PRD/spec.
2. **Rollback's privilege-granting side effect** (§3.4): 0008 necessarily re-activates deactivated
   users and downgrades `standard_user` to `business_admin`, because the pre-0007 schema has no
   column to preserve those states. This is stated as an operational precondition, not resolved
   further here — a security/product owner must sign off before 0008 is ever run against a
   database with real usage of the new states.
3. **Whether `status` should be an enum-like `TEXT` with a `CHECK` (chosen here) vs. a `BOOLEAN
   is_active` column** — this doc chose `TEXT status` for symmetry with every other enum column in
   this codebase (`docs/architecture/data-model.md` §0's `Enum(...)` convention, e.g. `business.status`,
   `micro_entrepreneur.status`) and because it leaves room for a future third state without another
   rebuild-migration; a `BOOLEAN` would be marginally simpler for exactly two states. Either is
   defensible; this doc picked consistency with the rest of the schema.

---

**STATUS**

- **Proven:** Read, before writing this document: `docs/product/prd-user-access-management.md`,
  `docs/specs/roles-permissions-matrix.md`, `docs/specs/user-access-management-spec.md`,
  `docs/architecture/security-scope-isolation.md`, `docs/architecture/data-model.md` §0 (audit-field convention),
  `docs/architecture/capabilities/database.md` (migration runner contract), `docs/runbooks/first-run-seed.md` §3.2
  (existing seeded rows). Read live code/schema directly: `db/migrations/0006_users.sql` (current
  `user` DDL, confirmed no `status` column, comment-only role/business_id invariant),
  `db/migrations/0001_init.sql` through `0005_app_settings.sql` (confirmed no other table declares a
  `FOREIGN KEY ... REFERENCES user(id)`, so rebuilding `user` orphans no FK elsewhere),
  `db/migrations/tests/migration-runner.test.js` (confirmed forward-only numbered-file contract, no
  down/rollback runner exists, and confirmed the hard-coded file-list assertion this migration will
  need a follow-up update for), `apps/server/src/auth.js` (confirmed `ROLES` array and `createSession`'s
  `business_id`/role handling), `apps/server/src/entities/users/{repository,password}.js` (confirmed
  current query surface and the exact scrypt hashing format/behavior reused unchanged),
  `apps/server/src/entities/businesses/auth.js` (confirmed the `isAdminOwn`/`listScopeBusinessId`
  pattern this doc's §5 tells the downstream `entities/users/auth.js` to mirror). Wrote
  `docs/architecture/user-access-data-model.md` covering all five requested areas: (1) `user` table changes —
  `role` widened, `business_id` FK/CHECK behavior documented, `status` flag added, invited-vs-created
  state explicitly not modeled with reasoning; (2) existing-user backfill mapping (no role
  reassignment needed, since every current business-scoped row is already `business_admin`); (3) a
  forward migration (`0007_user_roles_status.sql`) and a rollback (`0008_...sql`) in this repo's
  exact numbered-file format, with the rebuild-and-swap rationale spelled out; (4) indexes/CHECK
  constraints enforcing tenancy and role/business_id invariants at the DB layer, plus an explicit
  note on the one guardrail (last-admin count) deliberately left at the application layer with
  reasoning; (5) the query-shape implication of deny-by-default per action (list/create/deactivate/
  remove/guardrail), tied to the existing `entities/businesses/auth.js` convention.
- **Unproven:** No SQL was executed against a real or in-memory database in this session — the
  forward migration, rollback migration, and rebuild-and-swap sequence are designed and
  hand-checked against SQLite's documented `ALTER TABLE` limitations and this repo's existing
  migration-file precedent, but **not run** through `db/migrations/tests/migration-runner.test.js` or
  any other harness. The claim that dropping and recreating `user` orphans no other table's FK was
  verified by reading every existing migration file's DDL, not by attempting the drop against a
  live schema. The migration-runner test's file-list assertion (§3.5) was identified as needing an
  update but was not modified — this document is schema/migration design only, per the task's
  scope; no application code (`entities/users/auth.js`, the create/list/deactivate handlers, the
  login route's `status` check) was written or modified in this session, and no migration file
  (`0007_user_roles_status.sql`, `0008_rollback_user_roles_status.sql`) was actually created under
  `db/migrations/` — the SQL in §3.3/§3.4 is the specification for those files, not yet the files
  themselves.
- **Open questions:** See §6 (deactivate-vs-remove as one column vs. two — resolved here as one,
  flagged in case UX wants a visible distinction; the rollback's privilege-granting side effect —
  stated as an operational precondition, not a schema defect; `TEXT status` vs. `BOOLEAN is_active`
  — a defensible style choice, not a security question). None of these are security ambiguities:
  the tenancy/role/password-hashing invariants in §1–§5 are stated as hard requirements regardless
  of how the open questions resolve.
