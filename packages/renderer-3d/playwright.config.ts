import { defineConfig } from '@playwright/test'

const port = Number(process.env.PORT ?? 5302)

export default defineConfig({
  testDir: 'browser',
  outputDir: 'node_modules/.playwright',
  reporter: 'list',
  // 소프트웨어로 WebGL을 그리므로 여러 화면을 동시에 띄우면 느려져 시간에 민감한 시험이 흔들린다.
  workers: 1,
  timeout: 60_000,
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    viewport: { width: 1000, height: 700 },
    launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] },
  },
  webServer: { command: 'pnpm demo', url: `http://127.0.0.1:${port}`, reuseExistingServer: false },
})
