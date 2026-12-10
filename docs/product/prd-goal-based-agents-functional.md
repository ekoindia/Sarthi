# PRD — Make Goal-Based Agents Fully Functional (Auth, Seed Data, Coverage, E2E Loop)

**Owner:** Product, Eko Bharat Ventures
**Status:** Draft v1
**Date:** 2026-07-28
**Type:** CHANGE to an existing, already-built app — not a new product
**Derived from / must stay consistent with:** `docs/product/prd.md`, `docs/specs/functional-spec.md`,
`docs/specs/product-ia.md`, `docs/architecture/security-scope-isolation.md`, `docs/architecture/current-state-map.md`,
`docs/specs/coverage-completion-plan.md`, `docs/architecture/llm-provider-architecture.md`

**Scope note:** This document defines WHAT must become true and WHY, plus success
criteria a reviewer can check. It does not specify implementation (endpoint internals,
schema DDL, component structure) and does not decompose the work into build tasks —
that decomposition is the next stage, done separately per area.

---

## 1. Problem Statement

The Goal-Based Agent Builder Platform's UI (dashboard, entity management, plan review,
settings) and backend (entity CRUD, agent planning, daily `.md` export) are built per
`docs/product/prd.md` / `docs/specs/functional-spec.md` and are served as one app (`docs/architecture/current-state-map.md`,
`docs/architecture/serve-and-build-integration.md`). But the app **cannot be used as a real
multi-tenant product today**, for one root reason: there is no real login.

Concretely, as the code stands:

- The server already has session machinery — `apps/server/src/auth.js` signs a cookie
  (`role`, `businessId`, `userId`), `POST /api/login` mints one, `POST /api/logout`
  clears it, `GET /api/me` reads it back, and every entity/agent router already
  reads `req.auth`/`req.actor` and denies by default when it's absent
  (`docs/architecture/security-scope-isolation.md`). **But `/api/login` verifies nothing** — it
  mints a session for whatever `role`/`businessId` the caller claims, because there is
  no credential store (no `user` table exists anywhere in the schema). It is a session
  mechanism, not an authentication mechanism.
- The frontend never calls any of this. `apps/web/src/app/session.ts` returns a
  **hard-coded `Platform Operator` session** for every visitor (`useShellSession()`),
  which is what lets the dashboard render at all with zero auth in place. It does not
  read the session cookie, does not offer a login screen, and does not have a sign-out
  action.
- Because the shell never authenticates, any request the UI makes either rides on no
  cookie at all (deny-by-default correctly returns empty/401/403) or, if a developer
  manually mints a cookie via `/api/login`, the claimed `businessId` is never checked
  against anything real — there is no seed `business_admin` to log in as and no seed
  business/partner/goal data to see once logged in.
- The net effect: the designed UI is visible, but no per-user, per-business data flow
  is actually exercised end to end. The backend's tenancy enforcement is *correct*
  (it denies), which is exactly why the product currently looks broken — it has
  nothing legitimate to show, because nothing ever proves who is asking.

Two second-order gaps compound this:

- The Verify coverage trace (`docs/specs/coverage-completion-plan.md`) flags 14 of 40
  acceptance criteria as partial or unverifiable in the running app, several of them
  specifically because there was no wired path to exercise them end to end.
- The LLM-provider Settings screen (`docs/architecture/llm-provider-architecture.md`) and the Plans
  UI / daily `.md` export exist as features, but with no real business_admin session
  and no seed goal data, the full loop — pick a provider, plan a goal, see it in Plans,
  get today's export — has never been driven end to end as a real user would.

This PRD scopes the change needed to close all of the above **without redesigning
anything already built.**

---

## 2. Goals and Non-Goals

### 2.1 Goals
- Make login real: a user authenticates with real credentials and gets a session that
  actually reflects who they are — not a self-declared role/business.
- Make the frontend use that real session everywhere `useShellSession()` is used today,
  with visible sign-out and an unauthenticated-redirect-to-login.
- Give a fresh install real data to log in and look at (one sample business, its
  admin, a handful of partners/products/goals) instead of an empty, denied UI.
- Close the specific acceptance-criteria gaps the Verify coverage trace already
  identified as partial/missing.
