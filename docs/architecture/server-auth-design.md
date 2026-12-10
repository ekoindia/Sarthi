# Server Auth Design — login / session / logout, actor population, cross-tenant proof

**Status:** Implementation design (server track). Sits UNDER `docs/specs/auth-session-contract.md`
(the wire contract — governs on any conflict) and aligns task IDs with
`docs/product/delivery-plan-goal-based-agents-auth.md` Area 1–2. This doc adds the *how*: exact
modules, SQL columns, hashing scheme, handler control-flow, the actor-population wiring into
the existing `scopeBusinessId` check, session-invalidation semantics, the required
cross-tenant regression test, and the cross-tenant leak surfaces this change opens or closes.

**Scope guardrail (unchanged from the contract):** this design does **not** modify
`resolveScopeBusinessId` (`apps/server/src/agent/router.js:103`) or any `entities/*/auth.js` /
`authScope.js` scope rule. Those are already deny-by-default (`docs/architecture/security-scope-isolation.md`).
This track only makes a **real, credential-verified** session populate the actor they already
read. Every task below is sized for one ~15-min session, with explicit `dependsOn`.

---

## 0. Verified current state (read the file before you touch it)

| Fact | Where |
|---|---|
| Session mint/verify/attach already exists and is reused: `createSession`, `resolveActor`, `attachAuth`, `COOKIE_NAME`, `ROLES` | `apps/server/src/auth.js:27-78` |
| `createSession` signs `{ role, businessId, userId }` with **no `iat`/`exp`** — a copied cookie is valid forever (only `Max-Age`, a client hint, bounds it) | `apps/server/src/auth.js:30-33` |
| Current `/api/login` mints a session from **caller-supplied** `body.role`/`body.businessId`/`body.userId` — **no credential check.** This is the core defect. | `apps/server/src/app.js:107-121` |
| Current `/api/logout` (clears cookie) and `/api/me` (`{actor: req.auth || null}`) — unversioned | `apps/server/src/app.js:122-132` |
| No `user`/credential table exists | `db/migrations/0001…0005` (grepped: no `password`/`user`) |
| The scope check reads **exactly** `actor.role` + `actor.businessId`; controllers additionally require `actor.userId` present (audit only, never a scope input) | `apps/server/src/agent/router.js:103-118`; `entities/goals/controller.js:31-36` |
| scrypt hashing precedent (no new dependency) | `apps/server/src/settings/secrets.js:29-31` (`crypto.scryptSync`) |
| Migration runner: numbered `db/migrations/*.sql`, applied in sorted order, `IF NOT EXISTS` idempotent | `apps/server/src/db.js:17-41` |
| `SESSION_SECRET` read only via `config.js`; dev fallback baked in | `apps/server/src/config.js:28-35` |
| Existing scope test to mirror: real handler over `http.createServer`, temp migrated SQLite, `x-test-auth` injection | `apps/server/src/agent/__tests__/router-scope.test.js` |

**The one actor shape (pin it — everything else derives):**
```
actor = { role: 'operator' | 'business_admin', businessId: string | null, userId: string }
```
`businessId` is `null` for `operator`, a non-null id for `business_admin` — never `''`, never
`'all'`. It is set **only** from the authenticated user's stored row, never from request input.

---

## 1. Task graph (server)

```
T-AUTH-00  auth.js iat/exp hardening ─────────────┐
                                                   ├─► T-AUTH-02 ─► T-AUTH-03 ─► T-SEC-01
T-AUTH-01  user table + password.js ──────────────┘                     ▲
                                        (T-SEC-01 self-seeds users; also depends on T-AUTH-00..03)
```

Six small tasks. T-AUTH-00 and T-AUTH-01 are independent and can run in parallel first.

---

## 2. T-AUTH-00 — Harden the session token with `iat`/`exp`

**Why it exists / flag:** the delivery plan's Area 1 does **not** list this, but the contract
(`auth-session-contract.md` §5) **mandates** it. Today `resolveActor` accepts any correctly
signed payload forever — a leaked cookie never expires server-side, and `POST /logout` only
clears the *client* copy. This is a real gap; close it here as a self-contained task.

