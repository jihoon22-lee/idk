import { defineConfig } from '@playwright/test'

const port = Number(process.env.IDK_BROWSER_PORT ?? 4385)
if (!Number.isSafeInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid test port')
const publicTest = process.env.IDK_BROWSER_PUBLIC === '1'
const baseURL = (publicTest ? 'https' : 'http') + '://127.0.0.1:' + port
const report = process.env.IDK_BROWSER_REPORT
export default defineConfig({
  testDir: publicTest
    ? './tests/public'
    : process.env.IDK_BROWSER_STUDY === '1'
      ? './tests/study'
      : './tests/browser',
  workers: 1,
  timeout: 130000,
  expect: { timeout: 30000 },
  retries: 0,
  use: {
    baseURL,
    ignoreHTTPSErrors: publicTest,
    actionTimeout: publicTest ? 90000 : 30000,
    navigationTimeout: 90000,
    browserName: 'chromium',
    viewport: { width: 1440, height: 900 },
    locale: 'ko-KR',
    timezoneId: 'Asia/Seoul',
    reducedMotion: 'reduce',
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  reporter: report ? [['list'], ['junit', { outputFile: report }]] : [['list']],
  webServer: {
    command: publicTest
      ? 'node --import tsx scripts/public-fixture.ts'
      : 'node --import tsx scripts/browser-server.ts',
    ignoreHTTPSErrors: publicTest,
    url: baseURL + '/api/health',
    timeout: 200000,
    reuseExistingServer: false,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 30000 },
  },
})
