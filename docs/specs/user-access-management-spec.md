# User & Access Management — Architecture Spec

**Owner:** Architecture · **Status:** Draft v1 — scoping doc for the single build agent and the
security reviewer who checks the build against it
**Date:** 2026-07-29
**Type:** Architecture scoping for a CHANGE to the existing goal-based-agents app. Describes
**what** must be true of the system after this change, not **how** to build it — no schema, no
API shapes, no route names. Build as **one agent, one PR**; expect a **security review** before
merge (this touches login and permissions).

**Relationship to other docs.** This spec consolidates and is grounded in prior work already in
this repo, which it does not duplicate or restate wholesale:
- [`docs/product/prd-user-access-management.md`](../product/prd-user-access-management.md) — product problem,
  goals, user stories, out-of-scope calls. This spec's role/permission/story content is a
  distilled, architecture-level restatement of that PRD; where the two differ, the PRD's
  narrative detail governs and this spec is the checklist form of it.
- [`docs/specs/roles-permissions-matrix.md`](roles-permissions-matrix.md) — the full action-by-action
  capability matrix (rows A1–A15) this spec's §2 matrix is a compressed view of.
- [`docs/specs/acceptance-security-scenarios.md`](acceptance-security-scenarios.md) — the full
  step-by-step, curl-level scenarios; this spec's §3/§4 are the acceptance-criteria/security-rule
  summary a build works from, not a replacement for running those scenarios.
- [`docs/architecture/auth-session-architecture.md`](../architecture/auth-session-architecture.md) and
  [`docs/architecture/security-scope-isolation.md`](../architecture/security-scope-isolation.md) — the session and
  tenancy-scope mechanisms this change reuses unmodified.
- `prototype/index.html` — the existing role-aware UX prototype (nav gating per role, Team/Users
  screen, Settings role-branching) already produced for this change; screen/IA questions this
  spec raises should be checked against it before being treated as open.

---

## 0. Grounding — verified against current code, not assumed

| Fact | Where confirmed | State today |
|---|---|---|
| Two roles exist: `ROLES = ['operator', 'business_admin']` | `apps/server/src/auth.js:16` | No `standard_user` role exists yet. |
| Session actor shape `{ role, businessId, userId }`, HMAC-signed cookie, `iat`/`exp` server-enforced | `apps/server/src/auth.js` (`createSession`, `resolveActor`) | Correct today; must not be weakened. |
| `SESSION_SECRET` fail-closed in production | `apps/server/src/config.js` | Confirmed; throws at boot if unset when `NODE_ENV=production`. |
| Deny-by-default tenancy scope resolver | `apps/server/src/agent/router.js` (`resolveScopeBusinessId`), per-entity `entities/*/auth.js` | Correct today — present+member → allow; present+not-member → `403`; absent+pinned → own business; absent+unpinned (operator, no target) → `403`, never platform-wide. |
| `user` table exists | `db/migrations/0006_users.sql` | Columns: `id, business_id (nullable), role, email, password_hash, created_at/by, updated_at/by`. **No active/deactivated column yet.** |
| `entities/users/` today | `apps/server/src/entities/users/{controller,repository,password,http}.js` | Session-only: login/session/logout. **No list/create/deactivate/remove surface exists.** |
| Settings — LLM Provider | `apps/server/src/settings/auth.js` (`isOperator`), `apps/web/src/app/AppShell.tsx:85` | Operator-only. Nav link rendered only `when resolved.role === 'operator'`; every settings route 403s a `business_admin`. **A `business_admin` has no Settings screen at all today** — the gap this change closes. |
| Role-aware UX prototype | `prototype/index.html` | Already exists — nav gating per role, Team/Users screen, Settings role-branching, `deniedView()` pattern for denied nav. Reference for IA decisions this spec leaves open. |

**Net:** this change adds (a) a new **standard user** role, (b) a **Team/Users** management
surface scoped to the business admin's own business, (c) an active/deactivated user state, and
(d) a real Settings experience for `business_admin` — all layered on the existing, unmodified
login and tenancy mechanism. It does **not** touch `resolveScopeBusinessId`, the signed-cookie
scheme, or any existing entity's scoping logic.

---

