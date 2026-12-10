# Integration & Coverage Plan — tie auth, coverage, and the agent loop into one working app

**Owner:** Integrating Architecture, Eko Bharat Ventures
**Status:** Draft v1 — integration spec, not yet implemented
**Date:** 2026-07-28
**Role of this doc:** the four upstream slices are already designed —
[`docs/architecture/auth-session-architecture.md`](../architecture/auth-session-architecture.md) (server auth+session),
[`docs/specs/auth-api-contract.md`](auth-api-contract.md) (the three wire contracts),
[`prototype/login.html`](../../prototype/login.html) (the login/redirect/shell/sign-out UI),
[`docs/runbooks/first-run-seed.md`](../runbooks/first-run-seed.md) (seed data),
[`docs/product/task-breakdown-goal-based-agents.md`](../product/task-breakdown-goal-based-agents.md)
(the T-* task list). This document does **not** redesign any of them. It is the
**integrating** layer that (1) wires the real session into the frontend `AppShell`,
(2) closes the acceptance criteria the live Verify coverage trace flags, (3) traces the
end-to-end agent loop and pins the **one place it is actually broken**, and (4) confirms
all of it stays on the subscription engine. Everything below is decomposed into
session-sized `INT-*` build tasks with dependencies, none exceeding one short agent session.

**Grounding:** every code fact below was read from the current repo (HEAD, 2026-07-28)
this session — cited inline by `file:line`. The coverage trace in §3 is the **live output
of `node tools/coverage-check.js`**, not a quote from a prior plan.

---

## 0. The single sentence that ties it together

The backend already enforces tenancy correctly and fails closed
(`agent/router.js` `resolveScopeBusinessId`); the login prototype already draws the whole
auth flow; the seed already specifies real data. The app is not working end-to-end for
**three** integration reasons, each owned by a section below:

1. **The shell never asks who is logged in.** `apps/web/src/app/session.ts:34` hard-codes an
   operator; `GET /api/v1/session` is never called. → §1.
2. **Produced agent plans are thrown away.** `agent/router.js` plans into a per-request
   in-memory store and discards it; the Plans UI reads a route that **no server mounts**.
   → §2. This is the one genuinely-broken link in the loop.
3. **A cluster of acceptance criteria can't even be evaluated** because the surfaces that
   would exercise them (Plans read-side, Dashboard counts) aren't wired. → §3, and most of
   that cluster is unblocked *by* fixing §2.

---

## 1. Frontend real-session integration

**Goal:** `AppShell` renders from the authenticated `GET /api/v1/session` actor instead of
the hard-coded operator, redirects unauthenticated visitors to a login screen, and exposes
a working sign-out — exactly the four states the login prototype draws.

### 1.1 What exists today (verified)

| Fact | Evidence |
|---|---|
| `useShellSession()` returns a module-level `DEFAULT_SESSION` (`role:'operator'`), never fetches | `apps/web/src/app/session.ts:26-36` |
| `AppShell` calls `useShellSession()` once and renders synchronously; no login route, no sign-out | `apps/web/src/app/AppShell.tsx:27,32-50` |
| The three pure adapters (`toEntitiesSession`/`toSettingsViewer`/`toPlansViewer`) already reshape the session per feature | `apps/web/src/app/session.ts:39-56` |
| Feature API clients already send `credentials:'include'` (cookies flow) and hit `/api/v1` same-origin | `apps/web/src/features/plans/api.ts:25,44` |
| The full flow (login → redirect → signed-in shell → sign-out confirm) is drawn and annotated with the exact endpoints | `prototype/login.html` (screens 1–3 + sign-out dialog) |

### 1.2 The wiring (three moves, reusing the prototype verbatim)