**Files:** `apps/server/src/auth.js` (only); new/extended `apps/server/src/__tests__/auth.test.js`.

**Change (surgical, no signature change to callers):**
- In `createSession`, add to the payload: `iat = Date.now()`, `exp = iat + 7*24*3600*1000`
  (matches the existing `Max-Age=604800`). Payload becomes `{ role, businessId, userId, iat, exp }`.
- In `resolveActor`, after signature verification and JSON parse, **reject (return `null`)**
  when `payload.exp` is absent or `payload.exp < Date.now()`. Absent `exp` → treat as a
  legacy/forged token → `null`. Keep the existing `ROLES.includes(payload.role)` guard.
- Do **not** change the HMAC format, cookie name, or attribute string — only the payload body
  and the one expiry branch.

**dependsOn:** none.
**Done-check:** unit test — a freshly minted cookie resolves to its actor; a cookie whose
`exp` is hand-set to the past resolves to `null`; a cookie with the `exp` field stripped
resolves to `null`; a tampered signature still resolves to `null` (regression).

---

## 3. T-AUTH-01 — `user` credential table + password hashing helper

**Files:**
- new `db/migrations/0006_users.sql`
- new `apps/server/src/auth/password.js`

**`db/migrations/0006_users.sql`** (snake_case, audit columns, matches existing table style):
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
- Email uniqueness is on `lower(email)` because login lower-cases before lookup
  (contract §2) — this prevents `Admin@x` and `admin@x` becoming two accounts.
- `business_id` is nullable at the schema level; the **admin-with-null-business_id**
  invariant is enforced at mint time by `createSession` (`auth.js:29` throws), not by a CHECK
  constraint — a bad seed row is a 500, not a silent widened scope (contract §2 last para).

**`apps/server/src/auth/password.js`** — `node:crypto` scrypt, no new dependency, mirroring
`settings/secrets.js`'s derivation style:
```
hash(plain)   -> 'scrypt$16384$<saltB64>$<hashB64>'   (random 16-byte salt per password)
verify(plain, stored) -> boolean, constant-time (crypto.timingSafeEqual on the raw hashes)
```
- Never log, echo, or return the plaintext or the derived hash to any caller.
- `verify` must run scrypt even when the stored format is malformed (or compare against a
  dummy) so timing doesn't distinguish "no such user" from "wrong password" (see T-AUTH-02).

**dependsOn:** none.
**Done-check:** migration applies on a fresh temp DB (open via `openDb(':memory:')` or a
tempfile); `password.js` unit test — correct password → `true`, wrong → `false`, the stored
string contains neither the plaintext nor is equal across two `hash()` calls of the same
input (salted); the test greps its own stored value to assert plaintext absence.

---

## 4. T-AUTH-02 — `POST /api/v1/login` (credential verification + mint)

**Files:**
- `apps/server/src/app.js` — replace the client-trusting block at `app.js:107-121`
- new `apps/server/src/entities/users/repository.js` — `findByEmail(db, email)` returning the row
  (`{ id, business_id, role, email, password_hash }`) or `undefined`
- reuses `auth.createSession` (via T-AUTH-00, unchanged signature) and `auth/password.verify`

**Handler control-flow (exactly this order — the order is the security):**
1. `body = await readBody(req)`. If `email`/`password` missing or not strings →
   `400 { error:{ code:'bad_request', message:'email and password are required.' } }`, **no `Set-Cookie`**.
2. `row = users.findByEmail(db, String(email).toLowerCase())`.
3. `ok = row ? password.verify(password, row.password_hash) : password.verify(password, DUMMY_HASH)`
   — always run a verify (dummy when no row) so unknown-email and wrong-password are
   **timing- and response-indistinguishable**.
4. If `!row || !ok` → `401 { error:{ code:'invalid_credentials', message:'Incorrect email or password.' } }`,
   **byte-identical** for both cases, **no `Set-Cookie`** (no email enumeration — contract §2).
5. On success: `{ actor, cookie } = auth.createSession({ role: row.role, businessId: row.business_id, userId: row.id })`.
   **`body.role` / `body.businessId` / `body.userId` are never read** — do not thread them even
   as a fallback. This deletes the defect.
