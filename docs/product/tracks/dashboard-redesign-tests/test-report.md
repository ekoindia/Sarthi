# Test report — Dashboard efd-token redesign (verification pass)

**Scope tested:** `apps/web/src/features/dashboard/` (`DashboardApp.tsx`, `DashboardPage.tsx`,
`dashboard.css`, `components/KpiTile.tsx`) and the e2e spec that exercises the redesign
live. This is a **verification** pass: the unit suite and the e2e spec already existed in
this branch's history (commits `5adbe4a`, `7b03b6a`, `d7a7c29`) before this run. This
session re-read the code, re-ran the existing tests to confirm they still pass, statically
checked the e2e spec against the current DOM/selectors, and re-ran the production build.
No test was weakened, skipped, or deleted; no new gaps were found that required new tests.

## Note on source of acceptance criteria

`docs/product/changes/DESIGN-CHANGE.md` and `prototype/redesign.html` in this worktree now document a
**different, later change** (Team / User-management Settings, `design(it807)`) — they
contain no Dashboard KPI content. This matches the prior track's own test report
(`docs/product/tracks/dashboard-efd-redesign/test-report.md`), which already flagged the same gap.
The numbered criteria below are unchanged from that report and are still the correct
proxy: they were derived from the task requirement text ("redesign the Dashboard onto efd
tokens — restyle KPI cards, spacing, typography; keep the same data/metrics") and the
shipped implementation commit `5adbe4a`'s own description.

## Criteria & results

| # | Criterion | Test (unit) | Test (e2e, written not run) | Result |
|---|---|---|---|---|
| 1 | The redesign is scoped to the Dashboard screen only (wrapped in `.efd-dashboard`) so it can never leak into Entities/Plans, which share the same base `.efd-*` classes. | `AC1 — root is scoped under .efd-dashboard` | `AC1/AC3` spec asserts `.efd-dashboard` visible | **PASS** |
| 2 | Visual-only redesign: same data and metrics — all 6 KPI tiles still render with their existing labels and values unchanged. | `AC2 — same data and metrics, all 6 KPI tiles present` | `AC2` spec asserts real seeded values, not placeholders | **PASS** |
| 3 | KPI cards are built from the canonical efd design-system component classes (`.efd-kpis`/`.efd-kpi`), not one-off ad hoc markup. | `AC3 — KPI cards use canonical efd component classes` | `AC1/AC3` spec asserts grid + 6 `.efd-kpi` tiles with correct labels | **PASS** |
| 4 | Restyling the interactive KPI tile ("Plans generated today") did not break its existing click-to-filter behaviour. | `AC4 — interactive KPI tile keeps its click behaviour after restyle` | `AC4` spec drives a live click and asserts the URL param clears | **PASS** |
| 5 | `dashboard.css` uses design tokens only — no hard-coded colours — so light/dark stay in sync. | `AC5/AC6 — dashboard.css is token-only …` (hex-colour check) | n/a (static CSS-source assertion, not browser-observable) | **PASS** |
| 6 | Every rule in `dashboard.css` is scoped under `.efd-dashboard` at the CSS-source level. | `AC5/AC6 — dashboard.css is token-only …` (selector-scope check) | n/a (static CSS-source assertion) | **PASS** |

Plus one additional live-only check beyond the numbered criteria: the e2e spec's
`visual:` test confirms the KPI grid reflows 3-up → 1-up at narrow viewport widths
(`gridTemplateColumns` computed-style check), which cannot be verified from a unit test
using jsdom (no real CSS layout engine).

## What I did this session

1. Read `docs/product/changes/DESIGN-CHANGE.md`, confirmed it documents the Team/Settings change, not
   Dashboard — re-confirmed the prior track's same finding rather than re-deriving it.
2. Re-read `dashboard.css`, `DashboardPage.tsx`, `DashboardApp.tsx`, `KpiTile.tsx` and both
   existing test files (`DashboardPage.test.tsx`, `dashboard-efd-redesign.test.tsx`) and
   `tests/e2e/dashboard-redesign.spec.ts` against current source.
3. Cross-checked every selector the e2e spec depends on
   (`nav-dashboard`, `dashboard-loading`, `.efd-dashboard`, `.efd-kpis`, `.efd-kpi`,
   `.efd-k-val`, `.efd-panel`) actually exists in the current `AppShell.tsx` /
   `DashboardPage.tsx` / `KpiTile.tsx` — all present, so the spec is not stale.
4. Ran `npx vitest run src/features/dashboard` — **12/12 pass** (2 files:
   `DashboardPage.test.tsx` 6 tests for AC-COV9b business scoping,
   `dashboard-efd-redesign.test.tsx` 6 tests for AC1–AC6 above).
5. Ran `npx playwright test --list tests/e2e/dashboard-redesign.spec.ts` — the 4 tests
   parse and register correctly against `playwright.config.ts` (this only lists tests; it
   does **not** launch a browser or hit a server, per this worktree's constraint that the
   app isn't served here).
6. Ran `npm run build` (web production build) — succeeds, no TypeScript/bundling errors.

## What was NOT run in this worktree (by design)

- The e2e spec (`tests/e2e/dashboard-redesign.spec.ts`) was **not executed** — this
  worktree does not serve the app. It is left in place for the post-merge Verify step,
  which runs e2e against the fully assembled app with a real server and seeded DB.
- No pixel-level/visual-diff comparison against `prototype/redesign.html` — that
  prototype (current version) has no Dashboard mockup at all (it's the Team/Settings
  change's prototype).

## Commands run

```
cd web && npx vitest run src/features/dashboard   # 12/12 pass
cd web && npm run build                            # succeeds
npx playwright test --list tests/e2e/dashboard-redesign.spec.ts   # 4 tests listed, no server started
```

## STATUS

**Proven (ran in this session, this run):** all 6 numbered criteria PASS via 12/12 unit
tests; production build succeeds; the pre-written e2e spec's selectors all match current
source and the spec is listable/valid under the project's Playwright config.

**Unproven:** the e2e spec's actual browser behaviour against a live server — must be
confirmed by the post-merge Verify step, not this worktree.

**Open questions:** none blocking. `docs/product/changes/DESIGN-CHANGE.md` / `prototype/redesign.html` no
longer describe the Dashboard change (they've been superseded by a later Team/Settings
track) — if a Dashboard-specific design doc is wanted for future reference, it would need
to be authored separately; it was out of scope for a Tester run to create one.