The prototype is the spec for markup/behavior; these tasks port its four screens into the
React shell. **No feature code under `apps/web/src/features/**` changes** — the adapters and the
mounted feature Apps stay exactly as they are (the PRD's explicit non-goal).

1. **`useShellSession()` becomes a real hook** (`session.ts`). It holds
   `{status:'loading'|'authed'|'anon', session}` and, on mount, `fetch('/api/v1/session',
   {credentials:'include'})`:
   - `{actor:null}` → `status:'anon'`.
   - `{actor:{role,businessId,userId}}` → `status:'authed'`, mapped to the existing
     `ShellSession` shape (`userName`/`businessName` come from the actor plus, where the UI
     needs a display name, the `businesses` list already fetched by `useBusinessRefs`).
   - **fetch error → `status:'anon'`, never a silent fall back to `DEFAULT_SESSION`**
     (PRD §4(b)). `DEFAULT_SESSION` is deleted from the shipped path (demoted to a
     test-only fixture). This is the single change that severs the hard-coded operator.

2. **`AppShell` gains a guard + a login route + sign-out** (`AppShell.tsx`, `main.tsx`):
   - While `loading` → render the prototype's *Screen 2* "Checking your session…" boot
     state (`prototype/login.html` `#screen-redirect`).
   - `anon` → render `LoginPage` (prototype *Screen 1*) regardless of path; on a deep link
     like `/plans/abc`, redirect to `/login` first (the prototype's exact redirect copy),
     then restore the target after auth.
   - `authed` → the existing `<Routes>` block, unchanged, plus a **visible sign-out**
     control (`data-testid="sign-out"`) in the header — the prototype puts it both in the
     sidebar (`.side-signout`) and the topbar user menu (`.upop-signout`); port at least the
     header one. Sign-out posts `POST /api/v1/logout`, then sets `status:'anon'` → login.

3. **`LoginPage`** (new `apps/web/src/app/LoginPage.tsx`) is a direct port of the prototype's
   login form: email + password fields (`data-testid` `login-email`/`login-password`/
   `login-submit`), posts `POST /api/v1/login {email,password}`, on `200` stores the actor
   and calls `onSuccess` (the shell flips to `authed` and navigates to `/dashboard`), on
   `401 invalid_credentials` shows the prototype's inline error (identical for
   unknown-email and wrong-password — no enumeration). The seed's documented demo
   credential (`admin@sample-business.example`) can be surfaced as the prototype's
   "tap-to-fill" chips.

**Refresh-safe by construction:** the session lives in the signed HttpOnly cookie, so a
page reload re-runs the `GET /api/v1/session` fetch and re-authenticates without JS state —
PRD §4(b)'s last bullet, and why the shell must read the session on every mount, not cache
it in memory only.

**Tenancy note (cross-cutting invariant):** the shell passes `actor.businessId` straight
into the adapters; it never lets the user pick a business. A `business_admin` is pinned to
their own `businessId`; an `operator` carries `businessId:null` and the server denies
per-business reads by default (`resolveScopeBusinessId`, `router.js`). The frontend adds no
scope-selection surface — it only reflects the actor.

> Tasks: **INT-FE-01** (session hook), **INT-FE-02** (LoginPage), **INT-FE-03** (AppShell
> guard + sign-out). These correspond to T-LOGIN-UI-02/01/03 in the task breakdown and are
> the concrete integration of them; §5 lists them with dependencies.

---

## 2. End-to-end agent loop — the trace, and the one broken link

**The chain to make true (PRD §4(e)):** provider selected in Settings → `business_admin`
plans a goal → the plan shows up in the Plans UI → today's `.md` export includes it.

### 2.1 Trace, leg by leg (what's wired vs. broken)

| Leg | Status | Evidence |
|---|---|---|
| **Provider selected in Settings** persists to `app_setting` key `llm.provider`; keys in the encrypted secret store; threaded into the agent as `reasoningDeps={settings,secrets}`; **fails loud** ("Connect an LLM provider in Settings") when unconfigured, never silently downgrades | ✅ wired | `agent/config.js:8-18`, `app.js:97`, `agent/router.js:114-124` |
| **Admin triggers a plan** → `POST /api/v1/agent/plan {goalId}` scopes via `resolveScopeBusinessId`, hydrates the business's real SQL rows, runs the real planner through the selected provider, returns the `AgentPlan` | ✅ wired | `agent/router.js:141-152`, `hydrateStore` at `router.js:61-93` |
| **…the produced plan is persisted** so it can be read back | ❌ **BROKEN** | `hydrateStore` builds a **fresh `InMemoryDataStore` per request** (`router.js:62`) and the response returns the plan object but **nothing writes it to the SQL `agent_plan` table** — which *does* exist (`db/migrations/0002_entities_goals.sql:209`). The store's own doc says produced plans "are NOT persisted here" (`agent/ports/dataStore.js:14`). The plan dies with the request. |
| **Plan appears in the Plans UI** — `PlansApp`/`ReviewQueue` fetch `GET /api/v1/agent-plans`, `/agent-plans/:id`, `/agent-plans/:id/acknowledge`, `/agent-feedback` | ❌ **BROKEN** | The client calls these (`apps/web/src/features/plans/api.ts:112-136,172`), but **no server route mounts `agent-plans` or `agent-feedback`** — `grep -rn agent-plans src/server` (non-test) returns nothing. The Plans UI has no backend to read from. |
| **Daily `.md` export** — `GET /api/v1/agent/daily-export` runs a sweep then renders `daily-plan.v1` | ⚠️ works **standalone**, but re-plans on every call instead of reading persisted plans | `agent/router.js:170-183` (calls `engine.dailySweep(planDate)` inline, then renders) |

### 2.2 The one broken link, stated precisely

**Plans are produced but never persisted, and the read-side route the UI depends on does
not exist.** These are two halves of the same missing seam: the agent engine was built
against the `ports/dataStore.js` interface with an `InMemoryDataStore` used for read
projection, and its own comments (`dataStore.js:7-14`) say the real app is meant to
**extend that port to the existing `agent_plan`/`nudge`/`agent_feedback` tables "with no
engine change."** That extension was never built. So:

- **Write side is ephemeral:** `planGoal`/`dailySweep` write into the request-scoped
  in-memory store and it is discarded.
- **Read side is unmounted:** the `GET /api/v1/agent-plans*` endpoints the UI calls have no
  handler.

### 2.3 The fix (stays inside the existing seam — no object-model or contract change)

1. **A SQL-backed DataStore adapter** implementing the same `ports/dataStore.js` interface,
   whose plan/nudge/feedback writes go to the **already-existing** `agent_plan`/`nudge`/
   `agent_feedback` tables (migration 0002) instead of arrays. `hydrateStore` swaps
   `new InMemoryDataStore()` for this adapter (still scoped to exactly one business — the
   deny-by-default hydration path is unchanged). This is the extension `dataStore.js:7`
   already anticipates; **no DDL is added** (all tables exist), so it respects the database
   capability pack (schema only ever in numbered migrations).
2. **Mount the Plans read-side routes** the UI already calls, under the versioned base and
   guarded by the same session + `resolveScopeBusinessId` scoping every other route uses:
   `GET /api/v1/agent-plans`, `GET /api/v1/agent-plans/:id`,
   `POST /api/v1/agent-plans/:id/acknowledge`, `GET/POST /api/v1/agent-feedback`. Each reads
   from the SQL-backed store, scoped to the caller's business — never "all". (Per the
   cross-cutting invariant, this new surface is explicitly checked: a `business_admin`
   requesting another business's plans is denied, an operator with `businessId:null` gets
   `business_scope_required`.)
