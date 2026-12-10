# Roles & Permissions Matrix — goal-based-agents

**Owner:** Product/Access-control · **Status:** Draft v1, source of truth for build + security review
**Date:** 2026-07-29
**Builds on:** [`docs/product/prd-user-access-management.md`](../product/prd-user-access-management.md) (product rules),
[`docs/architecture/security-scope-isolation.md`](../architecture/security-scope-isolation.md) (`resolveScopeBusinessId` contract),
[`docs/architecture/auth-session-architecture.md`](../architecture/auth-session-architecture.md) (actor shape, session mechanics).

**What this document is.** A row-per-action capability matrix for every guarded action in
the app, cross-checked against the live code. Columns marked *(code today)* reflect what
`git` HEAD actually enforces as of this date; columns marked *(per PRD, to build)* reflect
what the user-access-management change specifies and a reviewer must find implemented
before merge. Nothing here is invented beyond the PRD — where the PRD leaves an
implementation choice open (§8 of the PRD), this doc states the deny-by-default floor that
choice must respect, not a specific mechanism.

**Actor shape (unchanged):** `req.auth = { role, businessId, userId }`, attached by
`apps/server/src/auth.js` `attachAuth`/`resolveActor` before any router runs. `role` today is
`'operator' | 'business_admin'` (`ROLES` in `auth.js`); this PRD adds `'standard_user'`.

---

## 1. Roles

| Role | Tenancy | Status |
|---|---|---|
| **Platform Operator** (`operator`) | Cross-business; `businessId: null` at session-mint — membership of *nothing* by default, not "all" ([`security-scope-isolation.md`](../architecture/security-scope-isolation.md) §2) | Exists today, unchanged |
| **Business Admin** (`business_admin`) | Exactly one business, pinned to `actor.businessId` from the stored `user` row at login | Exists today, extended (user-management capability) |
| **Standard User** (`standard_user`) | Exactly one business, pinned identically to `business_admin` | New — to build |

---

## 2. Capability matrix

Legend: ✅ allowed · ❌ denied · **scope** = own-business-only unless stated otherwise.
"Deny fallback" = what happens when scope is absent/ambiguous for that caller — must
always resolve to a `403`, never a platform-wide result.

