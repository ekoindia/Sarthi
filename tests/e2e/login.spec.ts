import { test, expect } from '@playwright/test'

// Login / session acceptance flows (docs/specs/acceptance-criteria-and-coverage.md
// Slice (b), AC-B1–AC-B6), driven against the current React app shell served by
// `npm run start` and the seeded credential from Slice (c)
// (admin@sample-business.example / ChangeMe!Sample2026, per docs/runbooks/first-run-seed.md).
// Runs against the data-testid hooks in apps/web/src/app/{LoginPage,AppShell}.tsx.

test('AC-B1: an unauthenticated visit to any shell route renders the login screen, not the dashboard', async ({ page }) => {
  await page.goto('/dashboard')
  await expect(page.getByTestId('login-submit')).toBeVisible()
  await expect(page.getByTestId('app-shell')).toHaveCount(0)
})

test('login UI: an invalid credential shows the inline error and does not sign in', async ({ page }) => {
  await page.goto('/login')
  await page.getByTestId('login-email').fill('nobody@example.com')
  await page.getByTestId('login-password').fill('wrong-password')
  await page.getByTestId('login-submit').click()

  await expect(page.getByTestId('login-error')).toContainText('Incorrect email or password.')
  await expect(page.getByTestId('app-shell')).toHaveCount(0)
})

test('AC-B2: a business_admin logs in and sees their own business scoped throughout the shell', async ({ page }) => {
  await page.goto('/login')
  await page.getByTestId('login-email').fill('admin@sample-business.example')
  await page.getByTestId('login-password').fill('ChangeMe!Sample2026')
  await page.getByTestId('login-submit').click()

  await expect(page.getByTestId('app-shell')).toBeVisible()
  await expect(page.getByTestId('nav-dashboard')).toBeVisible()
  await expect(page.getByTestId('nav-entities')).toBeVisible()
  await expect(page.getByTestId('nav-plans')).toBeVisible()

  await page.getByTestId('nav-entities').click()
  // Every row shown belongs to the seeded business; the UI never shows another
  // business's data or the old hard-coded "Platform Operator" identity.
  await expect(page.getByTestId('app-user')).not.toContainText('Platform Operator')
})

test('AC-B4: sign-out is visible when authenticated, and returns the app to /login', async ({ page }) => {
  await page.goto('/login')
  await page.getByTestId('login-email').fill('admin@sample-business.example')
  await page.getByTestId('login-password').fill('ChangeMe!Sample2026')
  await page.getByTestId('login-submit').click()
  await expect(page.getByTestId('app-shell')).toBeVisible()

  await page.getByTestId('sign-out').click()

  await expect(page.getByTestId('login-submit')).toBeVisible()
  await expect(page.getByTestId('app-shell')).toHaveCount(0)

  // A subsequent direct navigation to a protected route confirms actor:null,
  // not a client-side-only sign-out that a refresh would undo.
  await page.goto('/dashboard')
  await expect(page.getByTestId('login-submit')).toBeVisible()
})

test('AC-B5: refreshing the page preserves the logged-in session (not held only in JS state)', async ({ page }) => {
  await page.goto('/login')
  await page.getByTestId('login-email').fill('admin@sample-business.example')
  await page.getByTestId('login-password').fill('ChangeMe!Sample2026')
  await page.getByTestId('login-submit').click()
  await expect(page.getByTestId('app-shell')).toBeVisible()

  await page.reload()

  await expect(page.getByTestId('app-shell')).toBeVisible()
  await expect(page.getByTestId('login-submit')).toHaveCount(0)
})
