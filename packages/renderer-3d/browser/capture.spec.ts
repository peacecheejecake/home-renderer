import type { CaptureOptions } from '@home-renderer/renderer-3d'
import { expect, test, type Page } from '@playwright/test'
import { look, open, reportCount, setMode, settle } from './support.ts'

const canvas = (page: Page) => page.locator('.stage canvas')

type Extra = Partial<Omit<CaptureOptions, 'scene'>>

/** 화면 밖 이미지를 만들어 base64 PNG로 받는다. 크기와 시점은 따로 주지 않으면 보이는 화면과 같다. */
function capture(page: Page, mode: 'orbit' | 'first-person', extra: Extra = {}): Promise<string> {
  return page.evaluate(async ({ mode, extra }) => {
    const shown = document.querySelector('.stage canvas')
    const d = window.demo
    const blob = await d.captureScene({
      scene: d.scene, levelId: 'level-1', mode, viewpoint: d.viewpoint ?? d.reports.at(-1) ?? null,
      width: shown?.clientWidth ?? 800, height: shown?.clientHeight ?? 600, ...extra,
    })
    const bytes = new Uint8Array(await blob.arrayBuffer())
    let text = ''
    for (const b of bytes) text += String.fromCharCode(b)
    return btoa(text)
  }, { mode, extra })
}

/** 거절 사유. 성공하면 null */
function refusal(page: Page, extra: Extra & { levelId?: string }) {
  return page.evaluate(async (extra) => {
    const d = window.demo
    try {
      await d.captureScene({ scene: d.scene, levelId: 'level-1', mode: 'orbit', viewpoint: null, width: 400, height: 300, ...extra })
      return null
    } catch (error) {
      const e = error as { name: string; code: string; message: string; limit?: unknown }
      return { name: e.name, code: e.code, message: e.message, limit: e.limit ?? null }
    }
  }, extra)
}

/** 보이는 3D 화면만 찍는다. 초점 표시와 커서가 끼지 않게 한다. */
async function screen(page: Page): Promise<string> {
  await page.mouse.move(0, 0)
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  return (await canvas(page).screenshot()).toString('base64')
}

/** 두 PNG의 크기와, 어느 채널이든 3보다 크게 다른 화소의 수 */
function compare(page: Page, a: string, b: string) {
  return page.evaluate(async ([a, b]) => {
    const decode = async (data: string) => {
      const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob())
      const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!
      context.drawImage(bitmap, 0, 0)
      return { width: bitmap.width, height: bitmap.height, data: context.getImageData(0, 0, bitmap.width, bitmap.height).data }
    }
    const [x, y] = [await decode(a), await decode(b)]
    let differing = 0
    let colors = new Set<number>()
    if (x.width === y.width && x.height === y.height) {
      for (let i = 0; i < x.data.length; i += 4) {
        if ([0, 1, 2].some((c) => Math.abs(x.data[i + c]! - y.data[i + c]!) > 3)) differing++
        colors.add((x.data[i]! << 16) | (x.data[i + 1]! << 8) | x.data[i + 2]!)
      }
    }
    return { size: [x.width, x.height, y.width, y.height], differing, total: x.width * x.height, colors: colors.size }
  }, [a, b] as const)
}

async function expectSame(page: Page, a: string, b: string) {
  const result = await compare(page, a, b)
  expect(result.size.slice(0, 2)).toEqual(result.size.slice(2))
  // 장면이 그려져 있어야 한다(배경 한 가지 색이 아니다).
  expect(result.colors).toBeGreaterThan(20)
  // 소프트웨어 렌더러에서는 차이가 0이었다(M2-1). 다른 GPU의 경계 화소 차이만 허용한다.
  expect(result.differing / result.total, JSON.stringify(result)).toBeLessThan(0.001)
}

const furnished = async (page: Page) => {
  await page.evaluate(() => window.demo.setScene(window.demo.furnish(50)))
  await settle(page)
}

test('같은 시점에서 보이는 화면과 구도와 색이 같고, 만드는 동안 화면과 시점이 그대로다', async ({ page }) => {
  const problems = await open(page)
  await furnished(page)
  for (const [mode, view] of [
    ['orbit', { x: 3000, y: 8000, eyeHeight: 7000, heading: 10, pitch: -45 }],
    ['first-person', { x: 1500, y: 1300, eyeHeight: 1500, heading: 120, pitch: -10 }],
  ] as const) {
    await setMode(page, mode)
    const { x, y, ...rest } = view
    await look(page, x, y, rest)
    const before = await screen(page)
    const reports = await reportCount(page)
    const image = await capture(page, mode)
    await settle(page)
    await expectSame(page, before, image)
    expect(await screen(page)).toBe(before)
    expect(await reportCount(page)).toBe(reports)
  }
  expect(problems).toEqual([])
})

test('선택 강조를 그리지 않는다', async ({ page }) => {
  await open(page)
  await look(page, 3000, 8000, { eyeHeight: 7000, heading: 10, pitch: -45 })
  const plain = await screen(page)
  await page.evaluate(() => window.demo.setSelection({ kind: 'placements', id: 'sofa' }))
  await settle(page)
  expect(await screen(page)).not.toBe(plain)
  await expectSame(page, plain, await capture(page, 'orbit'))
})

test('3D 화면이 없어도 같은 이미지를 만들고, 시점이 없으면 화면의 처음 시점이다', async ({ page }) => {
  await open(page)
  const size = await canvas(page).evaluate((c) => ({ width: c.clientWidth, height: c.clientHeight }))
  const first = await screen(page)
  await look(page, 2000, 7000, { eyeHeight: 6000, heading: -20, pitch: -50 })
  const shown = await capture(page, 'orbit')
  await page.evaluate(() => window.demo.setMounted(false))
  await expect(canvas(page)).toHaveCount(0)
  await expectSame(page, shown, await capture(page, 'orbit', size))
  await expectSame(page, first, await capture(page, 'orbit', { ...size, viewpoint: null }))
})

