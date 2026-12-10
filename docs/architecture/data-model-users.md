# Data Model — Multi-User Businesses (Change A, backend-only)

**Owner:** Architecture · **Status:** Final for build — schema/migration/query spec
**Date:** 2026-07-29
**Scope:** schema, migration, and query contract only. No routes, no payload shapes, no UI —
those are downstream build work against this schema. Backend-only, one business has many
users, buildable in one short session.

**This document implements, and does not redesign, the already-approved design:**
[`docs/architecture/user-access-data-model.md`](user-access-data-model.md) (schema design),
[`docs/specs/user-access-api-authz.md`](../specs/user-access-api-authz.md) (endpoint/guard design),
[`docs/specs/roles-permissions-matrix.md`](../specs/roles-permissions-matrix.md) (capability matrix),
[`docs/product/prd-user-access-management.md`](../product/prd-user-access-management.md) (product rules),
[`docs/architecture/security-scope-isolation.md`](security-scope-isolation.md) (deny-by-default
contract). Those docs contain the full rationale; this doc restates only what a build
agent needs, verified fresh against current `HEAD` on 2026-07-29. `docs/product/changes/DESIGN-CHANGE.md`
(UI follow-up spec) and `docs/DESIGN.md` were checked for conflicts — none found; note: no
`docs/DESIGN.md` file exists in this repo (only `DESIGN-CHANGE.md`), so nothing to reconcile
there.

**Naming note (task-language vs. schema):** the request that triggered this doc describes
the new role as "**business_user** — day-to-day: dashboard, entities/plans; not user
management or settings." All five approved sibling docs above consistently name this role
`standard_user` at the schema/API level. Per "implement against those docs, do not
redesign," this document uses the enum value **`standard_user`** — it is the same role the
task calls "business_user" in plain English, not a different one. If the actual literal
string `business_user` is required instead, that is a one-token rename throughout §1–§5
before the migration ships (no design implication either way); flagged, not silently
resolved, since the task and the approved docs disagree on the literal.

---

## 0. What exists today (read live, 2026-07-29)

| Fact | Where confirmed |
|---|---|
| `user` table, one column set, no status/active flag, no `standard_user` role | `db/migrations/0006_users.sql` |
| `ROLES = ['operator', 'business_admin']` | `apps/server/src/auth.js:16` |
| `user` repository exposes only `findByEmail`, `findById`, `create` — no list/deactivate | `apps/server/src/entities/users/repository.js` |
| Password hashing: `crypto.scryptSync`, format `scrypt$<cost>$<saltB64>$<hashB64>`, random 16-byte salt, constant-time verify, dummy-salt timing burn on malformed/absent hash | `apps/server/src/entities/users/password.js` |
| New-row ids elsewhere in this codebase: `crypto.randomUUID()`, no prefix (e.g. `business.create`) | `apps/server/src/entities/businesses/repository.js:104` |
| Session actor `{ role, businessId, userId }`; `businessId` forced `null` for `operator`, forced `String(businessId)` otherwise, minted only from the stored `user` row | `apps/server/src/auth.js` (`createSession`) |
| Migration runner: numbered `.sql` in `db/migrations/`, each applied once in its own transaction, recorded in `_migrations`; **already-applied files are never edited**; no down-runner exists | `docs/architecture/capabilities/database.md`, `db/migrations/tests/migration-runner.test.js` |
| Migration test hard-codes the file list `0001..0006` | `db/migrations/tests/migration-runner.test.js:11-20` |
| Per-resource auth-module pattern (`isOperator`/`isAdminOwn`/`listScopeBusinessId`/`canReadId`), no ad-hoc checks in handlers | `apps/server/src/entities/businesses/auth.js` |
| Seeded rows: `user_sample_admin` (`business_admin`, `biz_sample`), `user_sample_operator` (`operator`, `business_id NULL`) | `docs/runbooks/first-run-seed.md` §3.2 |
| `PRAGMA foreign_keys = ON` set once at `getDb()` | `docs/architecture/capabilities/database.md` |

**Net:** one table (`user`) needs a widened `role` value set, a new `status` column, and the
existing comment-only `(role, business_id)` invariant turned into a real `CHECK`. No new
table — one business already has many users structurally (`user.business_id` is a foreign
key, many rows per business today); this change adds the *role tier* and the
*deactivate/reactivate* lifecycle, and the query surface to manage them.