## 1. The three roles and their boundaries

| Role | Change from today | Tenancy scope | Boundary |
|---|---|---|---|
| **Platform Operator** (`operator`) | **Unchanged.** | Cross-business; `businessId: null` at session-mint — member of *nothing* by default, never "all" without an explicit, audited opt-in (out of scope here). | Everything it can do today: manage Businesses, cross-business dashboard/plan review, Settings → LLM Provider. Has no Team/Users screen of its own (this change adds no operator-facing cross-business roster) and does not act *as* a member of any single business. |
| **Business Admin** (`business_admin`) | **Extended.** Same login/tenancy pin as today. New capability: manage users within their own business. | Exactly one business, pinned to `actor.businessId` from the stored row at login — unchanged mechanism. | Everything a `business_admin` does today (entities, goals, achievements, plan review, nudge-the-agent, bulk upload, all already business-scoped) **plus**: invite/create users in their own business only, assign them `business_admin` or `standard_user` (never `operator`), list/deactivate/remove them, reach a real Settings/Team screen. Cannot see or act on any other business's users or data, and cannot grant the operator role to anyone. |
| **Standard User** (`standard_user`) | **New role.** | Exactly one business (assigned at creation), pinned identically to `business_admin`. | Day-to-day work only: Dashboard, Entities (Micro-entrepreneurs, Products/Activities, Goals, Achievements), Agent Plan Review, Nudge-the-Agent, Daily Plan Export — same read/write surface as `business_admin` on all of these. **Cannot** open or call the Users-management screen/endpoints, cannot see who else has access, cannot change any role (including their own), and has no Settings/Team nav entry at all. |

Exactly three roles, no fourth "viewer"/read-only tier — the ask is two privilege levels within
a business plus the untouched platform role. A future read-only role is a follow-on scoping
exercise, not part of this change (see §5 non-goals).

---

## 2. Capability × role permission matrix

Deny-by-default fallback for every row: an absent/ambiguous business scope resolves to the
caller's own business (business roles) or a hard `403` (operator with no explicit target,
anyone unauthenticated) — **never** a platform-wide result. Full per-endpoint detail is
`roles-permissions-matrix.md` §2 (rows A1–A15); this is the compressed decision table.

| Capability | Platform Operator | Business Admin | Standard User | Scope when allowed |
|---|:---:|:---:|:---:|---|
| View Dashboard | ✅ cross-business, pivotable | ✅ | ✅ (same as admin) | Own business only for both business roles |
| Manage Entities (Micro-entrepreneurs, Products/Activities, Goals, Achievements) | ✅ cross-business, explicit only | ✅ | ✅ (same as admin) | Own business only for both business roles |
| Manage Plans (Agent Plan review, acknowledge, Nudge-the-Agent feedback, Daily Plan Export) | ✅ cross-business, explicit only | ✅ | ✅ (same as admin) | Own business only for both business roles |
| Bulk upload (entities CSV/XLSX) | ✅ explicit business ref required | ✅ | ✅ (same as admin) | Own business only for both business roles |
| View user list (own business) | — not this change's scope | ✅ own business only | ❌ | Own business only |
| Invite / create users | — not this change's scope | ✅ own business only | ❌ | New user's business = creator's business, always |
| Assign role on create | N/A | ✅ `{business_admin, standard_user}` only — never `operator` | ❌ no access | Own business only |
| Deactivate / remove users | — not this change's scope | ✅ own business only, incl. other admins | ❌ | Own business only; refused if it would leave zero active admins |
| View/manage another business's users | N/A | ❌ hard `403` | ❌ | Never |
| Access Settings (nav entry) | ✅ shown | ✅ shown — **new** | ❌ not shown | — |
| Edit LLM Provider settings | ✅ | ❌ `403` | ❌ `403` | Platform infrastructure, not business-scoped |
| Team/Users screen behind Settings | — (no cross-business roster added) | ✅ real, working screen | N/A — no tab | — |

**Reading the matrix:** "✅ (same as admin)" for Standard User rows means capability is
**identical** to Business Admin — the only capability dimension this change introduces is
user-management, not a general read/write restriction on day-to-day work. Anywhere Standard User
shows ❌, that is the one carve-out: user management and platform Settings.

