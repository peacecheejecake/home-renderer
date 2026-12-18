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
  },
  projects: [
    {
      name: 'chromium',
      use: { browserName: 'chromium', launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] } },
    },
    // 매번 새 컨텍스트를 만드는 방식이 WebKit에서만 보이는 화면을 끊었으므로(M2-1) 화면 밖 이미지는 WebKit에서도 본다.
    // 설치된 WebKit이 Playwright 버전과 맞지 않을 수 있어 WEBKIT=1이나 WEBKIT_PATH(실행 파일)를 줄 때만 돈다.
    ...(process.env.WEBKIT || process.env.WEBKIT_PATH ? [{
      name: 'webkit',
      testMatch: ['capture.spec.ts', 'presence.spec.ts'],
      use: {
        browserName: 'webkit' as const,
        ...(process.env.WEBKIT_PATH ? { launchOptions: { executablePath: process.env.WEBKIT_PATH } } : {}),
      },
    }] : []),
  ],
  webServer: { command: 'pnpm demo', url: `http://127.0.0.1:${port}`, reuseExistingServer: false },
})
