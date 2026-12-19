import { defineConfig } from '@playwright/test'
import { rmSync } from 'node:fs'
import { resolve } from 'node:path'

const port = Number(process.env.PORT ?? 5304)
/** 시험용 서버(packages/server). 앱 주소의 /api, /auth를 Vite proxy가 이 서버로 보낸다. */
const serverPort = Number(process.env.SERVER_PORT ?? port + 1)
const data = resolve(import.meta.dirname, `node_modules/.cache/test-server-${serverPort}`)

// 실행마다 빈 DB로 시작한다. 설정 파일은 시험 작업자마다 다시 읽히므로 처음 읽을 때(작업자가 아닐 때)만 지운다.
if (process.env.TEST_WORKER_INDEX === undefined) rmSync(data, { recursive: true, force: true })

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
    // WEBKIT_PATH(실행 파일)를 주면 WebKit으로 돈다. 설치된 WebKit이 Playwright 버전과 맞지 않을 수 있어 경로를 직접 준다.
    ...(process.env.WEBKIT_PATH ? { browserName: 'webkit' as const, launchOptions: { executablePath: process.env.WEBKIT_PATH } } : {}),
  },
  webServer: [
    {
      command: 'npx vite preview', url: `http://localhost:${port}`, reuseExistingServer: false,
      env: { PORT: String(port), HOME_RENDERER_SERVER: `http://127.0.0.1:${serverPort}` },
    },
    {
      // 가짜 로그인을 쓰는 개발 설정. 시험마다 빈 DB와 이미지 폴더로 시작한다.
      command: 'node ../server/src/main.ts', url: `http://127.0.0.1:${serverPort}/api/health`, reuseExistingServer: false,
      env: {
        HOME_RENDERER_ENV: 'development', HOME_RENDERER_LOGIN: 'fake', HOME_RENDERER_PORT: String(serverPort),
        HOME_RENDERER_PUBLIC_ORIGIN: `http://localhost:${port}`, HOME_RENDERER_APP_ORIGIN: `http://localhost:${port}`,
        HOME_RENDERER_DB: resolve(data, 'server.sqlite'), HOME_RENDERER_IMAGE_DIR: resolve(data, 'images'),
        // 바깥으로 요청하지 않는 가짜 AI(개발 설정에서만 켜진다)와 그것을 쓸 수 있는 시험 사용자(ai.spec.ts, floorplan-ai.spec.ts, photo-ai.spec.ts, screenshot-ai.spec.ts, parts-ai.spec.ts, product-link.spec.ts, m4-stage.spec.ts)
        HOME_RENDERER_AI_FAKE: '1', HOME_RENDERER_AI_USERS: 'ai-local,ai-retry,ai-owner,ai-phone,ai-budget,ai-plan,ai-photo,ai-shot,ai-shot-server,ai-parts,ai-parts-server,ai-link,ai-link-server,ai-flow,ai-flow-server', HOME_RENDERER_AI_KRW_PER_USD: '1400',
        // 상품 링크 가져오기(M4-12b)를 켜고, 어디에도 연결하지 않는 가짜 쇼핑몰(server src/fetch/testing.ts)을 쓴다(product-link.spec.ts, m4-stage.spec.ts).
        HOME_RENDERER_PRODUCT_IMPORT: 'on', HOME_RENDERER_PRODUCT_IMPORT_FAKE: '1',
        // 시험들이 한 서버에 1분 안에 여러 번 로그인하므로 가짜 로그인의 한도(기본 분당 30)를 넉넉히 올린다. 운영에는 닿지 않는다.
        HOME_RENDERER_FAKE_LOGIN_RATE: '100000',
      },
    },
  ],
})
