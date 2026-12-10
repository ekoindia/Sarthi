# Test report — Layout & logo redesign (three-panel inbox, Apple-calm, Eko logo)

**Scope tested:** the "layout & logo" redesign work in this worktree against the three
requester asks in `docs/product/changes/DESIGN-CHANGE.md` (the approved spec):

1. Three-panel professional layout (Plans hero surface).
2. Apple-calm mail-dashboard finish — covered by a separate, already-existing suite
   (`tests/e2e/dashboard-redesign.spec.ts`, `apps/web/src/features/dashboard/__tests__/*`) and
   **not duplicated here**, matching how the pre-existing
   `tests/e2e/layout-logo-redesign.spec.ts` scopes itself.
3. Eko logo present on the login screen and top-left of every authenticated screen.

This run is **unit/integration only** (Vitest + React Testing Library, jsdom). The app is
not served in this worktree, so no browser/e2e tests were executed. `tests/e2e/layout-logo-redesign.spec.ts`
already existed in-tree from a prior commit (`e5736bb`) — it was read and cross-checked for
staleness (`npx playwright test --list`, below) but not run, per this worktree's constraint.

## Headline finding: the redesign is built and unit-tested, but **not wired into the app that ships**

Three prior tracks (`design-foundation-logo`, `login-screen-redesign`, `three-panel-app-shell`)
each built a well-tested, isolated piece of this change:

- `apps/web/src/shell/{EkoLogo,AppRail,AppFrame,ThreePaneLayout}.tsx` — the global icon rail +
  logo + three-pane primitive.
- `apps/web/src/features/auth/LoginPage.tsx` + `apps/web/src/components/branding/EkoLogo.tsx` — the
  redesigned login screen with the real logo.

Each has its own passing suite (`apps/web/src/shell/__tests__/*`, `apps/web/src/features/auth/__tests__/LoginPage.test.tsx`,
`apps/web/src/components/branding/__tests__/EkoLogo.test.tsx` — 22 files / 115 tests, all green,
re-run this session). Their own code comments (`apps/web/src/shell/index.ts`) explicitly say an
"assembly step" wires them into the app without editing that folder — but no such step has
happened. **The real entry point, `apps/web/src/main.tsx` → `apps/web/src/app/AppShell.tsx`, still
imports the pre-redesign `apps/web/src/app/LoginPage.tsx` (a blank `.mark` placeholder square, no
image) and still renders the old plain-text `.app-nav` sidebar** — no `<EkoLogo>`, no
`<AppFrame>`/`<AppRail>` anywhere in it (confirmed via `git log -- apps/web/src/app/AppShell.tsx`:
last touched at `6d4718c`, before any of the three redesign tracks). Likewise
`apps/web/src/features/plans/PlansApp.tsx` still does a full-page swap (`view.name === "queue" ?
<ReviewQueue/> : <PlanDetail/>`) — it never imports `ThreePaneLayout`.

**Net effect: today, a real user signing in sees no Eko logo anywhere, and opening a plan
in Plans still replaces the whole queue instead of a three-pane inbox — none of asks #1/#3
are met in the shipped app, despite three tracks of component-level work.**

I wrote two new integration test files that exercise the actual mounted components (not the
isolated ones) to pin this down reproducibly, per repo convention for this Tester role
(`docs/product/tracks/team-filters-e2e/test-report.md` — write scope is `tests/` +
`docs/product/tracks/redesign-e2e-tests/`, not `apps/web/src`, so the fix itself is a product/wiring
decision flagged here rather than made by this pass):

- `tests/unit/shell-logo-integration.test.tsx` — renders the real, unmodified `AppShell`
  export at `/login` and at each authenticated route, asserting an accessible `img[alt="Eko"]`
  is present (it is not).
- `tests/unit/plans-three-pane-integration.test.tsx` — renders the real `PlansApp` with a
  mocked plans API, opens a plan, and asserts the plan card stays in the document afterward
  (it does not — the queue unmounts).