6. `200`, `Set-Cookie: <cookie>`, body `{ actor }`.
7. A stored admin row with NULL `business_id` makes `createSession` throw → falls to the
   catch-all `500 internal_error` (`app.js:187-190`). Correct: a data-integrity bug must not
   degrade to a null/widened scope.

**dependsOn:** T-AUTH-01 (needs the table + `password.js`); benefits from T-AUTH-00 but not blocked by it.
**Done-check:** `apps/server/src/entities/users/__tests__/loginRoute.test.js` — (a) correct
email+password → `200` + `Set-Cookie`, and the returned `actor.role`/`actor.businessId` equal
the **stored row's** values even when the request body *also* sends a different `role`/`businessId`
(proves body is ignored); (b) unknown email and wrong password each → `401 invalid_credentials`
with **no** `Set-Cookie`, identical bodies; (c) missing field → `400`.

---

## 5. T-AUTH-03 — `GET /api/v1/session` + `POST /api/v1/logout` (and remove old routes)

**Files:** `apps/server/src/app.js` only.

**Add:**
- `GET /api/v1/session` → always `200`. `{ actor: req.auth || null }`. `req.auth` is already
  populated by `auth.attachAuth(req)` at the top of `handle` (`app.js:166`). This is the one
  route that returns `200` on absent/invalid/expired cookie (so the SPA can branch
  render-vs-redirect) — never `401`/`403`. No cookie / bad sig / expired → `{ actor: null }`.
- `POST /api/v1/logout` → `200`, `Set-Cookie: session=; Path=/; HttpOnly; Max-Age=0`, body
  `{ ok: true }`. Idempotent: no body read, no auth required, no error case.

**Remove (do not dual-mount):** the old `/api/login`, `/api/logout`, `/api/me` blocks
(`app.js:107-132`). A parallel client-trusting mint path *is* the vulnerability — leaving it
mounted defeats T-AUTH-02. Keep `/api/health`.

**dependsOn:** T-AUTH-02.
**Done-check:** one test drives the full sequence against the real app:
`login → GET /api/v1/session` returns `{actor:{role,businessId,userId}}` → `POST /api/v1/logout`
→ `GET /api/v1/session` returns `{actor:null}`; and asserts `GET /api/me` / `POST /api/login`
now 404. Re-run every `entities/*/__tests__/http.test.js` — zero new failures (the entity
routers still read `req.auth` the same way).

---

## 6. Actor population — how the session reaches `scopeBusinessId` (no new wiring)

The path is already built; this change only feeds it a *real* actor. Trace it once so the
build doesn't re-invent it:

```
request → handle() → auth.attachAuth(req)          [app.js:166]
                       └─ resolveActor(req)         [auth.js:49] verify HMAC + exp (T-AUTH-00)
                          └─ sets req.auth = req.actor = { role, businessId, userId }   [auth.js:70-76]
        → entity/agent router reads req.auth
             ├─ agent:  resolveScopeBusinessId(req.auth, requested)   [router.js:103]  ← THE check
             └─ goals:  resolveListBusinessScope(auth, query) / canAccess(auth, …)     [goals/auth.js]
```

- **No adapter, no rename.** The object `createSession` mints is the object the check reads —
  same three field names end to end (contract §6). The build must not add `email`,
  `permissions`, `businessName`, etc. to the actor; nothing downstream reads them.
- **Deny-by-default is preserved by doing nothing to it.** No valid cookie → `attachAuth`
  attaches nothing → `req.auth` is `undefined` → agent router 401s (`router.js:133`), goals
  controller 401s (`controller.js:31`). An `operator` (`businessId:null`) hitting the agent
  router with no/blank scope → `resolveScopeBusinessId` **throws `403 business_scope_required`**
  (`router.js:113-117`), never a platform-wide load. `hydrateStore` additionally hard-fails on
  a falsy `businessId` (`router.js:62`) as defense-in-depth — there is no load-all code path to
  fall back to.

---

## 7. Session invalidation / logout semantics (state the trade-off explicitly)

