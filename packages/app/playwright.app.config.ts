import { defineConfig } from '@playwright/test'
import { rmSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * 웹뷰 앱 빌드(`vite build --mode app`, dist-app/)를 일반 브라우저에서 시험한다(M5-13 앱 로그인).
 * 앱은 localhost, 서버는 127.0.0.1에 두어 서로 다른 사이트로 만든다(웹뷰 앱의 capacitor://localhost와 서버처럼).
 * 시스템 브라우저 대신 같은 탭이 서버의 로그인 화면으로 갔다가 앱 주소(APP_ORIGIN/)로 돌아온다.
 * 빌드는 `pnpm test:browser:app`이 같은 주소로 먼저 한다.
 */
export const APP_PORT = Number(process.env.APP_PORT ?? 5352)
export const SERVER_PORT = Number(process.env.APP_SERVER_PORT ?? APP_PORT + 1)
export const APP_ORIGIN = `http://localhost:${APP_PORT}`
export const SERVER_ORIGIN = `http://127.0.0.1:${SERVER_PORT}`
const data = resolve(import.meta.dirname, `node_modules/.cache/test-app-server-${SERVER_PORT}`)

if (process.env.TEST_WORKER_INDEX === undefined) rmSync(data, { recursive: true, force: true })

export default defineConfig({
  testDir: 'browser-app',
  outputDir: 'node_modules/.cache/playwright-app',
  reporter: 'list',
  workers: 1,
  timeout: 60_000,
  use: {
    baseURL: APP_ORIGIN, browserName: 'chromium', locale: 'ko-KR', viewport: { width: 1360, height: 850 },
    launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] },
    ...(process.env.WEBKIT_PATH ? { browserName: 'webkit' as const, launchOptions: { executablePath: process.env.WEBKIT_PATH } } : {}),
  },
  webServer: [
    {
      command: `npx vite preview --mode app --port ${APP_PORT}`, url: APP_ORIGIN, reuseExistingServer: false,
      env: { PORT: String(APP_PORT) },
    },
    {
      command: 'node ../server/src/main.ts', url: `${SERVER_ORIGIN}/api/health`, reuseExistingServer: false,
      env: {
        HOME_RENDERER_ENV: 'development', HOME_RENDERER_LOGIN: 'fake', HOME_RENDERER_PORT: String(SERVER_PORT),
        HOME_RENDERER_PUBLIC_ORIGIN: SERVER_ORIGIN, HOME_RENDERER_APP_ORIGIN: SERVER_ORIGIN,
        // 앱 출처와 로그인 뒤 돌아올 앱 주소(빌드의 HOME_RENDERER_LOGIN_REDIRECT와 같은 글자)
        HOME_RENDERER_WEBVIEW_ORIGINS: APP_ORIGIN, HOME_RENDERER_WEBVIEW_REDIRECTS: `${APP_ORIGIN}/`,
        HOME_RENDERER_DB: resolve(data, 'server.sqlite'), HOME_RENDERER_IMAGE_DIR: resolve(data, 'images'),
        HOME_RENDERER_FAKE_LOGIN_RATE: '100000',
      },
    },
  ],
})
