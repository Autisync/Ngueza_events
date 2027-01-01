import { defineConfig, devices } from '@playwright/test'
import { PORT_ENV } from './tests/e2e/support/run'

/**
 * The browser smoke and accessibility suite (slice 73). `npm run test:e2e`.
 *
 * Runs against the production build (`next build`, then `next start`,
 * started by tests/e2e/global-setup.ts with the suite's own sign-in) on the
 * seeded local database in DATABASE_URL. Chromium only: most people arrive
 * on Android Chrome.
 */
const CI = Boolean(process.env.CI)
const phone = { width: 390, height: 844 }
const desktop = { width: 1440, height: 900 }

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: '**/*.e2e.ts',
  globalSetup: './tests/e2e/global-setup.ts',
  outputDir: './test-results',
  fullyParallel: true,
  forbidOnly: CI,
  // One retry in CI, and a test that passes only on it is reported as
  // flaky in the summary (decision 12).
  retries: CI ? 1 : 0,
  workers: CI ? 2 : 4,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: CI
    ? [['list'], ['github'], ['html', { open: 'never' }], ['json', { outputFile: 'playwright-report/results.json' }]]
    : [['list']],
  use: {
    // Set by global-setup (a free port unless E2E_PORT asks for one) before
    // any worker loads this file; unset only in the runner itself.
    baseURL: process.env[PORT_ENV] ? `http://127.0.0.1:${process.env[PORT_ENV]}` : undefined,
    ...devices['Desktop Chrome'],
    locale: 'pt-PT',
    timezoneId: 'Africa/Luanda',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    // Rows the signed-in routes need that the demo seed does not hold (a
    // pending request, a projecto), made through the app as a person would.
    { name: 'setup', testMatch: '**/setup.e2e.ts', use: { viewport: phone } },
    { name: 'visitors-390', testMatch: '**/visitors.e2e.ts', use: { viewport: phone, isMobile: false } },
    { name: 'visitors-1440', testMatch: '**/visitors.e2e.ts', use: { viewport: desktop } },
    { name: 'header', testMatch: '**/header.e2e.ts', use: { viewport: phone } },
    { name: 'search-page-390', testMatch: '**/search-page.e2e.ts', use: { viewport: phone } },
    { name: 'search-page-1440', testMatch: '**/search-page.e2e.ts', use: { viewport: desktop } },
    { name: 'help-and-quote', testMatch: '**/help-and-quote.e2e.ts', use: { viewport: phone } },
    // The checks against small pages made to fail them (no server needed).
    { name: 'checks', testMatch: '**/checks.e2e.ts', use: { viewport: phone } },
    // The signed-in routes, and the administrator's queue pages (their
    // rows come from global-setup, so they do not wait for setup).
    { name: 'signed-in-390', testMatch: '**/signed-in.e2e.ts', dependencies: ['setup'], use: { viewport: phone } },
    { name: 'signed-in-1440', testMatch: '**/signed-in.e2e.ts', dependencies: ['setup'], use: { viewport: desktop } },
    { name: 'admin-queues-390', testMatch: '**/admin-queues.e2e.ts', use: { viewport: phone } },
    { name: 'admin-queues-1440', testMatch: '**/admin-queues.e2e.ts', use: { viewport: desktop } },
    // Booking by time and home services (slices 59 and 81), on parceiros
    // global-setup makes, a set per width (support/appointment-rows.ts).
    // They mostly wait for forms to be saved, so they wait a little longer.
    { name: 'appointments-390', testMatch: ['**/appointments.e2e.ts', '**/home-visits.e2e.ts'], expect: { timeout: 20_000 }, use: { viewport: phone } },
    { name: 'appointments-1440', testMatch: ['**/appointments.e2e.ts', '**/home-visits.e2e.ts'], expect: { timeout: 20_000 }, use: { viewport: desktop } },
  ],
})