Stateless signed cookie — **no server-side session store** (deliberate, so the subscription
engine needs no Redis/session table and survives restarts; contract §5):
- **Logout** clears the client's cookie (`Max-Age=0`). It cannot revoke an already-copied
  token — that token stays valid until its `exp` (now bounded to 7 days by T-AUTH-00) or until
  `SESSION_SECRET` rotates (which invalidates **every** outstanding session at once, since no
  signature re-verifies).
- **Mitigations in place:** `HttpOnly` (blocks XSS/JS exfiltration), `SameSite=Lax` (blocks the
  CSRF cross-site delivery vector — same-origin SPA, so no separate CSRF token). `Secure` is
  omitted for `http://localhost`; a TLS deployment should add it (note in `.env`/deploy docs).
- **Accepted non-goals** (contract §8 open questions): login rate-limiting and per-token
  server-side revocation. Revisit only if the threat model changes.

---

## 8. Cross-tenant leak surfaces — what this change closes, and one to FLAG

**Closed by this design:**
1. **Client-declared identity (the headline defect).** Old `/api/login` let any caller mint
   `{role:'business_admin', businessId:'biz-B'}` and read biz-B. T-AUTH-02 sets `role`/`businessId`
   **only** from the verified `user` row; the body's `role`/`businessId` are never read. Closed.
2. **Non-expiring bearer token.** T-AUTH-00 adds `exp`; a stale/leaked cookie stops resolving.

**⚠️ FLAG — operator is treated as a cross-tenant role in the entity layer, and this
change is what first puts a real operator behind a real login.** The two subsystems disagree:

| Subsystem | Operator (`businessId: null`) behavior |
|---|---|
| Agent router `resolveScopeBusinessId` (`router.js:103`) | **Denied** everything — null scope throws `403`; naming any `biz-X` throws `403 forbidden`. "Member of nothing." |
| Goals entity `resolveListBusinessScope` (`entities/goals/auth.js:47-61`) | **Allowed** cross-tenant: `?business_id=biz-B` → `{businessIds:['biz-B']}`; `?business_ids=all` → `{all:true}`. "Platform role." |

So an authenticated `operator` **can** read another business's goals via
`GET /api/v1/goals?business_id=biz-B`, even though the same operator is denied on the agent
router. That contradicts this change's stated tenancy requirement ("an authenticated operator
attempting to read another business's data MUST be denied") and the contract §1 statement that
`operator.businessId: null` means "member of nothing, not everything."

**How the design closes it — without editing the frozen `entities/*/auth.js`:**
- **Primary (do this):** the first-run seed (`T-SEED-01`, `docs/runbooks/first-run-seed.md`) must **not**
  create an `operator` user. The PRD flow needs a `business_admin` (plan → Plans UI → export);
  an operator account is not required for a fresh install. No operator credentials → no
  authenticated operator → the cross-tenant goals-entity path is unreachable via login. The
  mandated regression test (§9) still exercises an operator actor to prove the *agent-router*
  deny path, using an inline-seeded operator that never widens scope.
