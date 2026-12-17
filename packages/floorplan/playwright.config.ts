import { defineConfig, devices } from '@playwright/test'

const port = Number(process.env.PORT ?? 5303)
// 개발 서버와 빌드 결과는 Worker와 wasm을 제공하는 방식이 달라 둘 다 시험한다
const command = process.env.DEMO_BUILD ? 'vite build demo && vite preview demo' : 'vite demo'

export default defineConfig({
  testDir: 'browser',
  outputDir: 'dist/test-results',
  fullyParallel: true,
  reporter: 'list',
  use: { baseURL: `http://localhost:${port}` },
  webServer: { command, url: `http://localhost:${port}`, env: { PORT: String(port) } },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    // HEIC를 직접 읽는 브라우저. 설치되어 있지 않으면 --project=chromium으로 건너뛴다.
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
})
