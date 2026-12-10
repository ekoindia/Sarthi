# Test report — Login screen redesign with real Eko logo (track/it16_login-screen-redesign)

**Scope tested:** `apps/web/src/features/auth/` (`LoginPage.tsx`, `login.css`,
`__tests__/LoginPage.test.tsx`) and the `apps/web/src/components/branding/` `EkoLogo`
component it consumes (built by the companion `design-foundation-logo` track,
already merged into this branch). This new `features/auth/` module is a
self-contained, **not-yet-wired** replacement for `apps/web/src/app/LoginPage.tsx` —
per the implementation commit's own message, wiring the `/login` route to it is
an assembly-step task outside this track's scope. Verified that `apps/web/src/app/`
was untouched by this track's commit (`git diff --name-status HEAD~1 HEAD` shows
only the 3 new `features/auth/` files added).

**Acceptance criteria used:** no numbered `docs/acceptance-criteria.md` exists in
this worktree. Criteria below are drawn from the requester's three verbatim asks
(only #3 is in this track's scope — asks #1/#2 land on Plans/Dashboard, out of
scope for `features/auth/`) and `docs/product/changes/DESIGN-CHANGE.md` §6.1 "Login (`/login`)",
which is the approved, numbered-in-spirit spec for exactly this screen.

**Method:** unit/integration tests only (Vitest + Testing Library, jsdom), per
instructions — this worktree does not serve the app. One Playwright spec was
**written, not run** for the post-merge Verify step (needs both a live server and
the `/login` route wired to this component first).

**Install:** `apps/web/node_modules` was already present (shared with sibling tracks in
this checkout); no reinstall performed. Ran `npx vitest run src/features/auth
src/components/branding` directly.

## Results — mapped to DESIGN-CHANGE §6.1 / ask #3