---

## 1. Schema

### 1.1 Column set — before / after

| Column | Today | After this change |
|---|---|---|
| `id` | TEXT PK | unchanged |
| `business_id` | TEXT, NULL only for `operator` (comment-only rule) | unchanged column; rule becomes a real `CHECK` (§1.2) |
| `role` | TEXT NOT NULL, values `operator`\|`business_admin` (app-enforced only) | TEXT NOT NULL, values `operator`\|`business_admin`\|`standard_user`, enforced by a `CHECK` |
| `email` | TEXT NOT NULL, unique via `idx_user_email` on `lower(email)` — **platform-wide**, not per-business (§1.3) | unchanged |
| `password_hash` | TEXT NOT NULL, scrypt, never plaintext | unchanged — same hashing module, reused |
| `status` | — (column does not exist; every row is implicitly active) | **new**, TEXT NOT NULL DEFAULT `'active'`, `CHECK (status IN ('active','deactivated'))` |
| `created_at`/`created_by`/`updated_at`/`updated_by` | NOT NULL, audit fields | unchanged |

### 1.2 `business_id` ⇔ `role` invariant, now a real constraint

```sql
CHECK (
  (role = 'operator' AND business_id IS NULL)
  OR
  (role IN ('business_admin', 'standard_user') AND business_id IS NOT NULL)
)
```

This is the schema-layer half of "operator is a member of nothing, not everything"
(`security-scope-isolation.md` §2). The application already enforces it at session-mint
time (`auth.js#createSession`); the `CHECK` means a bad row (a `business_admin` with
`business_id = NULL`, or an `operator` with one set) can never be **written**, not merely
never minted into a session. `standard_user` is pinned to exactly one business by the
identical mechanism `business_admin` already uses — tenancy pinning does not differ between
the two roles, only capability does.

There is no separate "platform" pseudo-business row: `business_id IS NULL` **is** the
operator representation, unchanged from today; the `CHECK` is what makes that the *only*
representation an `operator` row can ever have.

### 1.3 Email uniqueness — confirmed platform-wide, not per-business

**Flagging a wording mismatch, resolved in favor of the approved design:** the task
requirement describing this change asks for email "unique per business." The existing
schema's `idx_user_email` is a **platform-wide** unique index on `lower(email)`
(`db/migrations/0006_users.sql:26`), and `docs/architecture/user-access-data-model.md` §2 / the approved
API design (`docs/specs/user-access-api-authz.md` §1.2) both confirm this is a **deliberate,
already-shipped** choice: "creating a second user with an email that exists anywhere on the
platform... fails" (this is also what makes email safe as the sole login lookup key — two
businesses cannot each register `ops@acme.test` and have login resolve ambiguously). Per
"implement against those docs, do not redesign," this document **keeps uniqueness
platform-wide** and does not narrow the index to `(business_id, lower(email))`. If
per-business uniqueness is truly wanted, that is a breaking schema change (drops the
single-global-login-lookup property) requiring explicit product sign-off — out of scope for
this backend-only change; flagged here rather than silently picked either way.

### 1.4 `status` — two values, no third "pending/invited" state

- `status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deactivated'))`.
- **Login gate:** the `findByEmail` lookup used by `POST /api/v1/login` must additionally
  require `status = 'active'`; a deactivated row fails login with the same
  `401 invalid_credentials` as wrong-password or unknown-email — never a distinguishable
  error (anti-enumeration, unchanged pattern).
- **"Deactivate" and "reactivate" are the same column**, flipped both ways. No hard
  `DELETE FROM user` for this change: `AgentPlan.acknowledged_by` and every entity's
  `created_by`/`updated_by` store a `user.id` **by value, with no FK** to `user` (confirmed:
  no migration file declares `FOREIGN KEY (created_by) REFERENCES user(id)`). A hard delete
  isn't blocked by a DB constraint but would silently orphan every audit reference — a soft
  flag is trivially reversible and preserves that trail.