3. **Point the daily export at persisted plans** so `daily-export` renders the plans the
   admin actually reviewed/acknowledged that day, rather than re-planning inline — the
   export schema (`daily-plan.v1`) is unchanged, only its input source.

**Why this is the whole loop:** once (1)+(2) exist, the admin's `POST /agent/plan` writes a
row the `GET /agent-plans` queue reads (leg 4 turns green), and (3) makes the same
persisted plan flow into the `.md` export (leg 5 reads real state). No change to the
planner, the reasoning-provider seam, the actor shape, or the export format.

> Tasks: **INT-LOOP-01** (SQL DataStore adapter → persist to existing tables),
> **INT-LOOP-02** (mount `agent-plans`/`agent-feedback` read routes, scoped),
> **INT-LOOP-03** (export reads persisted plans), **INT-LOOP-04** (E2E verification = the
> task breakdown's T-E2E-01). §5 sequences them.

---

## 3. Coverage-gap closure — from the live Verify trace

**Source:** `node tools/coverage-check.js` run this session against
`docs/specs/functional-spec.md`. Result: **universe 50 criteria — 27 covered, 10 evaluated but
not a clean pass, 13 not evaluated (no test-report evidence)**, coverage 54%. Every row
below is one flagged criterion from that output — **nothing here is invented**; N/A rows
are the trace's own module-scoping verdicts, closed by a *cross-surface* test rather than a
new feature.

### 3.1 Evaluated-but-failing (must change code or add a real test)

| Criterion (live trace) | Why flagged | Closing change / test | Task |
|---|---|---|---|
| **§1.6 AC2** — Business Admin denied write "and is logged" | 403 proven; audit-write unverified | Write a `permission_denied` audit row on every businesses 403; assert the row exists after a denied call | INT-COV-01 (T-COV-01) |
| **§1.6 AC3** — CSV with 5 invalid `timezone` rows commits the valid ones | bulk path unmounted → untestable e2e | Mount `bulk/` on a scoped route; e2e test asserts valid-rows-commit / invalid-reported | INT-COV-11 (T-COV-11) |
| **§1.6 AC4** — re-upload with existing `business_code` updates only, no dup | same unmounted-bulk root cause | Same bulk route; test the natural-key upsert path e2e | INT-COV-11 (T-COV-11) |
| **§4.7 AC1** — Monthly goal `baseline_mode=growth_pct`, no prior period → reject/fallback+warn | no `baseline_mode`/`growth_pct` columns exist | New migration adds the two columns; wire reject-or-fallback in `goals/validation.js`; retarget `growthPctBaseline.test.js` | INT-COV-02 (T-COV-02) |
| **§4.7 AC2** — One-time goal auto-`Expired` day after deadline | no expiry sweep exists | Add `expireOverdueGoals(db, asOf)`; unit test flips `status` and blocks edits except Notes | INT-COV-03 (T-COV-03) |
| **§10 CC3** — deactivating an object with downstream dependents surfaces a confirmation | Goals `remove()` has no `confirm` param; Products UI has no confirm step | Port the Businesses `confirmation_required`/`dependents`/`confirm=true` pattern to Goals (`controller.js`) and Products/Activities (UI) | INT-COV-04 (goals) + INT-COV-07 (products) |

### 3.2 Evaluated-as-N/A (module-scoped; closed by a cross-surface enforcement test)

| Criterion | Trace verdict | Closing test | Task |
|---|---|---|---|
| **§1.6 AC5** — excluding `call` from `default_channels_allowed` blocks the agent from ever selecting Call | "N/A to this module; PASS" (enforcement lives in the agent) | Integration test: exclude `call` via the real entity module, run `dailySweep` through the SQL-backed store, assert no Call plan | INT-COV-10 (T-COV-10) |
| **§10 CC2** — no bulk upload ever partially commits | "N/A" (unmounted) | Same bulk route as §1.6 AC3; e2e partial-commit assertion | INT-COV-11 (T-COV-11) |
| **§2.5 AC3** — bulk update with blank `tier` doesn't clear the value | "N/A for this track" | Bulk ME update test through the mounted route | INT-COV-11 (T-COV-11) |
| **§4.7 AC3** — bulk `target` change on an Active Monthly goal doesn't alter mid-period | "N/A — no bulk-upload endpoint exists" | Bulk goal-update test through the mounted route | INT-COV-11 (T-COV-11) |

### 3.3 Not-evaluated (no test-report evidence yet) — most are unblocked by §2

These 13 have **no verdict** because the surface that would exercise them isn't wired or
has no test/track report. The Plans (§6.7) and Dashboard (§7.5) clusters are substantially
downstream of the **§2 broken link** — they cannot be evaluated until agent plans persist
and the read-side route exists.

| Criterion | Closing action | Task |
|---|---|---|
| **§3.5 AC1** — Product without `unit_of_sale` rejected | Add products validation test (evidence-producing) | INT-COV-07 |
| **§3.5 AC2** — bulk change of Product/Activity `type` rejected | Bulk products test | INT-COV-11 |
| **§3.5 AC3** — deactivate Product/Activity with ≥1 active Goal → confirmation w/ count | UI confirm step + page test | INT-COV-07 (T-COV-07) |
| **§3.5 AC4** — deactivated Products don't appear in the select list | Component test on the select | INT-COV-07 |
| **§6.7 AC1** — never-viewed plan in default queue; ack removes it | Fix `ReviewQueue` `DEFAULT_FILTERS.unacknowledgedOnly:true` + test — **needs §2 read route to have data** | INT-COV-06 (T-COV-06) + INT-LOOP-02 |
| **§6.7 AC4** — admin can't submit feedback beyond own business | Scope the `agent-feedback` route via `resolveScopeBusinessId`; assert cross-business denied | INT-LOOP-02 + INT-SEC-01 |
| **§6.7 AC5** — "Call requires approval" guardrail withholds Call until approved | Agent guardrail test against SQL store | INT-COV-10 |
| **§7.5 AC1** — dashboard pre-scoped to own business, can't be changed | Server rejects forged `business_id`; `DashboardPage` never sends unscoped filter | INT-COV-09 (T-COV-08/09) |
| **§7.5 AC2** — "Parked" filter never shows a failed plan | Plans read route + filter test | INT-LOOP-02 |
| **§7.5 AC3** — earnings-trend + goal-achievement-rate metrics render | Dashboard test with seeded data | INT-COV-09 |
| **§7.5 AC4** — pending-ack count matches the queue | **Directly blocked by §2** — needs the persisted-plans read route; then assert count==queue length | INT-LOOP-02 + INT-COV-09 |
| **§7.5 AC5** — nudge-fatigue guardrail indicator reflects the guardrail | Dashboard indicator test | INT-COV-09 |
| **§7.5 AC6** — Business+Channel+Plan-status segments compose | Dashboard segment-compose test | INT-COV-09 |

**Integrating takeaway:** the biggest single lever on the coverage number is **§2**. The
entire §6.7/§7.5 not-evaluated cluster (7 of 13) is gated on agent plans being persisted
and readable — fixing INT-LOOP-01/02 turns "cannot evaluate" into "evaluable," after which
the small per-surface tests (INT-COV-06/09) actually have data to assert against. Do §2
before the Plans/Dashboard coverage tests, not after.

---

## 4. Subscription-engine confirmation

Every piece above stays on the subscription engine — one self-contained Node process
serving the API and the built SPA from a single origin, local disk, secrets from env, no
external service:

- **Auth** is a **stateless signed HttpOnly cookie** (`auth.js`), `SameSite=Lax`, no Redis,
  no session table, no `Secure`-only assumption — boots zero-config on `http://localhost`
  (`auth-session-architecture.md` §2). Logout is cookie-clearing; no server session store.
- **The agent loop's LLM** is the **operator-selected provider from Settings** (`app_setting`
  `llm.provider`, default `claude_cli` = Claude Subscription), keys in the local encrypted
  secret store, **fail-loud** when unconfigured (`agent/config.js:8-18`). §2's persistence
  fix touches only local SQLite tables that already exist; it adds **no** external
  dependency and does **not** reintroduce a silent `localComposer` fallback.