## Criteria & results

| # | Criterion (docs/product/changes/DESIGN-CHANGE.md) | Test | Result |
|---|---|---|---|
| 1 | `<EkoLogo>` renders the real bundled brand asset (not a redraw), sized per placement, with an accessible name (§5). | Pre-existing `apps/web/src/shell/__tests__/EkoLogo.test.tsx` (5 tests) + `apps/web/src/components/branding/__tests__/EkoLogo.test.tsx` — both re-run this session. | **PASS** (component level) |
| 2 | The login screen shows the real logo twice (aside pill + above the sign-in card), no behaviour change (§6.1). | Pre-existing `apps/web/src/features/auth/__tests__/LoginPage.test.tsx` — re-run this session. | **PASS** (component level) |
| 3 | The global rail pins the real logo top-left, nav items keep stable test-ids, active item gets the single selection accent, sign-out works (§6.2). | Pre-existing `apps/web/src/shell/__tests__/{AppRail,AppFrame}.test.tsx` — re-run this session. | **PASS** (component level) |
| 4 | `ThreePaneLayout` renders a list slot + an `aria-live="polite"` reading-pane slot, and drives the mobile single-pane push via `data-active-pane` (§5/§6.3). | Pre-existing `apps/web/src/shell/__tests__/ThreePaneLayout.test.tsx` — re-run this session. | **PASS** (component level) |
| **5** | **The Eko logo actually appears on the real `/login` screen the app serves (ask #3, end-to-end of the built component).** | New `tests/unit/shell-logo-integration.test.tsx` — `AC1` | **FAIL** — `AppShell.tsx` mounts the old placeholder `LoginPage`, not the redesigned one. |
| **6** | **The Eko logo is actually pinned top-left of every authenticated screen the app serves, for every route (ask #3, end-to-end).** | New `tests/unit/shell-logo-integration.test.tsx` — `AC2` (×4 routes: dashboard/entities/plans/settings) | **FAIL** — `AuthenticatedShell` renders the old text-only `.app-nav`; `AppRail`/`AppFrame` are never imported. |
| **7** | **Selecting a plan in the real Plans screen keeps the list visible in a reading pane, instead of navigating away from it (ask #1, end-to-end).** | New `tests/unit/plans-three-pane-integration.test.tsx` — `AC3` | **FAIL** — `PlansApp.tsx` still fully replaces the queue with the detail view; `ThreePaneLayout` is never imported. |

Criteria 1-4 confirm the delivered components are individually correct and already covered.
Criteria 5-7 are the ones that actually decide whether the requester's three asks are met by
the shipped app, and they fail — consistently and reproducibly.

## What I did this session

1. Read `docs/product/changes/DESIGN-CHANGE.md` in full and the delivered redesign source
   (`apps/web/src/shell/*`, `apps/web/src/features/auth/LoginPage.tsx`, `apps/web/src/components/branding/EkoLogo.tsx`,
   `apps/web/src/app/AppShell.tsx`, `apps/web/src/app/LoginPage.tsx`, `apps/web/src/features/plans/PlansApp.tsx`).
2. Traced `git log` per file to confirm which files each redesign track (`design-foundation-logo`,
   `login-screen-redesign`, `three-panel-app-shell`) actually touched, and confirmed
   `AppShell.tsx`/`PlansApp.tsx` were untouched by any of them.
3. Ran the full existing web unit suite: `cd web && npx vitest run` → **22 files, 115 tests,
   all pass** (baseline, unmodified).
4. Wrote `tests/unit/shell-logo-integration.test.tsx` and `tests/unit/plans-three-pane-integration.test.tsx`,
   reusing this repo's established pattern for a Tester whose write scope is `tests/` +
   `docs/product/tracks/<mine>/` (the standalone `tests/unit/vitest.config.mjs` already exists from
   the `team-filters-e2e` track and needed no changes).
5. Ran `cd web && npx vitest run -c ../tests/unit/vitest.config.mjs` → **6 of 10 new tests
   fail**, all with the expected, documented reason (the 4 pre-existing `team-filters.test.tsx`
   tests still pass, unaffected).
6. Cross-checked `tests/e2e/layout-logo-redesign.spec.ts` for staleness against current
   source/selectors, then `npx playwright test --list tests/e2e/layout-logo-redesign.spec.ts`
   — all 10 tests parse/register correctly (not stale), but per the finding above they would
   **fail** if run against the assembled app today, for the same wiring reason.
7. Ran `npm --prefix web run build` — production build succeeds, no TypeScript/bundling
   errors (confirms this is a wiring/composition gap, not a broken build).

## Commands run

```
cd web && npx vitest run                                          # 22 files, 115 tests, all pass (baseline)
cd web && npx vitest run -c ../tests/unit/vitest.config.mjs        # 3 files, 10 tests: 6 fail (new), 4 pass (pre-existing)
npm --prefix web run build                                        # succeeds
npx playwright test --list tests/e2e/layout-logo-redesign.spec.ts # 10 tests listed, no server started
```

## Why this was not fixed in this pass

Wiring `AppFrame`/`AppRail`/the redesigned `LoginPage` into `apps/web/src/app/AppShell.tsx`, and
`ThreePaneLayout` into `apps/web/src/features/plans/PlansApp.tsx`, means editing `apps/web/src`. That is
outside this Tester's write scope (`tests/` + `docs/product/tracks/redesign-e2e-tests/` only, per the
established convention in `docs/product/tracks/team-filters-e2e/test-report.md`), and it is a
non-trivial product/composition decision (which of the two now-duplicate `LoginPage`/`EkoLogo`
implementations becomes canonical, how `ReviewQueue`'s board rows map onto the new list slot,
role-gating `SHELL_NAV`'s Settings entry) rather than a test fix. It is flagged here, with
failing tests pinned to the exact gap, for whoever owns that assembly step next.

## What was NOT run in this worktree (by design)

- `tests/e2e/layout-logo-redesign.spec.ts` was **not executed** — this worktree does not
  serve the app. Per the finding above, expect it to **fail** at the post-merge Verify step
  until the wiring gap is closed — this is not a stale-spec problem, the spec is correct.
- No pixel-level/visual-diff comparison against `prototype/redesign.html`.

## STATUS

**Proven (ran in this session, this run):** the redesign's individual components
(`EkoLogo`, `AppRail`, `AppFrame`, `ThreePaneLayout`, the redesigned `LoginPage`) are correct
and covered — 115 pre-existing tests pass. The production build succeeds. **Conclusively
proven, via 2 new integration test files (6 failing tests), that none of this work is wired
into the app that `apps/web/src/main.tsx` actually mounts** — no Eko logo anywhere in the real
login screen or shell chrome, and Plans still does a full-page swap instead of a three-pane
inbox.

**Unproven:** real-browser/visual behaviour (frosted blur, hover-expand rail, responsive
breakpoints) — requires the post-merge Verify step against a served app, and is moot until
the wiring gap below is closed regardless.

**Open questions:** this worktree surfaced a genuine integration gap spanning three merged
tracks, not a testing gap — whoever runs the assembly/wiring step needs to: (a) pick one
`LoginPage`/`EkoLogo` pair as canonical (`apps/web/src/features/auth` + `apps/web/src/components/branding`,
or `apps/web/src/shell`'s `EkoLogo` re-pointed at the login screen — both render the same
`<img alt="Eko">` contract) and delete the other; (b) swap `AppShell.tsx`'s hand-rolled
`.app-nav` sidebar for `<AppFrame>`/`SHELL_NAV`; (c) restructure `PlansApp.tsx` to compose
`ReviewQueue` + `PlanDetail` inside `<ThreePaneLayout>` with selection state instead of a
view-swap. None of that was done here — it is out of a Tester's scope and belongs to a
follow-up implementation track.
