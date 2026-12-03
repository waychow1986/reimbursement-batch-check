import { defineConfig, devices } from '@playwright/test';

const baseURL = process.env.AIDH_SERVICE_WEB_URL;
if (!baseURL) throw new Error('AIDH_SERVICE_WEB_URL is required (address of the web service under test)');

export default defineConfig({
  testDir: './tests',
  workers: 1,
  retries: 0,
  timeout: 180_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  use: {
    baseURL,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    acceptDownloads: true,
    ignoreHTTPSErrors: false,
    viewport: { width: 1366, height: 900 },
    trace: 'off',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1366, height: 900 } } }],
});
