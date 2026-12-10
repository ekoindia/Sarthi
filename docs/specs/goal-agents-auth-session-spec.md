# Auth / Session Behavior Spec — Login, Session, Logout, Login Screen

**Owner:** Product, Eko Bharat Ventures
**Status:** Draft v1
**Date:** 2026-07-28
**Type:** Behavior spec (product altitude) — **not an implementation.** Defines what the
system must do, observably, from a user's and a caller's point of view. How it's built is
already designed in `docs/architecture/auth-session-architecture.md` (server design) and
`docs/specs/auth-api-contract.md` (wire contract); this document is the acceptance-level
companion those two implement against, and `docs/architecture/frontend-session-integration.md` is the
equivalent for the login screen and `AppShell`. Builds on
`docs/product/goal-agents-auth-product-brief.md`.

**Read for this spec:** `docs/product/goal-agents-auth-product-brief.md`,
`docs/architecture/auth-session-architecture.md`, `docs/specs/auth-api-contract.md`,
`docs/architecture/frontend-session-integration.md`, `docs/architecture/security-scope-isolation.md`; directly read
`apps/server/src/agent/router.js` (`resolveScopeBusinessId`), `apps/web/src/app/session.ts`
(`useShellSession`, `DEFAULT_SESSION`), `apps/web/src/app/AppShell.tsx`, and
`prototype/login.html` (the drawn login/redirect/shell/sign-out screens).

**Constraint carried unchanged:** reasoning stays on the subscription engine —
`claude_cli` remains the default non-local path, `localComposer.js` stays reachable only
via the explicit `offline` selection. Nothing in this spec touches the planning/reasoning
path.

---

## 0. The contract this spec assumes (do not re-derive, do not relax)

Every rule below is written against one existing, unchanged access-check:
`resolveScopeBusinessId(actor, requested)` in `apps/server/src/agent/router.js`, and the
equivalent per-entity checks in `entities/*/auth.js`. They read exactly two fields off the
session actor — `role` (`'operator' | 'business_admin'`) and `businessId` (`null` for
operator, a pinned string for business_admin) — plus `userId` for audit columns. This spec
does not introduce a new actor shape; it specifies the user-facing behavior of the flows
that populate and consume that exact shape.

---

## 1. Login flow

### 1.1 Inputs

A login screen submission (see §4) sends **exactly two fields** — `email` and `password`
— and nothing else. In particular, the client never sends `role` or `businessId`, and the
server never reads them from the request even if a stale client sends them. Role and
business are properties of the **stored account**, never of the caller's claim.

### 1.2 Success behavior

On a match against a stored account:

- The system establishes a signed session that carries exactly the actor shape the
  tenancy check already consumes: **`role`**, **`businessId`**, **`userId`** — sourced
  only from that account's stored row, never from the request body.
  - `business_admin` accounts always carry a non-null, pinned `businessId` — the one
    business they belong to. This pin is set once, at account creation (via the seed data
    workstream), and a login never lets the user choose or override it.
  - `operator` accounts always carry `businessId: null` — platform-wide by role, but with
    **no implicit business scope** (see §5).
- The caller is signed in: subsequent requests are recognized as this actor until logout
  or session expiry, with no need to re-submit credentials.
- The user lands in the application shell, scoped to their real identity — not a
  hard-coded default.

### 1.3 Failure / invalid-credential behavior

- An email with no matching account, and a matching email with a wrong password, produce
  **the identical outcome** — a generic "Incorrect email or password" — so a caller
  cannot use the login screen to discover which emails are registered. There is no
  separate "no such user" response.
