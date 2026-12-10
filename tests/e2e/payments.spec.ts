import { test, expect } from '@playwright/test'
import { loginAsOperator } from './helpers'

test('checkout charges through the payment provider seam and records a paid order', async ({ page }) => {
  await loginAsOperator(page)
  await page.getByTestId('tab-checkout').click()

  await page.getByTestId('checkout-amount').fill('2500')
  await page.getByTestId('pay').click()

  await expect(page.getByTestId('checkout-result')).toContainText(/paid/i)
  // The paid order shows up in the order history with a Refund action.
  await expect(page.getByTestId('orders')).toContainText('paid')
})

test('the magic decline amount (42) is declined — unhappy path works with no gateway', async ({ page }) => {
  await loginAsOperator(page)
  await page.getByTestId('tab-checkout').click()

  await page.getByTestId('checkout-amount').fill('42')
  await page.getByTestId('pay').click()

  await expect(page.getByTestId('checkout-result')).toContainText(/declined/i)
  await expect(page.getByTestId('orders')).toContainText('declined')
})

test('a paid order can be refunded', async ({ page }) => {
  await loginAsOperator(page)
  await page.getByTestId('tab-checkout').click()

  await page.getByTestId('checkout-amount').fill('999')
  await page.getByTestId('pay').click()
  await expect(page.getByTestId('checkout-result')).toContainText(/paid/i)

  // Refund the most recent paid order (top of the DESC-ordered history).
  await page.getByTestId('orders').getByRole('button', { name: /refund/i }).first().click()
  await expect(page.getByTestId('orders')).toContainText('refunded')
})
