# Frontend Session Design — from hard-coded operator to a real login

**Owner:** Frontend Architecture · **Date:** 2026-07-28
**Status:** Design (build-facing). Governs the frontend build tasks that replace the
hard-coded operator session with a real, credential-verified one.

**Governing contract:** [`docs/specs/auth-session-contract.md`](../specs/auth-session-contract.md) is the
**single source of truth** for the three endpoints and the actor shape. Where any detail here
and there could be read as differing, the contract governs. This doc is the *frontend*
counterpart: it specifies the screens, hooks, and wiring that consume that contract.

**Relationship to [`docs/architecture/frontend-session-integration.md`](frontend-session-integration.md):**
that doc and this one describe the same change. This file is the **design of record** used to
drive the build — it re-verifies every claim against the live code below and splits the work
into explicit, session-sized tasks with dependencies. The two do not conflict; read the
integration doc for the extended rationale, read this for the task plan and the acceptance gate.

> **Non-goal — do not redesign the UI, do not touch feature code.** The four feature islands
> (`apps/web/src/features/**`), their two `SessionContext`s, and the three prop adapters
> (`toEntitiesSession` / `toSettingsViewer` / `toPlansViewer`) are unchanged. The *only* thing
> that changes is **where the session comes from** (a real fetch, not a constant) plus **three
> new wiring pieces**: a login screen, an auth gate, and a sign-out control. The login screen's
> visual design already exists in `prototype/login.html` — we port it, we do not invent it.

---

## 0. Verified current state (read with tools this session)

| Claim | Verified at |
|---|---|
| `useShellSession()` returns a hard-coded `DEFAULT_SESSION` constant `{ role:'operator', businessId:null, businessName:null, userName:'Platform Operator' }`; every route mounts with it | `apps/web/src/app/session.ts:26-36` |
| The shell reads `useShellSession()` directly (no prop) and gates the Settings nav link on `session.role === 'operator'` | `apps/web/src/app/AppShell.tsx:27,44` |
| `main.tsx` renders `<BrowserRouter><AppShell/></BrowserRouter>` — no gate, no session fetch, no 401 handling | `apps/web/src/main.tsx:15-21` |
| The three adapters are pure and already read `role` / `businessId` from the shell session | `apps/web/src/app/session.ts:38-56` |
| `useBusinessRefs()` fetches the business list once via the entities API client and returns `[]` on load/error | `apps/web/src/app/useBusinessRefs.ts` |
| Each feature `SessionContext` **also** independently defaults to `operator` (entities, settings) | `features/entities/session/SessionContext.tsx:13-16`, `features/settings/session/SessionContext.tsx:11-16` |
| No login screen, no `auth.ts`, no `AuthGate`, no 401 interceptor exists | grepped `apps/web/src/app/` — only `AppShell.tsx`, `session.ts`, `useBusinessRefs.ts`, `app-shell.css` |
| The designed login screen exists with exact field ids/testids and error copy | `prototype/login.html` (screen 1 `#loginForm`, `#email`, `#password`, `#loginBtn`, `#loginErr`) |
| Existing tests assert the hard-coded operator default renders every route incl. Settings | `apps/web/src/app/__tests__/AppShell.test.tsx`, `session.test.ts` |

**The one thing that is wrong:** `useShellSession` is a constant, so the app *always* acts as an
operator with `businessId:null`; the backend correctly (deny-by-default) returns empty/denied for
per-business data and there is no way to be any other user. The fix is to make `useShellSession`
**fetch** the actor from `GET /api/v1/session` and gate the shell on the result.

---

## 1. The actor → session mapping (pin this first)

`GET /api/v1/session` and `POST /api/v1/login` both return exactly
`{ actor: { role, businessId, userId } | null }` (contract §1, §3). That is the **authorization**
identity — the same three fields `resolveScopeBusinessId` and every `entities/*/auth.js` read.
The shell's `ShellSession` already carries two extra **display-only** fields (`businessName`,
`userName`) that the actor does not supply. One pure function bridges them:

```ts
// apps/web/src/app/session.ts
function mapActorToSession(actor: Actor, businesses: BusinessRef[]): ShellSession {
  return {
    role:       actor.role,            // straight from the actor — drives every scope/UI branch
    businessId: actor.businessId,      // null for operator, the pinned business for admin
    businessName: actor.businessId
      ? businesses.find(b => b.id === actor.businessId)?.name ?? null
      : null,                          // cosmetic label only; nothing authorizes off it
    userName:   actor.userId,          // display fallback (see §6 gap); overridden by typed email in-tab
  };
}
```