---

## 3. User stories and acceptance criteria

Each story mirrors a "Done means" item from the PRD. Full step-by-step scenarios (curl calls,
DB checks, log inspection) live in `acceptance-security-scenarios.md`; these are the
architecture-level acceptance statements a build is checked against.

### 3.1 Business admin creates a standard user
**As a** business admin, **I can** open a Team/Users section for my business and create a new
user with an email, initial credential, and a role.
**Acceptance criteria:**
- The new user's business is always the creating admin's own business — never client-supplied.
- Role is restricted to `{business_admin, standard_user}`; `operator` is not selectable and is
  rejected server-side if forced in a raw request.
- The created user appears in the admin's user list after a full page reload (not just
  optimistic client state) — proves the write round-tripped through the server.
- The create response contains no password or password hash.
- Duplicate email (anywhere on the platform) is rejected with a non-enumerating error.

### 3.2 New standard user logs in and sees only their own business
**As a** newly created standard user, **I can** log in through the existing, unmodified login
screen and land in an app scoped to my business.
**Acceptance criteria:**
- Login uses the existing `POST /api/v1/login` → session flow, unmodified.
- Dashboard, Entities, and Plans show only the standard user's own business's data — row-for-row
  identical in scope to what a `business_admin` of the same business sees.
- A request naming a foreign business (e.g. `?business_id=<other>`) is denied or scoped away,
  never partially honored.

### 3.3 Standard user cannot open the Users-management screen
**As a** standard user, **day-to-day work is available to me but user management is not.**
**Acceptance criteria:**
- No Team/Users (or equivalent) nav entry renders for `role='standard_user'`.
- Every users-management endpoint (list/create/deactivate/remove) returns `403` for a standard
  user caller, including against their **own** business — capability is denied before tenancy is
  evaluated, so "it's my own business" is never a workaround.
- Direct navigation to the screen's URL never renders a working management UI.

### 3.4 Business admin cannot reach another business
**As a** business admin, **if I try to view or create users in a business that isn't mine, I am
refused.**
**Acceptance criteria:**
- `businessId` for every users-management action is always resolved from the caller's session,
  never accepted from client input.
- A request naming a foreign business is denied with `403` — never redirected to the caller's
  own business, never partially served.
- This applies symmetrically to list and create.
- Independently confirmed: the foreign business's user data never appears in the response body,
  and no row is written under the foreign business even when the call returns `403`.

### 3.5 Operator's Settings → LLM Provider still works
**As the** platform operator, **my existing Settings → LLM Provider screen is unaffected by this
change.**
**Acceptance criteria:**
- Settings nav entry still shown for operator only, exactly as today.
- LLM Provider configuration loads, saves, and persists across reload, unchanged.
- The screen shows no Team/Users content.
- Existing settings test suite continues to pass unmodified.

### 3.6 Business admin's Settings/Team experience is real
**As a** business admin, **my Settings entry leads to a working screen, not a missing tab.**
**Acceptance criteria:**
- Settings nav entry is shown for `business_admin` (today: absent entirely — the concrete gap
  this change closes).
- The screen renders real content — at minimum a working path into Team/Users — never a blank
  screen, a client-side error, or a `403`.
- The screen does not show LLM Provider controls.

### 3.7 Deactivation/removal takes effect
**As a** business admin, **once I deactivate or remove a user, their access does not effectively
continue.**
**Acceptance criteria:**
- New logins for a deactivated/removed user always fail immediately, with the same
  anti-enumerating error as a wrong password.
- The build makes an explicit, documented choice about already-live sessions for a
  deactivated/removed user: either (a) they stop working promptly via an active-user check, or
  (b) the residual window until natural cookie expiry is explicitly documented as an accepted
  risk. Silence on this choice — neither enforcing nor documenting — is not acceptable.
- A business can never be left with zero active business admins; any action that would cause
  that is refused, not silently allowed.

---

## 4. Security rules — restated as testable assertions

Each rule below is phrased so a reviewer can check pass/fail directly against a running system,
independent of implementation. These are non-negotiable; they restate PRD §4 and
`roles-permissions-matrix.md` §3 in assertion form.

