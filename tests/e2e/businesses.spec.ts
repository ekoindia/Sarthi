import { test, expect } from '@playwright/test'
import { loginAsOperator, unique } from './helpers'

test('operator can create a business and see it in the list', async ({ page }) => {
  await loginAsOperator(page)
  await page.getByTestId('tab-businesses').click()

  const ref = unique('acme')
  await page.getByTestId('businesses-external_ref').fill(ref)
  await page.getByTestId('businesses-name').fill('Acme Pvt Ltd')
  await page.getByTestId('businesses-submit').click()

  // The freshly created business appears in the reloaded list.
  await expect(page.getByTestId('businesses-list')).toContainText(ref)
  await expect(page.getByTestId('businesses-list')).toContainText('Acme Pvt Ltd')
})

test('invalid business ref is rejected with a validation message', async ({ page }) => {
  await loginAsOperator(page)
  await page.getByTestId('tab-businesses').click()

  await page.getByTestId('businesses-external_ref').fill('a') // too short (min 3)
  await page.getByTestId('businesses-name').fill('Bad Ref Co')
  await page.getByTestId('businesses-submit').click()

  await expect(page.getByTestId('businesses-create-msg')).toContainText(/external_ref|3-32|character/i)
})