`role` and `businessId` are **never** derived, defaulted, or widened client-side. An `actor:null`
never maps to a session — it maps to the `anon` state (§2). This is the deny-by-default invariant
carried onto the client: no session ⇒ no identity ⇒ login, never "operator/all".

---

## 2. Session state machine (the whole feature)

`useShellSession` becomes a **stateful hook** returning `{ status, session? }` with three states:

```
                       GET /api/v1/session → {actor:null}   ┌─────────────────────────┐
   app loads                                                ▼                         │
  ───────────►  BOOTSTRAPPING ───────────────────────────► ANON ◄──┐                  │
                     │                                        │     │ logout /         │
                     │ GET /api/v1/session                    │     │ any 401 on       │
                     │   → {actor:{...}}                      │     │ protected call   │
                     ▼                     login 200 {actor}  │     │                  │
                AUTHENTICATED ◄────── LoginPage submit ───────┘     │                  │
                     │                                              │                  │
                     └──────────────── logout / 401 ───────────────┴──────────────────┘
```

| State | What renders | Reached by |
|---|---|---|
| **bootstrapping** | a minimal boot splash (no nav, no feature) | initial mount, before the first `/session` resolves |
| **authed** | the full `AppShell` driven by the real actor | `/session` returned a non-null actor, **or** a successful login |
| **anon** | only `LoginPage` at `/login`; every other path redirects there | `/session` returned `{actor:null}`, **or** logout, **or** a `401` from any protected call |

**No silent fallback (contract §1 deny-by-default).** A `/session` fetch error or `{actor:null}`
resolves to **anon**, *never* to the old `Platform Operator` shape. `DEFAULT_SESSION` is deleted
from the shipped path (kept, if at all, only as a test fixture). `GET /api/v1/session` never 401s
(contract §3), so "am I logged in?" is a plain `200` branch, not an error path.

---

## 3. Component / file map

| Piece | File | New/Mod | Responsibility |
|---|---|---|---|
| **auth client** | `apps/web/src/app/auth.ts` | **New** (~60 lines) | `login(email,password)`, `logout()`, `fetchSession()` — all `credentials:'include'` against `/api/v1/*`; `mapActorToSession()`; and `authChannel` (a tiny `EventTarget`/subscribe fn) broadcasting `'unauthorized'` / `'loggedout'`. |
| **`LoginPage`** | `apps/web/src/app/LoginPage.tsx` (+ `login.css`) | **New** | The designed screen (§4), ported from `prototype/login.html`. Owns form state, inline error, loading; calls `auth.login()`; on `200` invokes `onSuccess(actor)`. |
| **`useShellSession`** | `apps/web/src/app/session.ts` | **Modify** | Was: `return DEFAULT_SESSION`. Now: stateful `{status,session}` hook — fetch `/session` once on mount; subscribe to `authChannel` so logout/401 flips to `anon`. **Adapters `toEntitiesSession`/`toSettingsViewer`/`toPlansViewer` unchanged.** `DEFAULT_SESSION` removed from the shipped path. |
| **`AuthGate`** | `apps/web/src/app/AuthGate.tsx` (or a wrapper in `AppShell.tsx`) | **New** | Reads `useShellSession()`; renders boot splash / login-only / full shell per `status` (§5). |
| **`AppShell`** | `apps/web/src/app/AppShell.tsx` | **Modify** | Takes `session` as a **prop** instead of calling `useShellSession()` itself; adds the visible **sign-out** control (§7). Route table + adapter calls otherwise byte-for-byte unchanged. |
| **global 401 interceptor + root** | `apps/web/src/main.tsx` | **Modify** | Install a `window.fetch` wrapper **once, before render**, that emits `authChannel.'unauthorized'` when any protected `/api/v1/*` call returns `401` (§6); render `<AuthGate/>` inside `<BrowserRouter>`. |

**Explicitly NOT touched:** everything under `apps/web/src/features/**` (all four islands, both
duplicate `SessionContext`s, all three per-feature `apiFetch` clients), the adapters at
`session.ts:38-56`, and `useBusinessRefs.ts` (reused as-is; see §6 businessName).

