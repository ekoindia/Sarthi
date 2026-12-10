import { test, expect } from '@playwright/test'

// Starter — replace with real flows from the acceptance criteria (one per criterion).
test('app loads', async ({ page }) => {
  await page.goto('/')
  await expect(page.locator('body')).toBeVisible()
})
