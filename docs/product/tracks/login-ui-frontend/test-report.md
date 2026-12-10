# Test report — Login screen + real session in AppShell (track/it5_login-ui-frontend)

**Scope tested:** `apps/web/src/app/` (`AppShell.tsx`, `LoginPage.tsx`, `session.ts`, `auth.ts`,
`useBusinessRefs.ts`). There is no `apps/web/src/features/auth/` directory — the auth client
(`auth.ts`) and login screen (`LoginPage.tsx`) live directly under `apps/web/src/app/`, so all
tests for this track live under `apps/web/src/app/__tests__/` and `apps/web/src/app/e2e/`.

**Acceptance criteria used:** `docs/specs/acceptance-criteria-and-coverage.md` §1 Slice (b)
(AC-B1–AC-B6) — this is this repo's one numbered acceptance-criteria document, dated
2026-07-28. Slice (a)/(c)/(e)/(f) and the Security ACs belong to other tracks
(`auth-session-server`, seed, agent-loop) and are out of scope here except where this
track's frontend code is the thing under test.

**Method:** unit/integration tests only (Vitest + Testing Library, jsdom). **No dev
server, no backend, no Playwright run** — per instructions, this worktree cannot serve
the app. One new Playwright spec was written (not run) for the post-merge Verify step.

