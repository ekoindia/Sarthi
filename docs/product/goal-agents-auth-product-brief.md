# Product Brief — Make Goal-Based Agents Fully Functional (Auth, Seed, Coverage, E2E)

**Owner:** Product, Eko Bharat Ventures
**Status:** Draft v1
**Date:** 2026-07-28
**Type:** CHANGE to an already-built app — code and docs already exist in this repo.
**Sources read for this brief:** `docs/product/prd.md`, `docs/specs/functional-spec.md`,
`docs/specs/product-ia.md`, `docs/architecture/security-scope-isolation.md`, `docs/architecture/current-state-map.md`,
`docs/specs/coverage-completion-plan.md`, `docs/product/prd-goal-based-agents-functional.md`,
`docs/product/task-breakdown-goal-based-agents.md`; directly read
`apps/server/src/agent/router.js` (`resolveScopeBusinessId`), `apps/server/src/auth.js`,
`apps/web/src/app/session.ts`, `apps/web/src/app/AppShell.tsx`.

**Relationship to existing docs.** A full PRD (`docs/product/prd-goal-based-agents-functional.md`)
and a 20-task breakdown (`docs/product/task-breakdown-goal-based-agents.md`) already cover this
same change in depth. This brief is a **shorter, product-altitude companion** — it
restates the problem, roles, and six workstreams at the granularity asked for (one-line
goal / user-visible outcome / dependsOn), without re-deriving the detailed acceptance
criteria those two documents already own. Where the two disagree in emphasis, the PRD and
task breakdown are the source of truth for implementation detail; this brief is the
scoping summary.

---

## 1. Problem

The Goal-Based Agent Builder Platform's UI (dashboard, entity management, plan review,
settings) and backend (entity CRUD, agent planning, daily `.md` export) are already built
and served as one app, but the app cannot be used as a real multi-tenant product today.
The frontend shell (`apps/web/src/app/session.ts`'s `useShellSession()`) hard-codes a
`Platform Operator` session for every visitor instead of asking the server who is
actually logged in, so no real per-user, per-business data flow is ever exercised. The
backend side of the access check is already correct and already deny-by-default
(`resolveScopeBusinessId` in `apps/server/src/agent/router.js`, and the equivalent per-entity
checks) — it properly returns empty results or 403s when no real actor is present. That
correctness is exactly why the product looks broken today: the backend has nothing
legitimate to show, because nothing ever proves who is asking, and there is no seed data
for a real login to reveal even once auth exists.

---

## 2. Roles and the tenancy model

Two roles, unchanged from `docs/product/prd.md` — this change makes them real, it does not add
or redefine them.

| Role | Scope | What logging in shows |
|---|---|---|
| **`business_admin`** | Pinned to exactly one business at session creation; never chooses or overrides it. | Only their own business's micro-entrepreneurs, products, goals, achievements, and plans. |
| **`operator`** | Platform-wide by role, but carries **no implicit business scope**. | Nothing, unless explicitly and auditedly scoped into a specific business — never "all businesses" by default. |

**The hard rule, unchanged and non-negotiable:**

> A user only ever sees their own business's data. An absent or null scope never means
> "all."

This is already the backend's contract (`resolveScopeBusinessId`, confirmed directly in
`apps/server/src/agent/router.js`, and `docs/architecture/security-scope-isolation.md`). Every workstream
below must populate or consume that contract exactly as it exists today — none may
relax it to make wiring or seeding easier.

---

## 3. Workstreams (six, each independently shippable)

### (a) Server auth + session
**Goal:** Real login replaces the current session-mint-from-claimed-role.
**User-visible outcome:** `POST /api/v1/login` with real credentials returns a session
that reflects the actual user's role/business — never a value the caller supplied
unchecked; `GET /api/v1/session` reports the current user or explicit "none";
`POST /api/v1/logout` ends it. The session populates exactly the actor shape
(`role`, `businessId`, `userId`) that `resolveScopeBusinessId` and the equivalent
entity-level checks already consume — no new actor shape.
**dependsOn:** None — this is foundational; every other workstream needs it.

### (b) Login UI + real session in AppShell
**Goal:** The frontend stops pretending everyone is the Platform Operator.
**User-visible outcome:** A login screen; on success, `AppShell` uses the real session
from `GET /api/v1/session` (replacing the hard-coded default in `session.ts`), with a
visible, always-reachable sign-out. Visiting the app unauthenticated redirects to login
instead of landing on the dashboard. Refreshing the page keeps you logged in.
**dependsOn:** (a) — needs a real `/api/v1/login` and `/api/v1/session` contract to call.

### (c) First-run seed data
**Goal:** A fresh install has something real to log into and look at.
**User-visible outcome:** One sample business, a `business_admin` login for it, and a
handful of micro-entrepreneurs/products/goals (covering both goal types) exist after
setup — no manual DB editing required to see a populated dashboard for the first time.
Re-running the seed is idempotent.
**dependsOn:** (a) — needs the credential store (a) introduces to seed a real login into.

