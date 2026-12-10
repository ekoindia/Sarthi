# Frontend Session Integration — replace the hard-coded operator with the real authenticated session

**Owner:** Frontend Architecture · **Date:** 2026-07-28
**Scope (this stage only):** wire the **already-designed** UI to a **real** session. Add a
login screen, make `AppShell` derive its identity from `GET /api/v1/session` instead of the
hard-coded operator default, add a visible sign-out, and redirect unauthenticated / 401'd
callers to login.
**Depends on:** [`docs/architecture/auth-session-architecture.md`](auth-session-architecture.md) (server
session design), [`docs/specs/auth-api-contract.md`](../specs/auth-api-contract.md) (the exact wire
contract for the three endpoints), [`docs/architecture/frontend-composition.md`](frontend-composition.md)
(the shell/adapter structure this modifies).

> **Non-goal — do not redesign the UI, do not touch feature code.** The four feature islands
> (`apps/web/src/features/**`), their `SessionContext`s, and the three prop adapters
> (`toEntitiesSession`/`toSettingsViewer`/`toPlansViewer`, `session.ts:39-56`) are unchanged.
> The *only* thing that changes is **where the session comes from** (a real fetch, not a
> constant) and the **three new wiring pieces** around it: a login screen, an auth gate, and a
> sign-out. Visual design of the login screen is already drawn in `prototype/login.html`; we
> port its fields, we do not invent them.

---

## 0. The one thing that's wrong today

`apps/web/src/app/session.ts:26-36`:

```ts
const DEFAULT_SESSION: ShellSession = {
  role: 'operator', businessId: null, businessName: null, userName: 'Platform Operator',
};
export function useShellSession(): ShellSession { return DEFAULT_SESSION; }   // hard-coded
```

Every route mounts with this constant. So the app *always* acts as an operator with
`businessId: null`, the backend (correctly deny-by-default) returns empty/denied for
per-business data, and there is no way to be any other user. The fix is to make
`useShellSession` **fetch** the actor from `GET /api/v1/session` and to gate the shell on the
result. Nothing below `req.auth` on the server changes; nothing in the feature tree changes.

**Field-shape reminder (from `auth-api-contract.md §4`):** the session endpoint returns exactly
`{ actor: { role, businessId, userId } | null }`. That is the *authorization* identity — the
same three fields `resolveScopeBusinessId` and every `entities/*/auth.js` read. It carries **no
display name and no business name** (see §6, the one real gap).

---

## 1. Session-state flow (bootstrapping → authenticated → signed-out)

The whole feature is one small state machine, owned by `useShellSession`. Three states, four
transitions:

```
                        ┌───────────────────────────────────────────────┐
                        │                                               │
   app loads            ▼   GET /api/v1/session → {actor:null}          │
  ──────────────►  BOOTSTRAPPING ──────────────────────────►  ANON  ────┘
                        │                                        ▲   │
                        │ GET /api/v1/session                    │   │ user submits LoginPage
                        │   → {actor:{role,businessId,userId}}   │   │   POST /api/v1/login → 200
                        ▼                                        │   ▼
                   AUTHENTICATED ───────────────────────────────┘  (re-fetch /session, or
                        │        POST /api/v1/logout → 200           use returned actor)
                        │   OR any protected API call → 401
                        └────────────────────────────────────────►  ANON
```

| State | What renders | How reached |
|---|---|---|
| **bootstrapping** | a minimal boot splash (no nav, no feature) | initial mount, before the first `/session` resolves |
| **authenticated** | the full `AppShell` (nav + feature routes), driven by the real actor | `/session` returned a non-null actor, **or** a successful login |
| **anon** | only the login screen (`/login`); any other path redirects there | `/session` returned `{actor:null}`, **or** logout, **or** a `401` from any protected call |

**Key rule (from `auth-api-contract.md §2`): no silent fallback.** A fetch error or a
`{actor:null}` resolves to **anon**, *never* back to the old `Platform Operator` shape.
`DEFAULT_SESSION` is deleted from the shipped path (demoted to a test-only fixture at most).
`GET /api/v1/session` is the single "am I logged in?" oracle and it never 401s, so this is a
plain branch, not an error path.

---

## 2. Component / hook map (what gets touched)

