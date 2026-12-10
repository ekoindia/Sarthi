# Test report — Restyle Dashboard on efd tokens

**Scope tested:** `apps/web/src/features/dashboard/` (`DashboardApp.tsx`, `DashboardPage.tsx`,
`dashboard.css`, `components/KpiTile.tsx`). Unit/integration only — this worktree does not
serve the app, so no browser/e2e tests were run here.

## Note on source of acceptance criteria

No `docs/acceptance-criteria.md` and no dashboard-specific section of
`docs/product/changes/DESIGN-CHANGE.md` exist for this track (that file/`prototype/redesign.html` cover
the separate Team/Settings change; neither mentions the Dashboard KPI restyle). The
numbered criteria below were derived directly from the task requirement text ("redesign
the Dashboard onto efd tokens — restyle KPI cards, spacing, typography; keep the same
data/metrics") and the shipped implementation commit `5adbe4a`'s own description of what
it built. Each is tested individually.

## Criteria & results

| # | Criterion | Test | Result |
|---|---|---|---|
| 1 | The redesign is scoped to the Dashboard screen only (wrapped in `.efd-dashboard`) so it can never leak into Entities/Plans, which share the same base `.efd-*` classes. | `AC1 — root is scoped under .efd-dashboard` | **PASS** |
| 2 | Visual-only redesign: same data and metrics — all 6 KPI tiles still render with their existing labels and values unchanged. | `AC2 — same data and metrics, all 6 KPI tiles present` | **PASS** |
| 3 | KPI cards are built from the canonical efd design-system component classes (`.efd-kpis`/`.efd-kpi`), not one-off ad hoc markup, per the "consume the canon, don't invent it" rule in `docs/product/changes/DESIGN-CHANGE.md` §1.1. | `AC3 — KPI cards use canonical efd component classes` | **PASS** |
| 4 | Restyling the interactive KPI tile ("Plans generated today") did not break its existing click-to-filter behaviour. | `AC4 — interactive KPI tile keeps its click behaviour after restyle` | **PASS** |
| 5 | The new `dashboard.css` uses design tokens only — no hard-coded colours — so light/dark stay in sync (canon rule, `docs/product/changes/DESIGN-CHANGE.md` §1.1: "Every new surface must consume these variables, not hard-coded values"). | `AC5/AC6 — dashboard.css is token-only …` (hex-colour check) | **PASS** |
| 6 | Every rule in `dashboard.css` is scoped under `.efd-dashboard` (mirrors criterion 1 at the CSS-source level, not just the rendered DOM). | `AC5/AC6 — dashboard.css is token-only …` (selector-scope check) | **PASS** |

## Regression check

Ran the full existing dashboard suite alongside the new tests (`DashboardPage.test.tsx`,
6 tests covering business-id scoping/AC-COV9b) — all 12 tests across both files pass. The
production build (`npm run build`) also succeeds with no errors.

## What was NOT tested here

- No pixel-level/visual-diff comparison against `prototype/redesign.html` was performed —
  that prototype has no Dashboard mockup to compare against (it only lists "Dashboard" in
  a nav placeholder); the criteria above are the closest verifiable proxy for "restyled
  onto efd tokens, same data."
- No e2e/browser test was run or added — the app is not served in this worktree. The
  Dashboard already had e2e-adjacent coverage via existing specs unrelated to styling; no
  new e2e spec was required by this track's scope (visual-only CSS/markup-class changes,
  fully verifiable via component tests + static CSS assertions).

## Commands run

```
npx vitest run src/features/dashboard   # 12/12 pass
npm run build                            # succeeds
```