- No `invited_at`/`invite_token` column — an "invite" in this feature is an admin-set
  initial credential, indistinguishable at the DB layer from a normal created row. A row is
  `active` or `deactivated` from creation; there is no third state to track.

### 1.5 Full DDL — `user` table shape after this migration

```sql
CREATE TABLE user (
  id            TEXT PRIMARY KEY,
  business_id   TEXT,                                  -- NULL only for role='operator'
  role          TEXT NOT NULL,                          -- 'operator' | 'business_admin' | 'standard_user'
  email         TEXT NOT NULL,
  password_hash TEXT NOT NULL,                          -- scrypt$<cost>$<saltB64>$<hashB64>, never plaintext
  status        TEXT NOT NULL DEFAULT 'active',          -- 'active' | 'deactivated'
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

`idx_user_business_id` backs every list/create/deactivate/reactivate query (§5), all of
which filter `WHERE business_id = ?`. `idx_user_business_id_role` backs the last-admin
guardrail count (§4).

---

## 2. Role enum

| Role | Tenancy | Capability (this change) |
|---|---|---|
| `operator` | Cross-business; `business_id IS NULL` — member of nothing by default, not "all" | Platform-level; unaffected by this change. Cannot be created/assigned through the users-management surface at all (§4). |
| `business_admin` | Exactly one business, pinned at `business_id` | Existing role, **extended**: create/list/deactivate/reactivate users in own business only. |
| `standard_user` | Exactly one business, pinned identically to `business_admin` | **New.** Day-to-day work — dashboard, entities, goals, plans — identical read/write surface to `business_admin` on those resources. **No** access to user management or settings. |

No fourth value is ever writable — enforced by the `CHECK (role IN (...))` backstop (§1.5)
behind the server-side allowlist that the (out-of-scope-here) handler layer must construct
itself, never derive from client input.

---

## 3. Migration

### 3.1 Why a rebuild, not `ALTER TABLE ADD COLUMN`

SQLite's `ALTER TABLE ... ADD COLUMN` cannot add a `CHECK` constraint, table-level or
otherwise, to an existing table. Two additive `ADD COLUMN`s would get `status` and a
widened `role` column, but not the `(role, business_id)` invariant or the `status` value
constraint — leaving the new invariants enforced only in application code, the exact gap
class `security-scope-isolation.md` already documents as a prior bug source in this repo.
This migration uses SQLite's standard **rebuild-and-swap**: create `user_new` with the full
target schema, copy every row across (backfilling `status`, `role` untouched), drop the old
table, rename. The migration runner requires no changes — a migration file is arbitrary SQL
executed in one transaction (`docs/architecture/capabilities/database.md`).

### 3.2 Backfill rule

Every existing row gets `status = 'active'`; `role` is carried through **unchanged**. There
is no pre-existing `standard_user` row to backfill — that value does not exist before this
migration ships, so nothing needs reassigning. No current login breaks: a row that could log
in yesterday can still log in today.

### 3.3 Forward — `db/migrations/0007_user_roles_status.sql`

```sql
-- 0007_user_roles_status.sql — add the 'standard_user' role and an active/deactivated
-- status flag to `user`; turn the existing comment-only (role, business_id) invariant
-- into a real CHECK constraint. See docs/architecture/data-model-users.md §1-3.
--
--   - New role value: 'standard_user' — business-scoped, same tenancy pin as
--     'business_admin', no user-management capability (enforced in application code,
--     not here; this migration only widens the allowed value set).
--   - New column: status ('active' | 'deactivated', default 'active'). A deactivated
--     user's login is rejected by the application layer, same 401 invalid_credentials
--     as wrong-password (unchanged by this file).
--   - Existing rows: every row gets status='active'; role carried through unchanged.
--   - SQLite cannot ADD a table-level CHECK via ALTER TABLE, so this rebuilds the table
--     (create user_new -> copy -> drop -> rename). This is the ONLY schema change in
--     this file; no other table is touched.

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

Safety notes:
- Runs inside the one transaction the runner already wraps every migration file in — if the
  `INSERT ... SELECT` violated a `CHECK`, the whole file rolls back and `_migrations` never
  records it, so the app stays on the pre-migration schema rather than half-migrated. (It
  cannot violate one here: `ROLES` in current code is exactly `['operator',
  'business_admin']`, both of which pass the widened `CHECK`.)