- **Persistence** is the same local SQLite + numbered-migration runner everything else uses;
  §2 writes to tables already created in `db/migrations/0002` — no new schema mechanism, no
  external store.
- **Bulk/payments/messaging** stay behind their local capability-pack seams (mock/outbox);
  INT-COV-11 mounts the existing local `bulk/` module, importing no provider SDK.

No task introduces SSO/MFA, a shared session store, a hosted LLM gateway, or any cloud
dependency. The whole thing still runs from `npm start` on one box.

---

## 5. Build tasks (session-sized, with dependencies)

Each task is one concern, a handful of files, its own test, ≤ one short agent session. IDs
prefixed `INT-*`; the parenthetical maps to the existing `T-*` task in
`docs/product/task-breakdown-goal-based-agents.md` where one already covers it (build once, not
twice). Server auth (`T-AUTH-01/02/03`) and the seed (`T-SEED-01`) are prerequisites owned
by their own docs and are **not** re-specified here — they appear only as `dependsOn`.

### 5.1 Frontend real-session integration

| Task | Does | Files | dependsOn |
|---|---|---|---|
| **INT-FE-01** (T-LOGIN-UI-02) | Rewrite `useShellSession()` to fetch `GET /api/v1/session`; loading/authed/anon states; **delete `DEFAULT_SESSION` from the shipped path** (no silent fallback) | `apps/web/src/app/session.ts`, `apps/web/src/app/__tests__/session.test.ts` | T-AUTH-03 |
| **INT-FE-02** (T-LOGIN-UI-01) | `LoginPage` ported from `prototype/login.html` screen 1; posts `/api/v1/login`; inline 401 error; `onSuccess` | new `apps/web/src/app/LoginPage.tsx` (+css), test | T-AUTH-02 (mock in test) |
| **INT-FE-03** (T-LOGIN-UI-03) | AppShell guard (loading→boot, anon→login, authed→routes) + visible **sign-out** posting `/api/v1/logout`; deep-link redirect | `apps/web/src/app/AppShell.tsx`, `apps/web/src/main.tsx`, tests | INT-FE-01, INT-FE-02 |

