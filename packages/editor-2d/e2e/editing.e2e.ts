import type { Change, Point, Scene } from '@home-renderer/scene-core'
import { expect, test, type Page } from '@playwright/test'

interface Demo { demo: { scene: Scene; history: { label: string; changes: Change[] }[]; apply(changes: Change[]): void } }

const canvas = (page: Page) => page.getByRole('application', { name: '평면도' })
const part = (page: Page, name: string) => canvas(page).locator(`[data-part=${name}]`)
const lengths = (page: Page) => page.locator('[data-part=lengths]')
const message = (page: Page) => page.locator('[data-part=message]')
const log = (page: Page) => page.getByTestId('log')
const sceneOf = (page: Page) => page.evaluate(() => (window as unknown as Demo).demo.scene)
const apply = (page: Page, changes: Change[]) =>
  page.evaluate((changes) => (window as unknown as Demo).demo.apply(changes), changes)
const choose = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click()
const opening = (page: Page, label: string) => page.getByLabel('문·창').selectOption({ label })
const fixture = (page: Page, label: string) => page.getByLabel('설비', { exact: true }).selectOption({ label })
const count = async (page: Page, kind: 'walls' | 'rooms' | 'openings' | 'dividers' | 'fixtures') =>
  Object.keys((await sceneOf(page))[kind]).length

const open = async (page: Page, scene = 'empty') => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  await page.goto(`/?edit&scene=${scene}`)
  await expect(canvas(page).locator('> g').first()).toBeAttached()
  return errors
}

/** 평면 좌표의 페이지 위치. 매번 지금의 변환을 읽는다. */
const at = async (page: Page, x: number, y: number): Promise<Point> => {
  const box = (await canvas(page).boundingBox())!
  const text = (await canvas(page).locator('> g').first().getAttribute('transform'))!
  const [scale, , , , left, top] = text.match(/-?[\d.e-]+/g)!.map(Number) as [number, number, number, number, number, number]
  return { x: box.x + left + x * scale, y: box.y + top + y * scale }
}
const move = async (page: Page, x: number, y: number, dx = 0, dy = 0) => {
  const p = await at(page, x, y)
  await page.mouse.move(p.x + dx, p.y + dy, { steps: 3 })
}
const click = async (page: Page, x: number, y: number, dx = 0, dy = 0) => {
  await move(page, x, y, dx, dy)
  await page.mouse.down()
  await page.mouse.up()
}
const drag = async (page: Page, from: [number, number], to: [number, number], release = true) => {
  await move(page, ...from)
  await page.mouse.down()
  await move(page, ...to)
  if (release) await page.mouse.up()
}
const touch = async (page: Page) => {
  const client = await page.context().newCDPSession(page)
  return (type: 'touchStart' | 'touchMove' | 'touchEnd', ...points: Point[]) =>
    client.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((p, id) => ({ ...p, id })) })
}
/** 네 벽으로 된 방 */
const room = async (page: Page, x: number, y: number, width: number, height: number) => {
  await choose(page, '벽')
  for (const [px, py] of [[x, y], [x + width, y], [x + width, y + height], [x, y + height], [x, y]] as const) await click(page, px, py)
}
const wallBetween = (scene: Scene, a: [number, number], b: [number, number]) => Object.values(scene.walls).find((w) =>
  [w.start, w.end].some((p) => p.x === a[0] && p.y === a[1]) && [w.start, w.end].some((p) => p.x === b[0] && p.y === b[1]))