1. **Deny-by-default tenancy.** For every users-management action: a caller with a resolvable
   own-business scope acts only within it; a caller with no resolvable scope and no explicit,
   authorized target is refused (`403`), never served a default or platform-wide result. An
   empty, malformed, or absent scope parameter never resolves to "all businesses" for anyone,
   operator included.
2. **No cross-business access.** A business admin (or standard user) can never read, list,
   create, deactivate, or remove a user under any `business_id` other than their own session's
   business — verified by: the response contains no data belonging to the foreign business, and
   no row is written or mutated under the foreign business, even when the call is refused.
3. **No privilege escalation to operator.** A business admin can never cause any user — new or
   existing — to hold the `operator` role, from any surface, under any payload shape. An attempt
   is rejected outright (`403`/`422`), never silently downgraded to a lesser role and never
   silently accepted.
4. **No self-elevation.** A standard user has no access to any role-assignment or
   user-management endpoint for any account, including their own — the capability check denies
   before any tenancy check runs.
5. **Passwords are always hashed.** No plaintext password is ever stored, logged, or returned in
   any response (create, login, or list) — verified by searching server logs and all response
   bodies for a known test plaintext and finding zero matches; the stored hash is never equal to
   or a reversible encoding of the plaintext.
6. **`SESSION_SECRET` is fail-closed in production.** The server refuses to start when
   `NODE_ENV=production` and `SESSION_SECRET` is unset; it starts normally in production with a
   real secret set, and in development without one set (documented local fallback, unchanged by
   this work). No new code path this change adds introduces a second secret or bypasses this
   check.
7. **Last-admin guardrail.** A business can never be left with zero active `business_admin`s as
   the result of any deactivate/remove/role-change action — the action is refused, not partially
   applied.
8. **Server-side enforcement, not UI hiding.** Every rule above holds when the corresponding
   endpoint is called directly (e.g. via `curl` with a valid session cookie), independent of
   which screen is rendered or what the client sends. Nav-link visibility is defense-in-depth
   only and is never the sole control for any rule in this list.

---

## 5. Non-goals / out of scope

- Redesigning how a business itself is created, or how a business's very first `business_admin`
  is provisioned — operator-only today, unchanged by this work.
- SSO/IdP integration, MFA, password-reset/forgot-password flows, or email-delivered invitations.
  "Invite" in this change means an admin-created initial credential, not an email/SMS-driven
  invite flow.
- Any change to the platform operator's capabilities, screens, or cross-business reach, or to the
  existing signed-cookie session mechanism / tenancy-scope resolver — both are reused as-is.
- A general-purpose roles/permissions builder (custom roles, granular per-screen toggles). Exactly
  three fixed roles, per §1.
- A fourth "viewer"/read-only role, or any finer-grained restriction on Entities/Goals/Plans
  beyond the single admin-vs-standard user-management carve-out in §2.
- Billing/seats/subscription limits on user count (constraint: $0 subscription engine — user
  count per business is unbounded by this change).
- Bulk user creation/import, or an operator-facing cross-business user roster (not required;
  must not be built speculatively — if it falls naturally out of the same surface, it must follow
  the same explicit-opt-in discipline the rest of the codebase uses, never a default).
- A full server-side session store / revocation list as a general capability — only the minimal
  mechanism (or documented trade-off) needed to make deactivation take effect promptly, per §3.7.
- Schema and API design — this document intentionally does not specify tables, columns, routes,
  or payload shapes. That is downstream design work, constrained by the database and config
  capability packs already in force for this app (numbered migrations only, no DDL outside them;
  config through the single `config` module; no new secret scheme).
- **This remains a single build agent, one PR.** The scope above is sized so it stays buildable
  in one pass: one new role, one new management surface, one new Settings experience, all layered
  on existing, unmodified auth/tenancy. If downstream design work finds this scope naturally
  wants to split into multiple agents or PRs, that is itself a signal to cut scope back to this
  spec, not to widen the build.

---

## 6. Open questions for downstream stages to resolve explicitly

None of these are security ambiguities — every rule in §4 is a hard requirement regardless of how
these are resolved. Each must get an explicit, documented answer from the build/design stage
rather than a silent default.

