import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  reporter: process.env.E2E_RESULTS_JSON
    ? [['list'], ['json', {outputFile: process.env.E2E_RESULTS_JSON}]]
    : 'list',
  testDir: './e2e',
  fullyParallel: true,
  workers: 2,
  use: {
    ...devices['Desktop Chrome'],
    baseURL: process.env.E2E_URL ?? 'http://localhost:18080',
    launchOptions: { executablePath: process.env.E2E_CHROMIUM_PATH },
    trace: 'retain-on-failure',
  },
})