| Piece | File | New / Modify | Responsibility |
|---|---|---|---|
| **`useShellSession()`** | `apps/web/src/app/session.ts` | **Modify** | Was: return a constant. Now: a stateful hook returning `{ status: 'bootstrapping' \| 'authed' \| 'anon', session?: ShellSession }`. On mount, fetch `GET /api/v1/session` once; subscribe to the auth channel (§4) so a logout or a 401 flips it to `anon`. The three adapters below it are **unchanged**. |
| **`auth.ts` (new)** | `apps/web/src/app/auth.ts` | **New** | The thin, redirect-aware auth client: `login(email,password)`, `logout()`, `fetchSession()` → all `credentials:'include'` against `/api/v1/*`; plus the `authChannel` (a tiny `EventTarget`/subscribe fn) that broadcasts "session ended" so the hook can react. ~50 lines. |
| **`LoginPage`** | `apps/web/src/app/LoginPage.tsx` (+ optional `login.css`) | **New** | The designed screen (§3). Owns its own form state + inline error + loading; on `200` calls `onSuccess(actor)`. Ported from `prototype/login.html` screen 1. |
| **`AuthGate` / `Root`** | `apps/web/src/app/AppShell.tsx` (or a new small wrapper) | **New wrapper, Modify AppShell** | The guard (§4). Reads `useShellSession()` and renders boot splash / login-only / full shell per state. `AppShell` proper becomes the **authenticated** shell only. |
| **Sign-out control** | `apps/web/src/app/AppShell.tsx` header (`AppShell.tsx:32-50`) | **Modify** | A visible button (`data-testid="sign-out"`) calling `auth.logout()` → flips to anon → lands on `/login`. |
| **Global 401 interceptor** | `apps/web/src/main.tsx` | **Modify** | Install a `window.fetch` wrapper **once, before render**, that broadcasts on the auth channel when any `/api/v1/*` call (except `/login`,`/session`,`/logout`) returns `401` (§4). This is the "no feature edits" trick — it catches every feature's fetch without touching the three per-feature API clients. |
| **`main.tsx` route root** | `apps/web/src/main.tsx` | **Modify** | Render `<AuthGate/>` (which internally routes) inside the existing `<BrowserRouter>`. |

**Explicitly NOT touched:** `apps/web/src/features/**` (all four islands, both duplicate
`SessionContext`s, all three per-feature `apiFetch` clients), the adapters in
`session.ts:39-56`, and `useBusinessRefs.ts` (reused as-is, see §6).

---

## 3. The login screen — `LoginPage.tsx`

Ported from `prototype/login.html` (do not restyle). **Fields** (exact, from the prototype):

| Field | Input | testid | Notes |
|---|---|---|---|
| Email | `type="text"`, `autocomplete="username"`, placeholder `you@business.example` | `login-email` | Label "Business email or username". Trimmed + lower-cased is the *server's* job (`auth-api-contract.md §1`); the client sends it verbatim. |
| Password | `type="password"`, `autocomplete="current-password"` (peek toggle optional, cosmetic) | `login-password` | |
| Submit | `<button type="submit">Sign in</button>` | `login-submit` | Disabled while a request is in flight. |
| Error banner | hidden until an error | `login-error` | Text: "Incorrect email or password." for `401 invalid_credentials`. |

