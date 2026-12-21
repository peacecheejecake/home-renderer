import { expect, test, type Browser, type Locator, type Page } from '@playwright/test'
import { compareWith, openPairHomes } from './pair-support.ts'
import { button, shot, watch } from './support.ts'

/**
 * 나란히 비교(M5-9, VC-8, 계획 2.7). 넓은 화면은 두 장면을 옆에 두고 시점을 함께 쓰고,
 * 휴대폰은 한 화면에서 이전·이후를 바꾼다(3D 캔버스 하나). 평면도 둘은 눕힌 휴대폰에서도 놓는다.
 */

const pair = (page: Page) => page.locator('.pair')
const sideOf = (page: Page, name: 'before' | 'after') => page.locator(`.pair-side[data-side=${name}]`)
const planIn = (scope: Locator) => scope.getByRole('application', { name: '평면도' })
const canvasIn = (scope: Locator) => scope.locator('canvas')
const mark = (scope: Locator, part: string, kind: string, tone: string) =>
  planIn(scope).locator(`[data-part="${part}"][data-kind="${kind}"][data-tone="${tone}"]`)
const transformOf = (scope: Locator) => planIn(scope).locator('> g').first().getAttribute('transform')

/** 만든 WebGL 문맥의 수를 센다. 문서에 남은 캔버스 수와 함께 보면 캔버스를 새로 만들었는지 안다. */
const countContexts = (page: Page) => page.addInitScript(() => {
  const made = new WeakSet<object>()
  const counter = window as unknown as { glContexts: number }
  counter.glContexts = 0
  const original = HTMLCanvasElement.prototype.getContext
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
    const context = (original as (...args: unknown[]) => RenderingContext | null).call(this, type, ...rest)
    if (context && /webgl/.test(type) && !made.has(context)) {
      made.add(context)
      counter.glContexts += 1
    }
    return context
  } as typeof original
})
const contexts = (page: Page) => page.evaluate(() => (window as unknown as { glContexts: number }).glContexts)

/** 두 화면 그림이 얼마나 다른지(RGB 차이의 평균, 0~255). 크기가 다르면 작은 쪽에 맞춰 왼쪽 위부터 견준다. */
async function difference(page: Page, a: Buffer, b: Buffer): Promise<number> {
  return page.evaluate(async ([x, y]) => {
    const load = async (base64: string) => createImageBitmap(await (await fetch(`data:image/png;base64,${base64}`)).blob())
    const [p, q] = await Promise.all([load(x), load(y)])
    const width = Math.min(p.width, q.width)
    const height = Math.min(p.height, q.height)
    const read = (image: ImageBitmap) => {
      const canvas = new OffscreenCanvas(width, height)
      const c = canvas.getContext('2d')!
      c.drawImage(image, 0, 0)
      return c.getImageData(0, 0, width, height).data
    }
    const [d, e] = [read(p), read(q)]
    let sum = 0
    for (let i = 0; i < d.length; i += 4) sum += Math.abs(d[i]! - e[i]!) + Math.abs(d[i + 1]! - e[i + 1]!) + Math.abs(d[i + 2]! - e[i + 2]!)
    return sum / (width * height * 3)
  }, [a.toString('base64'), b.toString('base64')] as const)
}

/** 3D가 다 그려질 때까지(연달아 찍은 두 그림이 같아질 때까지) 기다린 뒤 찍는다. */
async function steadyShot(page: Page, target: Locator): Promise<Buffer> {
  let last = await target.screenshot()
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(250)
    const next = await target.screenshot()
    if (next.equals(last)) return next
    last = next
  }
  return last
}

/** 캔버스를 끌어 궤도 시점을 돌린다. */
async function orbit(page: Page, target: Locator, dx: number) {
  const box = (await target.boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx, y + 10, { steps: 8 })
  await page.mouse.up()
}

async function openPhone(browser: Browser, viewport: { width: number; height: number }) {
  const context = await browser.newContext({ viewport, hasTouch: true, isMobile: true })
  const page = await context.newPage()
  return { context, page }
}

