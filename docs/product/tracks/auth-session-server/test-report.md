# Test Report — Auth + Session (Server): users, expiry, endpoints

**Scope tested:** `apps/server/src/auth.js`, `apps/server/src/entities/users/`, `db/migrations/0006_users.sql`
(unit + integration only, per instructions — no server was started, no browser/e2e run).

**Acceptance criteria source:** `docs/specs/acceptance-criteria-and-coverage.md` §1 Slice (a)
(AC-A1–AC-A10) and the security ACs (AC-SEC1–5) as far as they are reachable within this
module's own test harness.

**Command:** `node --test "apps/server/src/**/*.test.js" "db/migrations/**/*.test.js"`
**Result:** 522 tests, 520 pass, 2 fail (pre-existing, unrelated to this module's own logic —
see "Top finding" below). No test was weakened, skipped, or deleted to reach this result.

---

## Top finding — the new routes are not reachable in the assembled app

`apps/server/src/app.js` still serves the **old**, unversioned, client-trusting routes:
`POST /api/login` (mints a session from `body.role`/`body.businessId`/`body.userId` — no
credential check), `POST /api/logout`, `GET /api/me`. It never mounts
`users.createHandler(db)`, so `POST /api/v1/login`, `GET /api/v1/session`,
`POST /api/v1/logout` **do not exist in the real, running server** — they only exist inside
this module's own test harnesses, which stand up a private `http.createServer` wrapping
`users.createHandler(db)` directly.

This is a known, explicitly-scoped gap, not an oversight of this test pass: the builder's
commit message states "Wiring app.js to mount createHandler + remove the old client-trusting
`/api/login` is the assembly step's job (out of this track's scope)", and
`docs/architecture/server-auth-design.md` §5 assigns that wiring to `apps/server/src/app.js` as a separate step.
`app.js` is outside this track's write scope
(`apps/server/src/auth.js`, `apps/server/src/entities/users/`, `db/migrations/`), so it was not touched here.

**Consequence for the two failing tests:** `node tools/build-check.js` (run directly, and
via `tools/__tests__/build-check.test.js` AC5/AC6) reports the five `entities/users/*`
files as unreachable orphans from `apps/server/src/index.js`. This is the pre-existing,
correctly-failing signal of the same gap — not something introduced by this test pass, and
not fixable from within this track's scope.

**Practical effect:** until app.js is wired, AC-A7 (old routes removed) and AC-F2 (zero
orphans) FAIL against the assembled app, and AC-A1–A6/A9/A10/SEC1–5 are only proven at the
module level (real HTTP requests against a real migrated DB, but not through the actual
`npm start` entry point). This should be the next track picked up.

---

## Coverage by acceptance criterion

| AC | Criterion | Verdict | Evidence |
|---|---|---|---|
| AC-A1 | Valid credential mints session from stored row, ignores body role/businessId | **PASS** | `loginRoute.test.js` "correct credentials → 200 + Set-Cookie; actor comes from the stored row, not the body" |
| AC-A2 | Invalid credential → 401, identical body, no cookie | **PASS** | `loginRoute.test.js` "unknown email and wrong password are indistinguishable 401s with no Set-Cookie" |
| AC-A3 | Malformed request → 400 before any lookup | **PASS** | `loginRoute.test.js` "missing email/password → 400"; **new** `sessionEdgeCases.test.js` "malformed JSON body → 400 bad_request, no Set-Cookie" |
| AC-A4 | `GET /api/v1/session` reflects a valid cookie | **PASS** | `loginRoute.test.js` "full session lifecycle" |
| AC-A5 | `GET /api/v1/session` never 401s; bad cookie → `{actor:null}` | **PASS** | `loginRoute.test.js` (no-cookie, post-logout cases); **new** `sessionEdgeCases.test.js` (malformed / tampered-signature / expired cookie, each hitting the real HTTP route) |
| AC-A6 | Logout clears session; idempotent against no/expired/tampered cookie | **PASS** | `loginRoute.test.js` (full lifecycle); **new** `sessionEdgeCases.test.js` "logout is idempotent — no cookie, expired cookie, tampered cookie all → 200 {ok:true}" |
| AC-A7 | Old unversioned routes removed, not dual-mounted | **FAIL** (assembled app) / N/A (module scope) | `app.js:107-132` still serves `/api/login`, `/api/logout`, `/api/me` as the client-trusting originals — see Top Finding. Nothing to test inside `entities/users/` itself removes them; this is an `app.js` wiring gap outside this track's write scope. |
| AC-A8 | Unauthenticated deny-by-default regression gate | **out of scope for this track** | Owned by entity routers (`entities/goals`, `entities/businesses`, etc.), not `auth.js`/`entities/users/`; not re-tested here per the instructed scope. |
| AC-A9 | Structurally-invalid admin row (NULL business_id) fails closed at mint | **PASS** | **new** `sessionEdgeCases.test.js` "business_admin row with NULL business_id fails closed — 500 internal_error, never 200" |
| AC-A10 | `iat`/`exp` enforced; expired token treated as no session | **PASS** | `sessionToken.test.js` (resolveActor-level: fresh/expired/no-exp/tampered); **new** `sessionEdgeCases.test.js` (same guarantee at the HTTP route level for `GET /api/v1/session`) |
| AC-SEC1–3 | Real-login operator/admin denied on foreign/absent business scope, cross-endpoint | **PASS** (module level) | `loginTenancy.test.js` — real `POST /api/v1/login` cookie, then denied on `/api/v1/agent/plan`, `/api/v1/agent/sweep`, `/api/v1/agent/daily-export` with explicit foreign id and with no id at all |
| AC-SEC4 | Cross-surface: entity route (`GET /api/v1/goals?business_id=biz-B`) also denies | **PASS** (module level) | `loginTenancy.test.js` "business_admin (real login) cannot escape its pin" — asserts no foreign-tenant row returned |
| AC-SEC5 | Enforced server-side via direct HTTP, not just UI | **PASS** | All of the above drive raw `fetch` against the HTTP handlers directly — no UI involved by construction |

