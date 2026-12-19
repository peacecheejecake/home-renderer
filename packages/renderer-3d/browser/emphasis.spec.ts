import type { Emphasis, EmphasisGhost } from '@home-renderer/scene-core'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { look, open, pixels, rgb, settle, stage } from './support.ts'

/** 비교(M5-5b)와 신뢰도 표시(M4-7)의 3D 강조, 나란히 비교의 시점 함께 쓰기 */

const GREEN = '#15803d'
const RED = '#b91c1c'
const ORANGE = '#c2410c'

/** 화면(또는 그 안의 한 화면)에서 그 색에 가까운 화소 수 */
async function countColor(page: Page, target: Locator, hex: string, tolerance = 40) {
  const image = (await target.screenshot()).toString('base64')
  return page.evaluate(async ([data, c, t]) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob())
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
    const context = canvas.getContext('2d')!
    context.drawImage(bitmap, 0, 0)
    const px = context.getImageData(0, 0, bitmap.width, bitmap.height).data
    let n = 0
    for (let i = 0; i < px.length; i += 4) {
      if (Math.abs(px[i]! - c[0]!) < t && Math.abs(px[i + 1]! - c[1]!) < t && Math.abs(px[i + 2]! - c[2]!) < t) n++
    }
    return n
  }, [image, rgb(hex), tolerance] as const)
}

async function setEmphasis(page: Page, emphasis: Emphasis[], ghosts: EmphasisGhost[] = []) {
  await page.evaluate(([e, g]) => { window.demo.setEmphasis(e); window.demo.setGhosts(g) }, [emphasis, ghosts] as const)
  await settle(page)
}

async function middle(page: Page) {
  const box = (await stage(page).boundingBox())!
  return { x: box.x + box.width / 2, y: box.y + box.height / 2, box }
}

test('강조한 가구를 그 색으로 덧그리고, 눌러 고르기는 그대로이며 장면은 바뀌지 않는다', async ({ page }) => {
  const problems = await open(page)
  await look(page, 600, 2400, { eyeHeight: 6000, pitch: -90 })
  const { x, y, box } = await middle(page)
  const scene = await page.evaluate(() => window.demo.scene)
  const [plain] = await pixels(page, [[x - box.x, y - box.y]])
  const greenBefore = await countColor(page, stage(page), GREEN)
  const buffers = await page.evaluate(() => window.gpu.buffers)

  await setEmphasis(page, [{ kind: 'placements', id: 'sofa', tone: 'added' }])
  const [tinted] = await pixels(page, [[x - box.x, y - box.y]])
  // 원래 색에 초록이 덧입혀진다(재질을 바꾸지 않고 위에 칠한다).
  expect(tinted![1]! - tinted![0]!).toBeGreaterThan(plain![1]! - plain![0]! + 20)
  // 윤곽선은 강조 색 그대로다.
  expect(await countColor(page, stage(page), GREEN, 24)).toBeGreaterThan(greenBefore + 100)

  await page.mouse.click(x, y)
  await expect.poll(() => page.evaluate(() => window.demo.selection)).toEqual({ kind: 'placements', id: 'sofa' })
  expect(await page.evaluate(() => window.demo.edits.length)).toBe(0)
  expect(await page.evaluate(() => window.demo.scene)).toEqual(scene)

  await setEmphasis(page, [])
  await page.evaluate(() => window.demo.setSelection(null))
  await settle(page)
  const [back] = await pixels(page, [[x - box.x, y - box.y]])
  expect(back).toEqual(plain)
  // 덧그림의 그래픽 메모리를 돌려준다.
  expect(await page.evaluate(() => window.gpu.buffers)).toBe(buffers)
  expect(problems).toEqual([])
})