test('연속으로 20번 만들어도 화면의 그래픽 연결이 끊기지 않는다', async ({ page }) => {
  await open(page)
  await look(page, 3000, 8000, { eyeHeight: 7000, heading: 10, pitch: -45 })
  await page.evaluate(() => {
    const shown = document.querySelector('.stage canvas')!
    ;(window as unknown as { lost: number }).lost = 0
    shown.addEventListener('webglcontextlost', () => { (window as unknown as { lost: number }).lost++ })
  })
  const before = await screen(page)
  for (let i = 0; i < 20; i++) await capture(page, 'orbit', { width: 400 + i * 10, height: 300 })
  expect(await page.evaluate(() => (window as unknown as { lost: number }).lost)).toBe(0)
  expect(await canvas(page).evaluate((c) => (c as HTMLCanvasElement).getContext('webgl2')!.isContextLost())).toBe(false)
  // 화면을 다시 그려도 같다.
  await page.evaluate(() => window.demo.setScene({ ...window.demo.scene }))
  await settle(page)
  expect(await screen(page)).toBe(before)
})

test('동시에 불러도 차례로 각자의 크기로 만든다', async ({ page }) => {
  await open(page)
  const sizes = await page.evaluate(async () => {
    const d = window.demo
    const blobs = await Promise.all([[300, 200], [640, 480], [123, 457]].map(([width, height]) =>
      d.captureScene({ scene: d.scene, levelId: 'level-1', mode: 'orbit', viewpoint: null, width: width!, height: height! })))
    return Promise.all(blobs.map(async (b) => {
      const bitmap = await createImageBitmap(b)
      return [b.type, bitmap.width, bitmap.height]
    }))
  })
  expect(sizes).toEqual([['image/png', 300, 200], ['image/png', 640, 480], ['image/png', 123, 457]])
})

test('기기 한도를 넘거나 잘못된 크기는 가능한 크기를 알려 주며 거절한다', async ({ page }) => {
  await open(page)
  const limit = await page.evaluate(() => window.demo.captureLimit())
  expect(limit.maxSide).toBeGreaterThanOrEqual(4096)
  expect(limit.maxPixels).toBe(4096 * 4096)

  const tooWide = await refusal(page, { width: limit.maxSide + 1, height: 100 })
  expect(tooWide).toMatchObject({ name: 'CaptureError', code: 'too-large', limit: { maxSide: limit.maxSide } })
  expect(tooWide!.message).toContain(`${limit.maxSide}px`)
  const suggested = (tooWide!.limit as { suggested: { width: number; height: number } }).suggested
  expect(suggested.width).toBeLessThanOrEqual(limit.maxSide)
  expect(tooWide!.message).toContain(`${suggested.width}×${suggested.height}px`)

  // 각 변은 한도 안이지만 넓이가 넘는다. 같은 비율의 제안 크기는 실제로 만들어진다.
  const tooMany = await refusal(page, { width: 5000, height: 4000 })
  expect(tooMany?.code).toBe('too-large')
  const fit = (tooMany!.limit as { suggested: { width: number; height: number } }).suggested
  expect(fit.width * fit.height).toBeLessThanOrEqual(4096 * 4096)
  expect(Math.abs(fit.width / fit.height - 5000 / 4000)).toBeLessThan(0.01)
  expect(await refusal(page, fit)).toBeNull()

  for (const size of [{ width: 0, height: 10 }, { width: 10.5, height: 10 }, { width: Number.NaN, height: 10 }]) {
    expect((await refusal(page, size))?.code).toBe('invalid-size')
  }
  expect((await refusal(page, { levelId: 'nowhere' }))?.code).toBe('no-level')
  // 거절한 뒤에도 계속 만든다.
  expect(await refusal(page, {})).toBeNull()
})

test('화면 밖 캔버스의 연결이 끊기면 다음에 새로 만들어 성공한다', async ({ page }) => {
  await open(page)
  await look(page, 3000, 8000, { eyeHeight: 7000, heading: 10, pitch: -45 })
  const first = await capture(page, 'orbit')
  // 마지막으로 그린 컨텍스트가 화면 밖 캔버스의 것이다(문서에 붙어 있지 않다).
  const offscreen = await page.evaluate(() => {
    const context = window.gpu.context!
    const detached = !(context.canvas as HTMLCanvasElement).isConnected
    context.getExtension('WEBGL_lose_context')!.loseContext()
    return detached
  })
  expect(offscreen).toBe(true)
  await page.waitForTimeout(100)
  await expectSame(page, first, await capture(page, 'orbit'))
  expect(await canvas(page).evaluate((c) => (c as HTMLCanvasElement).getContext('webgl2')!.isContextLost())).toBe(false)
})

test('3D 화면을 한 번도 띄우지 않은 페이지에서도 보이는 화면과 같은 이미지를 만든다', async ({ page }) => {
  // 기준: 3D 화면이 있는 페이지에서 처음 시점으로 만든 이미지
  await open(page)
  const reference = await capture(page, 'orbit', { width: 800, height: 600, viewpoint: null })
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto('/?nomount')
  await page.waitForFunction(() => window.demo !== undefined)
  await expect(canvas(page)).toHaveCount(0)
  await expectSame(page, reference, await capture(page, 'orbit', { width: 800, height: 600, viewpoint: null }))
  // 만드는 동안에도 3D 화면이 생기지 않았다.
  expect(await page.evaluate(() => document.querySelectorAll('canvas').length)).toBe(0)
  expect(errors).toEqual([])
})