### 5.2 End-to-end agent loop

| Task | Does | Files | dependsOn |
|---|---|---|---|
| **INT-LOOP-01** | SQL-backed DataStore adapter implementing `ports/dataStore.js`; persists plans/nudges/feedback to the **existing** `agent_plan`/`nudge`/`agent_feedback` tables; `hydrateStore` uses it, still one-business-scoped | new `apps/server/src/agent/ports/sqlDataStore.js`, wire in `agent/router.js`, test | — (tables already exist) |
| **INT-LOOP-02** | Mount `GET /agent-plans`, `GET /agent-plans/:id`, `POST /agent-plans/:id/acknowledge`, `GET/POST /agent-feedback` — scoped via `resolveScopeBusinessId`; the routes the Plans UI already calls | `apps/server/src/app.js` (+ a small `agent/plansRouter.js`), test | INT-LOOP-01 |
| **INT-LOOP-03** | Point `daily-export` at persisted plans instead of inline re-plan; `daily-plan.v1` unchanged | `apps/server/src/agent/router.js`, `agent/export/*`, test | INT-LOOP-01 |
| **INT-SEC-01** (T-SEC-01) | Tenancy proof through the **real login** cookie: operator/admin cannot read another business's plans/feedback/export | new `apps/server/src/__tests__/loginTenancy.test.js` | T-AUTH-02, INT-LOOP-02 |
| **INT-LOOP-04** (T-E2E-01) | **Verify** the whole chain on the served app: provider set → admin plans a seeded goal → plan in Plans UI (scoped) → in today's `.md`; and the fail-loud path with no provider | verification; targeted fixes only | INT-FE-03, INT-LOOP-02/03, T-SEED-01, INT-SEC-01 |