- **Recommended follow-up (out of this track's scope, flag for security review):** reconcile the
  operator model so the goals entity and the agent router agree — either make `operator` an
  intra-business member (non-null `business_id`, pinned like `business_admin`) or gate the
  operator cross-tenant branch behind an explicit platform-support capability. Tracked here so
  it is not silently shipped.

This flag is the honest finding: the code as-is has a divergent operator model; this change
neutralizes it operationally (don't seed the account) and surfaces it for a real fix.

---

## 9. REQUIRED regression test — T-SEC-01 (cross-tenant deny through the *real* login path)

**Purpose:** prove the tenancy guarantee end-to-end through the **new login seam**, not via
synthetic `req.auth` injection. `router-scope.test.js` already proves the *resolver* via
injected `x-test-auth`; this proves the login path is not a bypass of it.

**Location:** new `apps/server/src/__tests__/loginTenancy.test.js` (server-level integration test,
picked up by `npm test`'s `apps/server/src/**/*.test.js` glob). It self-seeds its own users so it
does **not** depend on the seed script (isolation, mirroring `router-scope.test.js`).

**Setup:**
1. Open a temp migrated DB (`openDb(tempfile)`); `0006_users.sql` applies automatically.
2. Seed two tenants (reuse the `seedTenant` shape from `router-scope.test.js`): `biz-A` with
   `goal-A`, `biz-B` with `goal-B`.
3. Seed real `user` rows via `password.hash`: a `business_admin` for `biz-A`
   (`admin-a@x`), and an `operator` (`op@x`, `business_id = NULL`) — inserted **only inside this
   test** to exercise the operator deny path, never by the shipped seed (§8).
4. Boot the **real** app handler (`createApp(db)`) over `http.createServer` — the full stack,
   including `auth.attachAuth`, login, and every entity/agent router. Drive it with `fetch()`.

**The assertions (the canary):**
- **Real login → real cookie.** `POST /api/v1/login {email:'op@x', password}` → `200`; capture
  the `Set-Cookie` value and send it on every follow-up (no `x-test-auth` injection anywhere).
- **Operator, explicit foreign scope, denied on all three agent endpoints:**
  `POST /api/v1/agent/plan {goalId:'goal-A', businessId:'biz-B'}`,
  `POST /api/v1/agent/sweep {businessId:'biz-B'}`,
  `GET /api/v1/agent/daily-export?businessId=biz-B` → each **`403 forbidden`**.
- **Operator, absent scope, denied (never platform-wide):** the same three with **no**
  `businessId` → **`403 business_scope_required`**; assert the response contains **no**
  `planned`/`markdown` payload and the string `goal-B`/`biz-B` never appears (no leak).
- **Business_admin cannot escape its pin (real login):** `POST /api/v1/login {email:'admin-a@x'}`,
  then `POST /api/v1/agent/plan {goalId:'goal-A', businessId:'biz-B'}` → `403 forbidden`;
  `GET /api/v1/goals?business_id=biz-B` → denied by the entity layer too (cross-surface, not
  just the agent router). Positive control: same admin, `goalId:'goal-A'` with no `businessId`
  → `200`.
- **Body cannot inject scope at login:** `POST /api/v1/login {email:'admin-a@x', password, role:'operator', businessId:'biz-B'}`
  still returns an actor with `role:'business_admin', businessId:'biz-A'` — proving the login
  handler ignores body-supplied identity (guards the §8 defect against regression).

**Failure meaning:** the test must fail if any future change lets a client-supplied
`businessId` reach the session, or lets a null/absent scope resolve to more than one tenant.
This is the single canary for PRD §5.

**dependsOn:** T-AUTH-00, T-AUTH-01, T-AUTH-02, T-AUTH-03.

---

## 10. What is explicitly NOT touched (regression floor)

`resolveScopeBusinessId`, `hydrateStore`, every `entities/*/auth.js` + `authScope.js`, the
signing HMAC format, `config.js`'s `SESSION_SECRET` plumbing, and the provider/LLM path. The
only new artifacts: `0006_users.sql`, `apps/server/src/auth/password.js`,
`apps/server/src/entities/users/repository.js`, two edited handler blocks in `app.js`, the
`iat`/`exp` lines in `auth.js`, and three tests.

---

**STATUS**
- **Proven:** none — this is a design document; no code was written or run. Every current-state
  claim in §0/§8 was read from live source this session: `apps/server/src/auth.js` (full),
  `apps/server/src/app.js:107-192`, `apps/server/src/agent/router.js:61-118`,
  `apps/server/src/entities/goals/auth.js` + `controller.js:31-36`, `apps/server/src/settings/secrets.js:29-31`,
  `apps/server/src/db.js:17-52`, `apps/server/src/config.js`, `tools/setup.js`, `.env.example`,
  `db/migrations/0001…0005`, and `apps/server/src/agent/__tests__/router-scope.test.js`.
- **Unproven:** no route, migration, hashing helper, or test in this design exists yet — these
  are the specs the six tasks implement. Nothing here was exercised against a running server.
  The §8 operator/goals divergence is asserted from reading `entities/goals/auth.js:47-61` but
  its exploitability was not demonstrated with a running request.
- **Open questions:** (1) Should the shipped seed ever create an operator account, or is
  `business_admin`-only correct for v1? This design says admin-only and flags the operator
  model for a follow-up reconciliation. (2) Whether the operator/goals-entity divergence
  (§8) should be fixed in this change or a separate security-review track — deferred, flagged,
  not silently shipped.
