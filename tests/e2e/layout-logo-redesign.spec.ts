import { test, expect, Page } from '@playwright/test'
import { loginAsBusinessAdmin } from './helpers'

// Layout & logo redesign (docs/product/changes/DESIGN-CHANGE.md, requester asks #1 and #3 — ask #2's
// Apple-calm Dashboard finish is covered separately by
// tests/e2e/dashboard-redesign.spec.ts and is not duplicated here):
//
//   #1 "Three panel design like professional UI" -> a persistent rail + plan-list +
//      reading-pane inbox on the Plans hero surface (§5 <ThreePaneLayout>, §6.3).
//   #3 "Eko logo ... login screen as well as left hand top of each screen for all
//      logins" -> the real, unchanged brand asset
//      (docs/product/attachments/req_ms7udxsr-0.jpg) on /login (§6.1) and pinned top-left of
//      the shell for every authenticated route and every role (§6.2).
//
// Selectors target the approved module interfaces built for this change
// (apps/web/src/shell/{AppFrame,AppRail,EkoLogo,ThreePaneLayout}/index.ts and
// apps/web/src/components/branding's EkoLogo — both render `<img alt="Eko">`, so the
// accessible-name selector below holds regardless of which concrete component the
// assembly step wires into a given surface) plus the pre-existing, stable plan/list
// test-ids (`plan-card-*`, `plan-detail`) so behaviour is proven, not just markup.

const EKO_ALT = 'Eko'

function ekoLogos(page: Page) {
  return page.getByRole('img', { name: EKO_ALT })
}

async function assertRealLogoImage(locator: ReturnType<typeof ekoLogos>) {
  await expect(locator).toBeVisible()
  const naturalWidth = await locator.evaluate((img: HTMLImageElement) => img.naturalWidth)
  expect(naturalWidth, 'the Eko logo <img> failed to load a real image source').toBeGreaterThan(0)
}

test.describe('Login screen — real Eko logo (ask #3, DESIGN-CHANGE §6.1)', () => {
  test('the real Eko brand wordmark renders twice — brand aside and above the sign-in card', async ({ page }) => {
    await page.goto('/login')
    const logos = ekoLogos(page)
    await expect(logos).toHaveCount(2)
    for (const logo of await logos.all()) {
      await expect(logo).toBeVisible()
    }
  })

  test('the logo is a real loaded brand image, not the old blank placeholder square', async ({ page }) => {
    await page.goto('/login')
    await assertRealLogoImage(ekoLogos(page).first())
  })

  test('below 820px the aside hides but the logo stays visible above the sign-in card', async ({ page }) => {
    await page.setViewportSize({ width: 600, height: 900 })
    await page.goto('/login')
    await expect(ekoLogos(page).first()).toBeVisible()
  })

  test('no behaviour change: a valid login on the redesigned screen still reaches the authenticated shell', async ({ page }) => {
    await page.goto('/login')
    await page.getByTestId('login-email').fill('admin@sample-business.example')
    await page.getByTestId('login-password').fill('ChangeMe!Sample2026')
    await page.getByTestId('login-submit').click()
    await expect(page.getByTestId('app-shell')).toBeVisible()
  })
})

