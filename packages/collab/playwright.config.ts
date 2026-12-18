import { defineConfig, devices } from '@playwright/test'

const port = Number(process.env.PORT ?? 5312)

export default defineConfig({
  testDir: 'e2e',
  testMatch: '*.e2e.ts',
  outputDir: 'node_modules/.cache/playwright',
  reporter: 'list',
  // 시험마다 데모 서버의 방 하나를 새로 만들어 쓰므로 하나씩 돈다.
  workers: 1,
  use: { baseURL: `http://127.0.0.1:${port}`, locale: 'ko-KR' },
  webServer: { command: 'pnpm demo', port, reuseExistingServer: false, env: { PORT: String(port) } },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], locale: 'ko-KR' } },
    // 설치된 WebKit이 Playwright 버전과 맞지 않을 수 있어 WEBKIT=1이나 WEBKIT_PATH(실행 파일)를 줄 때만 돈다.
    ...(process.env.WEBKIT || process.env.WEBKIT_PATH ? [{
      name: 'webkit',
      use: {
        ...devices['Desktop Safari'], locale: 'ko-KR',
        ...(process.env.WEBKIT_PATH ? { launchOptions: { executablePath: process.env.WEBKIT_PATH } } : {}),
      },
    }] : []),
  ],
})
