import { defineConfig, devices } from '@playwright/test'

const port = Number(process.env.PORT ?? 5307)
// 빌드 결과(앱과 같은 CSP)에서 PDF 처리기와 글꼴을 같은 출처로 불러오는지도 본다: DEMO_BUILD=1
const command = process.env.DEMO_BUILD ? 'vite build demo && vite preview demo' : 'pnpm demo'

export default defineConfig({
  testDir: 'e2e',
  testMatch: '*.e2e.ts',
  outputDir: 'node_modules/.cache/playwright',
  reporter: 'list',
  use: { baseURL: `http://127.0.0.1:${port}`, locale: 'ko-KR' },
  webServer: { command, port, reuseExistingServer: false, env: { PORT: String(port) } },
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
