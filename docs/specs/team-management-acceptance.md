# Acceptance Criteria — Change B: Team Management + Role-Aware Settings

**Owner:** QA · **Status:** Ready for build verification · **Date:** 2026-07-29
**Verified by:** the single build agent, **live against the running app** — not unit tests,
not a design review. Every criterion below must be observed in the browser (or via the
same HTTP calls the UI makes) with a plain pass/fail outcome.

**Maps 1:1 to:** `docs/product/team-management-prd.md` §6 (J1–J4) and Definition of Done (§8);
role/tenancy rules cross-checked against `docs/specs/roles-permissions-matrix.md` rows A10–A15
and `docs/specs/api-authz-users.md` §1–§3.

**Naming note:** the requirement text says "business_user" — the shipped backend/DB enum
and every existing doc use the literal `standard_user`. There is one role, not two; this
doc uses `standard_user` throughout and flags anywhere the UI must not invent the other
name.

---

## 1. Role visibility matrix (check first, before running journeys)

| Role | Team visible? | Settings — what renders |
|---|---|---|
| `business_admin` | **Yes** — sees own business's users | Settings nav link renders → **Team** section (list/create/deactivate/reactivate) |
| `operator` | **No** | Settings nav link renders → **LLM Provider** (unchanged, functional parity required) |
| `standard_user` (business_user) | **No** — no Team screen, no Settings nav link at all (not hidden-but-reachable, not a 403 page — link absent) | No Settings nav link, on any screen, at any route |

**Pass:** for each role, log in and confirm the nav bar matches this table exactly (item
present/absent) before doing anything else.
**Fail:** any role sees a nav link that leads to an empty screen, a 403 page, or a link
that isn't in this table (e.g. a `standard_user` with a visible-but-broken Settings link).

---

## 2. Journey J1 — business_admin manages Team

**Given** a `business_admin` session for a business with at least one existing user (e.g. `biz_acme`)
**When** the admin logs in and opens Settings
**Then** the Team section renders and lists only `biz_acme`'s users (email, role, status) — no user from another business appears.

**Given** the Team list is open
**When** the admin clicks "+ Add user", enters an email + password + picks a role (`standard_user` or `business_admin` only — `operator` is not offered as an option)
**Then** submit calls `POST /api/v1/users`, returns `201`, and the new user appears in the list with status **Active** without a full page reload (in-screen refetch is sufficient).

**Given** the new row is in the list
**When** the admin clicks Deactivate on that row and confirms
**Then** `PATCH /api/v1/users/:id { status: "deactivated" }` returns `200` and the row's status updates to **Deactivated** in the list without reload.

**Given** a Deactivated row
**When** the admin clicks Reactivate
**Then** the row returns to **Active** in the list.

**Pass:** all four steps observed exactly as above, in order, on the live app.
**Fail:** new user does not appear after create; status does not update after
deactivate/reactivate; any step requires a manual browser refresh to reflect state;
`operator` appears as a selectable role in Add-user.

---

## 3. Journey J2 — new user has no Team access, sees only their own business's data

**Given** the user created in J1 (role `standard_user`)
**When** they log in with the credentials set at creation
**Then** there is no Settings nav link anywhere in the shell.

**Given** that same logged-in session
**When** they navigate to Dashboard / Entities / Plans
**Then** they see only their own business's data (the same scoping every other entity API already enforces — this change must not alter it).

**Given** that same logged-in session
**When** they type `/settings` directly into the address bar
**Then** no Team content and no LLM Provider control is exposed — either the route redirects/renders nothing reachable, or shows no nav entry to have gotten there; there is no route that leaks either screen to this role.

**Pass:** no Settings link, no Team content or LLM control reachable by direct URL, and all data screens show only this user's own business.
**Fail:** Settings link present (even if it 403s), Team or LLM Provider content renders at `/settings` for this role, or any data screen shows another business's rows.

---

## 4. Journey J3 — operator regression check (LLM Provider unchanged)

**Given** an `operator` session
**When** they log in and open Settings
**Then** the Settings nav link renders (as it does today) and the LLM Provider screen loads, showing current provider status — identical behavior to before this change.

**Given** the LLM Provider screen is open
**When** the operator changes the provider setting and saves
**Then** the save succeeds (same response/behavior as pre-change) and the new provider status persists on reload.

**Pass:** LLM Provider renders, shows live status, accepts and persists a change — no visible regression from the shared Settings shell now being role-aware.
**Fail:** LLM Provider screen fails to load, shows stale/incorrect status, save errors or silently no-ops, or any Team/business-admin content leaks into the operator's Settings view.

This is a **regression check**, not a new feature test — the bar is "behaves exactly as
it did before Change B," run live, not inferred from the diff.

---

## 5. Tenancy checks (run alongside J1–J3, not a separate pass)

| # | Check | Given/When/Then |
|---|---|---|
| T1 | Admin cannot see other businesses' users | **Given** a `business_admin` for Business A and at least one user known to exist in Business B **When** the admin opens Team **Then** no Business-B user ever appears in the list, in any filter/search state, and no client-side control (query param, filter toggle) can widen the list beyond Business A. |
| T2 | Deactivate reflects in the list immediately | **Given** an active user in the caller's business **When** the admin deactivates them **Then** the list shows the row as Deactivated without a manual reload (covered functionally in J1, restated here as its own checkpoint since it's the tenancy-adjacent "state must reflect truth" requirement). |
| T3 | No business_id ever sent by the client | **Given** the Team screen's network calls (create/list/deactivate/reactivate) **When** inspected (devtools network tab) **Then** none of the four requests include a `business_id`/`businessId` field or query param — scope is implicit from the session cookie only. |
| T4 | Server errors rendered as-is | **Given** a call that returns `403` (e.g. stale session) or `404` (foreign/unknown id) **When** it occurs **Then** the UI shows the error and does not retry with a different scope, silently drop the row, or fall back to an unfiltered list. |
| T5 | Last-admin guardrail is visible, not just server-enforced | **Given** a business with exactly one active `business_admin` **When** that admin's own row is considered for deactivation **Then** the UI does not offer a working Deactivate control that would succeed — the server's `409 last_admin` must not be masked as a silent no-op; either the control is disabled with a hint, or the error is shown plainly if attempted. |

**Pass:** all five checks hold on the live app for at least two distinct businesses.
**Fail:** any cross-business row appears anywhere in Team (T1 is the single highest-severity
fail condition in this document — treat any violation as a blocking bug regardless of
other passes).

---

## 6. Definition of done (build agent self-check before calling this complete)

- [ ] Role visibility matrix (§1) matches on all three roles.
- [ ] J1 (§2), J2 (§3), J3 (§4) all pass live.
- [ ] T1–T5 (§5) all pass live, across ≥2 businesses.
- [ ] `ShellRole` (or equivalent frontend type) includes `standard_user` — no role silently
      falls through an unhandled branch.
- [ ] No file under `apps/server/src/` was modified (UI-only change, per PRD §7).

**Overall pass condition:** every box above checked, run against the live app in this
session. A partial pass (e.g. J1–J3 pass but T1 fails) is a **fail** — cross-tenancy leakage
blocks sign-off regardless of how many other criteria pass.