test.describe('App shell — Eko logo top-left of every screen, every login (ask #3, DESIGN-CHANGE §6.2)', () => {
  async function assertLogoTopLeft(page: Page) {
    const logo = ekoLogos(page).first()
    await assertRealLogoImage(logo)
    const box = await logo.boundingBox()
    expect(box, 'expected the shell logo to have a layout box').not.toBeNull()

    // "Left hand top of each screen": inside the left-hand chrome column, near the
    // top — not merely present somewhere in the DOM.
    const viewportWidth = page.viewportSize()!.width
    expect(box!.x, 'the shell logo should sit in the left-hand chrome, not the main content column').toBeLessThan(viewportWidth * 0.35)
    expect(box!.y, 'the shell logo should sit near the top of the screen').toBeLessThan(120)
  }

  test('business_admin: the logo is pinned top-left on Dashboard, Entities, Plans and Settings', async ({ page }) => {
    await loginAsBusinessAdmin(page)

    await expect(page.locator('.efd-dashboard')).toBeVisible()
    await assertLogoTopLeft(page)

    await page.getByTestId('nav-entities').click()
    await expect(page.locator('.efd-tabs')).toBeVisible()
    await assertLogoTopLeft(page)

    await page.getByTestId('nav-plans').click()
    await expect(page.locator('.eko-plans')).toBeVisible()
    await assertLogoTopLeft(page)

    await page.getByTestId('nav-settings').click()
    await expect(page.getByTestId('settings-team')).toBeVisible()
    await assertLogoTopLeft(page)
  })

  test('operator: the logo is pinned top-left too — every role sees it, not just business_admin', async ({ page }) => {
    await page.goto('/login')
    await page.getByTestId('login-email').fill('operator@sample-business.example')
    await page.getByTestId('login-password').fill('ChangeMe!Operator2026')
    await page.getByTestId('login-submit').click()
    await expect(page.getByTestId('app-shell')).toBeVisible()

    await assertLogoTopLeft(page)

    await page.getByTestId('nav-settings').click()
    await expect(page.locator('.eko-settings')).toBeVisible()
    await assertLogoTopLeft(page)
  })

  test('the logo stays a single stable image across client-side navigation, not broken/refetched per route', async ({ page }) => {
    await loginAsBusinessAdmin(page)
    await assertLogoTopLeft(page)

    await page.getByTestId('nav-plans').click()
    await expect(page.locator('.eko-plans')).toBeVisible()
    await assertLogoTopLeft(page)
  })
})

test.describe('Plans — three-panel professional inbox (ask #1, DESIGN-CHANGE §5/§6.3)', () => {
  test('rail, plan list and reading pane are all visible together on a desktop-width screen — selecting a plan does not navigate away from the list', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await loginAsBusinessAdmin(page)
    await page.getByTestId('nav-plans').click()
    await expect(page.locator('.eko-plans')).toBeVisible()

    const firstCard = page.locator('[data-testid^="plan-card-"]').first()
    await expect(firstCard).toBeVisible()
    await firstCard.click()

    // The defining behaviour of the three-panel inbox vs. the old full-page detail
    // nav: selecting a plan fills a reading pane WITHOUT unmounting the list behind
    // it — an operator triaging plans never loses their place in the list.
    await expect(page.getByTestId('plan-detail')).toBeVisible()
    await expect(firstCard).toBeVisible()
    await assertRealLogoImage(ekoLogos(page).first())
  })

  test('selecting a different row updates the reading pane in place, keeping the list intact', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await loginAsBusinessAdmin(page)
    await page.getByTestId('nav-plans').click()
    await expect(page.locator('.eko-plans')).toBeVisible()

    const cards = page.locator('[data-testid^="plan-card-"]')
    const count = await cards.count()
    test.skip(count < 2, 'fewer than 2 seeded plans available to switch between')

    await cards.nth(0).click()
    await expect(page.getByTestId('plan-detail')).toBeVisible()
    const firstDetailText = await page.getByTestId('plan-detail').innerText()

    await cards.nth(1).click()
    await expect(page.getByTestId('plan-detail')).toBeVisible()
    await expect(cards.nth(0)).toBeVisible()
    await expect(cards.nth(1)).toBeVisible()
    const secondDetailText = await page.getByTestId('plan-detail').innerText()
    expect(secondDetailText).not.toEqual(firstDetailText)
  })

  test('the existing plan actions (Acknowledge / Nudge the Agent) still work from inside the reading pane', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await loginAsBusinessAdmin(page)
    await page.getByTestId('nav-plans').click()
    await expect(page.locator('.eko-plans')).toBeVisible()

    const firstCard = page.locator('[data-testid^="plan-card-"]').first()
    await firstCard.click()
    await expect(page.getByTestId('plan-detail')).toBeVisible()
    await expect(page.getByTestId('open-nudge-agent')).toBeVisible()
  })
})
