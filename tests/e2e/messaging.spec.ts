import { test, expect } from '@playwright/test'
import { loginAsOperator, unique } from './helpers'

test('sending a message records it in the local outbox via the MessageSender seam', async ({ page }) => {
  await loginAsOperator(page)
  await page.getByTestId('tab-outbox').click()

  const recipient = unique('+9199')
  await page.getByTestId('msg-channel').selectOption('whatsapp')
  await page.getByTestId('msg-to').fill(recipient)
  await page.getByTestId('msg-template').selectOption('reminder')
  await page.getByTestId('msg-vars').fill('message=Nudge your partners today')
  await page.getByTestId('send-message').click()

  await expect(page.getByTestId('msg-result')).toContainText(/outbox/i)
  // The rendered template body + recipient show up in the outbox table.
  await expect(page.getByTestId('outbox-list')).toContainText(recipient)
  await expect(page.getByTestId('outbox-list')).toContainText('Nudge your partners today')
})
