import { expect, test, type Browser, type Locator, type Page } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { compareWith, FURNITURE, openPairHomes } from '../browser/pair-support.ts'
import { button } from '../browser/support.ts'

/**
 * 나란히 비교(M5-9, 계획 2.7)의 fps 측정. 예시 집(방 9개)에 부품 가구 50개를 놓은 두 집을 비교한다.
 * 3D 화면에 초점을 두고 오른쪽 화살표를 누르고 있어(둘러보기 회전) 매 프레임 시점이 바뀌게 한 뒤,
 * 캔버스마다 실제로 그린 프레임을 센다. frameloop가 demand라 화면 주사율(requestAnimationFrame)이 아니라
 * WebGL clear 호출이 있은 프레임만 센다(한 프레임에 여러 번 지워도 하나로 센다).
 *
 * 다시 재기:
 *   pnpm --filter @home-renderer/app bench:pair                 # 헤드리스, SwiftShader(소프트웨어)
 *   BENCH_GPU=1 pnpm --filter @home-renderer/app bench:pair     # 창을 띄워 이 컴퓨터의 GPU
 *   BENCH_SECONDS=10 BENCH_OUT=/tmp/pair.json …                  # 잴 시간, 결과 파일
 * WEBKIT_PATH를 주면 WebKit으로 돈다(시험 설정과 같다).
 */

const SECONDS = Number(process.env.BENCH_SECONDS ?? 8)

interface CanvasResult { side: string; frames: number; fps: number; p95: number; worst: number; width: number; height: number }
interface Result { name: string; viewport: string; display: number; canvases: CanvasResult[] }
const results: Result[] = []

/** 캔버스마다 그린 프레임 시각을 모은다. 프레임은 requestAnimationFrame 한 번이다. */
const instrument = (page: Page) => page.addInitScript(() => {
  const state = { tick: 0, ticks: [] as number[], recording: false, canvases: new Map<HTMLCanvasElement, { last: number; times: number[] }>() }
  ;(window as unknown as { bench: typeof state }).bench = state
  const loop = (now: number) => {
    state.tick += 1
    if (state.recording) state.ticks.push(now)
    requestAnimationFrame(loop)
  }
  requestAnimationFrame(loop)
  for (const proto of [WebGLRenderingContext.prototype, WebGL2RenderingContext.prototype]) {
    const clear = proto.clear
    proto.clear = function (this: WebGLRenderingContext, mask: number) {
      const canvas = this.canvas as HTMLCanvasElement
      if (state.recording && canvas instanceof HTMLCanvasElement) {
        const entry = state.canvases.get(canvas) ?? { last: -1, times: [] }
        if (entry.last !== state.tick) {
          entry.last = state.tick
          entry.times.push(performance.now())
        }
        state.canvases.set(canvas, entry)
      }
      return clear.call(this, mask)
    }
  }
})

async function measure(page: Page, name: string, focus: Locator): Promise<Result> {
  await focus.focus()
  // 처음 몇 프레임(셰이더 준비 등)은 빼고 잰다.
  await page.keyboard.down('ArrowRight')
  await page.waitForTimeout(1000)
  await page.evaluate(() => {
    const bench = (window as unknown as { bench: { recording: boolean; ticks: number[]; canvases: Map<unknown, unknown> } }).bench
    bench.canvases.clear()
    bench.ticks = []
    bench.recording = true
  })
  await page.waitForTimeout(SECONDS * 1000)
  const raw = await page.evaluate(() => {
    const bench = (window as unknown as { bench: { recording: boolean; ticks: number[]; canvases: Map<HTMLCanvasElement, { times: number[] }> } }).bench
    bench.recording = false
    const ticks = bench.ticks
    const display = ticks.length > 1 ? (ticks.length - 1) / ((ticks.at(-1)! - ticks[0]!) / 1000) : 0
    const canvases = [...document.querySelectorAll('canvas')].map((canvas) => {
      const times = bench.canvases.get(canvas)?.times ?? []
      const gaps = times.slice(1).map((t, i) => t - times[i]!).sort((a, b) => a - b)
      return {
        side: canvas.closest('[data-side]')?.getAttribute('data-side') ?? 'single',
        frames: times.length,
        fps: times.length > 1 ? (times.length - 1) / ((times.at(-1)! - times[0]!) / 1000) : 0,
        p95: gaps.length ? gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * 0.95))]! : 0,
        worst: gaps.at(-1) ?? 0,
        width: canvas.width,
        height: canvas.height,
      }
    })
    return { display, canvases }
  })
  await page.keyboard.up('ArrowRight')
  const size = page.viewportSize()!
  const result = { name, viewport: `${size.width}x${size.height}`, display: raw.display, canvases: raw.canvases }
  results.push(result)
  const round = (n: number) => Math.round(n * 10) / 10
  console.log(`${name} (${result.viewport}, 화면 ${round(raw.display)}fps): ` + raw.canvases.map((c) =>
    `${c.side} ${round(c.fps)}fps p95 ${round(c.p95)}ms 최악 ${round(c.worst)}ms (${c.width}x${c.height})`).join(', '))
  return result
}