test.describe('데스크톱', () => {
  test.use({ viewport: { width: 1280, height: 860 } })

  test('빈 장면에서 방 두 개와 문, 창이 있는 집을 화면 조작만으로 만든다', async ({ page }) => {
    const errors = await open(page)
    await room(page, 1000, 1000, 6000, 4000)
    await expect(log(page)).toHaveText('4 벽 그리기')
    expect(await count(page, 'rooms')).toBe(1)

    // 벽 중간에서 벽 중간으로 나누고, 길이는 숫자로 입력한다.
    await click(page, 4500, 1000)
    await move(page, 4500, 3000)
    await expect(page.locator('[data-part=caption]')).toContainText('길이 2,000mm, 각도 90°')
    await page.keyboard.type('4000')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Escape')
    expect(await count(page, 'rooms')).toBe(2)

    await opening(page, '문')
    await click(page, 4500, 3000, 3)
    await opening(page, '창')
    await click(page, 2500, 1000)
    await opening(page, '개구부')
    await click(page, 5500, 5000)
    await fixture(page, '변기')
    await click(page, 6000, 1100)

    const scene = await sceneOf(page)
    expect(Object.values(scene.walls)).toHaveLength(5)
    expect(Object.values(scene.rooms).map((r) => r.name).sort()).toEqual(['방 1', '방 2'])
    expect(Object.values(scene.openings).map((o) => o.kind).sort()).toEqual(['door', 'passage', 'window'])
    expect(Object.values(scene.openings).find((o) => o.kind === 'door')!.swing).toEqual({ hinge: 'start', side: 'left' })
    expect(Object.values(scene.fixtures)[0]!.position.y).toBe(1000 + 50 + 350)
    await expect(canvas(page).locator('[data-label^="room:"]')).toHaveCount(2)
    expect(errors).toEqual([])
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/desktop.png` })

    // 동작마다 한 번씩 취소하면 빈 장면으로 돌아간다.
    for (let i = 0; i < 9; i++) await choose(page, '실행 취소')
    const empty = await sceneOf(page)
    expect([empty.walls, empty.rooms, empty.openings, empty.fixtures]).toEqual([{}, {}, {}, {}])
  })

  test('시작점으로 돌아오면 닫히고, 완료 버튼과 두 번 누르기로도 끝난다', async ({ page }) => {
    await open(page)
    await room(page, 1000, 1000, 3000, 2000)
    await expect(part(page, 'chain')).toHaveCount(0)
    await click(page, 6000, 1000)
    await click(page, 8000, 1000)
    await expect(part(page, 'chain')).toHaveCount(2)
    await choose(page, '완료')
    await expect(part(page, 'chain')).toHaveCount(0)
    await click(page, 6000, 4000)
    await click(page, 8000, 4000)
    await page.mouse.down()
    await page.mouse.up()
    await expect(part(page, 'chain')).toHaveCount(0)
    expect(await count(page, 'walls')).toBe(6)
  })

  test('그리는 동안 길이와 각도를 보여주고, 이미 벽이 있는 자리에는 겹쳐 만들지 않는다', async ({ page }) => {
    await open(page)
    await room(page, 1000, 1000, 3000, 2000)
    await click(page, 1000, 1000)
    await move(page, 4000, 1000)
    await expect(part(page, 'measure')).toHaveText(['3,000mm · 0°'])
    await expect(part(page, 'snap')).toHaveAttribute('data-type', 'endpoint')
    await click(page, 4000, 1000)
    await expect(message(page)).toHaveText('이미 벽이나 경계선이 있는 자리라 새로 만들지 않았습니다.')
    await expect(log(page)).toHaveText('4 벽 그리기')
    // 이어서 옆방을 그리면 공유하는 벽은 하나뿐이다.
    for (const [x, y] of [[4000, 1000], [6000, 1000], [6000, 3000], [4000, 3000]] as const) await click(page, x, y, x === 4000 && y === 1000 ? 2 : 0)
    await page.keyboard.press('Escape')
    expect(await count(page, 'walls')).toBeLessThanOrEqual(7)
  })

  test('맞춤 거리는 화면 거리 기준이고, Alt를 누르거나 속성을 끄면 맞추지 않는다', async ({ page }) => {
    await open(page)
    await room(page, 1000, 1000, 5000, 4000)
    const type = () => part(page, 'snap').getAttribute('data-type')
    for (const zoom of [0, 3]) {
      const corner = await at(page, 1000, 1000)
      await page.mouse.move(corner.x, corner.y)
      for (let i = 0; i < zoom; i++) await page.mouse.wheel(0, -250)
      await page.waitForTimeout(100)
      await move(page, 1000, 1000, -6, -6)
      expect(await type()).toBe('endpoint')
      await move(page, 1000, 1000, -12, -12)
      expect(await type()).not.toBe('endpoint')
    }
    await move(page, 1000, 1000, -6, -6)
    await page.keyboard.down('Alt')
    await expect(part(page, 'snap')).toHaveAttribute('data-type', 'none')
    await page.keyboard.up('Alt')
    await expect(part(page, 'snap')).toHaveAttribute('data-type', 'endpoint')
    await page.getByLabel('맞춤').uncheck()
    await move(page, 1000, 1000, -6, -5)
    await expect(part(page, 'snap')).toHaveAttribute('data-type', 'none')
  })

  test('안목 기준으로 길이를 입력해 방을 그리고, 선택한 벽의 두 길이를 본다', async ({ page }) => {
    const errors = await open(page)
    await choose(page, '벽')
    await click(page, 1000, 1000)
    await move(page, 3000, 1000)
    await expect(part(page, 'measure-note')).toHaveText('중심선')
    await expect(lengths(page)).toHaveText('중심선 2,000mm · 안목 1,900mm (열린 끝은 100mm 벽으로 계산)')
    await page.getByLabel('치수 기준').selectOption({ label: '안목 (방 안쪽)' })
    await expect(part(page, 'measure')).toHaveText(['1,900mm · 0°'])
    await expect(part(page, 'measure-note')).toHaveText('안목')
    await expect(part(page, 'face')).toHaveCount(1)
    // 기준을 고른 직후에도 바로 숫자를 칠 수 있다.
    await page.getByLabel('치수 기준').focus()
    const type = async (length: string) => {
      await page.keyboard.type(length)
      await page.keyboard.press('Enter')
    }
    await type('3000')
    await move(page, 4100, 2500)
    await expect(page.locator('[data-part=caption]')).toContainText('안목 왼쪽 면')
    await expect(part(page, 'measure-note')).toHaveText('안목 왼쪽 면')
    await page.keyboard.type('2400')
    // 안내가 전체 보기에서 비워 두는 높이를 넘으면 평면도 위쪽을 누를 수 없다.
    const panel = (await page.getByRole('group', { name: '편집 도구' }).boundingBox())!
    expect(panel.y + panel.height - (await canvas(page).boundingBox())!.y).toBeLessThanOrEqual(64)
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/length-desktop.png` })
    await page.keyboard.press('Enter')
    await expect(log(page)).toHaveText('2 벽 그리기')
    await move(page, 2500, 3500)
    await type('3000')
    await move(page, 1000, 2500)
    await type('2400')
    await expect(part(page, 'chain')).toHaveCount(0)
    const scene = await sceneOf(page)
    expect(wallBetween(scene, [1000, 1000], [4100, 1000])).toBeDefined()
    expect(wallBetween(scene, [1000, 3500], [1000, 1000])).toBeDefined()
    await expect(canvas(page).locator('[data-label^="room:"]')).toContainText('7.2')

    await choose(page, '선택')
    await click(page, 3300, 1000)
    await expect(lengths(page)).toHaveText('중심선 3,100mm · 안목 아래쪽 면 3,000mm, 위쪽 면 3,200mm')
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/selected-desktop.png` })
    // 끄는 동안에도 따라 바뀐다.
    await drag(page, [4100, 2000], [4600, 2000], false)
    await expect(part(page, 'measure-note').first()).toHaveText('중심선')
    await page.mouse.up()
    await expect(page.getByTestId('selection')).toContainText('walls:')
    await expect(lengths(page)).toContainText('중심선 3,600mm')
    expect(errors).toEqual([])
  })

  test('새 벽의 두께 안에 기존 벽의 열린 끝이 있으면 이어져 방이 닫힌다', async ({ page }) => {
    await open(page)
    await page.getByLabel('맞춤').uncheck()
    const wall = (id: string, start: Point, end: Point): Change =>
      ({ type: 'put', kind: 'walls', entity: { id, levelId: 'level-1', start, end, thickness: 100 } })
    await apply(page, [
      wall('a', { x: 1000, y: 1040 }, { x: 1000, y: 4000 }), wall('b', { x: 1000, y: 4000 }, { x: 5000, y: 4000 }),
      wall('c', { x: 5000, y: 4000 }, { x: 5000, y: 1035 }),
    ])
    await expect.poll(() => count(page, 'walls')).toBe(3)
    const before = await sceneOf(page)
    await choose(page, '벽')
    await click(page, 500, 1000)
    const { y } = await at(page, 500, 1000)
    const right = await at(page, 5600, 1000)
    await page.mouse.move(right.x, y)
    await page.mouse.down()
    await page.mouse.up()
    await expect(log(page)).toHaveText('1 벽 그리기')
    expect(await count(page, 'rooms')).toBe(1)
    await choose(page, '실행 취소')
    expect(await sceneOf(page)).toEqual(before)
  })

  test('벽을 끌면 이어진 벽과 방이 미리 보이고, 놓을 때 한 번만 알린다', async ({ page }) => {
    await open(page)
    await room(page, 1000, 1000, 4000, 3000)
    await choose(page, '선택')
    await drag(page, [3000, 1000], [3000, 2000], false)
    await expect(canvas(page).locator('[data-label^="room:"]')).toContainText('7.4')
    await expect(log(page)).toHaveText('4 벽 그리기')
    await page.mouse.up()
    await expect(log(page)).toHaveText('5 벽 옮기기')
    const scene = await sceneOf(page)
    expect(wallBetween(scene, [1000, 2000], [5000, 2000])).toBeDefined()
    expect(wallBetween(scene, [5000, 2000], [5000, 4000])).toBeDefined()
    await choose(page, '실행 취소')
    expect(wallBetween(await sceneOf(page), [1000, 1000], [5000, 1000])).toBeDefined()

    // 모서리
    await drag(page, [5000, 4000], [6000, 4500])
    await expect(log(page)).toHaveText('5 모서리 옮기기')
    expect(wallBetween(await sceneOf(page), [1000, 4000], [6000, 4500])).toBeDefined()
  })

  test('더 갈 수 없는 곳으로 끌면 마지막으로 가능한 자리에 머물고 이유를 알린다', async ({ page }) => {
    await open(page)
    await room(page, 1000, 1000, 4000, 3000)
    await opening(page, '창')
    await click(page, 5000, 1900)
    await choose(page, '선택')
    const before = await sceneOf(page)
    const { position, width } = Object.values(before.openings)[0]!
    const reason = '문이나 창이 벽 밖으로 나가게 됩니다. 더 옮길 수 없습니다.'
    await drag(page, [3000, 1000], [3000, 2200], false)
    await expect(message(page)).toHaveText(reason)
    await expect(part(page, 'moving')).toHaveCount(1)
    await page.mouse.up()
    await expect(message(page)).toHaveText(reason)
    // 창이 벽 끝에 닿기 직전까지 간다.
    const top = Object.values((await sceneOf(page)).walls).find((w) => w.start.y === w.end.y && w.start.y < 3000)!.start.y
    expect(position.y - width / 2 - top).toBeGreaterThanOrEqual(0)
    expect(position.y - width / 2 - top).toBeLessThanOrEqual(4)
    await expect(log(page)).toHaveText('6 벽 옮기기')
    await choose(page, '실행 취소')
    expect((await sceneOf(page)).walls).toEqual(before.walls)
  })

  test('한 줄로 이어진 옆방의 벽은 곧게 두고 끈 벽만 옮기며, 미리 본 그대로 놓인다', async ({ page }) => {
    const errors = await open(page, 'neighbours')
    const before = await sceneOf(page)
    await drag(page, [2500, 4000], [2700, 4600], false)
    await expect(page.locator('[data-part=caption]')).toHaveText('600mm 이동')
    await expect(part(page, 'moving')).toHaveCount(1)
    await expect(part(page, 'moving')).toHaveAttribute('data-id', 'bottom-left')
    const drawn = () => canvas(page).locator('g[data-kind=walls]').evaluateAll((all) => all.map((g) => g.innerHTML))
    const preview = await drawn()
    expect(await sceneOf(page)).toEqual(before)
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/drag-neighbour.png` })
    await page.mouse.up()
    await expect(part(page, 'moving')).toHaveCount(0)
    expect(await drawn()).toEqual(preview)
    const { walls } = await sceneOf(page)
    expect([walls['bottom-left']!.start, walls['bottom-left']!.end]).toEqual([{ x: 5000, y: 4600 }, { x: 0, y: 4600 }])
    expect(walls['bottom-right']).toEqual(before.walls['bottom-right'])
    expect(walls.between!.end).toEqual({ x: 5000, y: 4600 })
    await expect(log(page)).toHaveText('1 벽 옮기기')
    await choose(page, '실행 취소')
    expect(await sceneOf(page)).toEqual(before)
    expect(errors).toEqual([])
  })

  test('가로지르는 벽 없이 이어진 벽은 함께 움직이고, 끄는 동안 어느 벽인지 보인다', async ({ page }) => {
    await open(page, 'neighbours')
    await drag(page, [1000, 0], [1000, -500], false)
    await expect(page.locator('[data-part=caption]')).toHaveText('이어진 벽 2개가 함께 500mm 이동')
    expect(await part(page, 'moving').evaluateAll((all) => all.map((e) => e.getAttribute('data-id')))).toEqual(['top-1', 'top-2'])
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/drag-together.png` })
    await page.mouse.up()
    const { walls, openings } = await sceneOf(page)
    expect([walls['top-1']!, walls['top-2']!].flatMap((w) => [w.start.y, w.end.y])).toEqual([-500, -500, -500, -500])
    expect(walls['top-right']!.start.y).toBe(0)
    expect(openings.window!.position.wallId).toBe('top-2')
    await expect(log(page)).toHaveText('1 벽 옮기기')
  })

  test('막힌 뒤에 더 끌어도 그림과 안내가 흔들리지 않고, 돌아오면 다시 따라온다', async ({ page }) => {
    await open(page, 'neighbours')
    await drag(page, [2500, 4000], [2500, -300], false)
    await expect(message(page)).toHaveText('다른 벽이나 경계선에 걸립니다. 더 옮길 수 없습니다.')
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/drag-stopped.png` })
    await page.evaluate(() => {
      const seen = (window as unknown as { seen: number }).seen = 0
      new MutationObserver((all) => { (window as unknown as { seen: number }).seen = seen + all.length })
        .observe(document.querySelector('svg[role=application] > g')!, { subtree: true, childList: true, attributes: true })
    })
    for (const [x, y] of [[2600, -500], [3000, -900], [2400, -200]] as const) {
      await move(page, x, y)
      await expect(message(page)).toHaveText('다른 벽이나 경계선에 걸립니다. 더 옮길 수 없습니다.')
    }
    expect(await page.evaluate(() => (window as unknown as { seen: number }).seen)).toBe(0)
    await move(page, 2500, 3000)
    await expect(message(page)).toHaveText('')
    await expect(page.locator('[data-part=caption]')).toHaveText('1,000mm 이동')
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await expect(log(page)).toHaveText('0')
  })

  test('방향키로 옮겨도 옆 벽은 곧게 남고, 막히면 그 앞에 멈추며 키를 놓은 뒤에도 이유가 남는다', async ({ page }) => {
    await open(page, 'neighbours')
    await click(page, 2500, 4000)
    await expect(page.getByTestId('selection')).toHaveText('walls:bottom-left')
    await page.keyboard.press('ArrowDown')
    expect((await sceneOf(page)).walls).toMatchObject({ 'bottom-left': { start: { y: 4010 } }, 'bottom-right': { start: { y: 4000 } } })
    for (let i = 0; i < 400; i++) await page.keyboard.down('ArrowUp')
    const reason = '다른 벽이나 경계선에 걸립니다. 더 옮길 수 없습니다.'
    await expect(message(page)).toHaveText(reason)
    await page.keyboard.up('ArrowUp')
    await expect(log(page)).toHaveText('2 벽 옮기기')
    await expect(message(page)).toHaveText(reason)
    expect((await sceneOf(page)).walls['bottom-left']!.start.y).toBe(150)
  })

  test('방향키로 1mm 옮긴 자리만 안 되면 조금 더 가고, 그 뒤에도 끌 수 있다', async ({ page }) => {
    await open(page)
    const wall = (id: string, x1: number, y1: number, x2: number, y2: number): Change => ({
      type: 'put', kind: 'walls', entity: { id, levelId: 'level-1', start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: 100 },
    } as Change)
    await apply(page, [
      wall('a', 0, 4000, 3000, 4000), wall('b', 3000, 4000, 6000, 4000), wall('r', 6000, 4000, 6000, 0), wall('t', 6000, 0, 0, 0),
      wall('l', 0, 0, 0, 4000), wall('x', 3000, 4000, 0, 1500),
    ])
    await page.getByRole('button', { name: '전체 보기' }).click()
    await click(page, 4500, 4000)
    await expect(page.getByTestId('selection')).toHaveText('walls:b')
    const y = async () => (await sceneOf(page)).walls.b!.start.y
    await page.keyboard.press('Shift+ArrowUp')
    expect(await y()).toBeLessThan(4000)
    expect(await y()).toBeGreaterThanOrEqual(3993)
    await choose(page, '실행 취소')
    await drag(page, [4500, 4000], [4500, 3000])
    expect(await y()).toBe(3000)
  })

  test('문을 벽 끝까지만 옮기고, 끝을 끌어 폭을 바꾸고, 경첩과 여는 쪽을 바꾼다', async ({ page }) => {
    await open(page)
    await room(page, 1000, 1000, 4000, 3000)
    await opening(page, '문')
    await click(page, 3000, 1000)
    await choose(page, '선택')
    const door = async () => Object.values((await sceneOf(page)).openings)[0]!
    await drag(page, [3000, 1000], [8000, 1200])
    expect((await door()).position).toMatchObject({ x: 5000 - 450, y: 1000 })
    await drag(page, [4100, 1000], [3500, 1000])
    expect(await door()).toMatchObject({ width: 1500, position: { x: 4250 } })
    const { swing } = await door()
    await choose(page, '경첩 반대로')
    await choose(page, '여는 쪽 반대로')
    const after = (await door()).swing!
    expect([after.hinge === swing!.hinge, after.side === swing!.side]).toEqual([false, false])
    await expect(log(page)).toHaveText('9 여는 방향 바꾸기')
    await opening(page, '창')
    await click(page, 3000, 2500)
    await expect(message(page)).toContainText('벽 위에 놓을 수 있습니다')
  })

  test('경계선으로 공간을 나누고 옮긴다', async ({ page }) => {
    await open(page)
    await room(page, 1000, 1000, 4000, 3000)
    await choose(page, '경계선')
    await click(page, 3000, 1000)
    await click(page, 3000, 4000)
    await expect(part(page, 'chain')).toHaveCount(0)
    expect(await count(page, 'rooms')).toBe(2)
    await choose(page, '선택')
    await drag(page, [3000, 2000], [2000, 2100])
    const scene = await sceneOf(page)
    expect(Object.values(scene.dividers)).toMatchObject([{ start: { x: 2000, y: 1000 }, end: { x: 2000, y: 4000 } }])
    expect(Object.keys(scene.walls)).toHaveLength(4)
  })

  test('설비를 벽에 붙여 놓고, 옮기고, 돌리고, 크기를 바꾼다', async ({ page }) => {
    await open(page)
    await room(page, 1000, 1000, 5000, 4000)
    await fixture(page, '싱크대')
    await click(page, 3000, 1150)
    const body = async () => Object.values((await sceneOf(page)).fixtures)[0]!
    expect(await body()).toMatchObject({ rotation: 0, position: { x: 3000, y: 1350 }, size: { width: 1800, depth: 600 } })
    await choose(page, '선택')
    await drag(page, [3900, 1350], [4400, 1350])
    expect(await body()).toMatchObject({ position: { x: 3250, y: 1350 }, size: { width: 2300, depth: 600 } })
    await drag(page, [3250, 1350], [3250, 3000])
    expect((await body()).position.y).toBe(3000)
    await choose(page, '90° 돌리기')
    expect((await body()).rotation).toBe(90)
    await canvas(page).focus()
    await page.keyboard.press('Shift+R')
    expect((await body()).rotation).toBe(0)
    const handle = (await part(page, 'handle').last().boundingBox())!
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height - 6)
    await page.mouse.down()
    await move(page, 1500, 3000)
    await page.mouse.up()
    expect((await body()).rotation).toBe(90)
    await choose(page, '벽에 붙이기')
    expect(await body()).not.toMatchObject({ position: { x: 3250, y: 3000 } })
  })

  test('축척을 맞추고 배경을 옮겨도 벽은 바뀌지 않는다', async ({ page }) => {
    await open(page, 'underlay')
    const before = await sceneOf(page)
    const underlay = async () => (await sceneOf(page)).levels['level-1']!.underlay!
    await choose(page, '축척')
    await click(page, 0, 0)
    await click(page, 6300, 0)
    const input = page.getByLabel('실제 길이')
    await expect(input).toBeFocused()
    await expect(page.getByText('이미 그린 벽은 바뀌지 않습니다')).toBeVisible()
    await choose(page, '적용')
    await expect(message(page)).toContainText('숫자로 입력')
    await input.fill('12,600')
    await input.press('Enter')
    expect((await underlay()).mmPerPixel).toBeCloseTo(20, 1)
    expect((await underlay()).position.x).toBeCloseTo(-1000, -1)
    await expect(message(page)).toContainText('벽은 바뀌지 않습니다')
    await expect(log(page)).toHaveText('1 축척 맞추기')

    await choose(page, '배경 옮기기')
    const { position } = await underlay()
    await drag(page, [2000, 2000], [2500, 1800])
    expect((await underlay()).position.x - position.x).toBeCloseTo(500, -1)
    await expect(log(page)).toHaveText('2 배경 옮기기')
    expect((await sceneOf(page)).walls).toEqual(before.walls)
  })

  test('벽을 지우면 딸린 문·창도 지워진다는 것을 미리, 그리고 지운 뒤에 알린다', async ({ page }) => {
    await open(page, 'furnished')
    await click(page, 1000, 3100)
    await expect(page.getByTestId('selection')).toHaveText('walls:wall-middle')
    await expect(page.getByRole('button', { name: '삭제 (딸린 문·창 2개 포함)' })).toBeVisible()
    await page.keyboard.press('Delete')
    await expect(message(page)).toContainText('벽과 딸린 문·창 2개를 지웠습니다.')
    await expect(message(page)).toContainText('한 공간이 된 방: 거실, 주방/식당, 침실, 욕실')
    await expect(page.getByTestId('selection')).toHaveText('선택 없음')
    const scene = await sceneOf(page)
    expect(scene.openings).not.toHaveProperty('door-bath')
    await choose(page, '실행 취소')
    expect((await sceneOf(page)).openings).toHaveProperty('door-bath')
  })

  test('그리는 도중 취소하거나 밖에서 지워도 남은 구간부터 이어 그린다', async ({ page }) => {
    const errors = await open(page)
    await choose(page, '벽')
    for (const [x, y] of [[1000, 1000], [4000, 1000], [4000, 4000]] as const) await click(page, x, y)
    await page.keyboard.press('Control+z')
    await expect(part(page, 'chain')).toHaveCount(2)
    await click(page, 6000, 1000)
    expect(wallBetween(await sceneOf(page), [4000, 1000], [6000, 1000])).toBeDefined()
    // 다른 사람이 모두 지운다.
    const ids = Object.keys((await sceneOf(page)).walls)
    await apply(page, ids.map((id) => ({ type: 'remove', kind: 'walls', id })))
    await expect(part(page, 'chain')).toHaveCount(1)
    await click(page, 1000, 3000)
    expect(wallBetween(await sceneOf(page), [1000, 1000], [1000, 3000])).toBeDefined()
    await page.keyboard.press('Escape')

    // 끄는 중에 대상이 없어진다.
    await choose(page, '선택')
    await drag(page, [1000, 2000], [2000, 2000], false)
    await apply(page, Object.keys((await sceneOf(page)).walls).map((id) => ({ type: 'remove', kind: 'walls', id })))
    await move(page, 2500, 2000)
    await page.mouse.up()
    await expect(message(page)).toContainText('없어져')
    expect(await count(page, 'walls')).toBe(0)
    expect(errors).toEqual([])
  })

  test('끌다가 Esc를 누르거나 도구를 바꾸면 아무것도 바뀌지 않는다', async ({ page }) => {
    await open(page, 'furnished')
    const before = await sceneOf(page)
    await drag(page, [1000, 3100], [1000, 3400], false)
    await page.keyboard.press('Escape')
    await move(page, 1000, 3700)
    await page.mouse.up()
    expect(await sceneOf(page)).toEqual(before)
    await drag(page, [1000, 3100], [1000, 3400], false)
    await page.getByRole('button', { name: '벽', exact: true }).evaluate((b) => (b as HTMLButtonElement).click())
    await page.mouse.up()
    expect(await sceneOf(page)).toEqual(before)
    await expect(log(page)).toHaveText('0')
    // 그리던 선은 도구를 바꾸면 없어지고, Esc를 더 누르면 선택 도구로 돌아간다.
    await click(page, 1000, 1000)
    await choose(page, '경계선')
    await expect(part(page, 'chain')).toHaveCount(0)
    await canvas(page).focus()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('button', { name: '선택', exact: true })).toHaveAttribute('aria-pressed', 'true')
  })

  test('도구를 바꿨다 바로 돌아와도 그리던 점이 되살아나지 않는다', async ({ page }) => {
    await open(page)
    await choose(page, '벽')
    await click(page, 1000, 1000)
    await click(page, 4000, 1000)
    await expect(part(page, 'chain')).toHaveCount(2)
    await choose(page, '선택')
    await choose(page, '벽')
    await expect(part(page, 'chain')).toHaveCount(0)
    await click(page, 6000, 6000)
    expect(await count(page, 'walls')).toBe(1)
  })

  test('그리는 도중 첫 벽이 밖에서 옮겨지면 옮겨진 시작점에서 닫힌다', async ({ page }) => {
    await open(page)
    await choose(page, '벽')
    for (const [x, y] of [[2000, 2000], [6000, 2000], [6000, 6000]] as const) await click(page, x, y)
    const first = wallBetween(await sceneOf(page), [2000, 2000], [6000, 2000])!
    const second = wallBetween(await sceneOf(page), [6000, 2000], [6000, 6000])!
    await apply(page, [
      { type: 'patch', kind: 'walls', id: first.id, set: { start: { x: 2000, y: 2500 }, end: { x: 6000, y: 2500 } }, unset: [] },
      { type: 'patch', kind: 'walls', id: second.id, set: { start: { x: 6000, y: 2500 } }, unset: [] },
    ])
    const { y } = await at(page, 2000, 2500)
    await expect.poll(async () => {
      const dot = (await part(page, 'chain').first().boundingBox())!
      return dot.y + dot.height / 2
    }).toBeCloseTo(y, 0)
    await click(page, 2000, 6000)
    await click(page, 2000, 2500)
    await expect(part(page, 'chain')).toHaveCount(0)
    const scene = await sceneOf(page)
    expect(wallBetween(scene, [2000, 6000], [2000, 2500])).toBeDefined()
    expect(Object.keys(scene.rooms)).toHaveLength(1)
  })

  test('키보드만으로 벽을 그리고 옮긴다', async ({ page }) => {
    const errors = await open(page)
    await choose(page, '벽')
    await page.keyboard.press('Tab')
    await canvas(page).focus()
    await page.keyboard.press('Enter')
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('ArrowRight')
    await page.keyboard.type('2500')
    await page.keyboard.press('Enter')
    const [wall] = Object.values((await sceneOf(page)).walls)
    expect([wall!.end.x - wall!.start.x, wall!.end.y - wall!.start.y]).toEqual([2500, 0])
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('selection')).toHaveText(`walls:${wall!.id}`)
    // 누르고 있는 동안의 이동은 한 번의 변경이다.
    await page.keyboard.down('ArrowDown')
    await page.keyboard.down('ArrowDown')
    await page.keyboard.down('ArrowDown')
    await expect(log(page)).toHaveText('1 벽 그리기')
    await page.keyboard.up('ArrowDown')
    await expect(log(page)).toHaveText('2 벽 옮기기')
    expect(Object.values((await sceneOf(page)).walls)[0]!.start.y).toBe(wall!.start.y + 30)
    await page.keyboard.press('Shift+ArrowDown')
    expect(Object.values((await sceneOf(page)).walls)[0]!.start.y).toBe(wall!.start.y + 31)
    await page.keyboard.press('Delete')
    expect(await count(page, 'walls')).toBe(0)
    expect(errors).toEqual([])
  })
})

