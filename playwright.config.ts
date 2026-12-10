import { defineConfig } from '@playwright/test'

// Boots THIS app (npm run start → migrates + seeds + serves UI+API on PORT) and points
// the specs at it. See docs/architecture/capabilities/e2e.md.
export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  timeout: 30000,
  expect: { timeout: 10000 },
  use: {
    baseURL: 'http://localhost:3000',
    screenshot: 'only-on-failure',
    trace: 'on-first-retry',
  },
  webServer: {
    command: 'npm run start',
    url: 'http://localhost:3000/api/health',
    reuseExistingServer: !process.env.CI,
    timeout: 120000,
  },
})