---

## 4. Login screen — `LoginPage.tsx`

Ported from `prototype/login.html` screen 1 (do not restyle). **Fields (exact from the prototype):**

| Field | Input | testid | Notes |
|---|---|---|---|
| Email | `type="text"`, `autocomplete="username"`, placeholder `you@business.example`, label "Business email or username" | `login-email` | Client sends verbatim; lower-casing/trim is the server's job (contract §2). |
| Password | `type="password"`, `autocomplete="current-password"` (peek toggle optional, cosmetic) | `login-password` | |
| Submit | `<button type="submit">Sign in</button>` | `login-submit` | Disabled + spinner label while a request is in flight. |
| Error banner | hidden until an error | `login-error` | "Incorrect email or password." for `401`; "Enter your email and password." for `400`. |

*(The prototype's "Keep me signed in" checkbox and "Forgot password?" link are cosmetic — the
cookie's 7-day `Max-Age` already gives persistence; render them, wire nothing. The prototype's
tap-to-fill demo-credential buttons are a review aid — the shipped screen may drop them.)*

**Submit flow** (`auth.login()`, mirrors contract §2):

```
POST /api/v1/login  { email, password }   credentials:'include'
  200 → { actor:{role,businessId,userId} } → onSuccess(actor)   (cookie already Set-Cookie'd)
  401 → { error:{ code:'invalid_credentials' }} → show login-error, stay on /login, clear password
  400 → { error:{ code:'bad_request' }}         → show a field-level "email and password required"
  other/network → generic "Something went wrong, try again." (do NOT log the user in)
```

- **Loading state** — a local `submitting` boolean disables the submit button + inputs and swaps
  the button label for a spinner; cleared on resolve/reject. **No spinner library** — the app has
  zero runtime deps beyond React; keep it so.
- **Never navigates on failure** — a `401`/`400` shows the inline banner and leaves the form
  mounted (prototype error state). Only `onSuccess` transitions to `authed`.
- **`onSuccess(actor)`** hands the actor to `AuthGate`, which flips to `authed` and navigates to
  the originally-requested path (`state.from`) else `/dashboard`. Because login already returns
  the actor body, the gate seeds state from it directly and skips a redundant `/session` fetch (a
  re-fetch is equally correct — either is fine).

`/login` renders **outside** the authenticated `AppShell` — a sibling branch chosen by the gate
(§5), not a `<Route>` inside `AppShell`'s `<Routes>`. A logged-in user hitting `/login`
redirects to `/dashboard`.

---

## 5. The gate — `AuthGate` (unauthenticated redirect)

`main.tsx` renders `<BrowserRouter><AuthGate/></BrowserRouter>`. `AuthGate` reads
`useShellSession()` and branches on `status`:

```tsx
function AuthGate() {
  const s = useShellSession();                         // { status, session }
  const location = useLocation();
  if (s.status === 'bootstrapping') return <BootSplash />;         // first /session in flight
  if (s.status === 'anon') {
    return (
      <Routes>
        <Route path="/login" element={<LoginPage onSuccess={/* → authed + navigate back */} />} />
        <Route path="*" element={<Navigate to="/login" replace state={{ from: location }} />} />
      </Routes>
    );
  }
  return <AppShell session={s.session} />;              // authed: the full shell (nav + routes)
}
```

This *is* the unauthenticated-redirect guard: in `anon`, **every** path except `/login`
collapses to `<Navigate to="/login">`, so any protected route with no valid session lands on
login — no per-route wrapper needed. `AppShell`'s own `<Routes>` (`AppShell.tsx:53-77`) is only
ever mounted in the `authed` branch, so it no longer needs to self-defend.

**Covers all four unauthenticated cases:**
- **Initial load, no cookie** → boot fetch returns `{actor:null}` → `anon` → any entry path
  redirects to `/login`.
- **Initial load, deep link** (e.g. `/plans/abc`) → same; `state.from` preserves the target so
  login can restore it.
- **Invalid/tampered/expired cookie on load** → server collapses all of these to `{actor:null}`
  (contract §3) → identical to "no cookie".
- **Session expires mid-session** → surfaces as a `401` on the next protected call → §6 flips the
  live app to `anon` → gate redirects. No broken/empty screen.

---

## 6. The 401 → login path (without editing feature code)

