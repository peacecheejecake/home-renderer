import { defineConfig } from '@playwright/test'

const port = Number(process.env.PORT ?? 5304)

// 사용자가 쓰는 것과 같은 빌드 결과를 시험한다. 외부 요청을 막는 정책도 빌드 결과에만 있다.
export default defineConfig({
  testDir: 'browser',
  outputDir: 'node_modules/.cache/playwright',
  reporter: 'list',
  // 소프트웨어로 WebGL을 그리므로 여러 화면을 동시에 띄우면 시간에 민감한 시험이 흔들린다.
  workers: 1,
  timeout: 60_000,
  use: {
    baseURL: `http://localhost:${port}`, browserName: 'chromium', locale: 'ko-KR', viewport: { width: 1360, height: 850 },
    launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] },
  },
  webServer: { command: 'npx vite preview', url: `http://localhost:${port}`, reuseExistingServer: false, env: { PORT: String(port) } },
})
