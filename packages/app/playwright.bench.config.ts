import { defineConfig } from '@playwright/test'
import base from './playwright.config.ts'

/**
 * 나란히 비교(M5-9)의 fps 측정. 시험이 아니라 측정이라 `pnpm --filter @home-renderer/app bench:pair`로 따로 돌린다.
 * 기본은 시험과 같은 헤드리스 소프트웨어 렌더링(SwiftShader)이다. BENCH_GPU=1이면 창을 띄워 이 컴퓨터의 GPU로 그린다.
 * 결과는 표준 출력과 BENCH_OUT(주면)의 JSON 파일에 남는다.
 */
const gpu = process.env.BENCH_GPU === '1'
export default defineConfig({
  ...base,
  testDir: 'bench',
  testMatch: '*.bench.ts',
  timeout: 600_000,
  use: {
    ...base.use,
    ...(gpu && !process.env.WEBKIT_PATH ? { headless: false, launchOptions: { args: [] } } : {}),
    ...(gpu && process.env.WEBKIT_PATH ? { headless: false } : {}),
  },
})