### 5.3 Coverage closures (independent unless noted)

| Task | Closes (live trace) | dependsOn |
|---|---|---|
| **INT-COV-01** (T-COV-01) | §1.6 AC2 audit-on-deny | — |
| **INT-COV-02** (T-COV-02) | §4.7 AC1 growth-% baseline (migration + validation) | — |
| **INT-COV-03** (T-COV-03) | §4.7 AC2 auto-expire sweep | — |
| **INT-COV-04** (T-COV-04) | §10 CC3 goal delete confirm+count | — |
| **INT-COV-06** (T-COV-06) | §6.7 AC1 review-queue default filter | INT-LOOP-02 (for data) |
| **INT-COV-07** (T-COV-07) | §3.5 AC1–AC4 products validation + deactivation confirm | — |
| **INT-COV-09** (T-COV-08/09) | §7.5 AC1–AC6 dashboard scoping + metrics | INT-LOOP-02 (for AC4) |
| **INT-COV-10** (T-COV-10) | §1.6 AC5, §4.7 AC5, §6.7 AC5 agent enforcement vs. SQL store | INT-LOOP-01 |
| **INT-COV-11** (T-COV-11) | §1.6 AC3/AC4, §10 CC2, §2.5 AC3, §4.7 AC3 bulk mount + e2e | — |

### 5.4 Dependency graph (waves)

