import { defineConfig, devices } from '@playwright/test';

/**
 * Runs against a stack that is already up: `docker compose up` locally (the default URL)
 * or in CI. E2E_BASE_URL points it somewhere else.
 */
export default defineConfig({
  testDir: './tests',
  // Specs share one auth rate limit (10 registrations/logins a minute per IP), so they
  // run one file at a time and each file signs up once.
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:8080',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
