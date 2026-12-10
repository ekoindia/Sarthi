# PRD — Change B: Team Management Screen + Role-Aware Settings

**Owner:** Product · **Status:** Draft for build approval · **Date:** 2026-07-29
**Type:** UI-only change on top of an already-built, already-live backend. One concern,
one short build session, single agent.

**Reads against (do not redesign, only cite):**
[`docs/specs/api-authz-users.md`](../specs/api-authz-users.md) (the four endpoints, live),
[`docs/architecture/data-model-users.md`](../architecture/data-model-users.md) (schema, live),
[`docs/specs/roles-permissions-matrix.md`](../specs/roles-permissions-matrix.md) (capability matrix,
rows A10–A15), [`docs/product/changes/DESIGN-CHANGE.md`](changes/DESIGN-CHANGE.md) (detailed screen/visual spec —
this PRD states *what* and *why*; DESIGN-CHANGE states *pixel-level how*, use it during
build for markup/CSS/component choices).

---

## 0. Grounding — confirmed live in the repo before writing this

| Fact | Where |
|---|---|
| Backend (Change A) is **built and merged**, not just designed: `adminAuth.js`, `adminController.js`, `repository.js` (list/create/patch) all exist; `ROLES = ['operator','business_admin','standard_user']` | `apps/server/src/entities/users/*`, `apps/server/src/auth.js:16` |
| Four live routes under `/api/v1/users`, mounted before the generic API fallback | `apps/server/src/entities/users/http.js` |
| Today's nav/routes: `/dashboard`, `/entities`, `/plans`, `/settings` (Settings link rendered **only** `role === 'operator'`) | `apps/web/src/app/AppShell.tsx:85-89` |
| Settings screen today is a hard operator gate — anyone else gets a static "Only a Platform Operator…" message, no sub-navigation | `apps/web/src/features/settings/SettingsApp.tsx:26-40` |
| **Frontend role type does not yet know about `standard_user`**: `ShellRole = 'operator' \| 'business_admin'` | `apps/web/src/app/session.ts:17` |
| No frontend code anywhere calls `/api/v1/users` yet — this change is the first consumer | confirmed by repo search |

**Net:** the backend needs zero changes. The frontend needs (a) a widened role type so a
`standard_user` session is representable at all, (b) a new Team surface calling the four
live endpoints, and (c) Settings made role-aware instead of operator-only.

**Naming:** the requirement calls the non-admin role "business_user"; every already-approved
backend doc uses the literal `standard_user`. This PRD follows the shipped backend literal
(`standard_user`) — the UI must never invent a second name for the same enum value.

---

## 1. Roles (unchanged from the live backend)

| Role | Tenancy | Sees Team? | Sees Settings? |
|---|---|---|---|
| `operator` | cross-business, `businessId: null` | No | Yes → LLM Provider (unchanged) |
| `business_admin` | pinned to one business | **Yes** | Yes → Team (new) |
| `standard_user` | pinned to one business | **No** | **No nav link at all** |

---

## 2. What this change adds

### 2.1 Team section (new)

- Lives **inside Settings** as a role-owned section, not a new top-level nav item (keeps
  the top nav at four items; matches the "Settings-tab-per-role" rule already codified in
  `roles-permissions-matrix.md` §4). Reached at `/settings` for a `business_admin`.
- Visible only when `role === 'business_admin'`. A `standard_user` gets no Settings nav
  link at all — not a hidden route, not a 403 page; the link is simply absent, identical
  in spirit to today's operator-only gate.
- Screen shows: list of the caller's business's users (email, role, status, added date,
  last active), a search/filter toolbar, a "+ Add user" action, and a per-row
  Deactivate/Reactivate action. Full component-level spec: `DESIGN-CHANGE.md` §3.2–§3.7.
- Add-user is a form (email + role picker: Standard user / Business admin only — never
  `operator`) that calls create, then shows the list refreshed with the new row.
- Deactivate/Reactivate is a confirm step before calling the PATCH endpoint; the
  currently-signed-in admin's own row has no self-deactivate control, and the last active
  admin's Deactivate is blocked (client-side hint) since the server enforces this guardrail
  regardless (`409 last_admin`).

### 2.2 Role-aware Settings (changed)