*(The "Keep me signed in" checkbox and "Forgot password?" link in the prototype are cosmetic —
the cookie's 7-day `Max-Age` already provides persistence; render them but wire nothing.)*

**Submit flow** (`auth.ts login()`):

```
POST /api/v1/login   { email, password }        credentials:'include'
  200 → { actor:{role,businessId,userId} }  →  onSuccess(actor)   (cookie already Set-Cookie'd)
  401 → { error:{ code:'invalid_credentials' }}  →  show login-error, stay on /login, clear password
  400 → { error:{ code:'bad_request' }}          →  show a field-level "email and password required"
  other/network → generic "Something went wrong, try again." (do NOT log the user in)
```

- **Loading state:** a local `submitting` boolean disables the submit button and inputs; on
  resolve/reject it clears. No spinner library — the feature set has zero runtime deps beyond
  React; keep it that way.
- **Never navigates on failure.** A `401` shows the inline banner and leaves the form mounted
  (`prototype/login.html` error state). Only `onSuccess` triggers the transition to authed.
- **`onSuccess(actor)`** hands the actor up to the gate, which flips state to `authed` and
  navigates to the originally-requested path (or `/dashboard`). Because login **also** already
  returns the actor body, the gate can seed state directly from it and skip an extra
  `/session` round-trip (a re-fetch is equally correct and simpler; either is fine).

**Where it sits in routing:** `/login` is rendered **outside** the authenticated `AppShell`
(no nav, no feature chrome) — it is a sibling branch chosen by the gate (§4), not a `<Route>`
inside `AppShell`'s `<Routes>`. A logged-in user hitting `/login` is redirected to
`/dashboard`.

---

## 4. The guard + the 401 → login path

### 4.1 Route-level guard (`AuthGate`)

`main.tsx` renders `<BrowserRouter><AuthGate/></BrowserRouter>`. `AuthGate` reads
`useShellSession()` and branches on `status`:

```tsx
function AuthGate() {
  const s = useShellSession();                    // { status, session }
  if (s.status === 'bootstrapping') return <BootSplash />;      // first /session in flight
  if (s.status === 'anon') {
    return (
      <Routes>
        <Route path="/login" element={<LoginPage onSuccess={/* → authed + navigate back */} />} />
        <Route path="*"      element={<Navigate to="/login" replace state={{ from: here }} />} />
      </Routes>
    );
  }
  return <AppShell session={s.session} />;         // authed: the full shell (nav + feature routes)
}
```

This *is* the unauthenticated-redirect guard: in the `anon` state **every** path except
`/login` collapses to `<Navigate to="/login">`, so any protected route with no valid session
lands on login — no per-route wrapper needed. `AppShell`'s own `<Routes>` (`AppShell.tsx:53-77`)
is only ever mounted in the `authed` branch, so it no longer needs to defend itself.

`AppShell` changes minimally: it now takes `session` as a prop (instead of calling
`useShellSession()` itself) and adds the sign-out button (§5). Its adapter calls and route
table are otherwise byte-for-byte the same.

### 4.2 API 401 → same redirect (without editing feature code)

Three separate `apiFetch` wrappers exist (`plans/api.ts`, `settings/api/settingsApi.ts`,
`entities/api/http.ts`) and the composition invariant forbids editing them. So instead of a
per-client interceptor, install **one** `window.fetch` wrapper in `main.tsx` **before** the
React root renders:

```ts
const realFetch = window.fetch;
window.fetch = async (input, init) => {
  const res = await realFetch(input, init);
  const url = typeof input === 'string' ? input : (input as Request).url;
  if (res.status === 401 && url.includes('/api/v1/')
      && !/\/api\/v1\/(login|session|logout)\b/.test(url)) {
    authChannel.emit('unauthorized');    // → session hook flips to 'anon' → gate redirects
  }
  return res;                            // pass the response through untouched
};
```

- It only *observes* `401`s on protected `/api/v1/*` calls and broadcasts on the shared
  `authChannel`; it never swallows or rewrites a response, so every feature's own error
  handling is unaffected.
- `/login`, `/session`, `/logout` are excluded — a `401` there is expected/normal and must not
  bounce the user.
- `useShellSession` subscribes to `authChannel` on mount; an `'unauthorized'` (or `'loggedout'`)
  event sets `status: 'anon'`, which re-renders `AuthGate` into the login branch. **Cookie
  expiry mid-session, a tampered cookie, or a server restart with a rotated secret all surface
  as a 401 on the next call and route the user cleanly to login** rather than to a broken screen.

---

## 5. Sign-out

A visible control in the `AppShell` header (`AppShell.tsx:32-50`, e.g. next to the brand or in
a user chip mirroring the prototype's `usermenu`), `data-testid="sign-out"`:

```
onClick → auth.logout()  →  POST /api/v1/logout  (200 {ok:true}, clears the cookie)
        → authChannel.emit('loggedout')  →  session hook → status:'anon'
        → gate renders the login branch → user is at /login
```

`logout()` is unconditionally `200` (`auth-api-contract.md §3`), so there is no failure branch
to design; even if the network call fails we still drop local state to `anon` and route to
login (the server cookie is HttpOnly and will expire; a stale copy is the documented
stateless-cookie trade-off, `auth-session-architecture.md §2`). Sign-out is reachable from
every authenticated route because it lives in the always-mounted shell header.

---

## 6. Role-dependent UI now derives from the real session (and the one display gap)

**Confirmed:** every role-dependent branch already reads `session.role` / `session.businessId`,
not the constant — so once `useShellSession` returns the real actor, they follow automatically,
with **zero feature edits**:

- **Settings nav link** — gated `session.role === 'operator'` (`AppShell.tsx:44`). A real
  `business_admin` session hides it; a real `operator` shows it. (Covered by the existing
  `AppShell.nonOperator.test.tsx`, which already mocks a `business_admin` session.)
- **Entities / Plans / Settings** — receive `toEntitiesSession(session)` /
  `toPlansViewer(session)` / `toSettingsViewer(session)`; each adapter reads `role` +
  `businessId`. A `business_admin`'s `businessId` now pins every scoped list to their own
  business; an operator's `null` gives the operator view. The backend enforces the pin
  regardless — the UI simply reflects it.

**The one real gap — display fields.** `ShellSession` has `businessName` and `userName`, but
the actor contract (`{role, businessId, userId}`) supplies **neither**. Resolution, in scope,
no contract change:

- **`businessName`** — resolve client-side from the already-fetched businesses list
  (`useBusinessRefs()`, reused as-is): `businesses.find(b => b.id === actor.businessId)?.name`.
  For an operator (`businessId: null`) it stays `null`, exactly as today. This is a cosmetic
  label only; nothing authorizes off it.
- **`userName`** — the contract has no name. Minimal choice: use the email the user typed at
  login for the current tab, falling back to `actor.userId` after a refresh (when only
  `/session` is available). It is display-only; `userId` is a stable, correct fallback.
- **Recommended (out of scope, flag to the server track):** have `GET /api/v1/session` /
  `POST /api/v1/login` also return the user's `email` (or `displayName`) inside `actor`. That
  is a one-field, non-breaking addition and removes the fallback. Tracked as the open question
  below rather than assumed here.

The mapping lives in one place — `mapActorToSession(actor, businesses)` in `session.ts` — so
`role`/`businessId` come straight from the actor and the two cosmetic fields are derived beside
it.

---

## 7. Touched files (sized for one short session)

| # | File | New/Mod | Change |
|---|---|---|---|
| 1 | `apps/web/src/app/auth.ts` | **New** | `login()`, `logout()`, `fetchSession()`, `mapActorToSession()`, and the `authChannel`. ~60 lines. |
| 2 | `apps/web/src/app/LoginPage.tsx` (+ optional `login.css`) | **New** | The §3 screen ported from `prototype/login.html`. |
| 3 | `apps/web/src/app/session.ts` | **Modify** | Rewrite `useShellSession` → stateful `{status,session}` hook (fetch on mount + `authChannel` subscription). **Adapters `toEntitiesSession`/`toSettingsViewer`/`toPlansViewer` unchanged.** `DEFAULT_SESSION` deleted from the shipped path. |
| 4 | `apps/web/src/app/AppShell.tsx` | **Modify** | Add `AuthGate` (or a sibling wrapper); `AppShell` takes `session` as a prop; add the `sign-out` button. Route table + adapter calls otherwise unchanged. |
| 5 | `apps/web/src/main.tsx` | **Modify** | Install the global 401 `fetch` interceptor before render; render `<AuthGate/>` inside `<BrowserRouter>`. |
| 6 | `apps/web/src/app/__tests__/LoginPage.test.tsx` | **New** | mocked `200` → `onSuccess`; mocked `401` → inline `login-error`, `onSuccess` **not** called; fields carry the testids. |
| 7 | `apps/web/src/app/__tests__/session.test.ts` | **Modify** | Mock fetch: `{actor:{...}}` → `authed` with the mapped session; `{actor:null}` and a fetch **error** → `anon` (never `Platform Operator`). |
| 8 | `apps/web/src/app/__tests__/AppShell.test.tsx` | **Modify** | These currently rely on the hard-coded operator default rendering every route. They must now mock `useShellSession` → `authed(operator)` to exercise the shell, plus add: unauthenticated (`anon`) → redirects to `/login`; `sign-out` calls logout and lands on `/login`. |

**Note on test churn:** items 7–8 are *required* edits, not optional — the existing shell tests
assert behavior that only held under the constant. They flip from "default operator renders" to
"a mocked real session renders; no session redirects." `AppShell.nonOperator.test.tsx` already
mocks the hook and needs only a shape tweak (`{status:'authed', session:{...}}`).

---

## 8. Acceptance criteria

- [ ] **Login success** — with a seeded credential (from the first-run seed task), submitting
      `LoginPage` posts `{email,password}` to `POST /api/v1/login`, receives `200` + `Set-Cookie`,
      transitions to `authed`, and navigates to `/dashboard`.
- [ ] **Login failure** — a wrong password shows the inline `login-error` ("Incorrect email or
      password."), does **not** navigate, and does not log the user in. Unknown-email and
      wrong-password are indistinguishable (server-side, `auth-api-contract.md §1`).
- [ ] **Redirect when unauthenticated** — visiting any protected route (`/dashboard`,
      `/entities`, `/plans`, `/plans/:id`, `/settings`) with no valid session redirects to
      `/login`. `GET /api/v1/session` returning `{actor:null}` is the trigger; no default
      identity is ever assumed.
- [ ] **401 mid-session → login** — a `401` from any protected `/api/v1/*` call (e.g. after
      cookie expiry) flips the app to `anon` and lands the user on `/login` via the global
      interceptor, without editing any feature client.
- [ ] **Real per-user data** — logged in as the seeded `business_admin`, scoped lists
      (entities, plans, dashboard) show **that business's** data and only that business's;
      logged in as the `operator`, the operator view renders and the Settings nav link is
      visible. The visible role/scoping derives from the real actor, not `DEFAULT_SESSION`.
- [ ] **Working sign-out** — the visible `sign-out` control calls `POST /api/v1/logout`,
      clears the cookie, returns the user to `/login`; a subsequent `GET /api/v1/session`
      reports `{actor:null}`.
- [ ] **Refresh persists** — reloading the page while logged in re-fetches
      `GET /api/v1/session` and stays authenticated (cookie-backed, not JS-memory-only) — no
      re-login required until the cookie expires.
- [ ] **No silent fallback** — a `/session` fetch error resolves to `anon`, never to the old
      `Platform Operator` shape; `DEFAULT_SESSION` is unreachable from the shipped path.
- [ ] **No feature edits** — `git diff` touches only `apps/web/src/app/**` and `apps/web/src/main.tsx`;
      nothing under `apps/web/src/features/**`.

---

## STATUS

- **Proven (read with tools this session):** `docs/architecture/auth-session-architecture.md` and
  `docs/specs/auth-api-contract.md` (the `{actor:{role,businessId,userId}}` contract, `200 {actor:null}`
  for the session read, the login/logout wire shapes); `apps/web/src/app/AppShell.tsx`,
  `session.ts` (the hard-coded `DEFAULT_SESSION` at 26-36), `main.tsx`, `useBusinessRefs.ts`,
  both existing AppShell tests; the three per-feature API clients (`plans/api.ts`,
  `settings/api/settingsApi.ts`, `entities/api/http.ts` — all `credentials:'include'`, all
  throw a status-carrying error on `401`); both duplicate `SessionContext`s; the designed
  `prototype/login.html` (field names, testids, error copy); and the aligned task rows in
  `docs/product/delivery-plan-goal-based-agents-auth.md` (Area 3, T-LOGIN-UI-01/02/03).
- **Unproven:** design only — no code was written or run this session; no login screen,
  `AuthGate`, `auth.ts`, or interceptor exists yet, and no test was executed. Whether the
  global `window.fetch` wrapper interacts cleanly with jsdom/vitest mocks in the existing test
  harness is untested (the test may need to stub at the `auth.ts` layer instead).
- **Open questions:** (1) Should `GET /api/v1/session` / `POST /api/v1/login` also return the
  user's `email`/`displayName` in `actor`? — recommended (one non-breaking field) so `userName`
  isn't a `userId` fallback (§6); needs the server track's sign-off. (2) Do we preserve and
  restore the originally-requested deep link after login (`state.from`), or always land on
  `/dashboard`? — proposed: restore if present, else `/dashboard`; low-cost either way.
  (3) Prefer the global `fetch` interceptor for 401-redirect, or accept a small shared
  `apiFetch` edit? — this doc chooses the interceptor to honor the "no feature edits"
  invariant; revisit only if the wrapper proves brittle under test.