Three separate `apiFetch` wrappers exist (`plans/api.ts`, `settings/api/settingsApi.ts`,
`entities/api/http.ts`) and the composition invariant forbids editing them. So install **one**
`window.fetch` wrapper in `main.tsx` **before** the React root renders:

```ts
const realFetch = window.fetch;
window.fetch = async (input, init) => {
  const res = await realFetch(input, init);
  const url = typeof input === 'string' ? input : (input as Request).url;
  if (res.status === 401 && url.includes('/api/v1/')
      && !/\/api\/v1\/(login|session|logout)\b/.test(url)) {
    authChannel.emit('unauthorized');   // → session hook flips to 'anon' → gate redirects
  }
  return res;                           // pass the response through untouched
};
```

- It only **observes** `401`s on protected `/api/v1/*` calls and broadcasts on `authChannel`; it
  never swallows or rewrites a response, so every feature's own error handling is unaffected.
- `/login`, `/session`, `/logout` are excluded — a `401` there is expected and must not bounce.
- `useShellSession` subscribes to `authChannel` on mount; `'unauthorized'`/`'loggedout'` set
  `status:'anon'`, re-rendering `AuthGate` into the login branch.

**Test caveat:** whether this global wrapper interacts cleanly with jsdom/vitest is unverified —
if brittle, tests may stub at the `auth.ts` layer instead. Flagged, not assumed.

---

## 7. Sign-out control (visible, always reachable)

A visible control in the `AppShell` header, `data-testid="sign-out"` (the prototype places it in
a user chip / `usermenu`; a plain header button is acceptable — do not redesign the chrome):

```
onClick → auth.logout()  →  POST /api/v1/logout  (200 {ok:true}, clears the cookie)
        → authChannel.emit('loggedout')  →  session hook → status:'anon'
        → gate renders the login branch → user lands on /login
```

`logout()` is unconditionally `200` (contract §4), so there is **no failure branch to design** —
even on a network error we still drop local state to `anon` and route to login (the cookie is
`HttpOnly` and expires; a stale copy is the documented stateless-cookie trade-off, contract §5).
It lives in the always-mounted shell header, so it is reachable from every authenticated route.

---

## 8. Role-dependent UI now derives from the real session

Once `useShellSession` returns the real actor, **every** role branch follows automatically with
**zero feature edits** — confirmed by reading the code:

- **Settings nav link** — gated `session.role === 'operator'` (`AppShell.tsx:44`). A real
  `business_admin` hides it; a real `operator` shows it. (Already covered by
  `AppShell.nonOperator.test.tsx`, which mocks a `business_admin`.)
- **Entities / Plans / Settings** — receive `toEntitiesSession` / `toPlansViewer` /
  `toSettingsViewer`, each reading `role` + `businessId`. A `business_admin`'s `businessId` now
  pins every scoped list to their own business; an operator's `null` gives the operator view. The
  backend enforces the pin regardless — the UI just reflects it.

**The one display gap.** The actor carries no name. Resolution, in scope, no contract change:
- **`businessName`** — resolved client-side from the already-fetched `useBusinessRefs()` list
  (`businesses.find(b => b.id === actor.businessId)?.name`), reused as-is. Operator stays `null`.
  Cosmetic label only.
- **`userName`** — use the email the user typed at login for the current tab; fall back to
  `actor.userId` after a refresh (when only `/session` is available). Display-only.
- **Recommended (out of scope — flag to the server track):** have `/api/v1/session` /
  `/api/v1/login` also return the user's `email`/`displayName` inside `actor` (one non-breaking
  field) to remove the fallback. Tracked as an open question, not assumed.

---

## 9. What currently relies on the hard-coded operator (do not silently break)

Every item below assumes `useShellSession()` always returns an operator. Each is addressed so no
existing capability regresses:

