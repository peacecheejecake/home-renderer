import { defineConfig } from '@playwright/test'

const port = Number(process.env.PORT ?? 5308)

export default defineConfig({
  testDir: 'e2e',
  testMatch: '*.e2e.ts',
  outputDir: 'node_modules/.cache/playwright',
  reporter: 'list',
  use: { baseURL: `http://127.0.0.1:${port}`, browserName: 'chromium', locale: 'ko-KR' },
  webServer: { command: 'pnpm demo', port, reuseExistingServer: false, env: { PORT: String(port) } },
})