- **Operator:** unchanged. Same nav gate, same LLM Provider screen, same behavior. Zero
  regression risk — this change does not touch `settings/auth.js`'s server gate or the
  provider controls; at most a visual reskin onto existing design tokens (`DESIGN-CHANGE.md`
  §4), optional and separable from the functional requirement.
- **Business admin:** Settings nav link now renders (it does not today), landing on the
  Team section (§2.1). No LLM Provider controls are ever shown or reachable for this role.
- **Standard user:** no Settings nav link. Never a shown-but-empty or shown-but-403 tab.

This satisfies the constraint literally: never a silently-missing tab. Every role either
has a nav link with a working screen behind it, or has no nav link.

---

## 3. Exact API mapping (UI calls these; nothing else; no new backend work)

| UI action | Method | Endpoint | Request body | Auth required (server-enforced already) |
|---|---|---|---|---|
| Load Team list | `GET` | `/api/v1/users` | — | `business_admin`, own business only (`req.auth.businessId`, never a query param) |
| Create user | `POST` | `/api/v1/users` | `{ email, role, password }`, `role ∈ {business_admin, standard_user}` | `business_admin`; `business_id` is never sent by the client — server always uses the caller's own |
| Deactivate user | `PATCH` | `/api/v1/users/:id` | `{ status: "deactivated" }` | `business_admin`, target must resolve inside caller's own business (server 404s a foreign id) |
| Reactivate user | `PATCH` | `/api/v1/users/:id` | `{ status: "active" }` | same as deactivate |

Response/error shapes (fields, status codes, the `409 last_admin` and non-enumerating `409`
on duplicate email) are exactly as specified in `docs/specs/api-authz-users.md` §1 — the UI
renders what the API returns, it does not reshape or re-validate authorization decisions.

---

## 4. Tenancy/role rules the UI must respect (mirrors, never relaxes, the API)

1. **Never send a `business_id`.** The UI has no field, param, or hidden input for
   business scope on any of the four calls above — scope is always implicit from the
   session cookie, exactly as the server already enforces (`api-authz-users.md` §2.2 step 4).
2. **Never offer `operator` as a creatable role.** The Add-user role picker has exactly two
   options (`business_admin`, `standard_user`) — this is UI-side defense-in-depth on top of
   the server's own allowlist (`adminAuth.js#assignableRoles`), not a substitute for it.
3. **Render server 403/404 as-is, don't paper over them.** If a call somehow returns 403
   (e.g. a stale session) or 404 (foreign/unknown id), show the error — never retry with a
   different scope or silently drop the row.
4. **Role-gate is UI-only defense-in-depth.** The actual authorization is server-side
   (unchanged). Hiding the Team nav link for `standard_user` and the LLM Provider controls
   for `business_admin` is a UX/consistency requirement, not the security control.
5. **`ShellRole` must be widened** from `'operator' | 'business_admin'` to include
   `'standard_user'` (`apps/web/src/app/session.ts:17`) so a standard user's session is
   representable and every nav-gating `if (role === …)` check has a real branch for it,
   instead of falling through unhandled.

---

## 5. Screens (summary — see DESIGN-CHANGE.md for full spec)

| Screen | Route | Who | New/Changed |
|---|---|---|---|
| Settings shell | `/settings` | operator, business_admin | Changed — becomes role-aware; renders the one section the role owns |
| LLM Provider | `/settings` (operator) | operator only | Unchanged behavior; optional visual-only reskin |
| Team — user list | `/settings` (business_admin) | business_admin only | New |
| Add user (drawer/form) | within Team | business_admin only | New |
| Deactivate/Reactivate confirm | within Team | business_admin only | New |
| (no Settings nav link) | — | standard_user | New negative case — must verify absence |

---

## 6. User journeys to verify live (acceptance criteria)

**J1 — Admin creates a user, sees it appear.**
Log in as a `business_admin` → open Settings → Team renders the caller's business's
existing users → click "+ Add user" → enter email + pick role (default Standard user) →
submit → `POST /api/v1/users` returns `201` → drawer/form closes (or shows credential
handoff per `DESIGN-CHANGE.md` §3.4) → the list re-fetches and the new row appears with
status Active.

**J2 — New user logs in, cannot see Team, sees only their own business's data.**
Log in as the just-created user → Settings nav link is **absent** (not present, not a 403
page) → Dashboard/Entities/Plans show only that user's own business's data (unchanged
existing scoping, already enforced by every other entity's API — this change does not
touch it) → confirm no route (typed directly, e.g. `/settings`) exposes Team content or an
LLM Provider control.