| # | Action | Route / entry point | Operator | Business Admin | Standard User | Tenancy scope | Deny-by-default fallback |
|---|---|---|---|---|---|---|---|
| A1 | Login | `POST /api/v1/login` | ✅ | ✅ | ✅ | N/A — pre-auth; role/businessId come only from the `user` row, never request body | Unknown email / wrong password / deactivated user → identical `401 invalid_credentials` (anti-enumeration, §4.3 PRD) |
| A2 | Read own session | `GET /api/v1/session` | ✅ | ✅ | ✅ | Self only | No/invalid/expired cookie → `200 { actor: null }` (never 401 on this route) |
| A3 | Logout | `POST /api/v1/logout` | ✅ | ✅ | ✅ | Self only | Always succeeds (cookie clear); no error case |
| A4 | View Dashboard | `apps/web/src/features/dashboard` + underlying entity/agent reads | ✅ cross-business, pivotable | ✅ own business | ✅ own business | Own-business-only for both business roles; operator explicit/all per existing pattern | Absent scope for operator on an underlying read → `403 business_scope_required`, never all businesses |
| A5 | Entity CRUD — Business | `/api/v1/businesses*` | ✅ full CRUD, any business | ✅ read/limited-PATCH **own only** (`ADMIN_PATCHABLE_FIELDS`, non-identity fields) | ✅ same as business_admin (PRD §3.4 — identical read/write surface to admin outside user-mgmt) | own-business-only for both business roles | `canReadId` false for any id ≠ `auth.businessId` → treated as not-found, existence not confirmed |
| A6 | Entity CRUD — Micro-entrepreneurs, Products/Activities, Goals, Achievements | `/api/v1/micro-entrepreneurs*`, `/api/v1/goals*`, etc. | ✅ cross-business (explicit `business_id`/`business_ids=all`, never implicit) | ✅ own business only | ✅ own business only (identical to business_admin) | own-business-only for both business roles | `resolveListBusinessScope`/`resolveWriteBusinessId` → `error: 'missing'` on ambiguity → `403`, never unscoped list |
| A7 | Plan CRUD — Agent Plan (`plan`, `sweep`), Review/Acknowledge, Nudge-the-Agent feedback | `POST /api/v1/agent/plan`, `/sweep`, agent-plans/agent-feedback controllers | ✅ cross-business, explicit `businessId` required — never implicit "all" | ✅ own business only, pinned | ✅ own business only, pinned (identical to business_admin) | own-business-only for both business roles | `resolveScopeBusinessId` rules (a)–(d): unauthorized cross-business → throws `403 forbidden`; absent scope for operator → throws `403 business_scope_required`, never the `.all()` load |
| A8 | Daily Plan Export | `GET /api/v1/agent/daily-export` | ✅ explicit `businessId` only | ✅ own business only | ✅ own business only | own-business-only for both business roles | Same as A7 — no more `scope: 'platform'` branch (removed per `security-scope-isolation.md` §4.1) |
| A9 | Bulk upload (entities CSV/XLSX) | `apps/server/src/bulk/*` | ✅ explicit `business_ref` column required | ✅ own business only, implicit from session | ✅ own business only (identical to business_admin) | own-business-only for both business roles | Row/business mismatch rejected per-row, never silently reassigned |
| A10 | Settings → LLM Provider (view + edit) | `apps/server/src/settings/*`, `apps/web/src/features/settings` | ✅ operator-only | ❌ `403` (`settings/auth.js` `isOperator()`) | ❌ `403` | Platform infra — not per-business, no business scope applies | Any non-operator caller → `403`; nav link not rendered for non-operator (`AppShell.tsx`) |
| A11 | **Settings/Team → Users: list users** *(to build)* | new users-management list endpoint | ❌ not required by PRD; if added, must follow explicit opt-in list pattern, never default-all (PRD §3.5 out-of-scope note) | ✅ **own business only** | ❌ `403` | `businessId` always `req.auth.businessId`, never client input | Query must resolve a concrete `businessId` before touching DB; structurally incapable of a cross-business/platform-wide query (PRD §4.1) |
| A12 | **Users: invite/create user** *(to build)* | new users-management create endpoint | ❌ not part of this surface (operator still provisions first admin via existing, unaffected path) | ✅ **own business only** | ❌ `403` | `business_id` on the new row = `req.auth.businessId` — never a client-supplied `businessId` | A foreign `businessId` in the payload → `403 forbidden`, never silently redirected to caller's own business |
| A13 | **Users: assign/select role on create** *(to build)* | same create endpoint, `role` field | N/A | ✅ **only `{business_admin, standard_user}`** — `operator` is never a selectable value from this surface | ❌ no access to this endpoint at all | N/A | Server-side allowlist constructed by the handler itself; `role: "operator"` from a `business_admin` session → `403`/`422`, never silently downgraded or accepted |
| A14 | **Users: deactivate / remove user** *(to build)* | new users-management deactivate/remove endpoint | ❌ not part of this surface | ✅ **own business only**, including other admins in that business | ❌ `403` | own-business-only, `req.auth.businessId` pinned | Must refuse (block, fail closed) any action that would leave the business with zero active `business_admin`s (PRD §3.2 guardrail) |
| A15 | **Users: view/list another business's roster** | same list endpoint, foreign `businessId` | N/A (no default cross-business view exists) | ❌ `403 forbidden` | ❌ `403` | Explicitly denied, symmetric with A11/A12 | Never redirected/partially served — hard `403` (PRD §3.5) |

---

## 3. Escalation guards (explicit call-outs)

| Guard | Rule | Enforcement point |
|---|---|---|
| **No operator grant** | A `business_admin` can never assign `role: 'operator'` to any user, on create or any future role-edit. | Server-side allowlist in the users-management handler (`{business_admin, standard_user}` only) — **not** merely an omitted UI option. A request naming `operator` from a `business_admin` session is rejected `403`/`422`. |
| **No cross-business user access** | A `business_admin` can never list, create, deactivate, or remove a user under a `business_id` other than `req.auth.businessId`. | `businessId` is resolved server-side from the session on every users-management request; a foreign id in the payload/query/path is rejected before any DB write/read, never redirected to the caller's own business. |
| **No self-elevation by standard user** | A `standard_user` has no access to any role-assignment or user-management endpoint — not even to view/edit their own role. | Capability check (role === `business_admin`) runs and denies **before** any tenancy check — a `standard_user` gets `403` regardless of whether the target business is their own. |
| **Last-admin guardrail** (product rule, fail-closed) | A business must always retain ≥1 active `business_admin`. Deactivate/remove/role-downgrade that would leave zero is refused. | Enforced server-side at the deactivate/remove/role-edit endpoint itself, independent of any UI pre-check. |
| **Deny-by-default on absent scope** | An absent/empty/ambiguous `businessId` never resolves to "all businesses," for any action in this table. | `resolveScopeBusinessId`-equivalent gate per resource: present+member → allow; present+not-member → `403 forbidden`; absent+pinned (business role) → scope to own business; absent+unpinned (operator, no explicit target) → `403 business_scope_required`. |

---

## 4. Settings-tab-per-role (no silently-missing tab)

| Role | Settings nav entry | Behind it |
|---|---|---|
| Operator | Shown | LLM Provider config (A10) — unchanged |
| Business Admin | Shown *(to build)* | Team/Users management (A11–A14) — a real, working screen; must **not** expose LLM Provider controls |
| Standard User | **Not shown** | Nothing to configure at this layer — deliberate absence, not a hidden-but-reachable 403 |