- A missing or empty email or password is a distinct, earlier failure ("email and
  password are required") — a validation failure, not a credentials failure, and is
  visually distinguishable to the user (see §4.2) from a wrong-credentials failure.
- **No session is ever established on a failed attempt.** Nothing about a failed login —
  not a partial state, not a client-guessed role — is visible to the app after a failed
  attempt. The user stays on the login screen.
- A stored account in a state that cannot legally produce a session (e.g., a
  `business_admin` row with no pinned business — a data-integrity condition, not a normal
  user error) must **fail the login**, not silently log the person in with a widened or
  missing scope. This is a fail-closed floor, not a user-visible error class of its own.

### 1.4 Acceptance criteria — login

- [ ] Submitting a real `business_admin` account's correct credentials signs the user in
      and the resulting session's `businessId` is that account's pinned business — no
      other business, and never derived from anything the client sent.
- [ ] Submitting a real `operator` account's correct credentials signs the user in with
      `businessId: null`.
- [ ] Submitting an email that does not exist, and submitting a real email with the wrong
      password, produce byte-identical failure behavior to the user (same message, same
      lack of session).
- [ ] Submitting an empty email or empty password is rejected before any credential check
      runs, with a distinguishable validation message.
- [ ] Attempting to influence the resulting role/business by including extra fields
      (e.g., a body claiming `role: "operator"` on a `business_admin` account) has **no
      effect** — the session reflects only the stored account.
- [ ] A failed login never leaves any session established, partial or otherwise.

---

## 2. `GET /api/v1/session` — current-user read, and how AppShell consumes it

### 2.1 What it returns

This is the single "who, if anyone, is logged in?" read. It answers in exactly one of two
shapes:

- **Signed in:** the current actor — `role`, `businessId`, `userId` — the same three
  fields, same names, that the login response and every server-side tenancy check use.
  Nothing more (no display name, no business name — see §2.3 for how the shell gets
  those).
- **Not signed in** (no session, an expired session, or a tampered/invalid one): an
  explicit "no one" answer. All three of these causes collapse to the same outcome —
  the caller gets no signal about *why* a prior session stopped being valid, only that it
  isn't valid now.

This read never fails with an error for the "not signed in" case — "not signed in" is a
normal, expected answer this endpoint exists to give, not an exceptional one. (Contrast
with every other endpoint in the product, which does treat "no valid session" as a
rejection — see `docs/specs/api-contract.md`.)

### 2.2 How AppShell must consume it, replacing the hard-coded default

Today `AppShell` (`apps/web/src/app/session.ts`) hands every route a **constant** —
`role: 'operator'`, `businessId: null`, `userName: 'Platform Operator'` — regardless of
who is actually at the keyboard. This spec requires that constant be replaced end to end:

- On load, before rendering any feature (dashboard, entities, plans, settings), the shell
  asks this endpoint who is signed in.
- **Signed in →** the shell renders using the *returned* actor — its real `role` and
  `businessId` — for every scoped view, nav item, and adapter that today reads the
  constant. No feature-level code needs to change for this to take effect: everything
  downstream already branches on `role`/`businessId`, it was only ever fed the wrong,
  frozen value.
- **Not signed in →** the shell shows no application data at all and sends the user to
  the login screen (§4). This is the only acceptable outcome of "not signed in" — there
  is no intermediate or degraded authenticated-looking state.
- **A session that goes invalid mid-use** (cookie expires, or is invalidated another way
  while the tab is open) must be treated the same as landing signed-out: the next
  interaction that depends on a valid session sends the user to the login screen, not to
  a broken or partially-populated screen, and not back to any hard-coded default identity.
- **Refreshing the page while validly signed in keeps the user signed in** — this read is
  re-asked on load and answers the same way it would mid-session; the user is not made to
  re-enter credentials just because the page reloaded.
- The hard-coded constant is retired from every path a real user can reach. It may only
  ever exist as an isolated test fixture, never as a fallback the running app can produce
  from live traffic.

### 2.3 Display-only fields are not part of the tenancy contract

The actor this read returns is the **authorization** identity only. The shell's cosmetic
needs — a person's display name, a business's display name — are not part of this
contract and must not be invented as a workaround that also changes authorization
(e.g., never derive a "friendly" business scope from a name lookup — the pin is always
`businessId`, and any name shown is a label on top of it, resolved separately, never a
substitute for it).

### 2.4 Acceptance criteria — session read

- [ ] With a valid, active session, this read returns that session's real `role` and
      `businessId` — never the previous hard-coded operator default, and never a value
      influenced by anything the client sends on this call (it takes no input).
- [ ] With no session, an expired session, or a tampered session, this read answers "not
      signed in" — the same answer in all three cases — and does so without erroring.
- [ ] AppShell, on "not signed in," shows the login screen and no scoped data from any
      feature area (dashboard, entities, plans, settings).
- [ ] AppShell, on "signed in," scopes every nav item and every feature view to the
      *returned* actor, not a constant — verified for both an `operator` account and a
      `business_admin` account logging in and seeing shell content driven by their own
      session.
- [ ] A page refresh while validly signed in does not force re-login.
- [ ] A session that becomes invalid while the app is open (e.g., expiry) results in the
      user being routed to login on the next session-dependent action — not a stuck,
      broken, or silently-reverted-to-default screen.

---

## 3. Logout

### 3.1 Behavior

- A signed-in user can end their session at any time from a visible control (§4.4).
- Ending the session clears it completely: an immediate subsequent check of "who is
  signed in" (§2) reports "not signed in."
- The user is returned to the login screen.
- Logging out succeeds even if called against a session that is already invalid or
  already ended (e.g., a double-click, or a second tab that already expired) — the
  end-state the user wants ("I am signed out") is either already true or becomes true
  either way, so there is no failure case to show for this action.
- Logging out has no effect on any other user's session, and does not affect any stored
  data — it only ends the caller's own signed-in state.

### 3.2 Acceptance criteria — logout

- [ ] Clicking sign-out while signed in results in an immediate subsequent session check
      reporting "not signed in," and the user is on the login screen.
- [ ] Sign-out is reachable from every authenticated screen, not just one.
- [ ] Invoking sign-out a second time, or with an already-invalid session, does not
      produce an error the user sees — the user ends up signed out either way.
- [ ] After sign-out, attempting to reach any previously-visible business data (e.g., by
      navigating back) redirects to login rather than showing stale or cached content.

---

## 4. Login screen UX

### 4.1 Fields

Per the drawn screen in `prototype/login.html` (ported, not redesigned):

| Field | Behavior |
|---|---|
| Email / username | Free-text entry; the value the user types is sent as-is (server does case-normalization, not the client's concern). |
| Password | Masked entry by default, with an optional show/hide toggle. |
| Sign in (submit) | Disabled while a submission is in flight, so a user cannot double-submit. |

("Keep me signed in" and "Forgot password?" may appear as drawn but are cosmetic in this
iteration — no password-reset flow exists yet; see non-goals below.)

### 4.2 Error states

| Condition | What the user sees | What must NOT happen |
|---|---|---|
| Empty email or password submitted | An inline validation message ("email and password are required" or equivalent), form stays put. | Must not read as the same message as wrong credentials — a user who forgot to type anything shouldn't think their password is wrong. |
| Wrong password, or an email with no account | A single generic message ("Incorrect email or password."), form stays put, password field cleared. | Must not distinguish "no such account" from "wrong password" in any user-visible way (message text, timing, or field highlighted). |
| Network/unexpected failure | A generic "something went wrong, try again" message. | Must never silently sign the user in, and must never fall back to any default identity. |

In every error case, the user remains on the login screen; no error case results in a
signed-in state, partial or otherwise.

### 4.3 Unauthenticated redirect

- Visiting any part of the application (dashboard, entities, plans, a specific plan,
  settings) without a valid session sends the user to the login screen instead of
  rendering that area — regardless of which URL was requested.
- After a successful login, the user should land in the application (the dashboard, or —
  if practical — back at whatever page they originally tried to reach before being
  redirected).

### 4.4 Visible sign-out once authenticated

- Once signed in, a sign-out control is visible and reachable from anywhere in the
  authenticated shell (e.g., in the persistent header/nav), not buried behind a
  feature-specific screen.
- The control makes clear, before or as part of the action, that it will end the current
  session (a confirmation step, as drawn in the prototype, is acceptable but not
  required by this spec).

### 4.5 Acceptance criteria — login screen

- [ ] The screen has an email field, a password field, and a submit control matching §4.1.
- [ ] Submitting with an empty field shows a validation message distinguishable from the
      wrong-credentials message.
- [ ] Submitting wrong credentials (or an unregistered email) shows the identical generic
      message in both cases.
- [ ] The submit control is disabled/inert while a submission is in flight.
- [ ] Any unauthenticated attempt to reach a protected screen lands on this login screen.
- [ ] A visible sign-out control is present and working on every authenticated screen.

---

## 5. Tenancy invariants — testable rules

These are the non-negotiable rules from `docs/product/goal-agents-auth-product-brief.md` §5 and
`docs/architecture/security-scope-isolation.md`, restated here as directly testable behavior so this
spec and its acceptance criteria are self-contained.

### 5.1 A user sees only their own business's data

**Rule:** For a `business_admin`, every list, record, plan, and export the product
surfaces is confined to the one business pinned on their session. There is no action,
screen, filter, or URL that broadens this to more than one business.

**Test:** Sign in as a `business_admin` for business A. Confirm every screen (dashboard,
entities, plans, exports) shows only business A's data. Attempt to name business B
explicitly wherever the UI or a direct API call allows a business to be specified — this
must be denied, not silently redirected to business A's data and not fulfilled for
business B.

### 5.2 An absent scope is a denial, not a wildcard

**Rule:** If a request or session carries no usable business scope (an `operator` session
with no explicit, audited scope selection, or any caller that omits a business
identifier where one is required), the system denies the request. It never interprets
"no scope stated" as "show everything" or "show all businesses." This holds even though
an `operator` is otherwise the platform-wide role — platform-wide **by role** does not
mean platform-wide **by default access**.

**Test:** Sign in as an `operator` and attempt to view business-scoped data (entities,
plans, exports) with no business explicitly and legitimately selected. Confirm the result
is a clear denial (e.g., "a business scope is required"), never an empty-looking success
that could be mistaken for "there's no data," and never a payload containing any real
business's data.

### 5.3 An authenticated operator cannot read another business's data — required negative test

**Rule:** Being authenticated as an `operator` is not, by itself, sufficient to read any
specific business's data. Naming a business explicitly (via the UI or directly via the
API) as an operator without an audited, explicit scope grant for that business must be
denied exactly as it would be for an unrelated `business_admin` naming a business they
don't belong to.

**This is the single most important negative test in this spec — call it out explicitly
in any verification pass:** an authenticated `operator` session must be proven, not
assumed, to be unable to fetch another business's entities, goals, plans, or daily export
by directly requesting that business's id. A test that only checks the UI never offers
this path is insufficient — the check must be proven at the request level, since a
modified or scripted client could attempt it even if the UI never exposes the option.

**Test (mandatory):**
1. Seed two businesses, A and B.
2. Sign in for real as an `operator` (through the real login, not an injected test
   identity).
3. Directly request business B's data (entities list, a goal, an agent plan, the daily
   export) by name/id, with no legitimate scope grant for B.
