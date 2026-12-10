# End-to-end tests (Factory e2e capability pack)

This app is verified by REAL user-flow tests — not just that it compiles. Each
acceptance criterion becomes a test that drives the app the way a user would, and a
build only passes when those flows succeed (Factory runs them headless at verify).

## Where
- Specs live in `tests/e2e/*.spec.ts` (Playwright).
- Add a `playwright.config.ts` that boots THIS app and points the tests at it.
- Add `data-testid` to key elements so selectors are stable.

## Web app (Vite/Next/React) — Playwright + Chromium
```ts
import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir: './tests/e2e',
  use: { baseURL: 'http://localhost:3001', screenshot: 'only-on-failure' },
  webServer: { command: 'npm run start', url: 'http://localhost:3001', reuseExistingServer: true, timeout: 120000 }
})
// tests/e2e/login.spec.ts
import { test, expect } from '@playwright/test'
test('user can log in', async ({ page }) => {
  await page.goto('/')
  await page.getByTestId('email').fill('a@b.com')
  await page.getByTestId('password').fill('pw')
  await page.getByRole('button', { name: /log in/i }).click()
  await expect(page.getByTestId('dashboard')).toBeVisible()
})
```

## Desktop (Electron) — Playwright _electron
```ts
import { test, expect, _electron as electron } from '@playwright/test'
test('window opens and works', async () => {
  const app = await electron.launch({ args: ['.'] })
  const win = await app.firstWindow()
  await expect(win.getByRole('button', { name: /start/i })).toBeVisible()
  await app.close()
})
```

## Mobile (Expo) — two tiers
- Fast (default): the RN app on web via `expo start --web`, driven by Playwright.
- Full: a Maestro flow (`.maestro/*.yaml`) on an iOS/Android simulator (opt-in).

Cover every acceptance criterion with at least one flow. Never leave a spec empty.