- No other table declares `FOREIGN KEY ... REFERENCES user(id)` (confirmed by reading
  `0001`–`0006`), so dropping/recreating `user` orphans no other table's FK.
- Index names are unqualified and re-created after the rename, matching `0006`'s convention.

### 3.4 Rollback — `db/migrations/0008_rollback_user_roles_status.sql`

This repo's migration runner is forward-only with no down-runner (§0). "Rollback" therefore
means a second forward-numbered migration that reverses `0007`'s effect, following the same
rebuild-and-swap shape — added and run like any other migration if ever needed.

```sql
-- 0008_rollback_user_roles_status.sql — reverses 0007_user_roles_status.sql. Only
-- apply if 0007 must be backed out before any code depending on it has shipped/run.
--
-- Reversal is lossy, not a plain drop: any row with role='standard_user' or
-- status='deactivated' has no representation in the pre-0007 schema.
--   - 'standard_user' rows are downgraded to 'business_admin' (least-surprising
--     mapping, mirrors this doc's own "existing rows default to business_admin" rule).
--   - The status column is dropped entirely, which means every row — including
--     previously-deactivated ones — becomes an ordinary pre-0007 row with no status,
--     i.e. IMPLICITLY RE-ACTIVATED. THIS IS A SECURITY-RELEVANT SIDE EFFECT: rolling
--     back re-enables login for every deactivated user. Only safe if no deactivation
--     has been relied on in production since 0007 shipped, or those users are removed
--     by other means immediately after this file runs.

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

`idx_user_business_id` / `idx_user_business_id_role` are simply not recreated — they were
purely additive and not correctness-bearing pre-0007.

**Operational precondition, stated plainly:** `0008` *grants* privilege (re-activates
every deactivated account, collapses every `standard_user` into `business_admin`) — it
must never run against a database with real deactivated or `standard_user` accounts without
a business/security owner explicitly accepting that consequence first. This is why it is an
explicit, reviewable migration file, not an automatic "undo."

### 3.5 Test-suite impact (must be updated by the build, not this doc)

`db/migrations/tests/migration-runner.test.js:14-20` hard-codes the expected file list through
`0006_users.sql`. Adding `0007_user_roles_status.sql` fails that assertion until the array
is extended — a one-line change, left for the build step that adds the migration file.

---

## 4. Back-compat / seed notes — nobody is locked out

- **Every existing row remains loginable.** `0007`'s backfill sets `status='active'` for
  every current row and does not touch `role` — `user_sample_admin` (`business_admin`,
  `biz_sample`) and `user_sample_operator` (`operator`, `business_id NULL`,
  `docs/runbooks/first-run-seed.md` §3.2) both continue to log in exactly as today, unchanged
  credentials, unchanged role, unchanged scope.
- **No re-seed needed and none is added by this change.** This document specifies schema
  only; it introduces no new sample/mock rows — any `standard_user` row that shows up in a
  dev environment is created through the (out-of-scope-here) create-user endpoint by a real
  `business_admin` caller, not seeded.
- **`ROLES` array in `apps/server/src/auth.js:16`** must gain `'standard_user'` alongside the
  migration (`createSession`/`resolveActor` validate against it) — an app-layer change, not
  a schema one, but called out here because a mismatch between the DB `CHECK` and `ROLES`
  would let a valid DB row fail session-mint. Both must ship in the same change.
- **No business loses its admin.** The backfill does not change any `business_admin`'s role
  or status, so the last-admin guardrail (§4 below) starts from a valid state for every
  existing business (each has ≥1 active admin already, since every existing business-scoped
  row is `business_admin` today — there is no pre-existing `standard_user` to have displaced
  one).

---

## 5. Queries — create / list / deactivate / reactivate, scoped by `business_id`

**The rule, stated once:** every query against `user` on behalf of a `business_admin`
**must** bind `business_id = req.auth.businessId` — the caller's own session value, never a
client-supplied field, and never omitted. `business_id` is a **required, NOT NULL** column
(§1.2) for every business-scoped role, and there is **no scope value that means "all
businesses."** An absent/omitted filter is a bug, not a valid "show everything" state — it
must fail the request (`403`), not fall back to an unscoped `SELECT`/`UPDATE`. This mirrors
the deny-by-default contract already enforced elsewhere in this codebase
(`entities/businesses/auth.js`, `agent/router.js#resolveScopeBusinessId`).