test.describe('휴대전화', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 })

  /** 손가락을 대고 조금씩 옮겨 자리를 맞춘 뒤 뗀다. */
  const slide = async (page: Page, from: [number, number], to: [number, number], release = true) => {
    const send = await touch(page)
    const [a, b] = [await at(page, ...from), await at(page, ...to)]
    await send('touchStart', a)
    for (let i = 1; i <= 4; i++) await send('touchMove', { x: a.x + ((b.x - a.x) * i) / 4, y: a.y + ((b.y - a.y) * i) / 4 })
    if (release) await send('touchEnd')
    return send
  }

  test('손가락을 뗄 때 점을 찍고, 누르는 동안 가려진 곳을 돋보기로 보여준다', async ({ page }) => {
    const errors = await open(page)
    await choose(page, '벽')
    await slide(page, [1500, 3500], [2000, 3000])
    const send = await slide(page, [6000, 4000], [7000, 3030], false)
    await expect(part(page, 'loupe')).toHaveCount(1)
    await expect(page.locator('[data-part=caption]')).toHaveText('길이 5,000mm, 각도 0°')
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/phone-loupe.png` })
    await send('touchEnd')
    await expect(part(page, 'loupe')).toHaveCount(0)
    expect(wallBetween(await sceneOf(page), [2000, 3000], [7000, 3000])).toBeDefined()
    // 커서가 없는 화면에서는 길이와 방향 버튼으로 정확히 그린다.
    await page.getByLabel('길이').fill('3210')
    await page.getByRole('button', { name: '아래쪽으로 그리기' }).tap()
    expect(wallBetween(await sceneOf(page), [7000, 3000], [7000, 6210])).toBeDefined()
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/phone-wall.png` })
    expect(errors).toEqual([])
  })

  test('손가락으로도 안목 기준을 골라 그리고, 안내가 화면을 넘치지 않는다', async ({ page }) => {
    await open(page)
    await choose(page, '벽')
    await slide(page, [1500, 3500], [2000, 3000])
    await page.getByLabel('치수 기준').selectOption({ label: '안목 (방 안쪽)' })
    for (const [length, direction] of [['3000', '오른쪽으로 그리기'], ['2400', '아래쪽으로 그리기']] as const) {
      await page.getByLabel('길이').fill(length)
      if (length === '2400' && process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/length-phone.png` })
      await page.getByRole('button', { name: direction }).tap()
    }
    await expect(message(page)).toContainText('안목 왼쪽 면 2,400mm')
    expect(wallBetween(await sceneOf(page), [5100, 3000], [5100, 5500])).toBeDefined()
    const panel = page.getByRole('group', { name: '편집 도구' })
    const box = (await panel.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(8)
    expect(box.x + box.width).toBeLessThanOrEqual(382)
    expect((await page.getByLabel('치수 기준').boundingBox())!.height).toBeGreaterThanOrEqual(40)
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/drawn-phone.png` })
    await slide(page, [4500, 5000], [4000, 5500], false)
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/touch-phone.png` })
  })

  test('그리거나 끌다가 두 번째 손가락이 닿으면 확대만 되고 변경이 남지 않는다', async ({ page }) => {
    await open(page, 'furnished')
    const before = await sceneOf(page)
    await page.touchscreen.tap((await at(page, 1000, 3100)).x, (await at(page, 1000, 3100)).y)
    await expect(page.getByTestId('selection')).toHaveText('walls:wall-middle')
    for (const tool of ['선택', '벽']) {
      await choose(page, tool)
      const send = await slide(page, [1000, 3100], [1000, 3700], false)
      const p = await at(page, 1000, 3700)
      const transform = () => canvas(page).locator('> g').first().getAttribute('transform')
      const old = await transform()
      await send('touchStart', p, { x: p.x + 80, y: p.y })
      await send('touchMove', { x: p.x - 20, y: p.y }, { x: p.x + 120, y: p.y })
      await send('touchEnd')
      expect(await transform()).not.toBe(old)
      expect(await sceneOf(page)).toEqual(before)
      await expect(part(page, 'chain')).toHaveCount(0)
      await page.getByRole('button', { name: '전체 보기' }).tap()
    }
    await expect(log(page)).toHaveText('0')
  })

  test('선택한 벽은 손가락으로 끌고, 선택하지 않은 곳을 끌면 화면이 움직인다', async ({ page }) => {
    await open(page, 'furnished')
    const before = await sceneOf(page)
    await slide(page, [1000, 3100], [1000, 2500])
    expect(await sceneOf(page)).toEqual(before)
    await page.getByRole('button', { name: '전체 보기' }).tap()
    const wall = await at(page, 1000, 3100)
    await page.touchscreen.tap(wall.x, wall.y)
    // 가운데 손잡이에서 15px 벗어나도 잡힌다.
    const p = await at(page, 2525, 3100)
    const send = await touch(page)
    await send('touchStart', { x: p.x, y: p.y + 15 })
    for (let i = 1; i <= 4; i++) await send('touchMove', { x: p.x, y: p.y + 15 + i * 5 })
    await expect(part(page, 'loupe')).toHaveCount(1)
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/phone.png` })
    await send('touchEnd')
    await expect(log(page)).toHaveText('1 벽 옮기기')
    expect((await sceneOf(page)).walls['wall-middle']!.start.y).toBeGreaterThan(3200)
  })

  test('전체 보기에서도 문과 짧은 벽의 몸통을 손가락으로 잡아 옮긴다', async ({ page }) => {
    await open(page, 'furnished')
    const pull = async (from: Point, dx: number, dy: number) => {
      const send = await touch(page)
      await send('touchStart', from)
      for (let i = 1; i <= 5; i++) await send('touchMove', { x: from.x + (dx * i) / 5, y: from.y + (dy * i) / 5 })
      await send('touchEnd')
    }
    const door = async () => (await sceneOf(page)).openings['door-bedroom']!
    const before = await door()
    const p = await at(page, 2705 + 323, 3100)
    await page.touchscreen.tap(p.x, p.y)
    await expect(page.getByTestId('selection')).toHaveText('openings:door-bedroom')
    for (const [dx, dy] of [[0, 0], [3, 0], [-3, 0], [6, 0], [-10, 5], [8, -8]] as const) {
      await pull({ x: p.x + dx, y: p.y + dy }, -25, 0)
      await expect(log(page)).toHaveText('1 문 옮기기')
      expect((await door()).width).toBe(before.width)
      await choose(page, '실행 취소')
    }
    // 벌려 놓은 손잡이로는 폭을 바꾼다.
    const handle = (await canvas(page).locator('[data-handle="opening-end:start"] rect').boundingBox())!
    await pull({ x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 }, -20, 0)
    await expect(log(page)).toHaveText('1 문 폭 바꾸기')

    await open(page)
    await choose(page, '벽')
    const a = await at(page, 4000, 5000)
    await page.touchscreen.tap(a.x, a.y)
    await page.getByLabel('길이').fill('900')
    await page.getByRole('button', { name: '오른쪽으로 그리기' }).tap()
    await choose(page, '선택')
    const middle = await at(page, 4450, 5000)
    await page.touchscreen.tap(middle.x, middle.y)
    for (const dx of [0, 4, -4, 10]) {
      await pull({ x: middle.x + dx, y: middle.y }, 0, 60)
      await expect(log(page)).toHaveText('2 벽 옮기기')
      await choose(page, '실행 취소')
    }
  })

  test('버튼은 손가락으로 누르기 쉬운 크기이고 안내가 화면을 넘치지 않는다', async ({ page }) => {
    await open(page, 'furnished')
    await page.touchscreen.tap((await at(page, 2900, 3100)).x, (await at(page, 2900, 3100)).y)
    await expect(page.getByTestId('selection')).toHaveText('openings:door-bedroom')
    const panel = page.getByRole('group', { name: '편집 도구' })
    const box = (await panel.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(8)
    expect(box.x + box.width).toBeLessThanOrEqual(382)
    for (const button of await panel.getByRole('button').all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(40)
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/phone-door.png` })
  })
})
