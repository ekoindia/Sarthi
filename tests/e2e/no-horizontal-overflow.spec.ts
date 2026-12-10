import { test, expect, Page } from '@playwright/test'
import { loginAsBusinessAdmin } from './helpers'

// Regression guard for the bug in docs/product/attachments/req_ms7hh0iz-0.png: .app-main combined
// a grid-track-computed width with horizontal padding, and without a global
// box-sizing: border-box reset the browser's content-box default made the shell render
// wider than the viewport on every route, clipping right-edge content (the "Nudge the
// Agent" button, status labels, due dates) behind the fold. Fixed in
// apps/web/src/app/app-shell.css (commit 82f8dd2); this spec keeps it fixed.

const VIEWPORTS = [
  { width: 1440, height: 900, label: 'laptop' },
  { width: 1280, height: 800, label: 'small-desktop' },
  { width: 375, height: 812, label: 'mobile' },
]

// document.documentElement is the scrolling element for this app (body has no scroll of
// its own — see the html/body overflow-x: hidden rule the fix added), so that is what a
// real "does the user need to scroll sideways" check must measure. A 1px tolerance
// absorbs sub-pixel layout rounding across engines without masking a real overflow.
async function assertNoHorizontalOverflow(page: Page, where: string) {
  const overflow = await page.evaluate(() => {
    const root = document.documentElement
    return {
      scrollWidth: root.scrollWidth,
      clientWidth: root.clientWidth,
      innerWidth: window.innerWidth,
    }
  })
  expect(
    overflow.scrollWidth,
    `${where}: content scrollWidth (${overflow.scrollWidth}px) exceeds viewport clientWidth (${overflow.clientWidth}px), meaning the page needs horizontal scrolling`
  ).toBeLessThanOrEqual(overflow.clientWidth + 1)
}

async function goTo(page: Page, testId: string, readySelector: string) {
  await page.getByTestId(testId).click()
  await expect(page.locator(readySelector).first()).toBeVisible()
}

for (const viewport of VIEWPORTS) {
  test(`no page requires horizontal scrolling at ${viewport.label} width (${viewport.width}px)`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height })
    await loginAsBusinessAdmin(page)
    await assertNoHorizontalOverflow(page, `dashboard @ ${viewport.label}`)

    await goTo(page, 'nav-entities', '.efd-tabs')
    await assertNoHorizontalOverflow(page, `entities @ ${viewport.label}`)

    await goTo(page, 'nav-plans', '.eko-plans')
    await assertNoHorizontalOverflow(page, `plans (review queue) @ ${viewport.label}`)

    await goTo(page, 'nav-settings', '[data-testid="settings-team"]')
    await assertNoHorizontalOverflow(page, `settings @ ${viewport.label}`)
  })
}

test('plan detail page (the exact screen in the bug report) fits the viewport with no horizontal scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await loginAsBusinessAdmin(page)

  await page.getByTestId('nav-plans').click()
  await expect(page.locator('.eko-plans')).toBeVisible()

  const firstCard = page.locator('[data-testid^="plan-card-"]').first()
  await expect(firstCard).toBeVisible()
  await firstCard.click()

  await expect(page.getByTestId('plan-detail')).toBeVisible()
  await assertNoHorizontalOverflow(page, 'plan detail')

  // The two header actions the screenshot showed getting clipped ("Acknowledge plan" /
  // "Nudge the Agent") must both land fully inside the viewport, not just be present in
  // the DOM off to the right of it.
  const viewportWidth = page.viewportSize()!.width
  const nudgeAgentButton = page.getByTestId('open-nudge-agent')
  await expect(nudgeAgentButton).toBeVisible()
  const box = await nudgeAgentButton.boundingBox()
  expect(box, 'expected the "Nudge the Agent" button to have a layout box').not.toBeNull()
  expect(box!.x + box!.width, 'the "Nudge the Agent" button must not be clipped past the right edge of the viewport').toBeLessThanOrEqual(viewportWidth)
})
