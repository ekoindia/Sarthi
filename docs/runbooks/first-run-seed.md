# First-Run Seed — sample business, admin login, and demo entities

**Owner:** Data/Migration Architecture, Eko Bharat Ventures
**Status:** Draft v1 — build spec, not yet implemented
**Date:** 2026-07-28
**Implements:** `docs/product/task-breakdown-goal-based-agents.md` **T-SEED-01** (Area D), which itself
satisfies PRD area **(c) First-run seed data**
(`docs/product/prd-goal-based-agents-functional.md` §(c)).
**Depends on:** `docs/architecture/auth-session-architecture.md` / **T-AUTH-01** — the `user` table
(`db/migrations/0006_users.sql`) and the password-hashing helper must exist before the
admin-login portion of this seed can write anything. The business/entity portion has no
such dependency and can be built and merged independently.
**Does not implement:** `POST /api/v1/login`, `GET /api/v1/session`, `POST /api/v1/logout`
(T-AUTH-02/03, already specified in `docs/specs/auth-api-contract.md` and
`docs/architecture/auth-session-architecture.md`) — this document only guarantees that once those
routes exist, a real credential is sitting in the `user` table for them to verify against.

---

## 0. What already exists (do not rebuild)

| Component | File | Status |
|---|---|---|
| Migration runner, applied on every `getDb()` call before any query runs | `apps/server/src/db.js` `migrate()`/`openDb()` | Reuse unchanged. |
| Zero-config bootstrap (`.env` generation, `getDb()`, a **minimal** one-row seed) | `tools/setup.js`, wired to `predev`/`prestart` in `package.json` | **Replace the seed step**, keep the `.env`/`getDb()` steps as-is. |
| Per-entity write paths that already do validation + (for Achievements) transactional rollup | `entities/{businesses,microEntrepreneurs,products,goals,achievements}/repository.js` | Reuse — the seed calls these, it does not hand-write `INSERT` statements. |
| `external_ref` / natural-key upsert idempotency discipline | `docs/architecture/data-architecture.md` §4.2 | Reuse the same pattern for seed idempotency (§2 below) — no new mechanism invented. |
| Signed-cookie session mint (`createSession`) | `apps/server/src/auth.js` | Reuse unchanged — the seed never touches sessions, only the `user` table T-AUTH-01 adds. |

**What is missing today:** `tools/setup.js`'s current `seed(db)` (lines 36–45) inserts
exactly one `business` row (`biz_demo` / "Demo Business") and nothing else — no user, no
`micro_entrepreneur`, no `product_activity`, no `goal`, no `progress_event`. There is no
credential a person can log in with, and (per `docs/architecture/auth-session-architecture.md` §0) no
`user` table for one to live in yet. This document replaces that one-row stub with the
full seed T-SEED-01 specifies, and pins exactly what "fresh install" and "idempotent"
mean so the replacement can't regress into re-seeding or duplicating on every boot.

---

## 1. Fresh-install detection

**Rule:** a fresh install is a database with **zero rows in `business`**. This is checked
once, before writing anything:

```
sampleBusiness = businesses.findByExternalRef(db, 'sample-business')
if sampleBusiness exists  → TOP UP (§2) — idempotent re-run, not a fresh install anymore.
else if COUNT(*) FROM business > 0  → SKIP ENTIRELY — a real business already exists
                                        (bulk-uploaded or otherwise) and this is not a
                                        fresh install; do not mix sample data into it.
else (COUNT(*) FROM business = 0)   → FRESH INSTALL — create the sample business, then
                                        seed everything under it (§3).
```