### 5.1 Create

```sql
INSERT INTO user (id, business_id, role, email, password_hash, status,
                   created_at, created_by, updated_at, updated_by)
VALUES (:id, :callerBusinessId, :role, :email, :passwordHash, 'active',
        :now, :callerUserId, :now, :callerUserId);
```

- `:id` — `crypto.randomUUID()` (matches this repo's existing id-generation convention,
  `entities/businesses/repository.js:104` — no user-specific prefix needed).
- `:callerBusinessId` — **always** `req.auth.businessId`; a client-supplied `business_id`
  field, if present and different, must cause a `403` **before** this statement runs, never
  a silent override or redirect to the caller's own business.
- `:role` — must already be validated against a server-constructed allowlist
  (`{'business_admin', 'standard_user'}`, never `'operator'`) before this statement runs;
  the `CHECK (role IN (...))` at the DB layer is the backstop, not the primary control.
- `:passwordHash` — the **only** producer is `entities/users/password.js#hash(plaintext)`
  (§1, unchanged, reused). The plaintext must never reach this query, a log line, or a
  response body.
- Uniqueness: `idx_user_email` (platform-wide, §1.3) rejects a duplicate email at the DB
  layer regardless of which business the caller claims — the `INSERT` fails with a
  constraint violation, which the handler layer maps to a non-enumerating `409`.

### 5.2 List (own business only)

```sql
SELECT id, email, role, status, created_at, updated_at
  FROM user
 WHERE business_id = :callerBusinessId;
```

- `password_hash` is **never** in the `SELECT` list — not stripped after the fact, never
  fetched. This is the structural guarantee that a credential can't leak through this path
  even if a future response-serialization bug forgot to redact a field.
- `:callerBusinessId` is always `req.auth.businessId`. A request naming a foreign
  `business_id` (query param or otherwise) must be rejected (`403`) before this query runs —
  it must never be substituted in, and its **absence** must never be treated as "list every
  business's users."

### 5.3 Deactivate

```sql
UPDATE user
   SET status = 'deactivated', updated_at = :now, updated_by = :callerUserId
 WHERE id = :targetUserId
   AND business_id = :callerBusinessId
   AND status = 'active';
```

- The `business_id = :callerBusinessId` predicate **inside the same statement** is what
  makes a foreign-business `:targetUserId` a safe no-op (0 rows affected → handler returns
  `404`, existence not confirmed cross-tenant) rather than requiring a separate,
  skippable existence check first.
- **Last-admin guardrail (application-layer, same transaction):** before this `UPDATE`
  commits, if the target row's current `role = 'business_admin'`, run

  ```sql
  SELECT COUNT(*) AS n FROM user
   WHERE business_id = :callerBusinessId AND role = 'business_admin' AND status = 'active';
  ```

  and refuse the deactivate (no write) if `n <= 1` — the count would drop to zero. Both the
  count and the `UPDATE` run inside **one transaction** so a concurrent second deactivate
  request cannot race past the check (`docs/architecture/user-access-data-model.md` §2 — deliberately an
  application-layer check backed by `idx_user_business_id_role`, not a DB trigger, so it
  stays unit-testable and reviewable). This is the query pattern; the `409 last_admin`
  response mapping is a handler-layer concern, out of this doc's scope.

### 5.4 Reactivate

```sql
UPDATE user
   SET status = 'active', updated_at = :now, updated_by = :callerUserId
 WHERE id = :targetUserId
   AND business_id = :callerBusinessId
   AND status = 'deactivated';
```

- Same scoping discipline as deactivate — `business_id` in the same statement, foreign id →
  0 rows → `404`.
- No guardrail needed in this direction (reactivating only ever increases the active-admin
  count).

### 5.5 What must be structurally impossible, per action