| # | Criterion | Verdict | Evidence |
|---|---|---|---|
| 1 | The real Eko logo (unchanged brand asset) sits on a white pill at the top of the gradient aside | **PASS** | `LoginPage.test.tsx` — "renders the real Eko logo twice: aside pill + card mark" asserts `.logo-pill .eko-logo` exists with an `img[alt="Eko"]`; "renders the aside logo without the white-drop blend" asserts it sits on its own white pill (`blend={false}`, per `EkoLogo.tsx`'s documented contract for that placement). `EkoLogo.test.tsx` independently proves the underlying `<img src={ekoLogoUrl}>` contract. |
| 2 | The same logo asset (smaller) renders again above the "Sign in" card heading | **PASS** | Same test asserts `.cardmark .eko-logo` also resolves to an `img[alt="Eko"]` — 2 logo images total, both the one bundled asset (`ekoLogoUrl`), never a re-lettered/re-cropped variant. |
| 3 | Two-column split, gradient aside, fields, test-ids, error copy, "Keep me signed in", "Forgot password?" — no behaviour change from the prior screen | **PASS** | New test "keeps the two-column split and the 'no behaviour change' fields..." asserts `.auth-wrap`/`.auth-aside`/`.auth-panel` all render and both retained-copy strings are present. "carries the documented fields and testids" confirms `login-email`/`login-password`/`login-submit` test-ids and no stray error on mount. |
| 4 | A successful login (200) emits the `login` event with the actor and shows no error | **PASS** | "200 -> emits 'login' with the actor, shows no error" — mocks `fetch`, submits the form, asserts `authChannel`'s `login` listener fires with the actor and `login-error` stays absent. |
| 5 | Invalid credentials (401) show "Incorrect email or password.", clear only the password, and never emit `login` | **PASS** | "401 -> shows..." asserts the exact error copy, `login-password` cleared, and the `login` listener never called. |
| 6 | Submit is disabled while the request is in flight | **PASS** | "disables the submit button while the request is in flight" holds the fetch promise open, asserts `login-submit` is disabled, then resolves and asserts it re-enables. |
| 7 | Mobile (<820px): aside hides, logo remains visible above the card | **NOT UNIT-TESTABLE here — written as e2e, not run** | This is a `@media (max-width: 820px)` CSS rule (`login.css`); jsdom does not lay out or evaluate media queries, so a meaningful assertion needs a real viewport. Covered by the new `apps/web/src/features/auth/e2e/login.spec.ts` ("AC7: below 820px the gradient aside hides..."), unrun in this worktree. Static check: `login.css` confirms the rule (`.auth-aside { display: none }` under `@media (max-width: 820px)`), and the card-mark logo is a sibling in `.auth-panel`, which stays visible — layout intent is correct by inspection, but not proven by an executed test. |
| 8 | Apple-calm finish (10px rounder controls, calmer `#f6f6f7` form-side canvas, softer focus ring) is scoped locally to this screen and does not touch the shared `design-tokens.css` | **PASS (static check)** | `git diff --name-status HEAD~1 HEAD` for the implementation commit shows only `LoginPage.tsx` / `login.css` / `LoginPage.test.tsx` added — `entities/design-tokens.css` (the shared token file another track owns) is untouched. `login.css`'s own header comment and the `--auth-*` custom properties (`--auth-bg`, `--auth-r-ctrl`, `--auth-focus-ring`) confirm the overrides are locally scoped to `.auth-wrap`, not redefinitions of the shared `--efd-*` tokens. |

## Test files

- `apps/web/src/features/auth/__tests__/LoginPage.test.tsx` — **7 tests** (6 pre-existing +
  1 new: the "two-column split / no-behaviour-change fields" test added this pass to
  close the gap on criterion 3, which the pre-existing suite exercised only partially
  via test-ids, not the retained copy/structure).
- `apps/web/src/components/branding/__tests__/EkoLogo.test.tsx` — **9 pre-existing tests**,
  re-run unmodified as a dependency check (the login screen's logo contract rests on
  this component's behaviour).
- `apps/web/src/features/auth/e2e/login.spec.ts` — **new, 4 tests, NOT run.** Written for
  the post-merge Verify step once (a) a real server is available and (b) `/login` is
  routed to this `features/auth/LoginPage` instead of the current `app/LoginPage.tsx`.
  Does not duplicate the existing canonical `tests/e2e/login.spec.ts` (pre-redesign
  auth flow, out of this track's write scope).

No test was weakened, skipped, or deleted. No production/real personal data used —
fixtures reuse the same seeded sample credential (`admin@sample-business.example` /
`ChangeMe!Sample2026`) already used throughout this repo's test suites.

## Full run

```
$ npx vitest run src/features/auth src/components/branding   # (from apps/web/)
 Test Files  2 passed (2)
      Tests  16 passed (16)
```

## Notes / non-blocking observations

- **Not wired to `/login` yet.** This track built a parallel, complete `features/auth/`
  module rather than editing `app/LoginPage.tsx` (that file is owned by other in-flight
  tracks per the implementation commit's own note). Nothing in this worktree currently
  routes real traffic to the redesigned screen — that is an explicit, acknowledged
  assembly-step dependency, not a defect in this track's own code. Flagging it here so
  it isn't missed at integration.
- Criterion 7 (mobile hide) is the only criterion not backed by an executed test in
  this pass, for the structural reason above (jsdom has no real viewport/media-query
  layout). This is the same limitation the sibling `login-ui-frontend` track's report
  notes for its own Playwright-deferred cases.

## STATUS

**Proven:** Criteria 1–6 and 8 (7 of 8) are proven passing by executed unit/integration
tests in this worktree — 16/16 tests pass, no regressions, one new test added to close
a real coverage gap (criterion 3). The `EkoLogo` dependency's own contract is proven by
its 9 pre-existing tests.

**Unproven:** Criterion 7 (mobile aside-hide behaviour) — CSS-only, not executable in
jsdom; written as an e2e test but not run here. The full end-to-end flow (real browser,
real `/login` route, real server) for all criteria is unproven in this worktree per
instructions — the new `apps/web/src/features/auth/e2e/login.spec.ts` exists for that at the
post-merge Verify step.

**Open questions:** Who/when wires `AppShell`'s `/login` route to
`features/auth/LoginPage` (replacing `app/LoginPage.tsx`)? Until that happens, this
redesign is unreachable by users despite being fully built and tested.