This is a stricter test than "does `sample-business` exist" alone: it also protects the
case where an operator's very first action on a fresh checkout is a real bulk upload
(before `npm run seed`/`setup` ever runs a second time) — the seed must never inject demo
rows next to real tenant data just because it hasn't run its "already seeded" check yet.
`business_id` is the tenant boundary (`docs/architecture/data-model.md` §0), so this check — and every
check below it — is naturally scoped: the seed step **only ever reads or writes rows
under its own `sample-business` `business_id`**, never any other business's data, by
construction (every downstream insert is parameterized on the sample business's id, there
is no code path that touches a `business_id` this step didn't itself create or find).

---

## 2. Idempotency mechanism — per-row upsert, not an outer transaction

**Why not one big transaction around the whole seed:** `entities/achievements/repository.js`'s
`upsert()` (the function this seed calls for every Achievement, §3.6) opens its own
`BEGIN IMMEDIATE … COMMIT` internally to keep the Achievement write and its Goal-rollup
recompute atomic (`docs/architecture/data-architecture.md` §1.4.1). SQLite does not support nested
`BEGIN`, so wrapping the entire seed run in one outer transaction would throw the moment
the first Achievement is written. The correct — and, per §4.2 of `docs/architecture/data-architecture.md`,
already-established — pattern is **row-level idempotency**: every entity is written via
"look it up by its natural key first; only insert if absent," exactly like a bulk-upload
row. This has two payoffs beyond avoiding the nested-transaction bug:

1. **A crash mid-seed self-heals on the next run.** If the process dies after the sample
   business and two Micro-Entrepreneurs are written but before the Goals exist, the next
   invocation's fresh-install check (§1) sees `sample-business` already present, takes the
   **TOP UP** branch, and each per-entity step below independently finds-or-creates — the
   two existing MEs are found and skipped, the missing Goals get created. Nothing is ever
   left half-seeded forever, and nothing is ever double-inserted.
2. **It reuses a mechanism the app already trusts.** This is the identical `SELECT
   findByExternalRef → found? reuse : create` shape every entity repository already
   exposes for bulk-upload idempotency (`docs/architecture/data-architecture.md` §4.2) — the seed is
   not a special case with its own rules, it is one more idempotent writer using the same
   seam.

**Per-entity idempotency key used by the seed (all within `business_id = <sample business id>`):**

| Entity | Idempotency check | Repository call if absent |
|---|---|---|
| `business` | `businesses.findByExternalRef(db, 'sample-business')` | `businesses.repository.create(db, value, 'system:seed')` |
| `user` (business_admin, operator) | `users.repository.findByEmail(db, email)` (T-AUTH-01) | `users.repository.create(db, value)` — **new function this task adds** if T-AUTH-01 didn't already need one (T-AUTH-01's own scope only requires `findByEmail`) |
| `product_activity` | `products.repository.findByExternalRef(db, businessId, external_ref)` | `products.repository.insert(db, data, 'system:seed', now)` |
| `micro_entrepreneur` | `microEntrepreneurs.repository.findByExternalRef(db, businessId, external_ref)` | `microEntrepreneurs.repository.create(db, { businessId, normalized, actorId: 'system:seed' })` |
| `goal` | `goals.repository.findByExternalRef(db, businessId, external_ref)` | `goals.repository.create(db, value, businessId, 'system:seed')` |
| `progress_event` (Achievement) | natural key `(goal_id, occurred_on)`, already enforced **inside** `achievements.repository.upsert()` itself | `achievements.repository.upsert(db, goal, value, 'system:seed', now)` — calling it twice with the same `occurred_on` **updates in place**, it never duplicates (this is existing behavior, not new for the seed) |

