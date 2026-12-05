import fs from 'node:fs';
import { defineConfig, devices } from '@playwright/test';

const ensureLocalNoProxy = (key: 'NO_PROXY' | 'no_proxy'): void => {
  const existing = (process.env[key] || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const host of ['127.0.0.1', 'localhost']) {
    if (!existing.includes(host)) {
      existing.push(host);
    }
  }
  process.env[key] = existing.join(',');
};

ensureLocalNoProxy('NO_PROXY');
ensureLocalNoProxy('no_proxy');

const PORT = Number(process.env.PORT || 4190);
const BASE_URL = process.env.BASE_URL || `http://127.0.0.1:${PORT}`;
const SYSTEM_CHROME_PATH = '/usr/bin/google-chrome';

function getBrowserLaunchOptions(): { executablePath?: string } {
  if (!process.env.CI && process.env.PLAYWRIGHT_USE_BUNDLED !== 'true' && fs.existsSync(SYSTEM_CHROME_PATH)) {
    return { executablePath: SYSTEM_CHROME_PATH };
  }
  return {};
}

export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: [
    ['list'],
    ['html', { outputFolder: 'playwright-report', open: 'never' }],
    ['json', { outputFile: 'test-results/results.json' }]
  ],
  use: {
    baseURL: BASE_URL,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure'
  },
  webServer: {
    command: 'node server.mjs',
    url: `${BASE_URL}/api/health`,
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
    env: {
      ...process.env,
      PORT: String(PORT),
      HOST: '127.0.0.1'
    }
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1366, height: 820 },
        launchOptions: getBrowserLaunchOptions()
      }
    }
  ]
});