**J3 — Operator logs in, Settings → LLM Provider still works.**
Log in as `operator` → Settings nav link renders (unchanged) → LLM Provider screen loads,
shows current provider status, and a provider change still saves successfully — i.e. no
regression from this change touching the shared Settings shell.

**J4 (regression guard, run alongside J1–J3) — cross-tenancy is never visible.**
As a `business_admin` for Business A, confirm the Team list never includes a user from
another business (server already scopes this; the UI must not, e.g., merge in a cached
list from a prior session/business or expose any filter that widens scope beyond "own
business").

---

## 7. Out of scope (explicitly — no backend/API work of any kind)

- **No new or modified backend endpoint, controller, repository query, or migration.**
  The four endpoints in §3 are consumed as-is.
- No role-change endpoint (`PATCH .../:id { role }`) — not built by Change A, not added here.
- No hard-delete/remove endpoint — deactivate is the only removal mechanism, unchanged.
- No email-invite flow, password-reset/forgot-password, SSO/MFA screens, bulk/CSV user
  import, self-service signup, or a user-detail page.
- No audit-log UI.
- No operator-facing cross-business user roster (operator's Settings stays LLM-Provider-only).
- No change to `SESSION_SECRET` handling, cookie/session mechanics, or any other entity's
  (Businesses, Goals, Plans, etc.) authorization code — only the Settings/Team surface and
  the shared `ShellRole` type are touched.
- No subscription/billing engine — constraint is $0, no such surface exists or is added.
- Visual reskin of the existing LLM Provider card onto shared design tokens
  (`DESIGN-CHANGE.md` §4) is a **recommended, separable** nice-to-have, not a required
  deliverable of this PRD — functional parity for the operator is the requirement; pixels
  are optional.

---

## 8. Definition of done

- [ ] `business_admin` sees Settings → Team; lists, creates, and deactivates/reactivates
      users via the four live endpoints; new users appear without a page reload beyond the
      in-screen refetch.
- [ ] `standard_user` has no Settings nav link, on any screen, at any route.
- [ ] `operator`'s Settings → LLM Provider is unchanged in behavior (functional parity;
      reskin optional).
- [ ] `ShellRole` (and any other frontend type/union enumerating roles) includes
      `standard_user`.
- [ ] J1–J4 above run against the real running app (not just unit tests) before this is
      called done.
- [ ] No file under `apps/server/src/` is modified by this change.

---

## 9. Open questions (non-blocking, flagged for the build agent)

1. Team-in-Settings vs. a top-level "Team" nav item — this PRD follows `DESIGN-CHANGE.md`'s
   choice (in-Settings) to keep the nav at four items; flip is low-cost if reviewers prefer
   a dedicated nav entry.
2. Whether the one-time initial-password/credential-handoff UI (`DESIGN-CHANGE.md` §3.4) is
   in scope for this build session or a fast-follow — the create endpoint requires a
   `password` field today (§3), so *some* way to set/communicate it is required; the
   handoff-screen polish is not.
3. LLM Provider visual reskin (§7) — recommended, explicitly descopable without affecting
   Definition of Done.

---

**STATUS**

- **Proven (read/confirmed live, this session):** `apps/server/src/entities/users/{http,adminAuth,adminController,repository}.js`
  and `apps/server/src/auth.js` (backend for Change A is built and live, not just designed);
  `apps/web/src/app/AppShell.tsx` and `apps/web/src/app/session.ts` (today's nav is operator-only for
  Settings, `ShellRole` does not yet include `standard_user`); `apps/web/src/features/settings/SettingsApp.tsx`
  (today's hard operator-only gate, no sub-navigation exists); `docs/specs/api-authz-users.md`,
  `docs/architecture/data-model-users.md`, `docs/specs/roles-permissions-matrix.md`, `docs/product/changes/DESIGN-CHANGE.md`
  (product/security/design truth this PRD builds on, cross-checked for consistency).
- **Unproven:** no UI code was written in this session — this is a PRD only. J1–J4 have not
  been run against a live app because the Team/role-aware-Settings frontend does not exist
  yet; they are the acceptance script for the build session that follows this PRD.
- **Open questions:** see §9.