4. Confirm: denied, and the response contains **no** business B data (not even a
   truncated or partial payload) — a "successful but empty" response is as much a
   failure of this test as a response containing B's data would be.
5. Repeat the same negative check for a `business_admin` of business A explicitly naming
   business B — must also be denied, proving the boundary isn't role-specific plumbing
   that only happens to work for one role.

### 5.4 Acceptance criteria — tenancy invariants

- [ ] A `business_admin` never sees, in any screen or export, data belonging to a
      business other than the one pinned to their session.
- [ ] An `operator` (or anyone) with no legitimate business scope on a given request is
      denied — never shown an "empty" result that could be confused with "no data
      exists," and never shown any real data.
- [ ] **(Mandatory negative test)** A real, logged-in `operator` explicitly naming a
      specific other business is denied that business's data at the request level — the
      response contains no fragment of that business's data.
- [ ] A `business_admin` explicitly naming a business other than their own pinned one is
      denied identically to the operator case above.
- [ ] These checks are proven through the real login → session → request path (a real
      cookie from a real `POST /api/v1/login`), not only via a test harness that injects
      an identity directly — the login/session seam is exactly where a bypass could be
      introduced, so it is the one that must be proven end to end.

---

## 6. Non-goals (unchanged from the product brief)

- Password reset, SSO, MFA, or a user-management console.
- Any redesign of the dashboard, entities, plans, or settings screens beyond what §4
  ports from the existing drawn login screen.
