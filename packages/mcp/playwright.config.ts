import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'browser',
  testMatch: '*.e2e.ts',
  outputDir: 'node_modules/.cache/playwright',
  reporter: 'list',
  // 시험마다 같은 포트에 프로그램을 띄운다.
  workers: 1,
  use: { browserName: 'chromium', locale: 'ko-KR' },
})