| Action | Must never happen |
|---|---|
| Create | An `INSERT` that accepts a client-supplied `business_id` for a `business_admin` caller, or a `role` value not from the server-constructed allowlist |
| List | A `SELECT` with no `WHERE business_id` clause, or one where the bound value is anything but `req.auth.businessId`; `password_hash` ever appearing in the `SELECT` list |
| Deactivate/Reactivate | An `UPDATE ... WHERE id = ?` alone, without the `business_id` predicate in the same statement; a deactivate that is allowed to drop a business to zero active `business_admin`s |
| All four | `req.auth.businessId` being absent/null and the query proceeding anyway with an unfiltered scope — absent scope must `403`, never silently mean "all businesses" |

---

## 6. Password hashing — reused, not reinvented

No new hashing code. `entities/users/password.js`'s existing `hash()`/`verify()` (scrypt,
`N=16384`, 16-byte random salt, 32-byte derived key, constant-time compare, dummy-salt
timing burn on malformed input) is the **only** function permitted to produce a
`password_hash` value, including for the new create-user path this change adds. The `status`
column added by this migration carries no credential material. **Never plaintext:** no
column, log line, or index in this schema stores or derives from a plaintext password;
`idx_user_email` indexes `lower(email)` only.

---

## 7. What's explicitly out of scope here

No routes, no controller/handler code, no `entities/users/auth.js` guard module content, no
response payload shapes, no frontend — all downstream of this doc, specified in
`docs/specs/user-access-api-authz.md` and left for the build. No mock/sample data is introduced by
this document. No change to `operator`'s existing behavior, to the `business`/other entity
tables, or to any non-`user` migration.

---

**STATUS**

- **Proven (read/confirmed live on 2026-07-29):** `db/migrations/0006_users.sql` (current
  `user` DDL, no `status` column, comment-only invariant); `db/migrations/0001`–`0005` (no
  other table's FK references `user(id)`); `db/migrations/tests/migration-runner.test.js`
  (forward-only runner, hard-coded `0001..0006` file-list assertion); `apps/server/src/auth.js`
  (`ROLES` array, `createSession` business_id/role handling); `apps/server/src/entities/users/
  {repository,password}.js` (current query surface, exact scrypt format/behavior reused
  unchanged); `apps/server/src/entities/businesses/repository.js` (id-generation convention,
  `crypto.randomUUID()`); `apps/server/src/entities/businesses/auth.js` (the
  `isAdminOwn`/scoped-query pattern this doc's §5 follows); `docs/architecture/capabilities/database.md`
  (migration runner contract — no runner change needed); `docs/runbooks/first-run-seed.md` §3.2
  (existing seeded rows, confirmed unaffected); `docs/architecture/user-access-data-model.md`,
  `docs/specs/user-access-api-authz.md`, `docs/specs/roles-permissions-matrix.md`,
  `docs/product/prd-user-access-management.md`, `docs/architecture/security-scope-isolation.md`,
  `docs/product/changes/DESIGN-CHANGE.md` (all read for consistency; no conflicts found; confirmed
  `docs/DESIGN.md` does not exist in this repo — only `DESIGN-CHANGE.md`).
- **Not proven / not done:** No SQL was executed against a real or in-memory database in
  this session — `0007_user_roles_status.sql` and `0008_rollback_user_roles_status.sql` are
  specified here but **not created** under `db/migrations/`, and neither was run through
  `db/migrations/tests/migration-runner.test.js` or any other harness. No application code
  (`ROLES` in `auth.js`, `entities/users/repository.js` additions, an `entities/users/
  auth.js` guard, any handler/route, the login route's `status` filter) was written or
  modified in this session. The migration-runner test's file-list assertion (§3.5) needs a
  one-line update once `0007` is added — identified, not made. This document is schema and
  query-contract design only.
- **Open questions:** (1) the task-language/schema-naming mismatch, `business_user` vs.
  `standard_user` (front matter) — resolved here in favor of the already-approved literal
  `standard_user`, flagged in case the literal string genuinely matters downstream; (2) the
  task's "email unique per business" vs. this repo's already-shipped platform-wide
  uniqueness (§1.3) — resolved here in favor of the existing, approved, platform-wide
  index; changing it would be a breaking redesign outside this change's scope. Neither is a
  security ambiguity — the tenancy/role/password-hashing invariants in §1–§6 are hard
  requirements regardless of how these naming points are ultimately settled.