- Any path — explicit or implicit — by which an `operator` gains standing access to a
  specific business's data outside of an audited, explicit scope grant.
- Changing the object model, the agent planning contract, or the `.md` export format.

---

## STATUS

- **Proven:** Read `docs/product/goal-agents-auth-product-brief.md`,
  `docs/architecture/auth-session-architecture.md`, `docs/specs/auth-api-contract.md`,
  `docs/architecture/frontend-session-integration.md`, and `docs/architecture/security-scope-isolation.md` in full.
  Directly read `apps/server/src/agent/router.js`'s `resolveScopeBusinessId` (confirmed: an
  explicit foreign `businessId` is rejected with `forbidden`; an absent one resolves to
  the caller's own membership or is denied with `business_scope_required` — never "all").
  Directly read `apps/web/src/app/session.ts` (confirmed the hard-coded `DEFAULT_SESSION`
  operator constant `useShellSession` currently returns unconditionally) and
  `apps/web/src/app/AppShell.tsx` (confirmed every feature route/adapter already branches on
  `session.role`/`session.businessId`, so replacing the session source alone is
  sufficient — no feature code needs to change). Read `prototype/login.html` in full for
  the drawn login/redirect/signed-in-shell/sign-out screens this spec's §4 is based on.
  Wrote `docs/specs/goal-agents-auth-session-spec.md` covering login flow, `GET
  /api/v1/session` and how AppShell must consume it, logout, login-screen UX, and the
  tenancy invariants as testable rules with a mandatory operator-cannot-read-another-
  business negative test, plus acceptance criteria per section.
- **Unproven:** This is a behavior spec only — no code was written or run in this
  session, and no acceptance criterion above was executed against a running system. It
  is consistent with, and does not contradict, `docs/architecture/auth-session-architecture.md` /
  `docs/specs/auth-api-contract.md` / `docs/architecture/frontend-session-integration.md`, but those
  documents' own implementations do not yet exist in the codebase (their own STATUS
  sections confirm this), so every acceptance criterion here is currently unverifiable
  until that implementation lands.
- **Open questions:** Same open items as the architecture/contract docs this spec builds
  on — whether `actor` should eventually carry a display name/email (currently resolved
  client-side as a cosmetic workaround, §2.3); whether a future deep-link restore after
  login is required or landing on the dashboard is sufficient (§4.3); whether a
  `business_admin` can ever belong to more than one business (assumed no, per the current
  session model — if this changes, §5.1's "the one business pinned" language must be
  revisited).