**Install:** `apps/web/node_modules` (incl. `vitest`, `@testing-library/*`) was already present;
no reinstall was performed. `npm test` (`vitest run`, from `apps/web/`) was invoked directly —
this runs exactly the 6 (now 7) files under `apps/web/src/app/__tests__/` (the `entities`/
`settings` features are separate sub-packages with their own `vitest.config.ts`, out of
this track's scope).

## Results summary — AC-B1 through AC-B6

| # | Criterion | Verdict | Evidence |
|---|---|---|---|
| AC-B1 | Unauthenticated visit to any shell route renders `/login`, never the dashboard | **PASS** | `AppShell.test.tsx` — "redirects any protected path to /login when signed out" (`/plans`), "renders the login screen directly at /login when signed out". New `AppShell.signout.integration.test.tsx` — "an unauthenticated visit to a deep shell route (`/plans/plan-123`) renders the login screen" using the **real** (unmocked) `useShellSession`, not a mocked session state. The implementation is a blanket `<Route path="*" element={<Navigate to="/login"/>}>` under the `anon` branch, so these cases generalize to every route. |
| AC-B2 | A logged-in `business_admin` sees only their own business's data throughout the shell (Dashboard/Entities/Plans/Settings) | **PARTIAL — wiring proven, data-scoping unproven here** | `session.test.tsx` proves `mapActorToSession`/`toEntitiesSession`/`toPlansViewer` carry `businessId`/`role` from the real actor into every feature's prop shape, and `AppShell.nonOperator.test.tsx` proves the shell renders for a `business_admin` session (not the old hard-coded operator shape). The actual "every screen reflects only `biz_sample`'s rows" guarantee requires a live backend returning real scoped data and is **not testable in this worktree** (no server) — written instead as an unrun Playwright flow in `apps/web/src/app/e2e/login.spec.ts` ("AC-B2: a business_admin logs in and sees their own business scoped..."), to run at the post-merge Verify step. |
| AC-B3 | A logged-in `operator` sees no implicit "all businesses" view | **PARTIAL — wiring proven, same as AC-B2** | `session.test.tsx`'s `toEntitiesSession(operator)`/`toPlansViewer(operator)` tests prove `businessId: null` is passed through unmodified (never coerced to "all") to every feature. The server's deny-by-default *rendering* of that state is the `entities`/`dashboard`/`plans` features' own concern (already covered by their own test suites per `docs/product/tracks/*`) and requires a live backend to prove end-to-end — out of scope for this pass. |
| AC-B4 | Sign-out control is visible whenever authenticated; activating it calls `POST /api/v1/logout` and returns to `/login` | **PASS** | `AppShell.test.tsx` — "the visible sign-out control calls auth.logout()" (mocked `logout`). New `AppShell.signout.integration.test.tsx` closes the gap that test left: it uses the **real**, unmocked `useShellSession` + `AppShell` together, mocks only `fetch`, and asserts the full chain — boot → authed shell (`app-shell` visible) → click `sign-out` → `fetch` called with `POST /api/v1/logout` → shell disappears → `login-submit` visible. This is the one test in this pass that proves the state transition, not just that a function was called. |
| AC-B5 | Refreshing the page preserves the logged-in session (not held only in JS state) | **PASS** | `session.test.tsx` — "resolves to authed... when /session returns an actor" (a fresh mount re-fetches `GET /api/v1/session`, which is exactly what happens on a real browser refresh for a client-rendered SPA with a cookie session). `AppShell.signout.integration.test.tsx`'s first test also mounts fresh and asserts the authenticated shell renders from a real `GET /api/v1/session` response — no client-side default is substituted. |
| AC-B6 | No silent fallback to the old hard-coded default on any error; `DEFAULT_SESSION` unreachable from the shipped `useShellSession()` path | **PASS** | `session.test.tsx` — "resolves to anon... when /session returns {actor:null}" and "...on a fetch error" — both assert the resulting state is `anon`, never an authed session. Static check: `grep -ri DEFAULT_SESSION apps/web/src/app` finds no match in `session.ts`/`auth.ts`/`AppShell.tsx`; the only `DEFAULT_SESSION`-like symbols in the tree are unrelated `SessionContext.tsx` defaults in the `entities`/`settings` features (pre-existing, different modules, not reachable from `useShellSession()`). |

## New test files added this pass

- `apps/web/src/app/__tests__/AppShell.signout.integration.test.tsx` (**new**, 2 tests) — the
  one integration test in this pass that exercises `AppShell` + the real `useShellSession`
  together (no mocked session state), closing the gap that the existing, more numerous
  unit tests (which mock `useShellSession` to a fixed value to test the route table)
  structurally couldn't close: proving the actual boot → authed → sign-out → anon → login
  state machine, in one render tree, against a mocked `fetch` only.
- `apps/web/src/app/e2e/login.spec.ts` (**new, NOT run**) — a Playwright spec covering
  AC-B1/AC-B2/AC-B4/AC-B5 end to end against a served app + real backend, following the
  `apps/web/src/features/settings/e2e/settings.spec.ts` precedent (write now, relocate to
  `tests/e2e/` once the app is actually served). Uses the seeded credential documented in
  `docs/runbooks/first-run-seed.md` / `docs/specs/acceptance-criteria-and-coverage.md` §3.

All pre-existing test files under `apps/web/src/app/__tests__/` (`AppShell.test.tsx`,
`AppShell.nonOperator.test.tsx`, `auth.test.ts`, `LoginPage.test.tsx`, `session.test.tsx`,
`useBusinessRefs.test.tsx`) were read, verified against the code, and re-run — none were
weakened, skipped, or deleted.

## Full suite run

```
$ npm test   # (from apps/web/)
 Test Files  7 passed (7)
      Tests  40 passed (40)
```

(6 pre-existing files / 38 tests, plus the 1 new file / 2 tests added this pass. The
Playwright spec is not part of this run — it uses the Playwright test runner's fixtures,
not Vitest's, and is not invoked by `npm test`.)

## Notes / non-blocking observations

- **Settings nav visibility vs. AC-B2's literal wording:** `AppShell.tsx`'s nav only shows
  the Settings link for `role === 'operator'` (business_admin never sees a Settings nav
  entry — `AppShell.nonOperator.test.tsx` asserts this explicitly). This is **pre-existing
  behavior from the earlier `compose-frontend` track** (`docs/product/tracks/compose-frontend/test-report.md`
  T3: "Settings link hidden for non-operator"), not something this track introduced or
  changed. AC-B2 lists Settings among the screens a business_admin should see, and the
  PRD's own end-to-end scenario (§3, step 3) has the `business_admin` opening Settings to
  confirm the LLM provider — which conflicts with the nav gate as currently coded. This is
  a genuine product-rule tension the coverage doc itself doesn't resolve; changing the
  nav-gating rule is a business decision outside this track's scope (real login + session
  wiring), so it was left as-is and flagged here rather than silently "fixed" by this
  Tester pass. The `/settings` **route** itself mounts for any authenticated role (only the
  nav *link* is gated), so a business_admin can still reach Settings by direct navigation.
- React `act()` console warnings appear when `AppShell.test.tsx` mounts the full feature
  tree (Dashboard/Entities async state settling after assertions) — pre-existing, cosmetic,
  not a failure; carried over from the `compose-frontend` track's own test report.
- AC-B2/AC-B3's full "only this business's rows, never another's" guarantee is a
  cross-cutting, backend-dependent claim (same one `AC-SEC1-5` exist to prove at the HTTP
  level) — this track's own code (session adapters + shell wiring) is proven correct; the
  server-side enforcement is the `auth-session-server` track's job
  (`docs/product/tracks/auth-session-server/test-report.md`), and the fully-wired UI claim needs the
  live Playwright run this pass could not perform.

## STATUS

**Proven:** All 6 pre-existing `apps/web/src/app/__tests__/` test files re-verified passing
against the current code (no regressions). One new integration test file added and passing,
closing the one real gap found: AC-B4's full sign-out state-transition was previously only
proven piecewise (logout() called; useShellSession reacts to `authChannel` events) across
three separate test files, never as one render-tree assertion using the real hook. AC-B1,
AC-B4, AC-B5, AC-B6 are fully covered by unit/integration tests against this track's own
code. AC-B2 and AC-B3's *wiring* (session/actor data reaching each feature's props
correctly, `businessId: null` never coerced to "all") is proven; their *rendered,
backend-scoped data* half is not testable without a live server and is written as an unrun
Playwright spec (`apps/web/src/app/e2e/login.spec.ts`) for the post-merge Verify step.

**Unproven:** The literal "every screen reflects `biz_sample`'s data only" (AC-B2) and "the
UI reflects the server's deny-by-default response" (AC-B3) claims — both require a running
backend + served UI, which this worktree does not have. The new Playwright spec exercises
these flows but was not executed here. Cross-tenant enforcement itself (AC-SEC1-5) is the
`auth-session-server` track's test surface, not this one's.

**Open questions:** Whether the Settings-nav operator-only gate (noted above) should be
revisited now that the PRD's end-to-end scenario has a business_admin opening Settings —
flagged for a product decision, not changed in this pass since it predates and is outside
this track's stated scope (real login + session wiring, not nav-visibility business rules).