- Prove, with a test, that the existing deny-by-default tenancy boundary
  (`docs/architecture/security-scope-isolation.md`) holds for a real authenticated session, not just
  for a synthetically injected `req.auth`.
- Confirm (and wire, if broken) the single path from "provider selected in Settings" →
  "business_admin plans a goal" → "appears in Plans UI" → "in today's `.md` export."

### 2.2 Explicit Non-Goals
- **Do not redesign** the dashboard, entity management, plan review, settings, or
  export screens/flows already specified in `docs/specs/functional-spec.md` /
  `docs/specs/product-ia.md`. This is a wiring and data-completeness change, not a new IA.
- **Do not change** the object model (Business → Micro-entrepreneur → Product/Activity
  → Goal → Achievement), the agent's planning contract, or the `.md` export format.
- **Do not weaken** the deny-by-default `scopeBusinessId` fix
  (`docs/architecture/security-scope-isolation.md`) to make wiring easier. Any friction this causes
  (e.g. an operator needing an explicit business scope) is intended behavior, not a bug
  to route around.
- **Do not introduce** SSO, multi-factor auth, password-reset flows, or an admin
  console for user management. Scope is: one credential-backed login good enough to
  prove per-user, per-business data flow — not a full identity platform. (SSO is
  flagged as future work in `docs/product/prd.md` §11.2 item 7 and stays there.)