test('지운 것은 빨간 유령, 옮기기 전 자리는 옅은 점선 유령으로 그린다', async ({ page }) => {
  const problems = await open(page)
  await look(page, 3900, 2200, { eyeHeight: 6000, pitch: -90 })
  const { x, y, box } = await middle(page)
  const [floor] = await pixels(page, [[x - box.x, y - box.y]])
  // 바닥이나 다른 그림에 비슷한 색이 있을 수 있어 유령을 넣기 전의 화소 수를 뺀다.
  const baseline = { red: await countColor(page, stage(page), RED, 24), orange: await countColor(page, stage(page), ORANGE, 24) }
  const ghost = (tone: 'removed' | 'moved'): EmphasisGhost => ({
    kind: 'placements', tone, entity: {
      id: 'old-table', levelId: 'level-1', name: '탁자', position: { x: 3900, y: 2200, elevation: 0 }, rotation: 0,
      size: { width: 1200, depth: 700, height: 750 }, item: { type: 'void' },
    },
  })
  await setEmphasis(page, [], [ghost('removed')])
  const [removed] = await pixels(page, [[x - box.x, y - box.y]])
  expect(removed![0]! - removed![2]!).toBeGreaterThan(floor![0]! - floor![2]! + 30)
  const solid = (await countColor(page, stage(page), RED, 24)) - baseline.red

  await setEmphasis(page, [], [ghost('moved')])
  const [moved] = await pixels(page, [[x - box.x, y - box.y]])
  // 옮기기 전 자리는 바닥이 거의 그대로 보이고, 윤곽은 점선이라 실선보다 칠한 화소가 적다.
  expect(Math.abs(moved![0]! - floor![0]!) + Math.abs(moved![2]! - floor![2]!)).toBeLessThan(
    Math.abs(removed![0]! - floor![0]!) + Math.abs(removed![2]! - floor![2]!),
  )
  const dashed = (await countColor(page, stage(page), ORANGE, 24)) - baseline.orange
  expect(dashed).toBeGreaterThan(20)
  expect(dashed).toBeLessThan(solid)
  expect(problems).toEqual([])
})

test('지운 벽을 그 자리에 유령으로 그리고, 다른 사람이 끄는 자리와 함께 받는다', async ({ page }) => {
  const problems = await open(page)
  await look(page, 6000, 2800, { eyeHeight: 7000, pitch: -90 })
  const before = await countColor(page, stage(page), RED, 30)
  await page.evaluate(() => window.demo.setGhosts([
    { kind: 'walls', tone: 'removed', entity: { id: 'old-wall', levelId: 'level-1', start: { x: 6000, y: 2030 }, end: { x: 6000, y: 3600 }, thickness: 100 } },
    { kind: 'placements', id: 'void', position: { x: 6700, y: 3000 }, rotation: 0, label: '지원', color: '#0d9488' },
  ]))
  await settle(page)
  await expect(page.getByText('지원')).toBeVisible()
  expect(await countColor(page, stage(page), RED, 30)).toBeGreaterThan(before + 200)
  expect(problems).toEqual([])
})

test('그래픽 컨텍스트가 끊겼다 돌아와도 강조와 유령이 그대로 보인다', async ({ page }) => {
  const problems = await open(page)
  await look(page, 3750, 6000, { eyeHeight: 9000, pitch: -70 })
  await page.getByRole('button', { name: '비교 강조' }).click()
  await settle(page)
  const before = await stage(page).screenshot()
  expect(await countColor(page, stage(page), RED, 30)).toBeGreaterThan(100)
  await page.evaluate(() => {
    const extension = window.gpu.context!.getExtension('WEBGL_lose_context')!
    extension.loseContext()
    setTimeout(() => extension.restoreContext(), 1500)
  })
  await expect(page.getByRole('alert')).toContainText('복구')
  await expect(page.getByRole('alert')).toBeHidden({ timeout: 10_000 })
  await settle(page)
  expect((await stage(page).screenshot()).equals(before)).toBe(true)

  // 돌아오지 않아 다시 시도해도 같다.
  await page.evaluate(() => window.gpu.context!.getExtension('WEBGL_lose_context')!.loseContext())
  await page.getByRole('button', { name: '다시 시도' }).click()
  await expect(page.getByRole('alert')).toBeHidden()
  await page.waitForTimeout(500)
  await settle(page)
  await page.mouse.move(0, 0)
  await page.evaluate(() => (document.activeElement as HTMLElement).blur())
  expect((await stage(page).screenshot()).equals(before)).toBe(true)
  expect(problems.filter((p) => !/CONTEXT_LOST|context lost/i.test(p))).toEqual([])
})