Rule for every role: either a shown tab with a working screen behind it, or no tab at all — never a shown tab that 403s or renders empty.

---

## 5. Enforcement-point cross-reference

What a developer/security reviewer checks for each row — **server-side authorization is
the control; UI hiding (nav visibility, disabled buttons) is defense-in-depth only** and
must never be the only gate.

| Matrix row(s) | Enforcement point to check | Existing pattern to mirror |
|---|---|---|
| A1–A3 | `apps/server/src/auth.js` (`createSession`, `resolveActor`, `attachAuth`), `entities/users/controller.js` | Already correct — role/businessId sourced only from the `user` row |
| A4 | Whatever underlying entity/agent reads the dashboard composes — no dashboard-specific gate; scope enforced at the data layer (A5–A8) | N/A — role-agnostic screen, scope inherited |
| A5 | `apps/server/src/entities/businesses/auth.js` (`isOperator`, `isAdminOwn`, `canReadId`, `patchFieldAllowList`) | Existing |
| A6 | `apps/server/src/entities/{goals,microEntrepreneurs,productsActivities,achievements}/auth.js` (`resolveWriteBusinessId`, `resolveListBusinessScope`, `canAccess`) | Existing |
| A7–A8 | `apps/server/src/agent/router.js` (`resolveScopeBusinessId`) | Existing, per `security-scope-isolation.md` §3 |
| A9 | `apps/server/src/bulk/*` — per-row business validation | Existing |
| A10 | `apps/server/src/settings/auth.js` (`isOperator`) | Existing |
| A11–A15 | **New** `apps/server/src/entities/users/auth.js`-style gate *(to build)*, mirroring `entities/businesses/auth.js`/`settings/auth.js` exactly: a dedicated, testable module checked on every request to the users-management resource, independent of client input or which screen is rendered | Pattern to reuse, not invent — PRD §4.5 |
| A13 escalation guard | Role-allowlist constructed inside the create/role-edit handler itself | New, but same "server constructs the allowlist" discipline as `patchFieldAllowList` in A5 |
| A14 last-admin guardrail | Deactivate/remove/role-edit handler — a count query (`active business_admin` rows for the business) before committing the mutation | New |
| All rows | `req.auth` presence check (401 floor) | `attachAuth` in `apps/server/src/auth.js`, already the failure-closed floor for every route |
| A11–A15 nav visibility (defense-in-depth only) | `apps/web/src/app/AppShell.tsx` — nav entry rendered only for `role === 'business_admin'` | Mirrors existing `resolved.role === 'operator'` gate for Settings today |

---

## 6. Notes on rows not yet built

Rows A11–A15 describe the **required** contract per the PRD; as of this document's date
no code implements them (`apps/server/src/auth.js` `ROLES` still lists only `operator` and
`business_admin`; `entities/users/` contains only the login/session/logout controller —
confirmed by reading current HEAD). This matrix is the acceptance contract those rows must
satisfy once built, and the checklist a security reviewer runs against the diff.

---

**STATUS**

- **Proven:** Read, before writing this matrix: `docs/product/prd-user-access-management.md`,
  `docs/architecture/security-scope-isolation.md`, `docs/architecture/auth-session-architecture.md`,
  `docs/specs/product-ia.md`. Read live code: `apps/server/src/auth.js` (confirmed `ROLES =
  ['operator','business_admin']`, no `standard_user` yet), `apps/server/src/entities/users/`
  (confirmed only login/session/logout controller exists — no create/list/deactivate),
  `apps/server/src/entities/{goals,businesses}/auth.js` (confirmed the `isOperator`/`isAdminOwn`
  /`canAccess` pattern), `apps/server/src/settings/auth.js` (confirmed operator-only gate),
  `apps/server/src/agent/router.js` (confirmed `plan`/`sweep`/`daily-export` routes and the
  `resolveScopeBusinessId` deny-by-default rules), `db/migrations/0006_users.sql` (confirmed
  schema, no active/deactivated column yet), `apps/web/src/app/AppShell.tsx` (confirmed Settings
  nav is operator-only today). Wrote `docs/specs/roles-permissions-matrix.md`.
- **Unproven:** No code was written or run in this task. Rows A11–A15 (user-management
  actions) describe the required contract per the PRD, not verified-live behavior — that
  new surface does not exist in the codebase as of this date, so it cannot yet be
  demonstrated to satisfy this matrix; it is the checklist for whoever builds it.
- **Open questions:** Same as `docs/product/prd-user-access-management.md` §8 (remove semantics,
  deactivation-vs-live-session window, exact enforcement point for the last-admin
  guardrail, initial-credential handoff) — none of these are security ambiguities in this
  matrix; all rows in §2–§3 are stated as hard requirements regardless of how those
  implementation choices are resolved.
