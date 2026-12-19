import { defineConfig, devices } from '@playwright/test'

const port = Number(process.env.PORT ?? 5311)

export default defineConfig({
  testDir: 'browser',
  outputDir: 'node_modules/.cache/playwright',
  fullyParallel: true,
  reporter: 'list',
  use: { baseURL: `http://127.0.0.1:${port}` },
  webServer: { command: 'vite demo', port, reuseExistingServer: false, env: { PORT: String(port) } },
  // 브라우저마다 수학 함수 구현이 달라도 대표색이 Node와 같은지 본다
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    // 설치된 WebKit이 Playwright 버전과 맞지 않을 수 있어 WEBKIT=1이나 WEBKIT_PATH(실행 파일)를 줄 때만 돈다.
    ...(process.env.WEBKIT || process.env.WEBKIT_PATH ? [{
      name: 'webkit',
      use: {
        ...devices['Desktop Safari'],
        ...(process.env.WEBKIT_PATH ? { launchOptions: { executablePath: process.env.WEBKIT_PATH } } : {}),
      },
    }] : []),
  ],
})
