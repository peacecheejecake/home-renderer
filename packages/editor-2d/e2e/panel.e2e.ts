import { openingSpan, type Point, type Scene } from '@home-renderer/scene-core'
import { expect, test, type Page } from '@playwright/test'

interface Demo { demo: { scene: Scene } }
interface Box { x: number; y: number; width: number; height: number }

const canvas = (page: Page) => page.getByRole('application', { name: '평면도' })
const panel = (page: Page) => page.getByRole('group', { name: '편집 도구' })
const transform = (page: Page) => canvas(page).locator('> g').first().getAttribute('transform')
const sceneOf = (page: Page) => page.evaluate(() => (window as unknown as Demo).demo.scene)
const choose = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click()
const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` })
}

/** 데모의 도구 줄과 관계없이 평면도의 크기를 앱의 휴대폰 화면과 같게 맞춘다. */
const open = async (page: Page, width: number, height: number, scene = 'furnished') => {
  await page.goto(`/?edit&scene=${scene}`)
  await page.addStyleTag({ content: `main { display: block; padding: ${height}px 0 0; } .stage { position: fixed; left: 0; top: 0; width: ${width}px; height: ${height}px; border-radius: 0; }` })
  await resize(page, width, height)
}
const resize = async (page: Page, width: number, height: number) => {
  await page.addStyleTag({ content: `.stage { width: ${width}px; height: ${height}px; }` })
  await expect.poll(async () => (await canvas(page).boundingBox())!.height).toBe(height)
  // 크기가 바뀐 뒤의 그림이 그려질 때까지 기다린다.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
}
const at = async (page: Page, { x, y }: Point): Promise<Point> => {
  const box = (await canvas(page).boundingBox())!
  const [scale, , , , left, top] = (await transform(page))!.match(/-?[\d.e-]+/g)!.map(Number) as [number, number, number, number, number, number]
  return { x: box.x + left + x * scale, y: box.y + top + y * scale }
}
const tap = async (page: Page, p: Point) => {
  const screen = await at(page, p)
  await page.touchscreen.tap(screen.x, screen.y)
}
const pull = async (page: Page, from: Point, dx: number, dy: number) => {
  const client = await page.context().newCDPSession(page)
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', ...touchPoints: Point[]) => client.send('Input.dispatchTouchEvent', { type, touchPoints })
  await send('touchStart', from)
  for (let i = 1; i <= 5; i++) await send('touchMove', { x: from.x + (dx * i) / 5, y: from.y + (dy * i) / 5 })
  await send('touchEnd')
}
const overlaps = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

/** 요소마다 눌러 볼 자리. 벽은 문·창이나 설비가 없는 곳을 찾도록 여러 곳을 준다. */
const targets = (scene: Scene): { key: string; points: Point[] }[] => {
  const along = (a: Point, b: Point) => Array.from({ length: 39 }, (_, i) => (i + 1) / 40).map((t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }))
  return [
    ...(['walls', 'dividers'] as const).flatMap((kind) => Object.values(scene[kind]).map((l) => ({ key: `${kind}:${l.id}`, points: along(l.start, l.end) }))),
    ...Object.values(scene.openings).map((o) => ({ key: `openings:${o.id}`, points: [openingSpan(scene.walls[o.position.wallId]!, o).center] })),
    ...Object.values(scene.fixtures).map((f) => ({ key: `fixtures:${f.id}`, points: [f.position] })),
  ]
}

test.use({ hasTouch: true, isMobile: true, deviceScaleFactor: 2 })

// 앱에서 390x700과 740x360일 때 평면도가 차지하는 크기
for (const [name, width, height] of [['portrait', 390, 381], ['landscape', 414, 300]] as const) {
  test(`${name}: 어떤 요소를 골라도 그림이 움직이지 않고 안내가 요소와 손잡이를 덮지 않는다`, async ({ page }) => {
    await page.setViewportSize({ width: Math.max(width, 420), height: 700 })
    await open(page, width, height)
    const fixed = await transform(page)
    const before = (await panel(page).boundingBox())!
    const missed: string[] = []
    for (const { key, points } of targets(await sceneOf(page))) {
      let found = false
      for (const p of points) {
        await tap(page, p)
        if ((await page.getByTestId('selection').textContent()) === key) { found = true; break }
      }
      if (!found) { missed.push(key); continue }
      expect(await transform(page), key).toBe(fixed)
      const card = (await panel(page).boundingBox())!
      expect([card.y, card.height], key).toEqual([before.y, before.height])
      for (const handle of await canvas(page).locator('[data-part=handle] > g').all()) {
        expect(overlaps(card, (await handle.boundingBox())!), `${key} 손잡이`).toBe(false)
      }
      const text = panel(page).locator('.hr2d-text')
      expect(await text.evaluate((e) => e.scrollHeight - e.clientHeight), `${key} 안내가 잘림`).toBeLessThanOrEqual(0)
    }
    // 폭이 300mm인 배관 공간의 벽은 이웃한 벽과 손가락 하나 안에 겹쳐, 확대해야 고를 수 있다.
    expect(missed.filter((key) => !key.includes('shaft'))).toEqual([])
    await shot(page, `${name}-last`)
  })
}

test('긴 세로 벽과 맨 위 벽을 손가락으로 끌어 옮긴다', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 700 })
  await open(page, 390, 381)
  for (const id of ['wall-top', 'wall-left']) {
    const { start, end } = (await sceneOf(page)).walls[id]!
    const middle = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 }
    await tap(page, { x: start.x + (end.x - start.x) * 0.75, y: start.y + (end.y - start.y) * 0.75 })
    await expect(page.getByTestId('selection')).toHaveText(`walls:${id}`)
    await pull(page, await at(page, middle), id === 'wall-left' ? -25 : 0, id === 'wall-left' ? 0 : -25)
    await expect(page.getByTestId('log')).toHaveText('1 벽 옮기기')
    expect((await sceneOf(page)).walls[id]!.start).not.toEqual(start)
    await choose(page, '실행 취소')
  }
})

test('평면도 높이가 180px이어도 안내가 3분의 1을 넘게 덮지 않고, 길이를 입력하고 지울 수 있다', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 700 })
  await open(page, 390, 381)
  await tap(page, { x: 1000, y: 3100 })
  await resize(page, 390, 180)
  /** 맨 위부터 안내의 아래쪽 끝까지 */
  const covered = async () => {
    const card = (await panel(page).boundingBox())!
    return (card.y + card.height) / 180
  }
  expect(await covered()).toBeLessThanOrEqual(1 / 3)
  await expect(page.locator('[data-part=lengths]')).toContainText('안목')
  await shot(page, 'short-wall')
  await page.getByRole('button', { name: /^삭제/ }).tap()
  await expect(page.getByTestId('log')).toHaveText('1 벽 삭제')
  expect(await covered()).toBeLessThanOrEqual(1 / 3)

  await choose(page, '벽')
  await tap(page, { x: 1500, y: 1500 })
  await expect(page.getByLabel('길이')).toBeVisible()
  expect(await covered()).toBeLessThanOrEqual(1 / 3)
  await shot(page, 'short-draw')
  await page.getByRole('button', { name: '오른쪽으로 그리기' }).tap()
  await expect(page.locator('[data-part=message]')).toHaveText('벽의 길이를 mm 단위의 숫자로 입력해 주세요.')
  expect(await covered()).toBeLessThanOrEqual(1 / 3)
  await shot(page, 'short-draw-error')
  await page.getByLabel('길이').fill('900')
  await page.getByRole('button', { name: '오른쪽으로 그리기' }).tap()
  await expect(page.getByTestId('log')).toHaveText('2 벽 그리기')
})

for (const [width, height] of [[390, 381], [390, 180], [360, 160], [414, 300], [314, 311], [478, 780]] as const) {
  test(`${width}x${height}: 방향 화살표 네 개가 한 줄에 붙어 있고 안내가 옆으로 넘치지 않는다`, async ({ page }) => {
    await page.setViewportSize({ width: width === 478 ? 1360 : 600, height: 900 })
    await open(page, width, height, 'empty')
    await choose(page, '벽')
    await tap(page, { x: 5000, y: 6000 })
    const boxes = await Promise.all(['왼쪽', '위쪽', '아래쪽', '오른쪽'].map(async (d) => (await page.getByRole('button', { name: `${d}으로 그리기` }).boundingBox())!))
    expect(new Set(boxes.map((b) => b.y)).size).toBe(1)
    for (const [i, box] of boxes.entries()) {
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(40)
      if (i > 0) expect(box.x - boxes[i - 1]!.x - boxes[i - 1]!.width).toBeLessThanOrEqual(4)
    }
    const card = (await panel(page).boundingBox())!
    expect(card.x).toBeGreaterThanOrEqual(8)
    expect(card.x + card.width).toBeLessThanOrEqual(width - 8)
    if (height < 400) expect((card.y + card.height) / height).toBeLessThanOrEqual(1 / 3)
    await shot(page, `arrows-${width}x${height}`)
  })
}

test('넓은 화면에서는 평면도가 좁아도 안내가 휴대폰용으로 바뀌지 않는다', async ({ page }) => {
  for (const [window, width] of [[1360, 478], [1100, 348]] as const) {
    await page.setViewportSize({ width: window, height: 850 })
    await open(page, width, 780)
    await tap(page, { x: 1500, y: 0 })
    await expect(page.getByTestId('selection')).toHaveText('walls:wall-top')
    const guide = (await panel(page).getByText('벽 선택됨. 끌어서 옮길 수 있습니다.').boundingBox())!
    expect(guide.width).toBeGreaterThan(150)
    expect(await page.locator('[data-part=lengths]').evaluate((e) => getComputedStyle(e).fontSize)).toBe('13px')
    expect((await panel(page).boundingBox())!.y).toBe(8)
  }
})

test('설비의 앞쪽이 화면 밖으로 나가면 돌리기 손잡이가 반대쪽으로 옮겨 가고, 거기서도 돌릴 수 있다', async ({ page }) => {
  await page.setViewportSize({ width: 1360, height: 850 })
  await open(page, 900, 780)
  const counter = Object.values((await sceneOf(page)).fixtures).find((f) => f.name === '싱크·쿡탑')!
  await tap(page, counter.position)
  await expect(page.getByTestId('selection')).toHaveText(`fixtures:${counter.id}`)
  const turn = canvas(page).locator('[data-handle=fixture-rotate] > g')
  const center = await at(page, counter.position)
  expect((await turn.boundingBox())!.y).toBeGreaterThan(center.y)
  // 빈 곳을 끌어 설비를 화면 아래쪽 끝으로 옮긴다.
  await pull(page, { x: 20, y: 100 }, 0, 780 - center.y - 60)
  const moved = await at(page, counter.position)
  expect(moved.y).toBeGreaterThan(center.y + 100)
  const box = (await turn.boundingBox())!
  expect(box.y + box.height).toBeLessThan(moved.y)
  await pull(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, 80, 10)
  await expect(page.getByTestId('log')).toHaveText(/^1 .*돌리기$/)
})