`created_by`/`updated_by` (and Achievement's `actorId`) is the literal string
`'system:seed'` for every row this step writes — distinguishable from a real user id or
`'system'` (used by `tools/setup.js`'s `.env` bootstrap and the migration runner) in an
audit trail, and immediately greppable if someone needs to find/purge sample data later.

**What this buys, restated against the PRD's own success criteria (§(c)):** "re-running
the seed step against an already-seeded database does not duplicate the sample
business/admin/data" is satisfied because every write is a find-or-create against a
stable key, not an unconditional `INSERT`; "a fresh install can produce a working login on
the first try" is satisfied because a genuinely empty `business` table always takes the
FRESH INSTALL branch and writes the full tree in one pass.

---

## 3. Seed contents

All ids below are **fixed, deterministic strings** (not `randomUUID()`) so the
idempotency lookups in §2 and this document's own worked examples stay stable across
runs and across environments. Every row's `business_id` is the sample business's id
(`biz_sample`). All dates are relative to **today = 2026-07-28** so the Achievement
history below produces genuinely non-trivial (not all-zero) progress **as of the date
this spec is authored** — an implementer building this later should keep the *relative*
spacing (see the "Xd" column) rather than hard-coding these absolute dates, so demo data
still looks live at install time instead of showing an obviously stale month.

### 3.1 Business

| Field | Value |
|---|---|
| `id` | `biz_sample` |
| `external_ref` | `sample-business` |
| `name` | `Sample Business` |
| `status` | `active` |
| `default_currency` | `INR` |
| `default_timezone` | `Asia/Kolkata` |
| `default_locale` | `en-IN` |
| `contact_email` | `ops@sample-business.example` |
| `notes` | `"Seed data — created by first-run setup for demo/dev purposes. Safe to delete once real business data exists."` |
| `nudge_frequency_cap` | `null` (platform default) |
| `default_channels_allowed` | `["sms","whatsapp","email","call"]` |

### 3.2 Users (requires T-AUTH-01's `user` table)

One `business_admin` — the credential the PRD requires a person can actually log in with
— and one clearly-labeled `operator`, seeded **with no implicit scope**, per the
cross-cutting invariant (`docs/product/task-breakdown-goal-based-agents.md` §0) and PRD open
question 3: an operator gets no business view by default, seeding one does not create an
exception to that rule.

| Field | business_admin | operator |
|---|---|---|
| `id` | `user_sample_admin` | `user_sample_operator` |
| `business_id` | `biz_sample` | `NULL` |
| `role` | `business_admin` | `operator` |
| `email` | `admin@sample-business.example` | `operator@sample-business.example` |
| plaintext password | `ChangeMe!Sample2026` | `ChangeMe!Operator2026` |
| `password_hash` | `password.hash('ChangeMe!Sample2026')` (T-AUTH-01's scrypt helper) | `password.hash('ChangeMe!Operator2026')` |

**How the credential is documented, not hidden:** both plaintext passwords above are
**hardcoded literals in `apps/server/src/seed.js`** (not read from `.env`, not generated
randomly) — they are intentionally public, known, sample-labeled values, not secrets, so
there is nothing to leak by writing them in a source file or printing them. `tools/setup.js`
prints them to the console on a fresh-install run (mirroring the existing `SESSION_SECRET`
console line, `tools/setup.js:24`) — e.g. `setup: seeded sample business_admin login —
admin@sample-business.example / ChangeMe!Sample2026 (dev/demo credential, not for
production use)` — so a developer never has to read this document or the source to find
the first login. **Never** printed again on a TOP UP run (§2) — only on the FRESH INSTALL
branch, so normal restarts don't spam the log.

**Recommendation flagged, not built here:** because these are fixed, publicly-documented
credentials, a non-local/shared deployment of this app should rotate or delete the sample
`user` rows before being reachable by anyone other than its own developers — this doc
does not add an enforcement mechanism for that (out of scope, §7).

### 3.3 Products / Activities (≥2 required; 3 seeded for variety)

| Field | AePS Cash-out | KYC Document Submission | Customer Onboarding Training |
|---|---|---|---|
| `id` | `prod_aeps` | `prod_kyc` | `prod_training` |
| `external_ref` | `AEPS-CASHOUT` | `KYC-DOC` | `ONBOARD-TRAINING` |
| `kind` | `product` | `activity` | `activity` |
| `default_metric` | `txn_value` | `doc_submitted` | `training_completed` |
| `default_unit` | `inr` | `boolean` | `count` |
| `description` | "Aadhaar-enabled cash-out transactions processed on behalf of customers." | "Submission of pending KYC documentation for onboarding/renewal." | "Completion of the partner onboarding training modules." |
| `is_active` | `true` | `true` | `true` |

### 3.4 Micro-entrepreneurs (≥3 required; 4 seeded)

| Field | Rekha Sharma | Ramesh Kumar | Sunita Devi | Arvind Singh |
|---|---|---|---|---|
| `id` | `me_rekha` | `me_ramesh` | `me_sunita` | `me_arvind` |
| `external_ref` | `ME-AEPS-10293` | `ME-KYC-20441` | `ME-TRN-30112` | `ME-AEPS-40876` |
| `phone_e164` | `+919812345001` | `+919812345002` | `+919812345003` | `+919812345004` |
| `email` | — | — | `sunita.devi@example.com` | — |
| opt-ins | whatsapp, sms | sms | whatsapp, email | call, sms |
| `preferred_channel` | `whatsapp` | `sms` | `whatsapp` | `call` |
| `preferred_language` | `hi-IN` | `hi-IN` | `hi-IN` | `en-IN` |
| `status` | `active` | `active` | `active` | `active` |
| `tenure_start` | 2025-11-04 | 2026-02-10 | 2025-06-18 | 2026-05-01 |
| `geo_state` / `geo_city` | Bihar / Patna | Uttar Pradesh / Lucknow | Madhya Pradesh / Bhopal | Bihar / Gaya |
| `tier` | Gold | Silver | Gold | Silver |
| `tags` | `["high-potential","aeps"]` | `["new-partner"]` | `["trainer-track"]` | `["at-risk"]` |

`ME-AEPS-10293` / "Rekha Sharma" is deliberately the same person/id used as the worked
example in `docs/architecture/data-model.md` §5.4's canonical `.md` export block — a developer reading
both documents together sees one consistent demo dataset, not two unrelated examples.

### 3.5 Goals — both lifecycle types, non-trivial progress

| Field | G1 (monthly) | G2 (one-time) | G3 (monthly) | G4 (one-time) |
|---|---|---|---|---|
| `id` | `goal_rekha_aeps` | `goal_ramesh_kyc` | `goal_sunita_training` | `goal_arvind_aeps` |
| `external_ref` | `G-AEPS-88` | `G-KYC-5` | `G-TRN-12` | `G-AEPS-77` |
| ME / Product | Rekha × AePS Cash-out | Ramesh × KYC Doc | Sunita × Onboarding Training | Arvind × AePS Cash-out |
| `title` | "₹50,000 AePS GTV — Jul 2026" | "Complete Pending KYC Re-verification" | "5 Training Modules Completed — Jul 2026" | "₹20,000 AePS Onboarding Milestone" |
| `goal_type` | `monthly_recurring` | `one_time` | `monthly_recurring` | `one_time` |
| `metric` / `unit` | `txn_value` / `inr` | `doc_submitted` / `boolean` | `training_completed` / `count` | `txn_value` / `inr` |
| `target_value` | ₹50,000 (`5000000`) | `1` | `5` | ₹20,000 (`2000000`) |
| `direction` | increase | increase | increase | increase |
| `period` / `period_anchor_day` | `monthly` / 1 | — | `monthly` / 1 | — |
| `due_date` | — | 2026-08-15 (T+18d) | — | 2026-07-30 (T+2d) |
| `starts_on` | 2026-07-01 | 2026-07-20 (T-8d) | 2026-07-01 | 2026-07-01 |
| `status` | `active` | `active` | `active` | `active` |
| `priority` | `high` | `urgent` | `normal` | `high` |
| `baseline_value` / `baseline_as_of` | `0` / 2026-07-01 | — | `0` / 2026-07-01 | — |

Chosen deliberately to cover **both** required lifecycle types (2 monthly, 2 one-time) and
to give the dashboard's `pace_status` segmentation something real to show (§3.6 produces a
mix of `at_risk` and `on_track`, not four identical rows) — matching PRD §(c)'s "goal's
progress/pace status is non-trivial (not all zero-progress)" and, since two of the four
goals have real Achievements against them, that non-trivial state is not a single
cherry-picked row.

### 3.6 Achievements (ProgressEvents) — the history that makes progress non-trivial

All: `value_kind = 'delta'`, `source = 'manual'`, `note = null` unless stated, dates
relative to **T = 2026-07-28** (see the note at the top of §3 on keeping these relative).

**G1 (Rekha, AePS GTV, target ₹50,000, period 2026-07):**

| `occurred_on` | value |
|---|---|
| 2026-07-05 (T-23d) | ₹8,000 |
| 2026-07-12 (T-16d) | ₹10,000 |
| 2026-07-19 (T-9d) | ₹7,000 |
| 2026-07-25 (T-3d) | ₹9,000 |

Sum = ₹34,000 → **68%** of target with **~90%** of the July window elapsed (28 of 31
days) → rolls up to `pace_status = at_risk` under the data-model §2.2 rule (behind
expected pace, target not yet missed) — a realistic "needs a nudge today" example for the
agent-planning demo (T-E2E-01).

**G2 (Ramesh, KYC):** zero Achievements — deliberately left at 0/1, `pace_status =
on_track` (18 days still open on the `due_date`, nothing overdue yet). Not every seeded
goal needs history; PRD §(c) requires **at least one** goal with non-trivial progress, not
all of them, and a genuinely-fresh one-time goal is itself a realistic case to demo.

**G3 (Sunita, Training, target 5/month, period 2026-07):**

| `occurred_on` | value |
|---|---|
| 2026-07-08 (T-20d) | 1 |
| 2026-07-15 (T-13d) | 1 |
| 2026-07-22 (T-6d) | 1 |

Sum = 3 → **60%** of target, same ~90% elapsed window → also `at_risk`.

**G4 (Arvind, AePS milestone, target ₹20,000, due T+2d):**

| `occurred_on` | value |
|---|---|
| 2026-07-10 (T-18d) | ₹3,000 |
| 2026-07-20 (T-8d) | ₹2,000 |

Sum = ₹5,000 → **25%** of target with the deadline **2 days away** → `at_risk` (heading
toward `missed` if untouched) — the sharpest, most nudge-worthy case in the seed set, good
for demonstrating the agent's urgency/priority reasoning end to end.

Every Achievement is written via `achievements.repository.upsert(db, goal, value,
'system:seed', now)` (§2's table) so the exact same rollup code path
(`achievements/rollup.js#recomputeGoalRollup`) that a real bulk-upload or manual entry
would trigger computes `goal.progress_value` / `progress_pct` / `pace_status` for these
rows — the seed does not hand-compute or hardcode those three derived columns anywhere,
so seeded goals are structurally indistinguishable from goals a real business would have
produced by the same day 28 of a real month.

---

## 4. Invocation point and ordering vs. migrations

**Where it runs:** `tools/setup.js`'s `main()` — the existing zero-config bootstrap
already wired to `predev` (before `npm run dev`) and `prestart` (before `npm start`,
alongside `build:web` per `docs/architecture/serve-and-build-integration.md` §4.1). This document
does not add a new lifecycle hook; it replaces the body of the `seed(db)` call
`tools/setup.js` already makes (today: one `business` row) with the full seed
described in §2–§3.

```
npm start
  └─ prestart:  npm run setup            (ensure .env → getDb() [migrate] → seed [this doc])
               → npm run build:web       (vite build → apps/server/src/public/)
  └─ start:     node apps/server/src/index.js  (serveStatic + apiRoutes; first request already
                                            has real seeded data behind it)
```

**Ordering guarantee vs. migrations — by construction, not by a separate check.**
`tools/setup.js#main()` calls `getDb()` and only then calls the seed function with the
returned handle:

```js
const db = getDb();       // db.js#getDb → openDb → migrate(db) runs every pending
                           // db/migrations/000N_*.sql, in order, before returning
seedSampleData(db);        // only now does any seed write happen
```

Since `migrate()` is synchronous and runs to completion (or throws) before `getDb()`
returns, the seed step can never observe a partially-migrated schema — in particular it
can never run before `db/migrations/0006_users.sql` (T-AUTH-01) has created the `user` table
it needs for §3.2. This is the same ordering every entity router and the agent engine
already rely on (`apps/server/src/index.js`'s `main()` does the identical `getDb()`-then-serve
sequence) — the seed is one more consumer of that same guarantee, not a new one.

**Manual re-invocation:** add `"seed": "node tools/seed.js"` to `package.json`, where
`tools/seed.js` is a thin new entry point (loads `.env` the same way `tools/setup.js`
does, calls `db.js#getDb()`, calls `seedSampleData(db)`, logs a one-line summary of what
was created vs. already-present) for a developer who wants to re-check/top-up sample data
without re-running the full `setup` (env + migrate + seed) or `build:web` steps. This is
safe to run at any time against any database, per §1–§2 — it either fresh-seeds, tops up,
or no-ops depending on what it finds, and it never touches non-sample business data.

**Why not also hook this into `apps/server/src/index.js`'s boot path:** `index.js#main()`
already calls `getDb()` before `server.listen()`, so it *could* also call
`seedSampleData(db)` there as defense-in-depth. This document deliberately does **not**
add that second call: `tools/setup.js` (via `predev`/`prestart`) is already guaranteed
to run before `index.js` is ever invoked in every supported path (`npm run dev`, `npm
start`, and CI's `npm run build`), so a second call site would only add redundant
`findByExternalRef` lookups on every process restart for no behavioral gain, and would
create two places that need to agree on "how do we seed" instead of one. If a future
deployment path is found that boots `index.js` without going through `setup` first, add
the same `seedSampleData(db)` call there — the function itself is idempotent and side-
effect-free to call redundantly (§2), so this is a safe follow-up, not a redesign.

---

## 5. How the seeded login flows through the new auth (end to end)

This is the trace that makes "a fresh install has real data to log in and see" concretely
true, once T-AUTH-01/02/03 (auth-session-architecture.md) and this seed both exist:

1. **Seed writes the row.** §3.2's `business_admin` row lands in `user`:
   `{ id: 'user_sample_admin', business_id: 'biz_sample', role: 'business_admin', email:
   'admin@sample-business.example', password_hash: password.hash('ChangeMe!Sample2026') }`.
2. **A person opens the app**, unauthenticated → the login-UI task's `useShellSession`
   calls `GET /api/v1/session` → `{ actor: null }` (no cookie yet) → redirected to
   `/login` (`docs/architecture/auth-session-architecture.md` §1, the login-UI task's own spec).
3. **They submit** `admin@sample-business.example` / `ChangeMe!Sample2026` to
   `POST /api/v1/login`. Per `docs/specs/auth-api-contract.md` §1: the handler looks the email up
   via `entities/users/repository.findByEmail`, finds the seeded row, calls
   `password.verify('ChangeMe!Sample2026', row.password_hash)` → `true`, then
   `auth.createSession({ role: 'business_admin', businessId: 'biz_sample', userId:
   'user_sample_admin' })` — **role and businessId come only from the seeded row**, never
   from the login request body (`auth-session-architecture.md` §1 step 3, invariant 3).
4. **Response:** `200 { actor: { role: 'business_admin', businessId: 'biz_sample', userId:
   'user_sample_admin' } }` with the signed session cookie set.
5. **The shell re-fetches** `GET /api/v1/session` (or reads the login response directly,
   per the login-UI task's own wiring) and renders using `actor.businessId = 'biz_sample'`
   — never the old hard-coded `DEFAULT_SESSION` operator (`auth-session-architecture.md`
   §1).
6. **Every subsequent API call is scoped to `biz_sample` by construction, not by client
   choice:** `entities/goals/auth.js`, `entities/microEntrepreneurs/auth.js`,
   `entities/products/authScope.js`, and `resolveScopeBusinessId` in `agent/router.js` all
   read `req.auth.businessId` — which is `'biz_sample'`, pinned at session-mint time from
   the stored row (§3 above), never taken from a query param or body
   (`auth-session-architecture.md` §4 invariant 2/3). The person therefore sees exactly —
   and only — the rows §3.3–§3.6 seeded: 4 Micro-Entrepreneurs, 3 Products/Activities, 4
   Goals (2 monthly, 2 one-time), and the Achievement history behind them, on the
   Dashboard, Entities, and Plans screens, with zero manual setup.
7. **Tenancy holds even for this seeded account.** Because `businessId` is pinned to
   `'biz_sample'` at mint time and every entity/agent route denies a request naming a
   different `business_id` (`docs/architecture/security-scope-isolation.md` §3,
   `docs/architecture/auth-session-architecture.md` §4 invariant 2), the seeded admin cannot be used to
   view any other business's data even if a second (real) business is created later — the
   seed does not create a scope bypass, satisfying the cross-cutting invariant in
   `docs/product/task-breakdown-goal-based-agents.md` §0.
8. **The seeded `operator`** (§3.2) logs in the same way but gets `businessId: null` —
   per the tenancy rule, every business-scoped read returns `403 business_scope_required`
   until an explicit, audited scope is granted (out of scope here, per PRD open question
   3) — this account exists to demo/verify the deny-by-default floor itself, not to browse
   the sample business's data.

---

## 6. Files to touch (build checklist)

| # | File | Change |
|---|---|---|
| 1 | `apps/server/src/seed.js` (new) | `seedSampleData(db)` — implements §1 (fresh-install check), §2 (per-entity find-or-create), §3 (exact seed values). Exports `{ seedSampleData }`. Requires `entities/{businesses,users,products,microEntrepreneurs,goals,achievements}` repositories and, for Achievements, `entities/achievements/rollup.js#periodKeyFor` to compute each `progress_event`'s `period_key` before calling `upsert` (mirrors `entities/achievements/controller.js:198`, the existing call site). |
| 2 | `apps/server/src/entities/users/repository.js` (modify or new, coordinates with T-AUTH-01) | Add `create(db, { id, businessId, role, email, passwordHash, actorId })` if T-AUTH-01 didn't already add one (its own scope only required `findByEmail`) — needed so `seed.js` writes through the same repository-owned path every other entity uses, not a hand-written `INSERT`. |
| 3 | `tools/setup.js` (modify) | Replace the current `seed(db)` function body (`tools/setup.js:36-45`) with a call to `require('../src/server/seed.js').seedSampleData(db)`; keep `ensureEnv()`/`loadEnvFile()` unchanged. Add the one-line console credential print described in §3.2, gated to the fresh-install branch only. |
| 4 | `tools/seed.js` (new) | Standalone `npm run seed` entry: `loadEnvFile()` (reuse `tools/setup.js`'s, or extract to a shared tiny helper), `db.js#getDb()`, `seedSampleData(db)`, log a summary line. |
| 5 | `package.json` (modify) | Add `"seed": "node tools/seed.js"` to `scripts`. No change to `predev`/`prestart`/`build` — they already call `setup`, which already calls the (now-replaced) seed step. |
| 6 | `apps/server/src/__tests__/seed.test.js` (new) | The idempotency + shape test (§7 below). |

---

## 7. Test plan (design only — not run in this session)

- **Idempotency (the PRD/T-SEED-01 mandatory case):** open a fresh temp/`:memory:` db,
  call `seedSampleData(db)` twice in a row, assert row counts for `business` (1),
  `user` (2), `micro_entrepreneur` (4), `product_activity` (3), `goal` (4), and
  `progress_event` (9) are **identical** after the second call — proves §2's find-or-create
  discipline, not just "it didn't crash."
- **Fresh-install detection:** seed a database with one **unrelated** `business` row
  (`external_ref != 'sample-business'`) first, then call `seedSampleData(db)`, and assert
  **zero** sample rows were written — proves the "don't mix sample data into a real
  system" branch of §1.
- **Crash-recovery simulation:** call the seed's internal per-entity steps up through
  Micro-Entrepreneurs only (simulating a mid-seed crash), then call `seedSampleData(db)`
  again in full, and assert the Goals/Achievements are now present **and** the earlier
  business/user/ME rows were not duplicated — proves §2's "self-heals on next run" claim
  concretely rather than by argument.
- **Login-through path (belongs to T-SEC-01/T-AUTH-02's own test files, cited here for
  completeness):** once `POST /api/v1/login` exists, a test logs in as
  `admin@sample-business.example` / `ChangeMe!Sample2026`, follows the real `Set-Cookie`,
  and asserts `GET /api/v1/goals` returns exactly the 4 seeded Goals under `biz_sample` and
  no others — this is the concrete, executable version of §5's trace.
- **Non-trivial progress:** assert `goal_rekha_aeps.progress_pct` (G1) is neither `0` nor
  `null` after seeding, and that at least one seeded goal's `pace_status` is `at_risk` —
  the literal PRD §(c) success criterion ("not all zero-progress").

---

## 8. Non-goals

- No password-reset, invite, or user-management UI for the seeded accounts — they are
  fixed, documented, dev/demo credentials (§3.2), not a user-provisioning feature.
- No mechanism to auto-delete or auto-rotate the sample business/credentials in a
  production-like deployment — flagged as an operational recommendation (§3.2), not built.
- No change to `resolveScopeBusinessId`, any `entities/*/auth.js`, or the signed-cookie
  scheme in `auth.js` — this document only adds data, it does not touch the enforcement
  layer those other tasks own.
- No seeding of `agent_plan`, `nudge`, `agent_feedback`, `dashboard_segment`, or
  `daily_plan_export` rows — per `docs/architecture/data-model.md` §4's closing note, those are
  platform-produced (by the agent engine / export job), not onboarded data; T-E2E-01
  produces the first real `AgentPlan`/`Nudge`/export by actually running the agent against
  this seed's Goals, which is the correct way to populate them (exercises the real code
  path) rather than the seed faking plan output.
- No operator-scoped view of the sample business by default (§5 point 8) — granting one
  would be a deliberate, separate, audited decision per PRD open question 3, not a side
  effect of seeding.

---

## 9. Open questions

1. **Exact `entities/users/repository.js` shape** (item 2 in §6) depends on what T-AUTH-01
   actually lands — if it already adds a `create`/`upsert` function for its own login-route
   needs, this task reuses it instead of adding a duplicate; confirm against the merged
   T-AUTH-01 diff before implementing.
2. **Whether the sample `operator` (§3.2) is worth seeding at all**, given it has no scoped
   view of anything by design (§5 point 8, PRD open question 3) — it is included here
   because it is the only way to demo the deny-by-default floor with a *real* (not
   synthetic `x-test-auth`) login, but a builder could reasonably decide it adds seed
   surface for no visible demo value and drop it; nothing else in this spec depends on it
   existing.
3. **Whether `tools/setup.js`'s console credential print (§3.2) is the right visibility
   mechanism**, versus e.g. writing it into a generated `SEED_CREDENTIALS.md` or the
   `.env` file as a comment — console-on-fresh-install was chosen to match the existing
   `SESSION_SECRET` precedent (`tools/setup.js:24`) and to avoid adding a tracked file
   that could be mistaken for a real secrets file; flag if product wants a different
   surface.

---

**STATUS**
- **Proven:** Read `docs/product/prd-goal-based-agents-functional.md` (full, including §(c) and
  open question 3), `docs/product/task-breakdown-goal-based-agents.md` (full, including T-AUTH-01,
  T-SEED-01, the §0 cross-cutting invariant, and the Wave 1–6 sequencing), `docs/architecture/data-model.md`,
  `docs/architecture/data-architecture.md` (specifically §4.2's upsert-idempotency pattern, reused
  verbatim here), `docs/architecture/auth-session-architecture.md`, and `docs/specs/auth-api-contract.md` in
  full before writing. Directly read and traced the actual code this spec builds on:
  `tools/setup.js` (confirmed its current one-row `seed(db)` and its `predev`/`prestart`
  wiring via `package.json`), `apps/server/src/db.js` (confirmed `getDb()` runs `migrate()`
  synchronously before returning, which is what §4's ordering claim rests on),
  `apps/server/src/auth.js` (`createSession`'s exact field names, reused in §5's trace), and the
  `create`/`insert`/`upsert`/`findByExternalRef` function signatures in
  `entities/{businesses,microEntrepreneurs,products,goals,achievements}/repository.js`
  (confirmed exact call shapes cited in §2's table and §3.6, including that
  `achievements.repository.upsert()` self-transacts, which is why §2 argues against an
  outer transaction). Confirmed no `entities/users/` directory exists yet (T-AUTH-01 not
  yet landed) via a directory listing, and confirmed `db/migrations/0001–0005` contain no
  `user` table (grepped `db/migrations/*.sql`), so §3.2's dependency on T-AUTH-01 is real, not
  hypothetical. Authored `docs/runbooks/first-run-seed.md` covering all four things asked: (1) fresh-
  install detection + idempotency mechanism, with an explicit explanation of why a naive
  outer transaction would break against the existing `achievements.upsert()` code (§1–§2);
  (2) exact seed contents — one business, one business_admin login with a documented
  default credential and its hashing path, plus a labeled operator, 4 Micro-Entrepreneurs,
  3 Products/Activities, and 4 Goals (2 monthly/2 one-time) with concrete Achievement
  history producing non-trivial, non-uniform `pace_status` (§3); (3) invocation point and
  ordering vs. migrations, reusing the existing `setup`→`predev`/`prestart` seam rather
  than inventing a new one, with an explicit ordering-by-construction argument (§4); (4) the
  full login-to-scoped-data trace through the not-yet-built T-AUTH-02/03 routes, cited
  field-by-field against `auth-api-contract.md`/`auth-session-architecture.md` (§5).
- **Unproven:** This is a design document only — no code was written or run this session.
  `apps/server/src/seed.js`, `tools/seed.js`, the `package.json` `seed` script, and
  `apps/server/src/__tests__/seed.test.js` do not yet exist; none of §3's row counts, §3.6's
  computed `pace_status` values, or §7's test scenarios were executed against a real
  database. The exact `pace_status` outcomes in §3.6 (`at_risk` vs. `on_track`) are derived
  by hand-applying the documented rollup rule (`docs/architecture/data-model.md` §2.2) and were **not**
  verified by actually running `entities/achievements/rollup.js#recomputeGoalRollup`
  against these values — an implementer should treat the stated percentages as correct but
  re-confirm the resulting `pace_status` enum values empirically once the code runs, since
  the rollup's exact elapsed-time-vs-progress threshold logic was read but not executed
  here. T-AUTH-01 (the `user` table + password helper this spec's §3.2/§5 depend on) has
  not landed in this repo as of this session — confirmed absent, not assumed.
- **Open questions:** See §9 — the exact shape of `entities/users/repository.js`'s write
  function pending T-AUTH-01's actual landed diff, whether the sample `operator` credential
  is worth seeding given it has no default scope, and whether a console print is the right
  visibility mechanism for the documented default credential versus a generated file.