```
Prereqs (own docs):  T-AUTH-01 → T-AUTH-02 → T-AUTH-03 ;  T-SEED-01 (needs T-AUTH-01)

Wave A (parallel, no cross-dep):
  INT-FE-01(→T-AUTH-03)  INT-FE-02(→T-AUTH-02)
  INT-LOOP-01(tables exist)  INT-COV-01/02/03/04/07/11

Wave B:
  INT-FE-03(→FE-01,FE-02)
  INT-LOOP-02(→LOOP-01)  INT-COV-10(→LOOP-01)
  INT-SEC-01(→T-AUTH-02,LOOP-02)

Wave C:
  INT-LOOP-03(→LOOP-01)  INT-COV-06(→LOOP-02)  INT-COV-09(→LOOP-02)

Wave D (last — pure verification over everything):
  INT-LOOP-04 / T-E2E-01
```

**Sequencing rationale:** the frontend session (FE-*) and the loop persistence (LOOP-01/02)
are independent tracks that only converge at INT-LOOP-04. Do **INT-LOOP-01/02 before the
Plans/Dashboard coverage tests** (INT-COV-06/09) — those criteria are un-evaluable until
plans persist (§3.3). The bulk and goal/products coverage tasks (INT-COV-01/02/03/04/07/11)
touch none of the auth/loop code and can run any time in parallel.

---

## STATUS

- **Proven (verified with tools this session):** Read in full
  `docs/architecture/auth-session-architecture.md`, `docs/specs/auth-api-contract.md`, `docs/runbooks/first-run-seed.md`,
  `docs/architecture/frontend-composition.md`, `docs/specs/coverage-completion-plan.md`,
  `docs/product/task-breakdown-goal-based-agents.md`, and `prototype/login.html`. Ran
  `node tools/coverage-check.js` and used its **live** output (50 criteria; 27 covered,
  10 evaluated-non-pass, 13 not-evaluated) as §3's source — not a prior quote. Directly read
  and cited the current code behind every claim: `apps/web/src/app/session.ts:26-36`
  (hard-coded `DEFAULT_SESSION`, never fetches), `apps/web/src/app/AppShell.tsx:27-98` (no login
  route / no sign-out), `apps/web/src/features/plans/api.ts:112-172` (UI calls
  `/agent-plans*` + `/agent-feedback`), `apps/server/src/agent/router.js` (`resolveScopeBusinessId`,
  `hydrateStore` builds a per-request `InMemoryDataStore`, `/agent/plan|sweep|daily-export`
  handlers), `apps/server/src/agent/ports/dataStore.js:7-14` (plans "NOT persisted here"),
  `db/migrations/0002_entities_goals.sql:209` (the `agent_plan` table already exists),
  `apps/server/src/agent/config.js:8-18` + `apps/server/src/app.js:97` (provider selection threaded,
  fail-loud). Confirmed by grep that **no** `agent-plans`/`agent-feedback` route is mounted
  in `src/server` (non-test) — the §2 broken link.
- **Unproven:** This is a planning document only — no code was written, no migration
  applied, no test run this session. The §2 fix (SQL DataStore adapter + read routes) and
  every `INT-*` task are specified, not implemented. The coverage math ("§2 unblocks 7 of
  13 not-evaluated") is an architectural inference from the trace verdicts and the
  UI→route dependency, not a re-run of the gate after a fix. Whether persisting plans
  surfaces any latent constraint in the `agent_plan` unique index
  (`ux_agent_plan_current_per_goal`, `db/migrations/0002:234`) was not exercised — INT-LOOP-01's
  builder must confirm the supersede-not-overwrite write path against it.
- **Open questions:** (1) Should the daily `.md` export render *acknowledged* plans only, or
  all current plans for the day? INT-LOOP-03 needs a product call (default: all current
  plans, matching today's inline behavior). (2) Old unversioned `/api/login|logout|me`
  (`app.js:107-132`) — remove vs. keep as deprecated aliases — is left to T-AUTH-02/03 per
  their own docs; INT-FE-* build only against the `/api/v1/*` paths. (3) Display `userName`
  for the actor: `GET /api/v1/session` returns `{role,businessId,userId}` only — if a human
  name is wanted in the shell chrome, either the session payload or a small
  `GET /api/v1/users/:id` lookup must supply it; INT-FE-01 currently derives the label from
  role + business name, matching the prototype's fallback.
```
