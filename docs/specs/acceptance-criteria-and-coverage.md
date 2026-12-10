# Acceptance Criteria & Coverage Trace — Make Goal-Based Agents Fully Functional

**Owner:** Product/QA, Eko Bharat Ventures
**Status:** Draft v1
**Date:** 2026-07-28
**Derived from:** `docs/product/prd-goal-based-agents-functional.md` (WHAT/WHY), cross-checked against
`docs/product/task-breakdown-goal-based-agents.md`, `docs/architecture/auth-session-architecture.md`,
`docs/specs/auth-api-contract.md`, `docs/runbooks/first-run-seed.md`, `docs/specs/integration-coverage-plan.md`
(the **live** `node tools/coverage-check.js` trace, run 2026-07-28: 50 criteria, 27
covered / 10 evaluated-non-pass / 13 not-evaluated), `docs/specs/coverage-completion-plan.md`
(the earlier 40-criterion trace, C1–C14), and `docs/architecture/security-scope-isolation.md`.

**What this document is:** the executable checklist the build and Verify stages are
graded against — Given/When/Then acceptance criteria, specific about HTTP status,
cookie/session behavior, redirect behavior, and rendered UI state, plus a coverage trace
table mapping every criterion to its current state and the named test that closes it.
**What this document is not:** it does not restate the PRD's problem statement or
rationale — see `docs/product/prd-goal-based-agents-functional.md` for WHY.

**Coverage status legend** (per the live Verify coverage check in
`docs/specs/integration-coverage-plan.md` §3, extended to the new PRD areas the live check
hasn't scored yet because the code doesn't exist):
- **covered** — a passing test exercises this exact criterion against real code today.
- **partial** — some narrower guarantee is proven (e.g. the resolver logic via injected
  `req.auth`, or the UI copy/intent) but the criterion itself, as stated, is not — either
  the enforcement half is untestable (no wired path), or a real regression exists.
- **missing** — no test exists and the code path the criterion depends on does not exist
  yet (the new auth/session/login/seed/persistence surfaces this PRD adds).

---

## 1. Acceptance criteria by PRD slice

### Slice (a) — Server auth + session

**AC-A1 — Valid credential mints a session from the stored row, never the request**
- **Given** a `user` row exists with `email=admin@sample-business.example`,
  `password_hash` for `ChangeMe!Sample2026`, `role=business_admin`, `business_id=biz_sample`
- **When** a client `POST`s `/api/v1/login` with `{"email":"admin@sample-business.example","password":"ChangeMe!Sample2026"}`
- **Then** the response is `200` with body `{"actor":{"role":"business_admin","businessId":"biz_sample","userId":"user_sample_admin"}}` and header `Set-Cookie: session=<token>; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800`
- **And** if the request body also includes `{"role":"operator","businessId":"biz_other"}`, those fields are not read — the response `actor` still reflects the stored row exactly.

**AC-A2 — Invalid credential produces no session**
- **Given** no `user` row for `email=nobody@example.com`, OR a row exists but the password is wrong
- **When** `POST /api/v1/login` is called with that email/password
- **Then** the response is `401` with body `{"error":{"code":"invalid_credentials","message":"Incorrect email or password."}}`, byte-identical for both cases (no enumeration)
- **And** no `Set-Cookie` header is present on the response.

**AC-A3 — Malformed login request is rejected before any lookup**
- **Given** a request body missing `email` or `password`, or non-string values, or malformed JSON
- **When** `POST /api/v1/login` is called
- **Then** the response is `400 {"error":{"code":"bad_request","message":"email and password are required."}}` with no `Set-Cookie`.

**AC-A4 — `GET /api/v1/session` reflects a valid cookie**
- **Given** a valid, unexpired session cookie from a prior successful login
- **When** `GET /api/v1/session` is called with that cookie
- **Then** the response is `200 {"actor":{"role":...,"businessId":...,"userId":...}}`, exactly matching `resolveActor`'s output — never a default identity.

**AC-A5 — `GET /api/v1/session` never 401s; absent/invalid/tampered/expired cookie is `{actor:null}`**
- **Given** any of: no cookie, a malformed cookie, a cookie with an invalid HMAC signature, a cookie whose `exp` has passed
- **When** `GET /api/v1/session` is called
- **Then** the response is `200 {"actor":null}` in every case (never `401`, never a distinguishing error that would leak *why* it failed).

**AC-A6 — Logout clears the session; a subsequent session read reports unauthenticated**
- **Given** a valid session cookie
- **When** `POST /api/v1/logout` is called, then `GET /api/v1/session` is called with whatever cookie the client now holds
- **Then** the logout response is `200 {"ok":true}` with `Set-Cookie: session=; Path=/; HttpOnly; Max-Age=0`, and the subsequent `GET /api/v1/session` returns `200 {"actor":null}`.
- **And** calling `POST /api/v1/logout` with no cookie, an already-expired cookie, or a tampered cookie also returns `200 {"ok":true}` (idempotent, no error code).