### (d) Close the Verify coverage gaps
**Goal:** Bring the acceptance criteria the Verify coverage check currently flags as
partial/missing to a covered state, using the existing coverage trace
(`docs/specs/coverage-completion-plan.md`) as the authoritative list of what's open.
**User-visible outcome:** Features already specified in `docs/specs/functional-spec.md`
(confirmation dialogs, goal auto-expiry, review-queue default filter, dashboard scoping
proof, bulk-upload reachability, etc.) behave as documented, not just as coded-but-untested.
**dependsOn:** Mostly none — most rows are independent, small, backend-or-frontend-only
fixes (see `docs/product/task-breakdown-goal-based-agents.md` Area E for the row-by-row split).
The dashboard-scoping row specifically benefits from (a) landing first so it can be
proven through a real session rather than only a synthetic one.

### (e) End-to-end agent loop
**Goal:** Prove, as a real user, that the full path already works — or fix whatever
link is broken.
**User-visible outcome:** With a provider selected in Settings, a `business_admin` plans
one of their seeded goals, sees the resulting plan in the Plans UI (scoped to their own
business only), and finds it in that day's `.md` export. If no provider is configured,
the existing fail-loud "Connect an LLM provider in Settings" message still shows —
no silent fallback.
**dependsOn:** (a), (b), (c) — this is a verification pass over a real logged-in
business_admin with real seeded data; it cannot be meaningfully run before those exist.
Runs last.

### (f) Stay on the subscription engine
**Goal:** None of the above accidentally reintroduces a silent local/deterministic
fallback for reasoning.
**User-visible outcome:** No behavior change from today — `claude_cli` ("Claude
Subscription") remains the non-local default reasoning path, the deterministic
`localComposer.js` stays reachable only via the explicit `offline` selection, and the
reachability/build gate (`tools/build-check.js`) still reports zero orphans.
**dependsOn:** None to start, but should be re-checked after (e) specifically, since (e)
is the workstream most likely to touch the planning path while wiring things up for
testability.

---

## 4. Non-goals

- Redesigning any already-specified screen or flow (dashboard, entities, plan review,
  settings, export) — this is a wiring and data-completeness change, not a new IA.
- Changing the object model, the agent's planning contract, or the `.md` export format.
- SSO, MFA, password reset, or a user-management console — one credential-backed login
  is enough to prove real per-user, per-business data flow.
- Any form of implicit "operator sees all businesses" behavior, ever, under any
  workstream.
- Re-scoping the acceptance criteria the coverage trace already marks as covered.
- Payments, KYC/AML, or messaging-delivery logic — untouched by this change.

---

## 5. Tenancy / security invariants (must hold across all six workstreams)

1. **An absent or null business scope never means "all."** Confirmed today in
   `resolveScopeBusinessId`: an `operator` with no scope is denied
   (`business_scope_required`), not granted a platform-wide view. Workstream (a) is the
   single most important place this cannot regress — it's the thing that populates the
   actor `resolveScopeBusinessId` consumes.
2. **A `business_admin` cannot read another business's data even by naming it
   explicitly.** This must be provable at the API level, not just absent from the UI —
   a modified or compromised client could otherwise request it directly.
3. **This must be demonstrated through the real login path**, not only through a test
   that injects an actor directly — the new login/session seam (a) adds is exactly the
   place a bypass could be introduced, so it's the one that needs its own proof.
4. **No workstream may weaken `resolveScopeBusinessId` or the equivalent per-entity
   scoping checks** to make wiring, seeding, or testing more convenient. If a workstream
   seems to need that, the fix is to adjust the seed data or test setup — never the
   access-check contract.

---

**STATUS**

- **Proven:** Read `docs/product/prd.md`, `docs/specs/functional-spec.md`, `docs/specs/product-ia.md`,
  `docs/architecture/security-scope-isolation.md`, `docs/architecture/current-state-map.md`,
  `docs/specs/coverage-completion-plan.md`, `docs/product/prd-goal-based-agents-functional.md`, and
  `docs/product/task-breakdown-goal-based-agents.md` in full for context. Directly read
  `apps/server/src/agent/router.js`'s `resolveScopeBusinessId` implementation (confirmed the
  deny-by-default rule: an explicit foreign business id is rejected, an absent one falls
  back to the caller's own membership or is denied — never "all"), `apps/server/src/auth.js`,
  `apps/web/src/app/session.ts` (confirmed the hard-coded `Platform Operator` default), and
  `apps/web/src/app/AppShell.tsx`. Wrote `docs/product/goal-agents-auth-product-brief.md` covering the
  problem, roles/tenancy model, six workstreams as separately shippable tasks with
  dependsOn notes, non-goals, and the tenancy invariants, per the brief.
- **Unproven:** This is a product-scoping document only — no code was written or run in
  this session, and no workstream's success criteria were verified against a running
  system. It restates and condenses the existing PRD/task-breakdown's analysis rather
  than independently re-deriving repo state line-by-line; where either of those two
  documents has since drifted from the actual repo, this brief inherits that drift.
- **Open questions:** Same as `docs/product/prd-goal-based-agents-functional.md` §7 — the
  credential mechanism for (a) is unspecified beyond "must be verified, not
  self-declared"; whether `business_admin` can belong to more than one business is
  assumed no, per the current session model; whether a seeded `operator` credential
  needs any scope to be demo-useful without violating the default-deny rule.
