import { test, expect } from '@playwright/test'

// Browser-level proof for the requirement's fix #1: "the Plans UI and Dashboard
// actually load (verify with the server running: no 404s)". Drives the real UI as a
// user would — login.spec.ts / businesses.spec.ts already cover login itself; this
// spec is scoped to the two screens that were 404ing (docs/architecture/api-review.md Finding 1,
// README "Known limitations") before the fix.

async function loginAsAdmin(page: import('@playwright/test').Page) {
  await page.goto('/login')
  await page.getByTestId('login-email').fill('admin@sample-business.example')
  await page.getByTestId('login-password').fill('ChangeMe!Sample2026')
  await page.getByTestId('login-submit').click()
  await expect(page.getByTestId('app-shell')).toBeVisible()
}

test('AC1: the Plans screen loads with no 404s against the live server', async ({ page }) => {
  const notFoundCalls: string[] = []
  page.on('response', (res) => {
    if (res.status() === 404 && res.url().includes('/api/v1/')) notFoundCalls.push(res.url())
  })

  await loginAsAdmin(page)
  await page.getByTestId('nav-plans').click()

  // Either real plan cards or the genuine empty-filter state — never the error banner
  // that an unhandled 404 from useAgentPlans would render.
  await expect(page.locator('.eko-board, .eko-empty').first()).toBeVisible()
  await expect(page.locator('.eko-alert--error')).toHaveCount(0)

  expect(notFoundCalls, `unexpected 404s: ${notFoundCalls.join(', ')}`).toEqual([])
})

test('AC1: the Dashboard screen loads with no 404s and renders real KPI data', async ({ page }) => {
  const notFoundCalls: string[] = []
  page.on('response', (res) => {
    if (res.status() === 404 && res.url().includes('/api/v1/')) notFoundCalls.push(res.url())
  })

  await loginAsAdmin(page)
  await page.getByTestId('nav-dashboard').click()

  await expect(page.getByTestId('dashboard-loading')).toHaveCount(0)
  // Seeded data (tools/lib/seedData.js) always produces at least one in-progress or
  // achieved goal, so the KPI tile must show a real count, not the placeholder dash a
  // failed/404'd summary fetch would leave behind.
  await expect(page.getByText('Goals in progress / achieved')).toBeVisible()
  await expect(page.locator('text=/^—\\s*\\/\\s*—$/')).toHaveCount(0)

  expect(notFoundCalls, `unexpected 404s: ${notFoundCalls.join(', ')}`).toEqual([])
})
