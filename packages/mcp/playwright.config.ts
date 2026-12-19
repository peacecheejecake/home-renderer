import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'browser',
  testMatch: '*.e2e.ts',
  outputDir: 'node_modules/.cache/playwright',
  reporter: 'list',
  // 시험마다 같은 포트에 프로그램을 띄운다.
  workers: 1,
  use: { locale: 'ko-KR' },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium' } },
    // 설치된 WebKit이 Playwright 버전과 맞지 않을 수 있어 WEBKIT=1이나 WEBKIT_PATH(실행 파일)를 줄 때만 돈다.
    ...(process.env.WEBKIT || process.env.WEBKIT_PATH ? [{
      name: 'webkit',
      use: {
        browserName: 'webkit' as const,
        ...(process.env.WEBKIT_PATH ? { launchOptions: { executablePath: process.env.WEBKIT_PATH } } : {}),
      },
    }] : []),
  ],
})