"An authenticated operator still cannot read another business's data" (the requirement's own
explicit ask) is proven by `loginTenancy.test.js`'s first test, via a **real** `POST
/api/v1/login` cookie (not synthetic `req.auth` injection) against `/api/v1/agent/plan`,
`/api/v1/agent/sweep`, and `/api/v1/agent/daily-export`, both for an explicit foreign
`businessId` (`403 forbidden`) and for no `businessId` at all (`403 business_scope_required`,
never a platform-wide result) — with an explicit assertion that no foreign tenant id/data
leaks into the response body.

---

## Tests added this pass

`apps/server/src/entities/users/__tests__/sessionEdgeCases.test.js` (6 tests, all passing):
1. AC-A3 — malformed JSON body → 400
2. AC-A5 — malformed cookie → `{actor:null}`
3. AC-A5 — tampered-signature cookie → `{actor:null}`
4. AC-A5 — expired cookie → `{actor:null}`
5. AC-A6 — logout idempotent across no/expired/tampered cookie
6. AC-A9 — corrupt admin row (NULL `business_id`) → 500, never 200

These close the gaps left by the pre-existing `loginRoute.test.js`/`sessionToken.test.js`
(written by the implementer), which already covered the primary-path criteria. No existing
test was modified, weakened, or deleted.

---

## STATUS

**Proven:** `node --test "apps/server/src/**/*.test.js" "db/migrations/**/*.test.js"` was run twice
in this worktree (baseline, then after adding 6 new tests) — 520/522 pass both times, 0
regressions from the new tests. Within `apps/server/src/auth.js` and `apps/server/src/entities/users/`,
AC-A1–A6, AC-A9, AC-A10, and AC-SEC1–5 (as reachable through this module's own test-server
harness) all pass against real HTTP requests, a real migrated temp SQLite DB, and real
HMAC-signed cookies — no mocked auth, no synthetic `req.auth` injection.

**Unproven:** AC-A7 and AC-F2 (zero orphans) — confirmed **failing** against the assembled
app (`node tools/build-check.js` run directly), because `apps/server/src/app.js` never mounts
`users.createHandler(db)` and still serves the old client-trusting `/api/login`/`/api/logout`
/`/api/me`. AC-A8 (existing entity deny-by-default regression) was not re-verified here — it
depends on entity-router test suites outside this track's scope, and those suites' own
results (unmodified, still passing) are the evidence for it. Nothing in this report was
exercised against a running `npm start` server or a browser — no e2e was run, per
instructions.

**Open questions:** none for this track's own code. The one blocking follow-up is wiring
`apps/server/src/app.js` to mount `users.createHandler(db)` and delete the old `/api/login`,
`/api/logout`, `/api/me` blocks (`app.js:107-132`) — flagged here as the top finding, to be
picked up by whichever track owns app-assembly/wiring.