**AC-A7 — Old unversioned auth routes are removed, not dual-mounted**
- **Given** the deployed server
- **When** a request is made to `POST /api/login`, `POST /api/logout`, or `GET /api/me`
- **Then** none of these routes exist (404, or whatever the app's catch-all returns) — there is exactly one login/session/logout surface (`/api/v1/*`), not a parallel client-trusting mint path.

**AC-A8 — Unauthenticated deny-by-default is unchanged (regression gate)**
- **Given** no session cookie
- **When** any existing entity or agent endpoint is called (e.g. `GET /api/v1/goals`, `POST /api/v1/agent/plan`)
- **Then** the response is the same deny-by-default result as before this change (`401`), with no new code path that grants access without `req.auth`.

**AC-A9 — A structurally-invalid admin row fails closed at mint, not at read**
- **Given** a `user` row with `role=business_admin` and `business_id=NULL` (a data-integrity failure only a corrupt seed could produce)
- **When** that row's credentials are used at `POST /api/v1/login`
- **Then** `createSession` throws and the response is `500 internal_error` — never a `200` with a null-scoped admin session.

**AC-A10 — Session payload carries and enforces `iat`/`exp`**
- **Given** a session cookie whose signed payload's `exp` is in the past
- **When** any endpoint reads it via `attachAuth`/`resolveActor`
- **Then** it is treated identically to "no cookie" (401 on protected routes; `{actor:null}` on `GET /api/v1/session`) — a copied/stale token does not remain valid forever server-side regardless of the cookie's own `Max-Age`.

---

### Slice (b) — Login UI + real session driving AppShell

**AC-B1 — Unauthenticated visit redirects to login, not the dashboard**
- **Given** no valid session cookie
- **When** a user navigates to any shell route (`/`, `/dashboard`, `/plans/abc`, etc.)
- **Then** the app renders the login screen (`/login`), never the dashboard or any authenticated feature view.

**AC-B2 — A logged-in business_admin sees only their own business's data throughout the shell**
- **Given** a successful login as the seeded `business_admin` (`admin@sample-business.example`)
- **When** the user visits Dashboard, Entities (Micro-entrepreneurs/Products/Goals), Plans, and Settings
- **Then** every screen reflects `biz_sample`'s data only — never the old hard-coded `Platform Operator` shape, and never another business's rows.

**AC-B3 — A logged-in operator sees no implicit "all businesses" view**
- **Given** a successful login as the seeded `operator` (`businessId:null`)
- **When** the user visits any business-scoped screen (Dashboard, Entities, Plans)
- **Then** the UI reflects the server's deny-by-default response (empty/denied state) for any business-scoped read requiring an explicit scope — the operator is never shown a merged cross-business view as a side effect of having no scope.

**AC-B4 — Sign-out is visible and functional whenever logged in**
- **Given** any authenticated session
- **Then** a sign-out control (`data-testid="sign-out"`) is visible in the shell header
- **When** the user activates it
- **Then** `POST /api/v1/logout` is called, and the app navigates to `/login`; a subsequent `GET /api/v1/session` (or the app's own state) confirms `actor:null`.

**AC-B5 — Refreshing the page preserves the logged-in session**
- **Given** an authenticated session (cookie present)
- **When** the browser is refreshed (full reload, not client-side navigation)
- **Then** the shell re-authenticates via `GET /api/v1/session` and renders the same authenticated state — the session is not held only in in-memory JS state, and a refresh does not force a re-login.

**AC-B6 — No silent fallback to the old hard-coded default on any error**
- **Given** `GET /api/v1/session` fails (network error, non-200, malformed body)
- **When** `useShellSession()` handles that failure
- **Then** the resulting state is `anon` (→ redirect to login), never the old `DEFAULT_SESSION`/`Platform Operator` shape — and `DEFAULT_SESSION` is not reachable from the shipped `useShellSession()` code path at all (removed or demoted to a test-only fixture).

---

### Slice (c) — First-run seed data

**AC-C1 — A fresh install produces a working business_admin login on the first try**
- **Given** a completely empty database (zero rows in `business`)
- **When** the seed step runs (`npm start`'s `prestart`, or `npm run seed`)
- **Then** logging in with `admin@sample-business.example` / `ChangeMe!Sample2026` at `POST /api/v1/login` succeeds (`200`, session cookie set) with no manual DB editing.

**AC-C2 — Post-login screens show the seeded business's non-empty data**
- **Given** a successful login as the seeded admin
- **When** the user visits Dashboard, Entities, and Plans
- **Then** each screen shows non-empty rows: ≥3 micro-entrepreneurs, ≥2 products/activities, ≥1 goal — not an empty, correctly-denied UI.

**AC-C3 — Seed includes both lifecycle types of goal**
- **Given** the seeded data
- **Then** at least one goal has `goal_type=monthly_recurring` and at least one has `goal_type=one_time`, both visible in the Goals screen.

**AC-C4 — Seed includes non-trivial achievement history**
- **Given** the seeded data
- **Then** at least one goal's computed `progress_pct`/`pace_status` is non-zero/non-default (e.g. `at_risk` at ~60–68% with achievement history behind it) — not all four seeded goals sit at 0% progress.

**AC-C5 — Re-running the seed is idempotent**
- **Given** an already-seeded database
- **When** the seed step is run again (`npm run seed`, or a second `npm start`)
- **Then** row counts for the sample business/admin/micro-entrepreneurs/products/goals/achievements are unchanged from before the re-run — no duplicate `business`, `user`, or entity rows are created.

**AC-C6 — A seeded operator (if present) carries no implicit scope and is clearly labeled**
- **Given** the seed also creates an `operator` sample credential
- **Then** that user's `business_id` is `NULL` (no implicit business scope granted by virtue of being seeded), and the credential is documented/printed as a dev/sample credential, never presented as a production secret or backdoor.

---

### Slice (d) — Closing the Verify coverage gaps

Covered in full in the **Coverage trace table** (§2) below — every row there is one
criterion from the live Verify coverage check (`docs/specs/integration-coverage-plan.md` §3) or
the earlier 40-criterion trace (`docs/specs/coverage-completion-plan.md` §1), each mapped to a
named test to add. Slice (d)'s own acceptance gate, restated as Given/When/Then:

**AC-D1 — All 14 previously-partial criteria (C1–C14) move to covered**
- **Given** the full set of closing changes in §2 land
- **When** the Verify coverage trace is re-run
- **Then** every row previously marked partial/missing in `docs/specs/coverage-completion-plan.md` §1 is re-verified as covered against the current repo state (not assumed from the plan's original evidence).

**AC-D2 — The re-verify checklist passes in full**
- **Given** the closing changes land
- **Then**: the cross-tenant security test passes (see Security ACs below); the reachability/orphan check (`tools/build-check.js`) reports zero orphans; the agent uses the real configured provider by default with no silent local-composer fallback; the live coverage trace reports ≥34/40 (old universe) / a materially improved ratio on the current 50-criterion universe, with 0 criteria left "not evaluated" for want of a wired path.

**AC-D3 — No regression to the 26 (old universe) / 27 (live universe) already-covered criteria**
- **Given** the closing changes land
- **When** the full existing test suite (`npm test`) runs
- **Then** no previously-passing test starts failing as a side effect of this work.

---

### Slice (e) — End-to-end agent loop

**AC-E1 — A configured provider lets the business_admin obtain a plan (not a config failure)**
- **Given** `claude_cli` ("Claude Subscription") is selected as the provider in Settings for `biz_sample`, and a real `business_admin` session for that business
- **When** the admin triggers planning for one of their seeded goals (`POST /api/v1/agent/plan {goalId}`)
- **Then** the response is a resulting `AgentPlan` (not `provider_not_configured`, and not a plan produced via the deterministic `localComposer.js` fallback).

**AC-E2 — The plan persists and is readable, scoped to the business**
- **Given** AC-E1's plan was produced
- **When** the same admin calls `GET /api/v1/agent-plans` (the Plans UI's read route)
- **Then** the plan appears in the list — proving it was written to durable (SQL-backed) storage, not discarded with the request.

**AC-E3 — The plan is invisible to a different business's admin**
- **Given** a second seeded (or test-created) business `biz_other` with its own admin
- **When** that admin calls `GET /api/v1/agent-plans` or `GET /api/v1/agent-plans/:id` for `biz_sample`'s plan id
- **Then** the response denies or omits it (empty list / `403`/`404`) — never `biz_sample`'s plan data.

**AC-E4 — The day's `.md` export includes the plan**
- **Given** AC-E1's plan was produced today
- **When** `GET /api/v1/agent/daily-export` is called for `biz_sample` for today's date
- **Then** the response includes that plan's nudge in the existing `daily-plan.v1` structure, with no format change.

**AC-E5 — Fail-loud path holds when no provider is configured**
- **Given** a business with no LLM provider configured in Settings
- **When** a `business_admin` triggers planning for one of their goals
- **Then** the response/UI surfaces `provider_not_configured` / "Connect an LLM provider in Settings" — never a silent fallback to a working plan via the local composer.

**AC-E6 — Produced plans are durably persisted, not per-request ephemeral**
- **Given** a plan is produced via `POST /api/v1/agent/plan`
- **When** the server process handles a second, unrelated request afterward (proving no in-memory-only store was relied on)
- **Then** the plan is still retrievable via `GET /api/v1/agent-plans/:id` — it was written to the `agent_plan` SQL table, not an in-memory store discarded after the response.

---

### Slice (f) — Staying on the subscription engine

**AC-F1 — The local composer is reachable only via explicit `offline` selection**
- **Given** any state after all other changes in this PRD land
- **When** the provider is unconfigured, or a configured provider errors
- **Then** the response is the fail-loud `provider_not_configured` (or the provider's own error) — the deterministic `localComposer.js` path only executes when `offline` is the explicitly selected provider, never as an automatic fallback.

**AC-F2 — Reachability/build gate reports zero orphans**
- **Given** all changes in this PRD land (auth, seed, coverage closures, loop persistence)
- **When** `node tools/build-check.js` is run
- **Then** it reports zero orphaned files and confirms the app composes end to end, including the newly-added `apps/server/src/agent/ports/sqlDataStore.js`, the mounted `agent-plans`/`agent-feedback` routes, and `apps/server/src/bulk/`.

---

### Security / tenancy requirement (PRD §5 — the hardest requirement; cross-cutting, not owned by one slice)

**AC-SEC1 — Authenticated operator denied on an explicit foreign business id, via the real login path**
- **Given** a real (not synthetic `x-test-auth`) `operator` session obtained via `POST /api/v1/login` → `Set-Cookie`
- **When** that session calls `POST /api/v1/agent/plan`, `POST /api/v1/agent/sweep`, or `GET /api/v1/agent/daily-export`, each with `businessId: 'biz-B'` (a business the operator is not scoped to)
- **Then** each call returns `403 {"error":{"code":"forbidden"}}`, and the response body contains no `biz-B` business/goal/plan data.

**AC-SEC2 — Absent scope never resolves to "all", via the real login path**
- **Given** the same real operator session
- **When** the same three endpoints are called with **no** `businessId` supplied
- **Then** each call returns `403 {"error":{"code":"business_scope_required"}}` — never a platform-wide result, and the response never references any business's data by id.

**AC-SEC3 — Authenticated business_admin denied on an explicit foreign business id, via the real login path**
- **Given** a real `business_admin` session for `biz-A` obtained via `POST /api/v1/login`
- **When** that session calls `POST /api/v1/agent/plan` (or the other two endpoints) with `businessId: 'biz-B'`
- **Then** the response is `403 forbidden` — the same guarantee as AC-SEC1, proven from the other role, and proven even though the admin explicitly named the id rather than omitting it.

**AC-SEC4 — Cross-surface: the boundary holds for entity routes too, not just the agent router**
- **Given** the same real `biz-A` business_admin session
- **When** that session calls `GET /api/v1/goals?business_id=biz-B`
- **Then** the response is denied/empty (per `entities/goals/auth.js`'s existing scoping) — never `biz-B`'s goal rows — proving the real-login seam does not bypass the entity-level scoping either.

**AC-SEC5 — The guarantee holds at the API level, not just "the UI doesn't offer it"**
- **Given** any of AC-SEC1–4's scenarios
- **When** the request is made directly via HTTP (bypassing the served UI entirely, e.g. via `fetch`/`curl` with a real cookie)
- **Then** the same denial holds — the tenancy boundary is enforced server-side and cannot be defeated by a modified or compromised client.

---

## 2. Coverage trace table

Columns: the acceptance criterion (this doc's own AC-code where new, or the live-trace's
functional-spec citation where this closes an existing gap) · which PRD slice it belongs
to · current coverage (per the Verify coverage check) · the named test to add.

### 2.1 New surfaces this PRD adds (auth, login UI, seed, loop persistence) — all currently **missing** (no code exists yet)

| Acceptance criterion | PRD slice | Current coverage | Test to add |
|---|---|---|---|
| AC-A1 (valid credential mints session from row) | (a) | missing | `apps/server/src/entities/users/__tests__/loginRoute.test.js` — "login with seeded admin returns actor from stored row, ignores body role/businessId" |
| AC-A2 (invalid credential → 401, no cookie) | (a) | missing | same file — "unknown email and wrong password both return identical 401 invalid_credentials with no Set-Cookie" |
| AC-A3 (malformed request → 400) | (a) | missing | same file — "missing email/password → 400 bad_request" |
| AC-A4 (`GET /api/v1/session` valid cookie) | (a) | missing | `apps/server/src/__tests__/sessionRoute.test.js` — "valid cookie returns actor matching resolveActor" |
| AC-A5 (`GET /api/v1/session` never 401s) | (a) | missing | same file — "no/invalid/tampered/expired cookie → 200 {actor:null}" (parameterized over all four cases) |
| AC-A6 (logout clears session) | (a) | missing | `apps/server/src/__tests__/logoutRoute.test.js` — "login → logout → session read reports null; logout is idempotent with no/expired cookie" |
| AC-A7 (old routes removed) | (a) | missing | same suite — assert `/api/login`, `/api/logout`, `/api/me` are gone (404) |
| AC-A8 (unauth deny-by-default regression gate) | (a) | partial (existing `entities/*/__tests__/http.test.js` prove it pre-change) | re-run the existing entity `http.test.js` suites unmodified after (a) lands; zero new failures is the pass condition |
| AC-A9 (corrupt admin row fails closed) | (a) | missing | `loginRoute.test.js` — "business_admin row with NULL business_id → login 500 internal_error, never 200" |
| AC-A10 (iat/exp enforced) | (a) | missing | `apps/server/src/__tests__/auth.expiry.test.js` — "session with exp in the past is treated as no session on both a protected route and GET /api/v1/session" |
| AC-B1 (unauth redirect to /login) | (b) | missing | `apps/web/src/app/__tests__/AppShell.test.tsx` — "anon session state renders LoginPage for every route" |
| AC-B2 (admin sees own business everywhere) | (b) | missing | `AppShell.test.tsx` / manual E2E — "authed business_admin session renders dashboard/entities/plans/settings scoped to actor.businessId" |
| AC-B3 (operator sees no implicit all-view) | (b) | missing | `AppShell.test.tsx` — "authed operator session renders the server's denied/empty state on business-scoped screens" |
| AC-B4 (visible, functional sign-out) | (b) | missing | `AppShell.test.tsx` — "sign-out button present when authed; click calls POST /api/v1/logout and navigates to /login" |
| AC-B5 (refresh preserves session) | (b) | missing | `apps/web/src/app/__tests__/session.test.ts` — "remount of useShellSession re-fetches GET /api/v1/session and resolves the same authed state" |
| AC-B6 (no silent fallback on error) | (b) | missing | `session.test.ts` — "fetch error/non-200 resolves to anon, never DEFAULT_SESSION shape"; static check that `DEFAULT_SESSION` is unreachable from `useShellSession()`'s shipped code path |
| AC-C1 (fresh install → working login) | (c) | missing | `apps/server/src/__tests__/seed.test.js` — "seed on empty DB, then login with documented credential succeeds" |
| AC-C2 (post-login screens non-empty) | (c) | missing | same file / manual E2E — "GET /api/v1/goals, /api/v1/micro-entrepreneurs, /api/v1/products as seeded admin return ≥3/≥2/≥4 rows respectively" |
| AC-C3 (both goal lifecycle types seeded) | (c) | missing | `seed.test.js` — "seeded goals include ≥1 monthly_recurring and ≥1 one_time" |
| AC-C4 (non-trivial achievement history) | (c) | missing | `seed.test.js` — "at least one seeded goal's progress_pct is non-zero and pace_status is at_risk" |
| AC-C5 (idempotent re-seed) | (c) | missing | `seed.test.js` — "seedSampleData(db) called twice; row counts for business/user/ME/product/goal/progress_event unchanged after 2nd call" |
| AC-C6 (seeded operator unscoped + labeled) | (c) | missing | `seed.test.js` — "seeded operator row has business_id NULL" |
| AC-E1 (plan produced via real provider) | (e) | partial — provider-selection wiring and the planner call itself are wired (`agent/config.js`, `agent/router.js:114-152`); the "admin can retrieve it as a real user" half is missing | `apps/server/src/agent/__tests__/loopE2E.test.js` — "business_admin with claude_cli configured triggers /agent/plan on a seeded goal and gets a plan back, not provider_not_configured" |
| AC-E2 (plan persists & is readable) | (e) | missing — `hydrateStore` builds a fresh in-memory store per request; no route mounts `agent-plans` (`agent/ports/dataStore.js:14`, confirmed no `agent-plans` route in `src/server`) | `apps/server/src/agent/__tests__/sqlDataStore.test.js` (persistence) + `apps/server/src/agent/__tests__/plansRoutes.test.js` (mounts/read) |
| AC-E3 (plan invisible cross-business) | (e) | missing (route doesn't exist to test against) | `plansRoutes.test.js` — "GET /api/v1/agent-plans/:id for another business's plan is denied/omitted" |
| AC-E4 (daily export includes the plan) | (e) | partial — daily-export renders `daily-plan.v1` correctly today but re-plans inline instead of reading persisted plans (`router.js:170-183`) | `apps/server/src/agent/__tests__/dailyExportPersisted.test.js` — "export for today includes the plan produced earlier via POST /agent/plan, not a re-planned duplicate" |
| AC-E5 (fail-loud, no provider) | (e) | covered — existing behavior in `agent/config.js:8-18`, exercised by `docs/product/tracks/agent-engine/test-report.md` | re-run existing fail-loud test after (a)–(d) land as a regression check; no new test required unless it fails |
| AC-E6 (durable persistence, not per-request) | (e) | missing (same root cause as AC-E2) | covered by `sqlDataStore.test.js` above |
| AC-F1 (local composer only via explicit offline) | (f) | covered today, **re-verify after change** | re-run `docs/product/tracks/agent-engine/test-report.md`'s existing provider-selection tests post-integration; add one assertion in `loopE2E.test.js` that a provider error does not fall through to `localComposer` output |
| AC-F2 (zero orphans) | (f) | covered today (per `docs/architecture/current-state-map.md`), **must re-run after every new file lands** | re-run `node tools/build-check.js` as the final gate in T-E2E-01 / INT-LOOP-04 |
| AC-SEC1 (operator denied, explicit foreign id, real login) | security / (a) | partial — resolver logic proven via injected `x-test-auth` (`agent/__tests__/router-scope.test.js` T1–T5); the real-login seam itself unproven | `apps/server/src/__tests__/loginTenancy.test.js` — the mandatory real-cookie test (PRD §5) |
| AC-SEC2 (absent scope ≠ all, real login) | security / (a) | partial — same as above | same file, same test, additional assertion for the no-`businessId` case |
| AC-SEC3 (admin denied, explicit foreign id, real login) | security / (a) | partial | `loginTenancy.test.js` — admin-role variant |
| AC-SEC4 (cross-surface, entity route, real login) | security / (a) | partial — entity-level scoping itself is covered (`entities/goals/auth.js` tests), but not proven through a real cookie | `loginTenancy.test.js` — `GET /api/v1/goals?business_id=biz-B` as `biz-A` admin |
| AC-SEC5 (API-level, not UI-level) | security | partial — implied by AC-SEC1–4 once they pass | same `loginTenancy.test.js` suite; no UI involved by construction (it drives HTTP directly) |

### 2.2 Slice (d) — existing coverage gaps, from the live Verify trace (`docs/specs/integration-coverage-plan.md` §3)

| Acceptance criterion (functional-spec numbering) | PRD slice | Current coverage | Test to add |
|---|---|---|---|
| §1.6 AC2 — Business Admin denied write "and is logged" | (d) | partial — 403 proven, audit-write unverified | `entities/businesses/__tests__/auditLog.test.js` (exists — verify/extend) — assert a `permission_denied` row is written on every 403 |
| §1.6 AC3 — CSV with 5 invalid `timezone` rows commits the valid ones | (d) | missing — bulk path unmounted | `apps/server/src/__tests__/bulkIntegration.test.js` — e2e through a mounted bulk route |
| §1.6 AC4 — re-upload with existing `business_code` updates only, no dup | (d) | missing — same unmounted-bulk cause | same `bulkIntegration.test.js` — natural-key upsert case |
| §1.6 AC5 — excluding `call` blocks the agent from selecting Call | (d) | partial ("N/A to this module; PASS" — enforcement lives in the agent, untested against real SQL data) | `apps/server/src/agent/__tests__/realStoreEnforcement.test.js` — exclude `call` via the real entity module, run through the SQL-backed store, assert no Call plan |
| §2.5 AC3 — bulk update with blank `tier` doesn't clear the value | (d) | missing — "N/A for this track" (bulk unmounted) | bulk ME update test through the mounted route (`bulkIntegration.test.js`) |
| §3.5 AC1 — Product without `unit_of_sale` rejected | (d) | missing — no test-report evidence | `apps/web/src/features/entities/productsActivities/__tests__/ProductsActivitiesPage.test.tsx` (or server-side validation test) |
| §3.5 AC2 — bulk change of Product/Activity `type` rejected | (d) | missing | bulk products test (`bulkIntegration.test.js`) |
| §3.5 AC3 — deactivating a Product/Activity with ≥1 active Goal shows a confirmation with count | (d) | partial — backend can return the count; no UI enforces it | `ProductsActivitiesPage.test.tsx` — deactivation with ≥1 dependent goal shows confirm dialog, blocks until confirmed |
| §3.5 AC4 — deactivated Products don't appear in the select list | (d) | missing | component test on the product/activity select |
| §4.7 AC1 — Monthly goal `baseline_mode=growth_pct`, no prior period → reject/fallback+warn | (d) | partial — narrower guarantee proven; no `baseline_mode`/`growth_pct` columns exist | `entities/goals/__tests__/growthPctBaseline.test.js` (exists — retarget once migration lands) |
| §4.7 AC2 — One-time goal auto-`Expired` day after deadline | (d) | partial — create-time guard passes, runtime transition fails (no scheduler/sweep) | new `entities/goals/__tests__/expireOverdueGoals.test.js` |
| §4.7 AC3 — bulk `target` change on Active Monthly goal doesn't alter mid-period | (d) | missing — "N/A — no bulk-upload endpoint exists" | bulk goal-update test (`bulkIntegration.test.js`) |
| §4.7 AC5 — pausing a Goal removes it from the agent's active planning set | (d) | partial — persistence half passes; enforcement untested against real SQL store | extend `realStoreEnforcement.test.js` — pause a goal, assert `dailySweep` enqueues 0 plans |
| §4.7 AC6 — Goal detail always shows Metric/Target/Unit/Period/Baseline together | (d) | partial — UI exists but doesn't surface all five together | `apps/web/src/features/entities/goals/__tests__/GoalsPage.test.tsx` |
| §6.7 AC1 — default review queue shows unacknowledged first; ack removes a plan from default | (d) | partial — UI copy claims this; code sets `unacknowledgedOnly:false` | `apps/web/src/features/plans/__tests__/ReviewQueue.test.tsx` — asserts default-mounted queue requests `acknowledged:false` (also needs AC-E2's read route to have data to assert against) |
| §6.7 AC4 — admin can't submit feedback/read plans beyond own business | (d) / security | missing — `router.js`'s `resolveScopeBusinessId` fix is landed, but no route mounts `agent-feedback` yet to test it against | extend `apps/server/src/agent/__tests__/plansRoutes.test.js` (AC-E2/E3's test) with a feedback-route scoping case |
| §6.7 AC5 — "Call requires approval" guardrail withholds Call until approved | (d) | missing — no test-report evidence | agent guardrail test against the SQL-backed store (`realStoreEnforcement.test.js`) |
| §7.5 AC1 — dashboard pre-scoped to own business, can't be changed | (d) / security | missing — enforced client-side only; server-side independent rejection unproven | `apps/web/src/features/dashboard/__tests__/DashboardPage.test.tsx` (client) + a server-side forged-`business_id` rejection test on the dashboard's data route |
| §7.5 AC2 — "Parked" filter never shows a failed plan | (d) | missing — blocked on the Plans read route | `plansRoutes.test.js` — filter assertion once the route exists |
| §7.5 AC3 — earnings-trend + goal-achievement-rate metrics render | (d) | missing — no test-report evidence | `DashboardPage.test.tsx` with seeded data |
| §7.5 AC4 — pending-ack count matches the queue length | (d) | missing — directly blocked by the plans-persistence gap | `DashboardPage.test.tsx` — assert count equals `GET /api/v1/agent-plans` queue length, once that route exists |
| §7.5 AC5 — nudge-fatigue guardrail indicator reflects the guardrail | (d) | missing | `DashboardPage.test.tsx` indicator test |
| §7.5 AC6 — Business+Channel+Plan-status segments compose | (d) | missing | `DashboardPage.test.tsx` segment-compose test |
| §10 CC2 — no bulk upload ever partially commits a row | (d) | partial — proven at unit level (`bulk/__tests__/importBatch.test.js`), unreachable end-to-end | `bulkIntegration.test.js` — same guarantee, proven through a mounted route |
| §10 CC3 — deactivating an object with dependents surfaces a confirmation | (d) | partial — Goals `remove()` has no `confirm` param; Products UI has no confirm step | `entities/goals/__tests__/removeConfirm.test.js` + `ProductsActivitiesPage.test.tsx` |

---

## 3. End-to-end scenario — the single traceable loop

This is the one scenario every slice above must jointly support. It is written as one
continuous Given/When/Then so a tester (human or automated) can execute it top to bottom
against a fresh checkout, using only the seed data from slice (c) — no manual setup.

**Preconditions (seed-data dependencies — must hold before step 1):**
- The seed (slice c) has run against an empty database: `business=biz_sample` exists;
  `user=user_sample_admin` exists with `role=business_admin`, `business_id=biz_sample`,
  documented credential `admin@sample-business.example` / `ChangeMe!Sample2026`;
  ≥3 micro-entrepreneurs, ≥2 products/activities, and 4 goals (2 `monthly_recurring`, 2
  `one_time`) exist under `biz_sample`, with achievement history making goal `goal_rekha_aeps`
  (G1) ~68% progress / `pace_status=at_risk` (AC-C1–C4).
- A second business exists (either seeded or test-created) with its own `business_admin`,
  to exercise the cross-tenant negative check at step 6 (AC-E3).
- Settings for `biz_sample` has `claude_cli` ("Claude Subscription") selected as the LLM
  provider (or the test explicitly sets it as a setup step) — AC-E1's precondition.

**Scenario:**

1. **Given** a fresh browser session with no cookie, **when** the tester navigates to the
   app's root URL, **then** the login screen renders (AC-B1) — not the dashboard.
2. **When** the tester submits `admin@sample-business.example` / `ChangeMe!Sample2026`,
   **then** the app navigates to `/dashboard`, showing `biz_sample`'s seeded data (AC-A1,
   AC-B2, AC-C2).
3. **Given** the logged-in session, **when** the tester opens Settings, **then** the
   provider selector shows `claude_cli` ("Claude Subscription") as selected — confirming
   the precondition, not re-selecting it (per `docs/architecture/llm-provider-architecture.md`).
4. **When** the tester triggers planning for goal `goal_rekha_aeps` (G1, the seeded
   `at_risk` goal) from the Goals or Plans screen, **then** the request resolves to a
   produced `AgentPlan` — not `provider_not_configured`, not a `localComposer` fallback
   result (AC-E1, AC-F1).
5. **When** the tester opens the Plans UI (Review Queue), **then** the plan for G1 appears
   in the list, scoped to `biz_sample` (AC-E2), and — since it is freshly produced and
   unacknowledged — appears in the default (unacknowledged-first) view (§6.7 AC1, once
   fixed).
6. **Given** a second business's admin session (separate login), **when** that admin
   opens their own Plans UI, **then** G1's plan is not present in their queue and is not
   retrievable by id (AC-E3, AC-SEC3/SEC4 analog at the plan-read surface).
7. **When** the original (`biz_sample`) admin requests today's `.md` export
   (`GET /api/v1/agent/daily-export`), **then** the export includes G1's plan/nudge in the
   `daily-plan.v1` structure (AC-E4), and the export was assembled from the persisted plan
   (not a silent re-plan producing a different result) (AC-E6).
8. **Given** the same admin, **when** they trigger planning for a goal in a business with
   no provider configured (a second seeded/test business with Settings left empty),
   **then** the response surfaces `provider_not_configured` / "Connect an LLM provider in
   Settings" (AC-E5) — proving the loop's success path (steps 4–7) is not the result of an
   always-succeeding fallback.
9. **When** the admin signs out, **then** the shell returns to `/login` and a subsequent
   direct navigation to `/dashboard` (or a `GET /api/v1/session`) confirms `actor:null`
   (AC-A6, AC-B4).

**Test to add:** `apps/server/src/agent/__tests__/loopE2E.test.js` (server-level, drives the
real HTTP routes end to end with real cookies) plus one manual/E2E pass through the served
UI per PRD §4(e)'s explicit requirement to verify "by driving the actual served UI... not
just a unit test with a mocked provider." This is task **T-E2E-01** / **INT-LOOP-04** in
the existing task breakdowns; the criteria it must satisfy are AC-E1–E6, AC-B1/B2/B4,
AC-C1–C4, and AC-F1, all cited above.

---

## 4. Summary — what's net-new vs. what's a coverage-closure

- **Entirely missing today** (slices a, b, c, and most of e): no `user` table, no
  `/api/v1/login|session|logout`, no login screen, no real `useShellSession()`, no seed
  script, no SQL-backed plan persistence, no `agent-plans`/`agent-feedback` routes. Every
  AC in §2.1 is "missing" until these are built — this is the majority of the work.
- **Partial today, closeable independently of auth/seed** (most of slice d's rows in
  §2.2): goal baseline/expiry/confirm, product confirm/validation, review-queue default
  filter, audit logging — these do not depend on the auth work and can proceed in
  parallel, per `docs/product/task-breakdown-goal-based-agents.md`'s Wave 1.
- **Partial specifically because the read/persistence path doesn't exist** (§6.7, §7.5
  clusters, AC-E2/E3/E6): these cannot reach "covered" until the SQL-backed DataStore
  adapter and the `agent-plans` routes exist (`docs/specs/integration-coverage-plan.md` §2) —
  do that work before attempting these coverage closures, not after.
- **Partial specifically because only the synthetic-auth path is proven** (AC-SEC1–5):
  the resolver logic (`resolveScopeBusinessId`) is already correct and already tested via
  injected `req.auth` (`router-scope.test.js`); what's missing is proving the same holds
  through a real `POST /api/v1/login` session — this is the PRD's single hardest
  requirement and cannot be marked covered by the existing synthetic test alone.

---

**STATUS**
- **Proven:** Read in full `docs/product/prd-goal-based-agents-functional.md`,
  `docs/product/task-breakdown-goal-based-agents.md`, `docs/specs/coverage-completion-plan.md`,
  `docs/specs/integration-coverage-plan.md` (including its live `node tools/coverage-check.js`
  output, run 2026-07-28: 50 criteria, 27 covered / 10 evaluated-non-pass / 13
  not-evaluated), `docs/architecture/auth-session-architecture.md`, `docs/specs/auth-api-contract.md`,
  `docs/runbooks/first-run-seed.md`, and `docs/architecture/security-scope-isolation.md` (the exact
  `resolveScopeBusinessId` rules a–d cited in the Security ACs). Wrote every
  Given/When/Then acceptance criterion in §1 directly from these docs' own stated success
  criteria/endpoint contracts/seed values (not invented), and built the §2 coverage table
  by classifying each criterion's status using the live trace's own verdicts
  (covered/evaluated-non-pass/not-evaluated) plus the new-surface criteria this PRD adds
  (classified "missing" because the underlying code — `user` table, `/api/v1/login` etc.
  — does not exist in the repo as of this session, confirmed by the cited docs' own
  grep/read evidence, not re-verified independently here). No code was written or run in
  this session — this is a planning/QA artifact only.
- **Unproven:** This document does not itself execute any test or coverage check — the
  "current coverage" column reflects the cited docs' most recent evidence (2026-07-26 for
  the 40-criterion trace, 2026-07-28 for the live 50-criterion trace) and this PRD's own
  problem statement, not an independent re-run of `node tools/coverage-check.js` in this
  session. Test file names proposed in §2/§3 ("test to add") are recommendations
  consistent with the existing test-file conventions in the repo (`__tests__/` alongside
  the module, `node:test` + `node:assert/strict` server-side, component tests
  client-side) — they do not yet exist and their exact assertions are not guaranteed to
  match what a builder ultimately writes.
- **Open questions:** (1) Whether the live 50-criterion universe or the earlier
  40-criterion universe is the one Verify grades against going forward — this document
  traces against both since the repo currently has evidence for each; recommend
  standardizing on the live `coverage-check.js` output (50-criterion) as the single
  source of truth once this PRD's build lands and the script is re-run. (2) Same open
  questions carried over unresolved from `docs/product/prd-goal-based-agents-functional.md` §7 and
  `docs/runbooks/first-run-seed.md` §9 (credential mechanism, whether a seeded operator is worth
  keeping, multi-business admin assumption) — none of them block using this document as
  the acceptance checklist, but a build-time decision on any of them may add or drop an
  AC row above (e.g. dropping the seeded operator would remove AC-C6).