- **Do not** move the agent off the subscription engine (`claude_cli` / "Claude
  Subscription") as the default reasoning path, and do not silently reintroduce the
  deterministic local composer as a fallback.
- **Do not** re-litigate or re-scope the 26 acceptance criteria the coverage trace
  already marks covered — only the 14 partial/missing ones are in play here.

---

## 3. User Roles and the Tenancy Rule

Two logged-in roles, unchanged from `docs/product/prd.md` §2 — this PRD does not add or modify
roles, it makes the existing two real:

| Role | Scope | What they see once logged in |
|---|---|---|
| **`business_admin`** | Pinned to exactly one business at session creation. Never chooses or overrides this. | Their own business's micro-entrepreneurs, products/activities, goals, achievements, agent plans, and dashboard slice — nothing else. Settings (LLM provider) is visible; cross-business data is not just hidden in the UI, it is unreachable from the API. |
| **`operator`** | Platform-wide by role, but **carries no implicit business scope** — see rule below. | Cross-business dashboard and plan-review views when they explicitly and legitimately act within a business's scope; cannot browse "all businesses" as a side effect of omitting a scope. |

### The hard tenancy rule (non-negotiable, already the backend's contract)

> **A user only ever sees their own business's data. An absent or null scope never
> means "all."**

This is already the corrected contract for the agent engine
(`docs/architecture/security-scope-isolation.md` §3): `business_admin` is always pinned to
`actor.businessId`; `operator` has `businessId: null` by construction and, per that
fix, is denied (403 `business_scope_required`) rather than granted a platform-wide
view when no scope is supplied. This PRD's auth/session work must **preserve this
rule exactly** — the new login/session layer is the thing that populates `actor` in
the first place, so it is the single most important place this rule cannot regress.
Any future "operator sees all businesses" capability is explicit, audited, opt-in
scope selection (per `docs/architecture/security-scope-isolation.md` §2's note) — never a default.

The micro-entrepreneur (partner) is not a user of this system in any role and is out
of scope for login entirely, per `docs/product/prd.md` §2.3 — unchanged here.

---

## 4. Functional Areas

Six scoped areas. Each closes a specific, currently-real gap; none requires touching
the object model, the agent's planning contract, or existing screen designs.

### (a) Server auth + session

**What:** A real authentication path — `POST /api/v1/login` verifies a credential
(not a self-declared role) and, only on success, produces the same kind of
signed-cookie/token session the app already knows how to mint and verify
(`apps/server/src/auth.js`'s `createSession`/`resolveActor` machinery). Add `GET
/api/v1/session` (current authenticated user, or explicitly "none") and `POST
/api/v1/logout` (ends the session). The session this path establishes must populate
exactly the actor shape (`role`, `businessId`, `userId`) that the existing
`scopeBusinessId`/`resolveScopeBusinessId` access check already consumes — no new
actor shape, no parallel session format.

**Why:** This is the one missing link. Every downstream consumer (entity routers,
agent router, dashboard) already reads `req.auth`/`req.actor` correctly and already
denies by default when it's absent. The gap is entirely upstream of that: nothing
today proves the caller is who they claim, so `/api/login` (today's version) is a
session-mint, not a login.

**Success criteria**
- A valid credential produces a session whose `role`/`businessId` reflect the
  authenticated user's actual assignment — never a value the client supplied
  unchecked.
- An invalid credential produces no session and a clear failure (not a fallback
  session, not a default-operator session).
- `GET /api/v1/session` returns the current actor when a valid session cookie/token is
  present, and an explicit "unauthenticated" response otherwise (never a default
  identity).
- `POST /api/v1/logout` invalidates the session such that a subsequent `GET
  /api/v1/session` reports unauthenticated.
- Every existing entity/agent endpoint's deny-by-default behavior is unchanged for an
  unauthenticated caller (no regression to `docs/architecture/security-scope-isolation.md`).

### (b) Login UI + real session driving AppShell

**What:** A login screen, and `apps/web/src/app/session.ts`'s `useShellSession()` (today a
hard-coded `Platform Operator` constant) replaced with the real session obtained from
`GET /api/v1/session`. Once real, `AppShell` — which already adapts one canonical
session into each feature's prop shape — needs no changes to its adapter logic, only
a real value flowing into it. A visible sign-out action calls `POST /api/v1/logout`
and returns to login. An unauthenticated visitor is redirected to login rather than
landing on the dashboard.

**Why:** This is the second half of the same gap — session machinery existing on the
server is inert if the client never asks for it. Today the UI's apparent
"operator view of everything" is an illusion produced by a hard-coded default, not a
real session; fixing (a) alone changes nothing the user sees until the shell actually
consumes it.

**Success criteria**
- Visiting the app unauthenticated lands on login, not the dashboard.
- Logging in as a seeded `business_admin` shows that business's own data throughout
  the app (dashboard, entities, plans, settings) — not the operator default.
- Logging in as the seeded `operator` behaves per the tenancy rule in §3 (no
  implicit "all businesses" view).
- Sign-out is visible and reachable from the shell at all times when logged in, and
  ends the session (confirmed by a subsequent unauthenticated redirect).
- Refreshing the page preserves the logged-in session (it is not held only in
  in-memory JS state) and does not silently fall back to the old hard-coded default.

### (c) First-run seed data

**What:** A setup/seed step that, on a fresh install, creates one sample business, a
`business_admin` login for it, and a handful of micro-entrepreneurs, products/activities,
and goals for that business — enough that logging in shows something real rather than
an empty, correctly-denied UI.

**Why:** Without this, (a) and (b) are unverifiable by a real person: there is no
`business_admin` credential to log in as and no data to look at even after doing so.
This is what turns "the backend correctly denies" from a dead end into "and here is
what it correctly allows."

**Success criteria**
- A fresh install (empty database) can, via this seed step, produce a working login
  for the sample `business_admin` on the first try — no manual DB editing required.
- After logging in as the seeded admin, the dashboard, entities, and plans screens show
  the seeded business's non-empty data.
- The seed data includes at least one Monthly and one One-time goal (per
  `docs/specs/functional-spec.md` §4) so both lifecycle types are visible, and enough
  achievement history that a goal's progress/pace status is non-trivial (not all
  zero-progress).
- Re-running the seed step against an already-seeded database does not duplicate the
  sample business/admin/data (idempotent, not additive on repeat).
- The seed step does not touch or assume anything about a `Platform Operator`'s
  personal credentials being pre-known/public — an operator login, if seeded, is a
  clearly-labeled sample/dev credential, not a hidden production backdoor.

### (d) Closing the Verify coverage gaps

**What:** Bring each of the 14 partial/missing acceptance criteria already identified
in `docs/specs/coverage-completion-plan.md` (COV-01 through COV-11, closing C1–C14) to a
covered/passing state, using that plan's own evidence and closing actions as the
starting reference — including the two groups explicitly blocked on this PRD's
prerequisite workstreams (agent/plan-review cross-tenant scoping, COV-08/09; real
SQL-backed enforcement of channel-exclusion and paused-goal exclusion, and reachable
bulk-upload partial-commit, COV-10/11).

**Why:** These are not hypothetical gaps — they were independently re-derived against
the current repo state by grep/read evidence, dated 2026-07-26, and the plan itself
sequences several of them as depending on exactly the tenancy fix and the wiring this
PRD's other areas complete. Leaving them open after this change would mean the
"fully functional" claim is contradicted by the project's own coverage trace.

**Success criteria**
- Every one of the 14 rows in `docs/specs/coverage-completion-plan.md` §1 moves from
  partial/missing to covered, re-verified against the current repo state (not assumed
  from the plan's original evidence, which may have shifted).
- The re-verify checklist in that plan's §3 passes in full: the cross-tenant security
  test passes, the reachability check reports zero orphans, the agent uses the real
  provider path by default, and the Verify coverage trace reports ≥34/40 covered with
  0 missing.
- No previously-covered criterion (the other 26) regresses as a side effect of closing
  these 14.

### (e) End-to-end agent loop

**What:** Confirm — and wire whatever link is missing — that the full path actually
works for a real user: an LLM provider is selected in Settings → a `business_admin`
plans a goal (directly or via the agent's normal planning cycle) → the resulting
agent plan appears in the Plans UI for that business → the day's `.md` export
includes it. This is a completeness check across features already built
(`docs/architecture/llm-provider-architecture.md`, `docs/specs/agent-planning-spec.md`,
`docs/specs/functional-spec.md` §8), not new agent behavior.

**Why:** Each piece of this loop has been built and tested in isolation, but with no
real business_admin session and no seed goal data (areas a–c), no one has driven the
whole path as an actual user would, end to end, through the served UI.

**Success criteria**
- With a real provider configured in Settings (including the `claude_cli` /
  "Claude Subscription" default), a `business_admin` can trigger planning for one of
  their seeded goals and see a resulting plan (not a `provider_not_configured`
  failure, and not a silent fallback to the deterministic local composer).
- That plan appears in the Plans UI, scoped correctly to that business_admin's
  business (not visible to a different business's admin).
- That day's `.md` export includes the plan's nudge, in the structure already defined
  in `docs/specs/functional-spec.md` §8 / `docs/specs/product-ia.md` §5 — no format change.
- If the provider is unconfigured, the existing fail-loud behavior ("Connect an LLM
  provider in Settings") still surfaces correctly rather than this work
  accidentally papering over it with a fallback.

### (f) Staying on the subscription engine

**What:** No regression to the existing decision that reasoning runs on the
operator-selected LLM provider, with `claude_cli` ("Claude Subscription") as the
non-local default path, and a fail-loud contract when no provider is configured
(`docs/architecture/current-state-map.md` §2.3, `docs/architecture/llm-provider-architecture.md`).

**Why:** Called out explicitly because several of the changes above (seeding,
end-to-end wiring, coverage closure) touch the same planning path this decision
governs — it would be easy to accidentally reintroduce a silent local-composer
fallback while wiring things up for testability.

**Success criteria**
- After all other changes in this PRD land, the deterministic `localComposer.js` path
  is still reachable **only** via the explicit `offline` provider selection, never as
  an automatic fallback on a provider error or missing configuration.
- The reachability/build gate (`tools/build-check.js`) still reports zero orphans
  and still confirms the app composes end to end.

---

## 5. Security / Tenancy Requirement

This is the single hardest requirement in this PRD and the one every other area must
be checked against:

> **An authenticated `operator` must be provably unable to read another business's
> data.**

Concretely:
- A real (not synthetically injected) authenticated `operator` session, obtained via
  the new `POST /api/v1/login` → session flow in (a), must be denied when it requests
  a business it is not explicitly, auditedly scoped to — including the "no
  `businessId` supplied" case, which must resolve to a 403, never to a platform-wide
  result (per `docs/architecture/security-scope-isolation.md` §3, rule d).
- This must be demonstrated with a test that exercises the **real login path**, not
  only a test that injects `req.auth` directly (as `docs/architecture/security-scope-isolation.md`'s
  existing test suite does today) — the new test's job is to prove the seam this PRD
  adds (real login → real session → real actor) does not create a new bypass of the
  boundary that seam already has proven correct.
- A `business_admin` session, similarly obtained through the real login path, must be
  provably unable to read or act on a different business's data even when it
  explicitly names that business's id in a request (per
  `docs/architecture/security-scope-isolation.md` §3, rule b) — this is the same guarantee, checked
  from the other role.
- This requirement is not satisfied by "the UI doesn't show a way to do this" — it
  must hold at the API level, since a modified or compromised client could otherwise
  request it directly.

Any change under this PRD that would require relaxing this rule to make wiring or
seeding easier is out of scope and must be rejected in favor of adjusting the seed
data / test setup instead — never the access-check contract.

---

## 6. Out of Scope (restated for clarity)

- Redesigning any screen or flow in `docs/specs/functional-spec.md` / `docs/specs/product-ia.md`.
- Changing the object model, the agent's reasoning contract, or the `.md` export
  schema.
- SSO, MFA, password reset, or a user-management console.
- Restoring any form of implicit "operator sees all businesses" behavior.
- Any of the 26 acceptance criteria already covered per the Verify trace.
- Payments, KYC/AML, or messaging-delivery logic — untouched by this change.

---

## 7. Open Questions

1. What is the credential mechanism for (a) — username/password, magic link, or
   something else? This PRD requires "real" (verified, not self-declared) but does not
   mandate a specific mechanism; recommend the simplest option that still satisfies §5.
2. Is a `business_admin` allowed to belong to more than one business? Current schema/
   session model (`apps/server/src/auth.js`) assumes exactly one `businessId` per admin —
   this PRD does not change that assumption; flag if product intent differs.
3. Does the seeded `operator` credential in (c) need any scope at all to be useful for
   demoing area (e), given §3's rule that an operator with no explicit scope sees
   nothing? If a demo operator needs to view the seeded business's plans, that must be
   an explicit, audited scope grant — not a relaxation of the default-deny rule.
4. Should `docs/product/prd.md` §11.2 item 7 (auth/access model, currently "open") be marked
   resolved once (a)/(b) land, or does it remain open pending SSO in a later phase?

---

**STATUS**
- **Proven:** Read `docs/product/prd.md`, `docs/specs/functional-spec.md`, `docs/specs/product-ia.md`,
  `docs/architecture/current-state-map.md`, `docs/architecture/security-scope-isolation.md`,
  `docs/specs/coverage-completion-plan.md`, and `docs/architecture/llm-provider-architecture.md` in full.
  Directly read `apps/server/src/auth.js`, the login/logout/me routes in `apps/server/src/app.js`,
  `apps/web/src/app/session.ts`, and `apps/web/src/app/AppShell.tsx`, and grepped the full
  `db/migrations/` directory for table definitions. Confirmed with these reads: session
  signing/verification machinery already exists server-side and is already consumed by
  `req.auth`/`req.actor`; `POST /api/login` mints a session from caller-supplied
  role/businessId with no credential check; no `user`/credential table exists in any
  migration; `apps/web/src/app/session.ts` returns a hard-coded `Platform Operator` session
  for every visitor with an explicit code comment confirming this is a placeholder
  "until an auth system (S1) exists"; no seed script exists in the repo (only an
  unrelated `node_modules/playwright` file matched a seed-file search). Wrote
  `docs/product/prd-goal-based-agents-functional.md` covering the problem statement, goals/
  non-goals, roles and the hard tenancy rule, the six functional areas with success
  criteria, and the security/tenancy requirement, per the brief.
- **Unproven:** This is a requirements document only — no code was written or run in
  this session; none of the six functional areas' success criteria have been verified
  against a running system. The 14-row coverage gap list in area (d) is taken from
  `docs/specs/coverage-completion-plan.md` as of its 2026-07-26 evidence and was not
  independently re-derived line-by-line in this session (that plan itself calls for
  re-verification at build time).
- **Open questions:** See §7 — credential mechanism choice, single- vs. multi-business
  admin assumption, whether/how a seeded operator gets a legitimate scoped view without
  violating the default-deny rule, and whether the PRD §11.2 auth open question should
  be marked resolved or left open pending SSO.
