import { test, expect } from '@playwright/test'
import { loginAsOperator } from './helpers'

test('app shell loads without a blank/Cannot-GET page', async ({ page }) => {
  const res = await page.goto('/')
  expect(res?.status()).toBe(200)
  await expect(page.getByTestId('app')).toBeVisible()
  // The login screen — not an empty body — is rendered.
  await expect(page.getByTestId('login')).toBeVisible()
})

test('operator can sign in and see the entity workspace', async ({ page }) => {
  await loginAsOperator(page)
  await expect(page.getByTestId('whoami')).toContainText('operator')
  await expect(page.getByTestId('tab-businesses')).toBeVisible()
  await expect(page.getByTestId('tab-checkout')).toBeVisible()
  await expect(page.getByTestId('tab-outbox')).toBeVisible()
})

test('sign out returns to the login screen', async ({ page }) => {
  await loginAsOperator(page)
  await page.getByTestId('logout').click()
  await expect(page.getByTestId('login')).toBeVisible()
})