test.describe('나란히 비교', () => {
  const views = (page: Page) => page.getByRole('application')
  /** 두 화면의 화소가 다른 비율. 같은 시점이면 0에 가깝다(소프트웨어 그리기의 경계 화소 차이만 남는다). */
  const difference = async (page: Page) => {
    // 키보드용 가운데 표시는 초점이 있는 화면에만 뜬다.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await settle(page)
    const [a, b] = await Promise.all([0, 1].map(async (i) => (await views(page).nth(i).screenshot()).toString('base64')))
    return page.evaluate(async (images) => {
      const data = await Promise.all(images.map(async (image) => {
        const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${image}`)).blob())
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
        const context = canvas.getContext('2d')!
        context.drawImage(bitmap, 0, 0)
        return context.getImageData(0, 0, bitmap.width, bitmap.height).data
      }))
      const [x, y] = data as [Uint8ClampedArray, Uint8ClampedArray]
      if (x.length !== y.length) return 1
      let differ = 0
      for (let i = 0; i < x.length; i += 4) {
        if (Math.abs(x[i]! - y[i]!) + Math.abs(x[i + 1]! - y[i + 1]!) + Math.abs(x[i + 2]! - y[i + 2]!) > 30) differ++
      }
      return differ / (x.length / 4)
    }, [a!, b!])
  }
  const same = async (page: Page) => (await difference(page)) < 0.002
  const drag = async (page: Page, target: Locator, dx: number, dy: number) => {
    const box = (await target.boundingBox())!
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + dx, y + dy, { steps: 8 })
    await page.mouse.up()
  }
  const counts = (page: Page) => page.evaluate((): [number, number] => [window.demo.reports.length, window.demo.pairReports.length])

  test('두 화면이 시점 하나를 함께 쓰고, 서로 되울리지 않는다', async ({ page }) => {
    const problems = await open(page, '/?pair')
    await expect(views(page)).toHaveCount(2)
    expect(await same(page)).toBe(true)

    const [a0, b0] = await counts(page)
    await drag(page, views(page).nth(0), 120, 30)
    expect(await same(page)).toBe(true)
    const [a1, b1] = await counts(page)
    expect(a1).toBeGreaterThan(a0)
    // 따라간 쪽은 알리지 않는다.
    expect(b1).toBe(b0)

    await drag(page, views(page).nth(1), -60, -40)
    expect(await same(page)).toBe(true)
    const [a2, b2] = await counts(page)
    expect(a2).toBe(a1)
    expect(b2).toBeGreaterThan(b1)

    // 손을 뗀 뒤에는 알림도, 다시 그리기도 멎는다.
    const draws = await page.evaluate(() => window.gpu.draws)
    await page.waitForTimeout(1500)
    expect(await counts(page)).toEqual([a2, b2])
    expect(await page.evaluate(() => window.gpu.draws)).toBe(draws)

    // 걷기로 함께 바꿔도 한 곳으로 모인다.
    await page.getByRole('button', { name: '걷기' }).click()
    expect(await same(page)).toBe(true)
    expect(problems).toEqual([])
  })

  test('장면이 다른 두 화면에 각자의 강조를 그린다', async ({ page }) => {
    const problems = await open(page, '/?pair')
    await page.evaluate(() => {
      const { placements, ...rest } = window.demo.scene
      const { sofa: _, ...others } = placements
      window.demo.setScene({ ...rest, placements: others })
      window.demo.setPairEmphasis([{ kind: 'placements', id: 'sofa', tone: 'added' }])
    })
    await page.evaluate(() => window.demo.setViewpoint({
      levelId: 'level-1', position: { x: 600, y: 2400 }, eyeHeight: 6000, heading: 0, pitch: -90,
    }))
    await settle(page)
    // 소파 자리: 왼쪽은 바닥 그대로, 오른쪽은 초록이 덧입혀진다.
    const centers = await Promise.all([0, 1].map(async (i) => {
      const image = (await views(page).nth(i).screenshot()).toString('base64')
      return page.evaluate(async (data) => {
        const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob())
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
        const context = canvas.getContext('2d')!
        context.drawImage(bitmap, 0, 0)
        return [...context.getImageData(bitmap.width >> 1, bitmap.height >> 1, 1, 1).data.slice(0, 3)]
      }, image)
    }))
    const [plain, tinted] = centers as [number[], number[]]
    expect(tinted[1]! - tinted[0]!).toBeGreaterThan(plain[1]! - plain[0]! + 20)
    expect(await countColor(page, views(page).nth(0), GREEN, 24)).toBe(0)
    expect(problems).toEqual([])
  })
})
