# PRD — User & Access Management (multi-user businesses)

**Owner:** Product
**Status:** Draft v1 — single source of truth for build + security review
**Date:** 2026-07-29
**Type:** CHANGE to the existing goal-based-agents app. Build as **one agent, one PR**, expect a **security review** before merge (this touches login and permissions).

**Relationship to other docs:** This PRD sets product scope and non-negotiable security
rules. It does not redefine the session mechanism ([`docs/architecture/auth-session-architecture.md`](../architecture/auth-session-architecture.md),
[`docs/specs/auth-api-contract.md`](../specs/auth-api-contract.md)) or the tenancy-scope resolver
([`docs/architecture/security-scope-isolation.md`](../architecture/security-scope-isolation.md)) — it extends both,
and states the invariants those docs already established as product rules that must not
regress. It does not lay out UI screens or write acceptance-test steps — see
[`docs/specs/product-ia.md`](../specs/product-ia.md) for screen/IA conventions and the roles/permissions
table in §3 of this document for what any UX or test plan must check.

---

## 0. What already exists (read this before designing anything)

Verified against the current code and docs, so the build starts from fact, not assumption:

| Piece | Where | State today |
|---|---|---|
| Real credential login | `POST /api/v1/login` → `apps/server/src/entities/users/controller.js` | **Exists.** Verifies email+password against a `user` table row; role/businessId come only from the row, never the request body. |
| Session | `GET /api/v1/session`, `POST /api/v1/logout`, `apps/server/src/auth.js` | **Exists.** Signed HMAC cookie, `iat`/`exp`, `SESSION_SECRET` fail-closed in production (`config.js` throws at boot if unset when `NODE_ENV=production`) — already correct, must not be weakened. |
| Roles | `ROLES = ['operator', 'business_admin']` (`apps/server/src/auth.js`) | Only **two** roles exist today. There is **no standard/non-admin business role** — every business-scoped user is currently a full `business_admin`. |
| `user` table | `db/migrations/0006_users.sql` | Columns: `id, business_id (nullable), role, email, password_hash, created_at/by, updated_at/by`. **No active/deactivated flag exists yet.** `business_id` is `NULL` only for `role='operator'`. |
| Tenancy scoping | `resolveScopeBusinessId` (`apps/server/src/agent/router.js`), per-entity `entities/*/auth.js` | **Exists and is correct** — deny-by-default, absent scope never resolves to "all," a `business_admin` is pinned to `actor.businessId` from the session, never from request input. This PRD's new role(s) must compose with this pattern, not bypass it. |
| Settings — LLM Provider | `apps/server/src/settings/`, `apps/web/src/features/settings/` | **Exists, operator-only.** `settings/auth.js` `isOperator()` gates every settings endpoint 403 for `business_admin`; the web shell nav (`apps/web/src/app/AppShell.tsx`) only renders the `Settings` nav link `when resolved.role === 'operator'`. **Today a `business_admin` has no Settings screen at all** — this is the "silently missing tab" this PRD is scoped to fix. |
| User/team management | — | **Does not exist.** `entities/users/` today is session-only (login/session/logout controller); there is no list/invite/create/deactivate/remove surface for any role. |

**Net:** this PRD adds (a) a new **standard user** role, (b) a **Team/Users** management
surface scoped to the business admin's own business, (c) an active/deactivated user state,
and (d) a real Settings experience for `business_admin` — all layered on the existing,
already-correct login and tenancy mechanism. **Nothing here replaces login, sessions, or
the scope resolver.**

---

## 1. Problem & goals