const threeOf = (scope: Locator) => scope.getByRole('application', { name: /^3D 공간/ })

test.afterAll(() => {
  if (process.env.BENCH_OUT) writeFileSync(process.env.BENCH_OUT, JSON.stringify({ seconds: SECONDS, furniture: FURNITURE, results }, null, 2))
})

async function wide(page: Page, label: string) {
  await instrument(page)
  await openPairHomes(page)
  await compareWith(page, '나란히 이전')
  await button(page, '3D').click()
  await expect(page.locator('canvas')).toHaveCount(1)
  await expect(page.locator('canvas')).toBeVisible({ timeout: 30_000 })
  await measure(page, `${label} 3D 하나(겹쳐 보기)`, threeOf(page.locator('.stage')))

  await button(page, '나란히 보기').click()
  await expect(page.locator('canvas')).toHaveCount(2)
  for (const canvas of await page.locator('canvas').all()) await expect(canvas).toBeVisible({ timeout: 30_000 })
  await measure(page, `${label} 3D 둘(시점 함께, 이후 쪽에서 조작)`, threeOf(page.locator('.pair-side[data-side=after]')))
  await measure(page, `${label} 3D 둘(시점 함께, 이전 쪽에서 조작)`, threeOf(page.locator('.pair-side[data-side=before]')))
}

test('넓은 화면: 3D 하나, 3D 둘이 함께 움직일 때', async ({ page }) => {
  await wide(page, '넓은 화면')
})

test('넓은 화면 고해상도(DPR 2): 3D 하나, 3D 둘', async ({ browser }) => {
  // 캔버스의 dpr 상한이 2라 레티나 노트북에서 실제로 그리는 픽셀 수다.
  const context = await browser.newContext({ viewport: { width: 1360, height: 850 }, deviceScaleFactor: 2, locale: 'ko-KR' })
  await wide(await context.newPage(), '넓은 화면 DPR 2')
  await context.close()
})

async function phone(browser: Browser, viewport: { width: number; height: number }) {
  const context = await browser.newContext({ viewport, hasTouch: true, isMobile: true, deviceScaleFactor: 3 })
  return { context, page: await context.newPage() }
}

test('휴대폰 크기(에뮬레이션): A/B 전환의 3D 하나', async ({ browser }) => {
  const { context, page } = await phone(browser, { width: 390, height: 844 })
  await instrument(page)
  await openPairHomes(page)
  await compareWith(page, '나란히 이전')
  await button(page, '나란히 보기').click()
  await button(page, '3D').click()
  await expect(page.locator('canvas')).toHaveCount(1)
  await expect(page.locator('canvas')).toBeVisible({ timeout: 30_000 })
  await measure(page, '휴대폰 세로 3D 하나(B 이후)', threeOf(page.locator('.pair')))
  await page.getByRole('group', { name: '보는 쪽' }).getByRole('button', { name: /A 이전/ }).click()
  await measure(page, '휴대폰 세로 3D 하나(A 이전으로 바꾼 뒤)', threeOf(page.locator('.pair')))
  await context.close()
})
