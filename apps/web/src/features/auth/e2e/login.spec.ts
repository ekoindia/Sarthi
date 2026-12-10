import { test, expect } from '@playwright/test'

// WRITTEN, NOT RUN in this worktree (no server available here). See
// docs/product/tracks/login-screen-redesign/test-report.md. Covers the redesigned
// features/auth/LoginPage (docs/product/changes/DESIGN-CHANGE.md §6.1: real Eko logo on the
// login screen, ask #3) against a live server, once this component is wired
// to the /login route (an assembly-step dependency this track does not own —
// see the "feat(auth): redesign login screen" commit message). Relocate to
// tests/e2e/ (playwright.config.ts testDir) at that point; the canonical
// tests/e2e/login.spec.ts already covers the pre-redesign auth flow and
// should not be duplicated here.

test('AC1/AC2: the real Eko logo renders on the login screen, twice, as an accessible image', async ({
  page,
}) => {
  await page.goto('/login')
  const logos = page.getByRole('img', { name: 'Eko' })
  await expect(logos).toHaveCount(2)
  for (const logo of await logos.all()) {
    await expect(logo).toBeVisible()
  }
})

test('AC3: no behaviour change — a valid login still reaches the app shell', async ({ page }) => {
  await page.goto('/login')
  await page.getByTestId('login-email').fill('admin@sample-business.example')
  await page.getByTestId('login-password').fill('ChangeMe!Sample2026')
  await page.getByTestId('login-submit').click()
  await expect(page.getByTestId('app-shell')).toBeVisible()
})

test('AC4: no behaviour change — invalid credentials show the inline error and clear the password', async ({
  page,
}) => {
  await page.goto('/login')
  await page.getByTestId('login-email').fill('admin@sample-business.example')
  await page.getByTestId('login-password').fill('wrong-password')
  await page.getByTestId('login-submit').click()
  await expect(page.getByTestId('login-error')).toHaveText('Incorrect User ID or password.')
  await expect(page.getByTestId('login-password')).toHaveValue('')
})

test('AC7: below 820px the gradient aside hides but the logo stays visible above the card', async ({
  page,
}) => {
  await page.setViewportSize({ width: 600, height: 900 })
  await page.goto('/login')
  await expect(page.locator('.auth-aside')).toBeHidden()
  await expect(page.getByRole('img', { name: 'Eko' }).first()).toBeVisible()
})