test('넓은 화면: 평면도와 3D를 나란히 놓고 시점을 함께 쓰며, 한쪽에 없는 층은 알리고, 닫으면 돌아온다', async ({ page }) => {
  test.setTimeout(150_000)
  await countContexts(page)
  const problems = watch(page)
  await openPairHomes(page)
  await compareWith(page, '나란히 이전')
  // 겹쳐 보기에는 옮기기 전 자리와 지운 가구의 유령이 있다.
  await expect(planIn(page.locator('.stage')).locator('[data-part="emphasis-ghost"][data-kind="placements"]')).toHaveCount(11)

  await button(page, '나란히 보기').click()
  await expect(button(page, '나란히 보기')).toHaveAttribute('aria-pressed', 'true')
  await expect(pair(page)).toHaveAttribute('data-layout', 'both')
  // 2D·3D를 함께 보는 '나란히' 보기 단추는 나란히 비교 중에는 감춘다.
  await expect(page.getByRole('group', { name: '보기' }).getByRole('button', { name: '나란히' })).toHaveCount(0)
  const before = sideOf(page, 'before')
  const after = sideOf(page, 'after')
  await expect(before.locator('.pair-label')).toHaveText('이전 ‘나란히 이전’')
  await expect(after.locator('.pair-label')).toHaveText('이후 ‘나란히 이후’ (지금)')
  // 이전 쪽은 옮긴 것과 지운 것, 이후 쪽은 옮긴 것을 칠하고 유령은 그리지 않는다.
  await expect(mark(before, 'emphasis', 'placements', 'moved')).toHaveCount(10)
  await expect(mark(before, 'emphasis', 'placements', 'removed')).toHaveCount(1)
  await expect(mark(after, 'emphasis', 'placements', 'moved')).toHaveCount(10)
  await expect(mark(after, 'emphasis', 'placements', 'removed')).toHaveCount(0)
  await expect(planIn(pair(page)).locator('[data-part="emphasis-ghost"]')).toHaveCount(0)

  // 처음부터 같은 자리를 보고, 한쪽에서 확대·이동하면 다른 쪽도 따라간다.
  await expect.poll(async () => (await transformOf(before)) === (await transformOf(after))).toBe(true)
  const first = await transformOf(after)
  await before.getByRole('button', { name: '확대' }).click()
  await expect.poll(() => transformOf(after)).not.toBe(first)
  await expect.poll(async () => (await transformOf(before)) === (await transformOf(after))).toBe(true)
  const box = (await planIn(after).boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 - 80, box.y + box.height / 2 + 40, { steps: 5 })
  await page.mouse.up()
  await expect.poll(async () => (await transformOf(before)) === (await transformOf(after))).toBe(true)
  // 전체 보기도 양쪽이 함께 돌아간다.
  await after.getByRole('button', { name: '전체 보기' }).click()
  await expect.poll(() => transformOf(before)).toBe(first)
  await shot(page, 'pair-plan')
  // 범례는 나란히 보는 방식으로 적는다. 목록에서 지운 가구를 누르면 이전 쪽에서 고른다.
  await expect(page.getByRole('list', { name: '범례' })).toContainText('삭제: 빨강, 이전 쪽')
  await page.getByRole('region', { name: '비교 목록' }).getByRole('button', { name: /삭제.*협탁/ }).click()
  await expect(before.getByRole('status')).toHaveText('선택: 협탁')
  await expect(after.getByRole('status')).toHaveText('')

  // 3D 둘. 시점 하나를 함께 쓰므로, 같은 곳(가구를 옮기지 않은 쪽)을 보는 두 그림이 같다.
  await button(page, '3D').click()
  await expect(canvasIn(before)).toBeVisible({ timeout: 20_000 })
  await expect(canvasIn(after)).toBeVisible({ timeout: 20_000 })
  await expect(page.locator('canvas')).toHaveCount(2)
  // 보기 방법 버튼과 미니맵은 한쪽(이후)에만 둔다.
  await expect(page.getByRole('group', { name: '3D 보기 방법' })).toHaveCount(1)
  await expect(after.getByRole('group', { name: '3D 보기 방법' })).toBeVisible()
  const startBefore = await steadyShot(page, canvasIn(before))
  await orbit(page, canvasIn(before), 160)
  const movedBefore = await steadyShot(page, canvasIn(before))
  const movedAfter = await steadyShot(page, canvasIn(after))
  expect(await difference(page, startBefore, movedBefore)).toBeGreaterThan(3)
  // 장면이 조금 다르므로(가구 10개 이동, 1개 삭제) 완전히 같지는 않다. 시점이 다르면 훨씬 크게 다르다.
  const shared = await difference(page, movedBefore, movedAfter)
  expect(shared).toBeLessThan(await difference(page, startBefore, movedAfter))
  // 이후 쪽에서 돌려도 이전 쪽이 따라간다.
  await orbit(page, canvasIn(after), -240)
  const backAfter = await steadyShot(page, canvasIn(after))
  const backBefore = await steadyShot(page, canvasIn(before))
  expect(await difference(page, backBefore, movedBefore)).toBeGreaterThan(3)
  expect(await difference(page, backBefore, backAfter)).toBeLessThan(await difference(page, backBefore, movedAfter))
  await shot(page, 'pair-3d')

  // 2층은 이후에만 있다. 이전 쪽에는 알림을 띄우고 캔버스를 띄우지 않는다.
  await pair(page).getByLabel('층').selectOption({ label: '2층' })
  await expect(before.getByRole('status')).toHaveText('이전 시점에는 ‘2층’이(가) 없습니다.')
  await expect(page.locator('canvas')).toHaveCount(1)
  await button(page, '평면도').click()
  await expect(before.getByRole('status')).toHaveText('이전 시점에는 ‘2층’이(가) 없습니다.')
  await expect(planIn(after)).toBeVisible()
  await pair(page).getByLabel('층').selectOption({ label: '1층' })
  await expect(planIn(before)).toBeVisible()

  // 겹쳐 보기로 돌아가면 다시 유령을 그린다.
  await button(page, '나란히 보기').click()
  await expect(pair(page)).toHaveCount(0)
  await expect(planIn(page.locator('.stage')).locator('[data-part="emphasis-ghost"][data-kind="placements"]')).toHaveCount(11)
  await button(page, '나란히 보기').click()
  await expect(pair(page)).toBeVisible()

  // 닫으면 열기 전의 보기(평면도 하나)로 돌아가고 편집할 수 있다. 다시 열면 겹쳐 보기다.
  await button(page, '비교 닫기').click()
  await expect(pair(page)).toHaveCount(0)
  await expect(page.getByRole('application', { name: '평면도' })).toHaveCount(1)
  await expect(page.getByRole('group', { name: '보기' }).getByRole('button', { name: '평면도' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('toolbar')).toBeVisible()
  await compareWith(page, '나란히 이전')
  await expect(button(page, '나란히 보기')).toHaveAttribute('aria-pressed', 'false')
  await expect(pair(page)).toHaveCount(0)
  expect(problems).toEqual([])
})

test('휴대폰 세로: 이전·이후를 눌러 바꾸고 3D 캔버스는 하나이며 시점이 그대로다', async ({ browser }) => {
  test.setTimeout(150_000)
  const { context, page } = await openPhone(browser, { width: 390, height: 844 })
  await countContexts(page)
  const problems = watch(page)
  await openPairHomes(page)
  await compareWith(page, '나란히 이전')
  await button(page, '나란히 보기').click()
  await expect(pair(page)).toHaveAttribute('data-layout', 'switch')
  const switcher = page.getByRole('group', { name: '보는 쪽' })
  await expect(switcher.getByRole('button', { name: /B 이후/ })).toHaveAttribute('aria-pressed', 'true')
  // 평면도도 한 화면이다. 바꿔도 확대해 둔 곳이 그대로다.
  await expect(page.getByRole('application', { name: '평면도' })).toHaveCount(1)
  await page.getByRole('button', { name: '확대' }).click()
  const zoomed = await transformOf(pair(page))
  await switcher.getByRole('button', { name: /A 이전/ }).click()
  await expect(sideOf(page, 'before')).toBeVisible()
  await expect(mark(sideOf(page, 'before'), 'emphasis', 'placements', 'removed')).toHaveCount(1)
  expect(await transformOf(pair(page))).toBe(zoomed)
  // 버튼 높이는 손가락으로 누를 만하다.
  for (const b of await switcher.getByRole('button').all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(40)
  await switcher.getByRole('button', { name: /B 이후/ }).click()
  // 이전 쪽에 없는 층에서도 A(알림)에 다녀와 B로 돌아오면 확대해 둔 곳이 그대로다(평면도를 다시 그려도 함께 쓰는 카메라에서 시작).
  await pair(page).getByLabel('층').selectOption({ label: '2층' })
  await page.getByRole('button', { name: '확대' }).click()
  const upstairs = await transformOf(pair(page))
  await switcher.getByRole('button', { name: /A 이전/ }).click()
  await expect(sideOf(page, 'before').getByRole('status')).toHaveText('이전 시점에는 ‘2층’이(가) 없습니다.')
  await switcher.getByRole('button', { name: /B 이후/ }).click()
  await expect.poll(() => transformOf(pair(page))).toBe(upstairs)
  await pair(page).getByLabel('층').selectOption({ label: '1층' })

  await button(page, '3D').click()
  const canvas = page.locator('canvas')
  await expect(canvas).toHaveCount(1)
  await expect(canvas).toBeVisible({ timeout: 20_000 })
  const made = await contexts(page)
  const startB = await steadyShot(page, canvas)
  await switcher.getByRole('button', { name: /A 이전/ }).click()
  await expect(sideOf(page, 'before')).toBeVisible()
  await expect(canvas).toHaveCount(1)
  const startA = await steadyShot(page, canvas)
  expect(await difference(page, startA, startB)).toBeGreaterThan(0)
  // A에서 돌린 시점이 B에 그대로 간다.
  await orbit(page, canvas, 150)
  const movedA = await steadyShot(page, canvas)
  await switcher.getByRole('button', { name: /B 이후/ }).click()
  await expect(sideOf(page, 'after')).toBeVisible()
  const movedB = await steadyShot(page, canvas)
  expect(await difference(page, movedB, startB)).toBeGreaterThan(3)
  expect(await difference(page, movedB, movedA)).toBeLessThan(await difference(page, movedB, startB))
  // 다시 A로 돌아오면 돌린 그 시점이다.
  await switcher.getByRole('button', { name: /A 이전/ }).click()
  expect(await difference(page, await steadyShot(page, canvas), movedA)).toBeLessThan(1)
  // 옆으로 밀어도 바뀐다(왼쪽으로 밀면 이후).
  const bar = (await switcher.boundingBox())!
  await page.mouse.move(bar.x + bar.width * 0.8, bar.y + bar.height / 2)
  await page.mouse.down()
  await page.mouse.move(bar.x + bar.width * 0.2, bar.y + bar.height / 2, { steps: 5 })
  await page.mouse.up()
  await expect(switcher.getByRole('button', { name: /B 이후/ })).toHaveAttribute('aria-pressed', 'true')
  // 바꾸는 동안 캔버스를 새로 만들지 않았다.
  await expect(canvas).toHaveCount(1)
  expect(await contexts(page)).toBe(made)
  await shot(page, 'pair-phone-3d')

  // 닫으면 비교를 열기 전의 평면도로 돌아가고 3D 캔버스를 놓는다.
  await button(page, '비교 닫기').click()
  await expect(pair(page)).toHaveCount(0)
  await expect(page.getByRole('application', { name: '평면도' })).toBeVisible()
  await expect(page.locator('canvas')).toHaveCount(0)
  expect(problems).toEqual([])
  await context.close()
})

test('휴대폰 가로: 평면도는 둘을 나란히 놓고, 3D는 한 화면에서 바꾼다', async ({ browser }) => {
  test.setTimeout(120_000)
  const { context, page } = await openPhone(browser, { width: 844, height: 390 })
  const problems = watch(page)
  await openPairHomes(page)
  await compareWith(page, '나란히 이전')
  await button(page, '나란히 보기').click()
  await expect(pair(page)).toHaveAttribute('data-layout', 'both')
  await expect(planIn(sideOf(page, 'before'))).toBeVisible()
  await expect(planIn(sideOf(page, 'after'))).toBeVisible()
  await expect(page.getByRole('application', { name: '평면도' })).toHaveCount(2)
  await sideOf(page, 'after').getByRole('button', { name: '확대' }).click()
  await expect.poll(async () => (await transformOf(sideOf(page, 'before'))) === (await transformOf(sideOf(page, 'after')))).toBe(true)
  await shot(page, 'pair-landscape-plan')
  await button(page, '3D').click()
  await expect(pair(page)).toHaveAttribute('data-layout', 'switch')
  await expect(page.locator('canvas')).toHaveCount(1)
  await expect(page.locator('canvas')).toBeVisible({ timeout: 20_000 })
  expect(problems).toEqual([])
  await context.close()
})