1. **"Remove" semantics.** Hard delete vs. permanent deactivation of a user row, given that
   `created_by`/`updated_by` audit columns elsewhere in the schema may reference a removed user's
   id. Whichever is chosen must not orphan or corrupt those references, and must never remove or
   transfer data belonging to another business.
2. **Deactivation vs. live-session window.** Given this app's stateless signed-cookie sessions
   (no server-side revocation list, 7-day TTL), does the build add a per-request active-user
   check on protected routes, or explicitly document the residual up-to-7-day session window as
   an accepted risk? Either is acceptable; not deciding is not.
3. **Where the last-admin guardrail is enforced.** At the deactivate/remove/role-edit endpoint
   only, or also surfaced as a pre-check in the UI? The server-side refusal is mandatory
   regardless; UI pre-checks are optional convenience.
4. **Initial-credential handoff mechanics.** Since email-delivered invites are explicitly out of
   scope (§5), how does an admin-set initial credential reach the new teammate in practice (e.g.
   shown once on the create-user response for the admin to relay manually)? This must never
   become a channel that logs or persistently displays the password (rule 5, §4).
5. **IA placement of Team/Users.** Whether the business admin's user-management surface lives
   under a "Settings" tab, a top-level "Team" nav entry, or both, is a UI-design decision — check
   `prototype/index.html`'s existing role-aware layout before treating this as unresolved; only
   escalate if the prototype itself is ambiguous or inconsistent with §1–§2 of this spec.
6. **Operator visibility into business rosters.** Whether an operator ever sees a cross-business
   view of users is explicitly not required by this change (§5); if a future need arises, it must
   follow the same explicit opt-in discipline (`business_ids=all`-style, never a default) used
   elsewhere in this codebase, and should be scoped as a separate follow-on, not folded in here.

---

**STATUS**

- **Proven:** Read, before writing this spec: `docs/product/prd-user-access-management.md`,
  `docs/specs/roles-permissions-matrix.md`, `docs/specs/acceptance-security-scenarios.md`,
  `docs/architecture/auth-session-architecture.md`, `docs/architecture/security-scope-isolation.md`. Read and verified
  against current code (not assumed from the prior docs' dates): `apps/server/src/auth.js` (confirmed
  `ROLES = ['operator', 'business_admin']`, no `standard_user` yet; confirmed session/actor shape
  and `iat`/`exp` handling), `apps/server/src/settings/auth.js` (confirmed `isOperator()` gate),
  `apps/web/src/app/AppShell.tsx:85` (confirmed the Settings nav link is rendered only for
  `role === 'operator'`), `apps/server/src/entities/users/` directory listing (confirmed only
  login/session/logout controller + password/repository exist, no create/list/deactivate
  surface), `db/migrations/` directory listing (confirmed `0006_users.sql` is the current `user`
  table migration, no later migration adds an active/deactivated column or a new role),
  `docs/architecture/security-scope-isolation.md` (confirmed the `resolveScopeBusinessId` deny-by-default
  contract this spec's §4 rule 1 restates), and confirmed `prototype/index.html` and related
  prototype files exist in the repo. Wrote `docs/specs/user-access-management-spec.md` covering roles
  and boundaries, the capability×role matrix, user stories with acceptance criteria, security
  rules as testable assertions, non-goals, and open questions.
- **Unproven:** No code was written or run in this task — this is an architecture scoping
  document only, consolidating prior product/RBAC/acceptance-scenario work into a single
  build-facing spec. No migration, endpoint, or screen for the new capability exists yet; the
  acceptance criteria in §3 and assertions in §4 are unverified requirements for whoever builds
  this, not observed results. This document's claims about current-code behavior (role list,
  nav gating, table schema, absence of a management surface) were confirmed by direct reading at
  the time of writing (2026-07-29), not by running the app.
- **Open questions:** See §6 — five implementation choices (remove semantics, session-revocation
  mechanism, last-admin guardrail enforcement point, initial-credential handoff, Team/Users IA
  placement) plus one explicitly-deferred scope question (operator cross-business roster
  visibility), all flagged for the build/design stage to resolve explicitly rather than default
  silently. None are security ambiguities — §4's rules apply regardless of how these resolve.
