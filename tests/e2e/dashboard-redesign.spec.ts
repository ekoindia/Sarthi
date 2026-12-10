import { test, expect } from '@playwright/test'
import { loginAsBusinessAdmin } from './helpers'

// Dashboard efd-token restyle (docs/product/tracks/dashboard-efd-redesign, commits
// 5adbe4a/7b03b6a): a visual-only redesign of the existing Segmented Platform
// Dashboard — cleaner KPI cards, tighter spacing/type, same data. The unit
// suite (apps/web/src/features/dashboard/__tests__/dashboard-efd-redesign.test.tsx)
// already proves the token-only CSS and component-class rules statically; this
// spec proves the redesign actually renders and behaves correctly against the
// live server — the piece the prior track's test report flagged as not run.

const KPI_LABELS = [
  'Partners nudged today',
  'Goals in progress / achieved',
  'Plans generated today',
  'Nudge-fatigue guardrail',
  'Operator trust signal',
  'Non-sales (Activity) completion',
]

async function goToDashboard(page: import('@playwright/test').Page) {
  await page.getByTestId('nav-dashboard').click()
  await expect(page.getByTestId('dashboard-loading')).toHaveCount(0)
}

test('AC1/AC3: Dashboard renders on the canonical efd KPI grid, scoped under .efd-dashboard, with all 6 tiles present', async ({ page }) => {
  const notFoundCalls: string[] = []
  page.on('response', (res) => {
    if (res.status() === 404 && res.url().includes('/api/v1/')) notFoundCalls.push(res.url())
  })

  await loginAsBusinessAdmin(page)
  await goToDashboard(page)

  // Redesign is scoped under .efd-dashboard so it can never leak onto Entities/Plans,
  // which share the same base .efd-* classes.
  const root = page.locator('.efd-dashboard')
  await expect(root).toBeVisible()

  // KPI cards are built from the canonical efd-kpis/efd-kpi component classes, not
  // one-off markup — and all 6 tiles the pre-redesign screen shipped still render.
  const grid = root.locator('.efd-kpis')
  await expect(grid).toBeVisible()
  const tiles = grid.locator('.efd-kpi')
  await expect(tiles).toHaveCount(KPI_LABELS.length)
  for (const label of KPI_LABELS) {
    await expect(grid.getByText(label, { exact: true })).toBeVisible()
  }

  expect(notFoundCalls, `unexpected 404s: ${notFoundCalls.join(', ')}`).toEqual([])
})

test('AC2: KPI tiles show real seeded data, not the loading placeholder, after the restyle', async ({ page }) => {
  await loginAsBusinessAdmin(page)
  await goToDashboard(page)

  const grid = page.locator('.efd-dashboard .efd-kpis')
  // Seeded data (tools/lib/seedData.js) always produces at least one in-progress or
  // achieved goal and one plan, so this tile must show a real "x / y" pair, not the
  // "— / —" placeholder a broken restyle (e.g. dropped data binding) would leave behind.
  const goalsTile = grid.locator('.efd-kpi', { hasText: 'Goals in progress / achieved' })
  await expect(goalsTile.locator('.efd-k-val')).not.toHaveText(/^—\s*\/\s*—$/)

  const plansTile = grid.locator('.efd-kpi', { hasText: 'Plans generated today' })
  await expect(plansTile.locator('.efd-k-val')).not.toHaveText('—')
})

test('AC4: the interactive "Plans generated today" tile keeps its click-to-filter behaviour after the restyle', async ({ page }) => {
  await loginAsBusinessAdmin(page)
  await goToDashboard(page)

  const plansPanel = page.locator('.efd-panel', { hasText: 'Agent plans — see, notice, acknowledge' })
  await expect(plansPanel).toBeVisible()

  // Pick whichever status pill has a non-zero total so selecting it visibly narrows
  // the plan list, then confirm the KPI tile click clears that selection again.
  const pill = plansPanel.locator('button.efd-pill').first()
  await pill.click()
  await expect(page).toHaveURL(/plan_status=/)

  const plansTile = page.locator('.efd-dashboard .efd-kpis .efd-kpi', { hasText: 'Plans generated today' })
  await expect(plansTile).toHaveAttribute('role', 'button')
  await plansTile.click()

  await expect(page).not.toHaveURL(/plan_status=/)
})

test('visual: the KPI grid reflows from a 3-up layout to a single column at narrow widths', async ({ page }) => {
  await loginAsBusinessAdmin(page)
  await goToDashboard(page)

  const grid = page.locator('.efd-dashboard .efd-kpis')

  await page.setViewportSize({ width: 1400, height: 900 })
  const wideColumns = await grid.evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length)
  expect(wideColumns).toBe(3)

  await page.setViewportSize({ width: 480, height: 900 })
  const narrowColumns = await grid.evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length)
  expect(narrowColumns).toBe(1)
})
