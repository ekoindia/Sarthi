import { Page, expect } from '@playwright/test'

// Signs in through the real login screen as a Platform Operator and waits for the
// authenticated shell to appear. Every spec starts from a clean browser context, so
// each drives login the way a user would.
export async function loginAsOperator(page: Page) {
  await page.goto('/')
  await expect(page.getByTestId('login')).toBeVisible()
  await page.getByTestId('role').selectOption('operator')
  await page.getByTestId('login').click()
  await expect(page.getByTestId('whoami')).toContainText('operator')
}

// Signs in as the seeded business_admin (docs/runbooks/first-run-seed.md §3.2) through the real
// email/password login screen used by the current app shell (see login.spec.ts).
export async function loginAsBusinessAdmin(page: Page) {
  await page.goto('/login')
  await page.getByTestId('login-email').fill('admin@sample-business.example')
  await page.getByTestId('login-password').fill('ChangeMe!Sample2026')
  await page.getByTestId('login-submit').click()
  await expect(page.getByTestId('app-shell')).toBeVisible()
}

// Navigates to Settings -> Team, which is where the business_admin's roster, search box
// and role filter live (apps/web/src/features/settings/components/TeamPage.tsx).
export async function goToTeam(page: Page) {
  await page.getByTestId('nav-settings').click()
  await expect(page.getByTestId('settings-team')).toBeVisible()
  await expect(page.getByTestId('team-table')).toBeVisible()
}

// A value unique per test run so re-running specs against the persistent dev DB never
// collides on a unique external_ref.
export function unique(prefix: string) {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1000)}`
}