**Problem.** A business today can have exactly one login (`business_admin`) shared by
everyone at that business, or none. There is no way for a business to add teammates with
their own credentials, and no way to limit what a teammate can do once logged in. Every
business-side login is maximally privileged by construction, which is both an operational
blocker (can't onboard a team) and a security smell (no least-privilege inside a tenant).

**Goal.** A business admin can, entirely within their own business, invite/create
additional users, assign each a role, see them in a manageable list, and deactivate or
remove them — without touching any other business, without being able to grant themselves
or anyone else the platform-operator role, and without weakening any existing tenancy or
session guarantee.

**Goals (in scope for this change):**
1. A `business_admin` can create/invite a user scoped to their own business and assign it a role (`business_admin` or `standard_user` — never `operator`).
2. New users appear in a list the admin can manage: deactivate and remove.
3. A newly created user logs in with the existing, unmodified login flow and sees only their own business's data.
4. What a logged-in user can *do* matches their role — enforced server-side, not just hidden in the UI.
5. Settings is a coherent, role-appropriate experience for every role — no role reaches a tab that silently 403s or a screen that's simply missing.

**Non-goals (explicitly out of scope for this change):**
- Any change to how a business itself is created, or how the very first `business_admin` for a business is provisioned (Operator-only today, unchanged).
- SSO/IdP integration, MFA, password reset/forgot-password flows, email delivery of invites (an "invite" in this PRD is admin-created-credential, not an email-driven flow — see §3.3).
- Any change to the platform Operator's capabilities, screens, or cross-business reach.
- A general-purpose roles/permissions builder (custom roles, granular per-screen permission toggles). Exactly three fixed roles, per §2.
- Billing/seats/subscription limits on user count (constraint: $0 subscription engine, see §6).
- Any change to the signed-cookie session mechanism, `SESSION_SECRET` handling, or the tenancy-scope resolver — those are reused as-is.

---

## 2. Personas & the three roles

Three roles total after this change — one unchanged, two business-scoped (one existing,
renamed in spirit only, one new).

| Role | Change from today | Scope | Can do |
|---|---|---|---|
| **Platform Operator** | **Unchanged.** | All businesses (cross-business), pivotable to one. | Everything it can do today: manage Businesses, cross-business dashboard/plan review, Settings → LLM Provider. **Not** scoped to any single business's Team/Users screen — see §3.5 for whether/how an operator views business rosters. |
| **Business Admin** | **Extended.** Same login/tenancy pin as today (`businessId` fixed at session-mint from the stored row). New capability: manage users *within their own business*. | Exactly one business (their own, session-pinned — unchanged). | Everything a `business_admin` can do today (entities, goals, achievements, plan review, nudge-the-agent, bulk upload — all already scoped to their business) **plus**: create/invite users in their own business, assign them `business_admin` or `standard_user`, list/deactivate/remove them, and reach a real Settings/Access screen (§5). |
| **Standard User** | **New role.** | Exactly one business (their creator's business — assigned at creation, same pinning mechanism as `business_admin`). | Day-to-day work: Dashboard, Entities (Micro-entrepreneurs, Products/Activities, Goals, Achievements), Agent Plan Review, Nudge-the-Agent, Daily Plan Output — all scoped to their one business, identical read/write surface to a `business_admin` **except** it cannot open or use the Users-management screen, cannot change another user's role, and cannot reach any operator-only surface. |

**Why exactly these three, not a fourth "viewer" role or a granular permission matrix.**
The requirement asks for two privilege levels *within* a business (admin, standard) plus
the untouched platform role — three total. A prior architecture doc
(`security-privacy.md` §1.2) floated an additive read-only "Viewer" role as a future
option; it is **not** part of this change. Introducing it would widen scope beyond what
was asked and add a permission dimension (mutate vs. read-only) this PRD does not need to
resolve. If a future need for read-only access emerges, it is a follow-on PRD, not a
retrofit of this one.

**Persona notes:**
- **Platform Operator** — an Eko staff member who administers the platform across every business. Logs in with `role='operator'`, `businessId: null`. Never a member of any single business (per existing deny-by-default rule — an absent/null scope is never "all," `security-scope-isolation.md` §2).
- **Business Admin** — the owner/lead of one Eko business unit. Today the *only* login a business gets; after this change, still the highest-privilege login *for that business*, now able to bring teammates on board and configure their business's access.
- **Standard User** — a teammate at the business who does the operational work (entering achievements, reviewing plans, managing goals/entities) but has no reason to see or touch who else has an account, or how the business's provider/access settings are configured.

---

## 3. User stories

Each story states what's in scope and what's explicitly not, so a reviewer can check
coverage without inferring intent.

### 3.1 Business admin creates a user

> As a business admin, I open a Team/Users section for my business and create a new user, giving them an email, initial credential, and a role (`business_admin` or `standard_user`).

**In scope:**
- The creation flow reuses the **existing password-hashing mechanism** (`entities/users/password.js` — scrypt, salted) — no new hashing scheme.
- The new user row is created with `business_id` = the creating admin's own `businessId` (from `req.auth`, never from a client-supplied field) — same pinning discipline as every other business-scoped write in this codebase.
- Role assignment is restricted to `{business_admin, standard_user}` — `operator` is not a selectable value, ever, from this surface (see §4.2 for the server-side enforcement, not just an omitted UI option).
- Duplicate email handling reuses the existing unique-email discipline (`idx_user_email` on `lower(email)`) — creating a second user with an email that exists anywhere on the platform (any business) fails with a clear, non-enumerating error consistent with the login endpoint's existing anti-enumeration posture (§4.3).

**Out of scope:**
- Email-delivered invitations (magic link, invite token, expiring invite email). "Invite or create" in the original ask is satisfied by **admin-set initial credentials** the admin can create and consider handing to the teammate through the business's own channel of trust — no email/SMS sending capability is added by this PRD (no such capability exists in the messaging pack for this purpose today).
- Bulk-creating users (CSV import). One user at a time, consistent with how a business's first admin is provisioned today.
- Self-service signup. There is no unauthenticated "sign up" surface — every user is created by an already-authenticated business admin (or, for the first business admin, by an operator — unchanged).

### 3.2 Business admin lists and manages users

> As a business admin, I see a list of everyone with access to my business, and can deactivate or remove someone.

**In scope:**
- The list shows only users whose `business_id` equals the admin's own — never another business's roster (§4.1).
- **Deactivate**: a deactivated user's credentials stop working immediately for *new* logins (`POST /api/v1/login` must reject them) and any *existing* session should be treated as revoked on next check — see §3.6 for the precise mechanism given the app's stateless-cookie session design.
- **Remove**: a removed user's row is no longer usable to log in. Whether "remove" is a hard delete or a soft-delete/deactivate-permanently is an implementation decision for the build, constrained by: (a) it must not orphan or corrupt audit trails that reference `created_by`/`updated_by` = that user's id elsewhere in the schema (goals, achievements, etc. already carry these columns per `data-model.md`), and (b) removing a user is never allowed to remove or transfer data in another business.
- A business admin can deactivate/remove another `business_admin` in their own business (including, if it happens to be the only one, **except** — see next point).
- **Guardrail:** a business must always retain at least one active `business_admin`. The system must refuse an action (deactivate/remove/role-downgrade) that would leave a business with zero active admins — this is a product rule to prevent a business locking itself out, not a security rule, but it must fail closed (block the action) rather than silently leave the business admin-less.

**Out of scope:**
- Bulk deactivation.
- An audit-log UI for user-management actions (the underlying mutation-audit columns `created_by`/`updated_by` already exist per the data model and should be populated as with every other entity — a dedicated audit *screen* is not required by this PRD).

### 3.3 New user logs in and sees only their business

> As a newly created standard user, I log in with my email and password through the existing login screen and land in an app scoped to my business.

**In scope:**
- **Reuses the existing login flow unmodified** — `POST /api/v1/login`, `GET /api/v1/session`, the signed cookie, the React `useShellSession`/`AppShell` boot flow (`apps/web/src/app/session.ts`, `AppShell.tsx`). This PRD does not touch that code path's mechanics — only what an authenticated actor with `role='standard_user'` is subsequently allowed to reach.
- After login, the actor shape gains a role the rest of the stack must recognize: `{ role: 'standard_user', businessId: '<own business>', userId }`. Every existing tenancy check that already reads `actor.role`/`actor.businessId` (entities/*/auth.js, the agent router's `resolveScopeBusinessId`) must treat `standard_user` exactly as it treats `business_admin` for **data scope** (both are "a member of exactly one business, pinned at session-mint") — the difference between the two roles is *capability* (§3.4), not *tenancy*.
- Dashboard, Entities, Plans screens are reachable and scoped to the standard user's one business — no regression to the existing `business_admin` experience on these screens (§6).

**Out of scope:**
- Any new onboarding flow, welcome screen, or first-login password-change flow. Login behaves exactly as it does today; only the resulting role differs.

### 3.4 Standard user cannot manage users

> As a standard user, day-to-day work (dashboard, entities, plans) is available to me, but the Team/Users screen is not something I can open or act on.

**In scope:**
- The Team/Users screen (or equivalent nav entry) is **not rendered** for `role='standard_user'` in the shell nav, matching the existing pattern where Settings is hidden for non-operators today (`AppShell.tsx`).
- Independent of UI hiding, every users-management **endpoint** (list/create/deactivate/remove) enforces role server-side and returns `403` for a `standard_user` caller — hiding a nav link is defense-in-depth, never the control (this repeats the existing `settings/auth.js` pattern of a dedicated, testable `auth.js` gate per resource, not ad hoc checks scattered in handlers).
- A `standard_user` who directly calls a users-management endpoint (bypassing the UI) is refused with the same `403` regardless of whether the target is their own business or another — capability is denied before tenancy is even evaluated.

**Out of scope:**
- Any other capability restriction beyond user-management. A `standard_user` has the **same** read/write surface as a `business_admin` on Entities/Goals/Achievements/Plans/Dashboard — this PRD does not ask for, and does not introduce, finer-grained restrictions there (e.g. "standard user can view but not edit Goals" is not in scope; if the business wants that distinction it is a future PRD).

### 3.5 Business admin cannot reach another business

> As a business admin, if I try to view or create users in a business that isn't mine, I am refused.

**In scope:**
- `businessId` for every users-management action is **always** resolved from `req.auth.businessId` (the session), **never** accepted from the request body/query/path for a `business_admin` caller — identical discipline to every other entity's `auth.js` (`isAdminOwn`/`listScopeBusinessId` pattern already in `entities/businesses/auth.js`, `entities/goals/auth.js`, etc.).
- If a request names a foreign business explicitly (e.g. a crafted `businessId` in a create-user payload), the request is denied (`403 forbidden`), not silently redirected to the caller's own business and not partially honored.
- This applies symmetrically to **list** (a business admin can never enumerate another business's users) and **create** (a business admin can never plant a user row under another business's `business_id`).

**Out of scope:**
- What, if anything, a Platform Operator sees of business rosters cross-business. The existing operator-cross-business pattern for other entities (explicit opt-in, never a default "all," per `security-scope-isolation.md` §2's stated future-work note) applies if this capability is added — but **adding an operator-facing cross-business user roster is not required by this PRD** and should not be built speculatively. If the build finds it trivially falls out of the same list endpoint with an explicit `businessIds` opt-in (mirroring the existing pattern for other entities), that is acceptable **only** if it follows that exact opt-in discipline — never a default.

### 3.6 Session validity after deactivation/removal

> As a business admin, once I deactivate or remove a user, that person's access should not effectively continue.

**In scope:**
- **New logins are always blocked immediately** — `POST /api/v1/login` for a deactivated/removed user's email fails with the same `invalid_credentials` response used for wrong-password (no distinct "your account is disabled" message — this preserves the existing anti-enumeration posture noted in `auth-api-contract.md` line 109, which already anticipated an active-flag scenario).
- **Existing sessions:** this app's sessions are stateless signed cookies with no server-side revocation list, by deliberate design (`auth-session-architecture.md` §2's documented trade-off — "logout clears the client's cookie but a copied token stays valid until expiry," 7-day TTL). This PRD does not overturn that trade-off. The product requirement is therefore: a deactivated/removed user's **existing** cookie may remain cryptographically valid until its natural `exp`, but the build must **not silently accept this as sufficient** — it must either (a) add a lightweight per-request active-user check on protected routes (a cheap DB lookup keyed by `userId`, consistent with the existing per-request `req.auth` pipeline) so a deactivated user is denied on their very next request even with a live cookie, or (b) explicitly document the residual-session window as an accepted risk bounded by the existing 7-day TTL, the same way the logout trade-off is already documented. **Silently doing neither is not acceptable** — this is called out explicitly because it is the one place this PRD's feature interacts with the existing stateless-session design in a way that could look "done" in a demo (new logins blocked) while leaving a live session usable.

**Out of scope:**
- Building a full server-side session store/revocation list as a general capability — that is a larger architecture change explicitly deferred in the existing session design doc. Only the minimal check needed to make deactivation actually take effect promptly is in scope.

---

## 4. Security requirements (product rules — non-negotiable)

These are stated as rules a security reviewer checks against, each tied to the existing
mechanism it must compose with, not replace.

### 4.1 Deny-by-default tenancy

- **An absent scope is never "all."** Every users-management endpoint requires a resolvable `businessId` before touching the database — exactly the existing `resolveScopeBusinessId` contract (`security-scope-isolation.md` §3, rules a–d): present-and-member → allowed; present-and-not-member → `403 forbidden`; absent-and-pinned → scope to own business; absent-and-unpinned (operator with no explicit target) → `403 business_scope_required`, never a platform-wide user list.
- **A business admin only ever sees/creates/manages users in their own business.** `businessId` for every users action comes from `req.auth.businessId`, never from client input (§3.5). This is the same invariant `auth-session-architecture.md` §4 already states for every other resource — this PRD extends it to the new `entities/users` management surface, it does not invent a new rule.
- **No new "load everything" branch.** The historical bug this exact pattern already caused once (`security-scope-isolation.md` — the pre-fix agent router's `requested || null` defaulting to a platform-wide load) must not be reintroduced here. The list-users endpoint must be structurally incapable of returning rows across businesses for a `business_admin` caller — not "guarded by a check that could be forgotten," but built so the query itself always takes a required `businessId`.

### 4.2 No privilege escalation

- **A business admin cannot grant the `operator` role — ever, from any surface.** Role assignment on user-create (and on any future role-edit action) accepts only `{business_admin, standard_user}` from a `business_admin` caller. This must be enforced **server-side** as an allowlist the handler itself constructs (not merely "the UI doesn't show operator as an option") — a request naming `role: "operator"` from a `business_admin` session is rejected (`403` or `422`, not silently downgraded to a lesser role, and not silently accepted).
- **A business admin cannot touch another business** — restates §4.1/§3.5 as a privilege-escalation framing: creating a user under a foreign `business_id`, or re-pointing an existing user's `business_id`, is a form of escalation (gaining influence over a tenant you don't own) and is denied by the same mechanism.
- **Only a Platform Operator can create an `operator` account or a business's first `business_admin`.** This PRD does not change who provisions those — that path (however it exists today, e.g. seed/ops tooling) is unaffected. The new Team/Users surface is additive capability for `business_admin`, not a replacement for however `operator`/first-admin accounts are provisioned.
- **A standard user cannot self-elevate.** A `standard_user` has no access to any role-assignment or user-management endpoint at all (§3.4) — there is no role-edit surface reachable by a `standard_user` for any account, including their own.

### 4.3 Credential handling

- **Passwords are always hashed, never stored or logged in plaintext.** Reuses the existing `entities/users/password.js` scrypt implementation unchanged — no new hashing code, no plaintext password ever written to a log line, error message, or response body (this already holds for login per `auth-session-architecture.md` §1 step 2 and `entities/users/controller.js`'s handling; the new create-user path must hold the same discipline for the *initial* credential it sets).
- **No password ever appears in an API response** — not on create (echoing back what was just set), not on list (the users list must never include `password_hash` or any credential material — id/email/role/status/timestamps only).
- **Anti-enumeration is preserved, extended.** The existing login endpoint already returns an identical `401 invalid_credentials` for unknown-email and wrong-password (`auth-api-contract.md` §1). This PRD's create-user duplicate-email case (§3.1) and deactivated-login case (§3.6) must not introduce a new way to distinguish "this email exists" from "this email doesn't" or "this account is disabled" from "wrong password" through response-shape or timing differences.

### 4.4 Session secret handling

- **`SESSION_SECRET` remains fail-closed in production.** `config.js`'s existing behavior — throw at boot if `SESSION_SECRET` is unset and `NODE_ENV=production`, dev-only insecure fallback otherwise — is unchanged by this PRD and must not be weakened, worked around, or bypassed by any new code path this feature adds (e.g. no new ad hoc secret, no second signing key for a "user management token").
- **No new session or token mechanism.** User creation, deactivation, and removal are ordinary authenticated mutations over the existing session cookie — this PRD does not introduce invite tokens, magic links, or any second credential/secret scheme (consistent with invitations being out of scope, §3.1).

### 4.5 Server-side enforcement, not UI hiding

- Every rule in §4.1–§4.4 is enforced in a dedicated `auth.js`-style gate for the users-management resource (mirroring `entities/businesses/auth.js`, `settings/auth.js`), checked on **every** request to that resource, independent of what the client sends or which screen is rendered. UI hiding (nav link visibility, disabled buttons) is defense-in-depth only, exactly as `security-privacy.md` §1.2 already states as a platform-wide rule ("Both checks are enforced at the API/action layer, not by hiding UI").

---

## 5. Settings-per-role expectation

The concrete, current gap this PRD closes: **today `business_admin` has no Settings
screen at all** — the nav link is conditionally rendered only for `role === 'operator'`
(`AppShell.tsx`), and every settings API route 403s a `business_admin` (`settings/auth.js`
`isOperator()`). That is a silently-missing-tab situation for half the logged-in roles in
the app today, and it gets worse (two of three roles) once `standard_user` exists if left
unaddressed.

**Requirement, per role:**

| Role | Settings nav item | What it must contain |
|---|---|---|
| **Operator** | Visible, as today | **Unchanged.** LLM Provider configuration (`settings/`) continues to work exactly as it does now — this PRD does not modify that screen, its routes, or `settings/auth.js`'s operator-only gate on it. |
| **Business Admin** | Visible — **new** | A real settings/access experience for their business. At minimum this houses the Team/Users management surface (§3.1–3.5) reached via Settings (or a top-level "Team" nav entry — an IA decision for the build, not fixed here) — the point is that clicking into "my business's settings" produces a working screen with real content, not a 403 or an empty shell. It must **not** show LLM Provider controls (that remains operator-only infrastructure per `llm-provider-architecture.md` §6.1, unchanged) — the business admin's settings surface is scoped to what they're actually allowed to configure (their team). |
| **Standard User** | **Not shown** | Consistent with §3.4 — no settings/access-management nav entry at all, since a standard user has nothing to configure at this layer. This is a deliberate absence (a role with genuinely nothing to configure), not the same failure mode as today's business-admin gap (a role that *should* have something and silently doesn't) — the distinction a reviewer should check for is: **every role either has a working screen behind a shown tab, or has no tab at all — never a shown tab that errors or renders empty.** |

**Explicit non-negotiable:** no role, after this change, should ever see a Settings (or
Team/Users) nav entry that leads to a 403, a blank screen, or a client-side error. If a
role has nothing to configure, the nav entry is omitted entirely (as `standard_user`
already correctly does for Settings today by inheriting the operator-only gate, and as it
must for Team/Users). If a role has something to configure, the screen must be real and
functional, not a stub.

---

## 6. Constraints

- **Subscription engine, $0.** No billing/metering/seat-limit engine exists or is to be added. User count per business is unbounded by this PRD (no artificial cap tied to a payment plan) — if a future pricing model needs a cap, that is a separate PRD.
- **No regression to login.** The existing `POST /api/v1/login` / `GET /api/v1/session` / `POST /api/v1/logout` contract, the signed-cookie scheme, and every existing test around them (`entities/users/__tests__/loginTenancy.test.js`, `loginRoute.test.js`, `sessionToken.test.js`, `sessionEdgeCases.test.js`) must continue to pass unmodified in behavior — this PRD adds a role and a management surface, it does not touch the login mechanics.
- **No regression to tenancy.** `resolveScopeBusinessId` and every existing `entities/*/auth.js` gate are reused, not rewritten. The one and only change to the actor shape is that `role` can now additionally be `'standard_user'`, which must be threaded through `ROLES` in `apps/server/src/auth.js` and every place that currently branches on `role === 'business_admin'` for **data-scope purposes** (not capability purposes) — those call sites must treat `standard_user` the same as `business_admin` for tenancy, per §3.3.
- **No regression to Plans or Dashboard.** Both screens are role-agnostic today for any authenticated business-scoped actor; they must remain reachable and correctly scoped for `standard_user` exactly as they are for `business_admin` (§3.3), and unchanged for `operator`.
- **No regression to the operator's Settings → LLM Provider screen** (§5) — verified live as part of Done, not inferred from code review alone.
- **One agent, one build, expect a security review.** This PRD is scoped tightly enough (new role + one management surface + one settings screen, all layered on existing, unmodified auth/tenancy) to be buildable by a single agent in one pass. It is written as the reviewable source of truth for that build and for the security reviewer who checks it against §4.

---

## 7. Done means (verified live, not self-reported)

Restating the requester's acceptance bar as product-level checks (not test scripts — see
`docs/specs/product-ia.md` conventions and the codebase's existing `__tests__` patterns for how
these get exercised in the build):

1. A business admin creates a new standard user → that user appears in the business admin's user list.
2. The new user logs in (existing, unmodified login flow) → sees only their own business's data on Dashboard/Entities/Plans.
3. The new user cannot open the Users-management screen (nav entry absent; direct endpoint call returns `403`).
4. A business admin attempting to view or create users in a business that is not their own is refused (`403`), not redirected or partially served.
5. The operator's Settings → LLM Provider screen still works, unchanged.
6. A business admin's Settings/Team experience is a real, working screen — not a missing tab, not a 403.

Whoever builds this must verify each of the six items **live against a running instance**
before calling it done — matching this repo's existing discipline of an honest
Proven/Unproven status section rather than a self-graded report.

---

## 8. Open questions (flagged, not blocking, for the build/security-review to resolve explicitly rather than silently pick)

- **"Remove" semantics** (§3.2): hard delete vs. permanent deactivation, given `created_by`/`updated_by` references elsewhere in the schema. Recommend permanent deactivation (never hard-delete a `user` row) to avoid dangling audit references — but this PRD does not mandate the mechanism, only the constraint (no orphaned/corrupted audit trail, no cross-business effect).
- **Deactivation-vs-live-session window** (§3.6): whether the build adds a per-request active-user check or documents the residual up-to-7-day session window as an accepted risk. Either is acceptable; silence on the choice is not.
- **Where "at least one active admin" is enforced** (§3.2 guardrail): at the deactivate/remove endpoint, or also surfaced as a pre-check in whatever UI is built — an implementation detail, but the server-side refusal is mandatory regardless of UI.
- **Initial-credential handoff mechanics** (§3.1): since email-delivered invites are out of scope, the build should decide (and document) how an admin-set initial credential is meant to reach the new teammate (e.g. shown once on the create-user response for the admin to relay manually) — this must not become a channel that logs or displays the password anywhere persistent (§4.3).

---

**STATUS**

- **Proven:** Read, before writing this PRD: `docs/architecture/auth-session-architecture.md`,
  `docs/architecture/security-scope-isolation.md`, `docs/specs/auth-api-contract.md`, `docs/architecture/data-model.md`,
  `docs/specs/product-ia.md`, `docs/architecture/llm-provider-architecture.md` (§1–2), `docs/architecture/security-privacy.md`
  (§1 role/tenancy model), `docs/architecture/current-state-map.md`, `docs/runbooks/first-run-seed.md` (seed/role
  excerpts), `docs/specs/functional-spec.md` (§9 pointer). Read the live code: `apps/server/src/auth.js`
  (`ROLES`, `createSession`, `resolveActor`), `apps/server/src/entities/users/controller.js` and
  `settings/auth.js` (confirmed `entities/users` today is session-only, no management CRUD;
  confirmed `settings/auth.js` is operator-only and gates 403 for `business_admin`),
  `db/migrations/0006_users.sql` (confirmed the `user` table schema and the absence of an
  active/deactivated column), `apps/web/src/app/AppShell.tsx` and `session.ts` (confirmed the
  Settings nav link is operator-only today — the concrete "silently missing tab" this PRD
  addresses for `business_admin`, and confirmed the actor/session shape `{role, businessId,
  userId}` every downstream check reads), and `apps/server/src/config.js` (confirmed
  `SESSION_SECRET` is already fail-closed in production — a fact stated, not invented, in
  §4.4). Wrote `docs/product/prd-user-access-management.md` covering all six requested areas:
  problem/goals, personas + three roles, user stories with in/out-of-scope, security
  requirements as product rules, the Settings-per-role expectation, and constraints.
- **Unproven:** No code was written or run in this task — this is a product requirements
  document only. No migration, endpoint, or screen exists yet for the new capability; the
  "Done means" in §7 are unverified acceptance checks for whoever builds this, not results.
  This document's claims about current-code behavior (role gates, nav visibility, table
  schema) were confirmed by direct reading at the time of writing (2026-07-29) but were not
  re-verified by running the app.
- **Open questions:** See §8 for the four flagged implementation choices deliberately left
  to the build (remove semantics, session-revocation-on-deactivation mechanism, where the
  last-admin guardrail is enforced, initial-credential handoff) — each is scoped narrowly
  enough that the build should make an explicit, documented choice rather than default
  silently. No open question in this list is a security ambiguity; all security rules in §4
  are stated as hard requirements, not options.