| Relies on operator default | Where | Handling |
|---|---|---|
| **Operator can reach Settings** — nav link + `SettingsApp`'s own operator self-gate both open only for `role==='operator'` | `AppShell.tsx:44`; `features/settings/session/SessionContext.tsx` | **Preserved.** A real `operator` login still shows Settings; a `business_admin` correctly does not. Behavior is identical for operators — it's simply no longer the *only* possible role. |
| **`useBusinessRefs` lists businesses for the Plans switcher** — under the operator default (`businessId:null`) it currently fetches the full list | `useBusinessRefs.ts` | **Unchanged, reused.** For an admin the backend scopes the list to their business; for an operator it returns the operator-visible set. Also powers `businessName` resolution (§8). No edit. |
| **`AppShell.test.tsx`** — asserts the default operator renders all five routes and that `SettingsApp` clears its operator gate (`settings-forbidden` absent) | `__tests__/AppShell.test.tsx` | **Required edit (Task F5).** Mock `useShellSession → {status:'authed', session:operator}` to keep exercising the shell, then add the new `anon`→`/login` redirect and `sign-out`→`/login` cases. |
| **`session.test.ts`** — "T2 done-when: hard-coded operator default" asserts `useShellSession()` returns an operator constant | `__tests__/session.test.ts` | **Required edit (Task F5).** Flip to: mocked `{actor:{...}}` → `authed` with the mapped session; `{actor:null}` **and** a fetch error → `anon` (never `Platform Operator`). Adapter tests are unchanged (adapters don't change). |
| **`AppShell.nonOperator.test.tsx`** — already mocks the hook returning a bare `ShellSession` | `__tests__/AppShell.nonOperator.test.tsx` | **Small shape tweak (Task F5).** Return `{status:'authed', session:{...}}` to match the new hook signature; assertion (Settings link hidden) unchanged. |
| **Feature `SessionContext`s each default to operator** | `features/entities/…`, `features/settings/…` | **Left as-is by design.** They are fallbacks; the shell always passes an explicit adapted value via the existing providers, so the feature default is never the live value. Not our files to edit. |

**Test churn is expected and required** — the two shell tests assert behavior that only held under
the constant. This is not optional cleanup; it is part of the change.

---

## 10. Build tasks (each fits one subscription session; explicit dependsOn)

| # | Task | dependsOn | Done-when |
|---|---|---|---|
| **F1** | `apps/web/src/app/auth.ts` — `login()`, `logout()`, `fetchSession()`, `mapActorToSession()`, `authChannel`. All `credentials:'include'`, all `/api/v1/*`. Unit-testable in isolation (mock `fetch`). | — (needs contract only) | Given a mocked `fetch`, `login` returns the actor on 200 and throws a status-carrying error on 401/400; `fetchSession` returns `{actor}`/`{actor:null}`; `mapActorToSession` maps null→anon-safe fields. |
| **F2** | `apps/web/src/app/LoginPage.tsx` (+ `login.css`) — port `prototype/login.html` screen 1: fields/testids (§4), submit via `auth.login()`, inline error, loading, `onSuccess(actor)`. | F1 | `login-email`/`login-password`/`login-submit`/`login-error` present; 200 mock → `onSuccess`; 401 mock → banner + no `onSuccess` + password cleared; submit disabled while in flight. |
| **F3** | `apps/web/src/app/session.ts` — rewrite `useShellSession` to the stateful `{status,session}` hook: fetch `/session` on mount + subscribe to `authChannel`; delete `DEFAULT_SESSION` from the shipped path. **Do not touch the three adapters.** | F1 | Mounting with a `{actor:{...}}` mock resolves to `authed` with the mapped session; `{actor:null}` and a fetch error both resolve to `anon`; an `authChannel` `'unauthorized'`/`'loggedout'` flips a live `authed` to `anon`. |
| **F4** | `apps/web/src/app/AuthGate.tsx` + `AppShell.tsx` + `main.tsx` — `AuthGate` branches on status (§5); `AppShell` takes `session` as a prop and gains the `sign-out` control (§7); `main.tsx` installs the global 401 interceptor (§6) and renders `<AuthGate/>`. | F2, F3 | `anon` → `/login` only, all other paths redirect; `authed` → full shell renders with the real session; `sign-out` posts logout and lands on `/login`; a deep link while `anon` preserves `state.from`. |
| **F5** | Update the three affected tests (§9) + add `LoginPage.test.tsx`: shell tests mock `useShellSession → authed(operator)`; add `anon`→redirect and `sign-out`→logout cases; `session.test.ts` flips to the fetch-driven states; `nonOperator` shape tweak. | F4 | `npm test` in `apps/web/` passes; no test still asserts the hard-coded operator default; a `/session` error is proven to yield `anon`, never `Platform Operator`. |

**Sequencing rationale:** the auth client (F1) is the seam everything else mocks against; the
login screen (F2) and the session hook (F3) both depend only on F1 and can be built in parallel;
the gate + shell wiring (F4) composes them; tests (F5) land last against the wired behavior. F1–F4
are each additive-or-localized to `apps/web/src/app/**` + `main.tsx`; F5 edits only `apps/web/src/app/__tests__/**`.

**Depends on other tracks:** login needs real credentials, so end-to-end login verification
depends on the **first-run seed** task ([`docs/runbooks/first-run-seed.md`](../runbooks/first-run-seed.md)) creating a
`business_admin` (and optionally an `operator`) user row, and on the **server auth** task shipping
`/api/v1/login|session|logout` per the contract. F1–F5 can be built and unit-tested against mocked
fetch **before** those land; only the live click-through waits on them.

---

## 11. Acceptance criteria

- [ ] **Login success** — with a seeded credential, submitting `LoginPage` posts `{email,password}`
      to `POST /api/v1/login`, receives `200` + `Set-Cookie`, transitions to `authed`, navigates to
      `/dashboard` (or the deep-linked `state.from`).
- [ ] **Login failure** — a wrong password shows `login-error` ("Incorrect email or password."),
      does **not** navigate, does **not** log in; unknown-email and wrong-password are
      indistinguishable (server-side, contract §2).
- [ ] **Redirect when unauthenticated** — visiting any protected route (`/dashboard`,`/entities`,
      `/plans`,`/plans/:id`,`/settings`) with no valid session redirects to `/login`; no default
      identity is ever assumed.
- [ ] **Initial-load & expired cases** — no cookie, an invalid/tampered cookie, and an expired
      cookie all resolve to `anon` on load; a mid-session `401` on any protected `/api/v1/*` call
      flips a live app to `anon` and lands on `/login`, without editing any feature client.
- [ ] **Real per-user data** — logged in as the seeded `business_admin`, scoped lists show **that
      business's** data and only that; logged in as the `operator`, the operator view renders and
      the Settings link is visible. Visible role/scoping derives from the real actor, not `DEFAULT_SESSION`.
- [ ] **Working sign-out** — the visible `sign-out` control posts `POST /api/v1/logout`, clears the
      cookie, returns to `/login`; a subsequent `GET /api/v1/session` reports `{actor:null}`.
- [ ] **Refresh persists** — reloading while logged in re-fetches `/session` and stays authed
      (cookie-backed) — no re-login until the cookie expires.
- [ ] **No silent fallback** — a `/session` fetch error resolves to `anon`, never `Platform
      Operator`; `DEFAULT_SESSION` is unreachable from the shipped path.
- [ ] **No feature edits** — `git diff` touches only `apps/web/src/app/**` and `apps/web/src/main.tsx`;
      nothing under `apps/web/src/features/**`.

---

## STATUS

- **Proven (read with tools this session):** `docs/specs/auth-session-contract.md` (the
  `{actor:{role,businessId,userId}}` / `{actor:null}` contract, login/session/logout shapes,
  deny-by-default invariant); `apps/web/src/app/AppShell.tsx`, `session.ts` (hard-coded `DEFAULT_SESSION`
  at 26-36), `main.tsx`, `useBusinessRefs.ts`; both existing AppShell tests and `session.test.ts`;
  the entities & settings `SessionContext` operator defaults; and `prototype/login.html` (field
  ids/testids, error copy, sign-out placement). The companion `docs/architecture/frontend-session-integration.md`
  and `docs/architecture/frontend-composition.md` were read for alignment.
- **Unproven:** design only — no code was written or run this session. No `LoginPage`, `auth.ts`,
  `AuthGate`, or 401 interceptor exists yet; no test was executed. Whether the global `window.fetch`
  wrapper behaves under jsdom/vitest is a flagged risk (§6). Live login depends on the server-auth
  and first-run-seed tracks, which are not verified here.
- **Open questions:** (1) Should `/api/v1/session` / `/api/v1/login` also return `email`/`displayName`
  in `actor`? — recommended (one non-breaking field) to drop the `userName` fallback (§8); needs the
  server track's sign-off. (2) Restore the deep-linked `state.from` after login, or always land on
  `/dashboard`? — proposed: restore if present, else `/dashboard`. (3) Global `fetch` interceptor vs.
  a small shared `apiFetch` edit for 401-redirect? — this design chooses the interceptor to honor the
  "no feature edits" invariant; revisit only if it proves brittle under test.
