import { defineConfig } from '@playwright/test'

const port = Number(process.env.PORT ?? 5301)

export default defineConfig({
  testDir: 'e2e',
  testMatch: '*.e2e.ts',
  outputDir: 'node_modules/.cache/playwright',
  reporter: 'list',
  use: { baseURL: `http://127.0.0.1:${port}`, locale: 'ko-KR' },
  webServer: { command: 'pnpm demo', port, reuseExistingServer: false, env: { PORT: String(port) } },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium' } },
    // 설치된 WebKit이 Playwright 버전과 맞지 않을 수 있어 WEBKIT=1이나 WEBKIT_PATH(실행 파일)를 줄 때만 돈다.
    ...(process.env.WEBKIT || process.env.WEBKIT_PATH ? [{
      name: 'webkit',
      // 다른 시험 일부는 Chromium 전용 기능(CDP)을 쓴다. 접속 상태 표시(M3-9)만 WebKit에서도 본다.
      testMatch: 'presence.e2e.ts',
      use: {
        browserName: 'webkit' as const,
        ...(process.env.WEBKIT_PATH ? { launchOptions: { executablePath: process.env.WEBKIT_PATH } } : {}),
      },
    }] : []),
  ],
})
