import type { Change, Point, Scene } from '@home-renderer/scene-core'
import { expect, test, type Locator, type Page } from '@playwright/test'

interface Demo { demo: { scene: Scene; history: { label: string; changes: Change[] }[]; apply(changes: Change[]): void } }

const canvas = (page: Page) => page.getByRole('application', { name: '평면도' })
const part = (page: Page, name: string) => canvas(page).locator(`[data-part=${name}]`)
const log = (page: Page) => page.getByTestId('log')
const selected = (page: Page) => page.getByTestId('selection')
const message = (page: Page) => page.locator('[data-part=message]')
const sceneOf = (page: Page) => page.evaluate(() => (window as unknown as Demo).demo.scene)
const historyOf = (page: Page) => page.evaluate(() => (window as unknown as Demo).demo.history)
const apply = (page: Page, changes: Change[]) => page.evaluate((changes) => (window as unknown as Demo).demo.apply(changes), changes)

const open = async (page: Page, query = '') => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  await page.goto(`/?edit&scene=furnished${query}`)
  await expect(canvas(page).locator('> g').first()).toBeAttached()
  return errors
}
const at = async (page: Page, x: number, y: number): Promise<Point> => {
  const box = (await canvas(page).boundingBox())!
  const text = (await canvas(page).locator('> g').first().getAttribute('transform'))!
  const [scale, , , , left, top] = text.match(/-?[\d.e-]+/g)!.map(Number) as [number, number, number, number, number, number]
  return { x: box.x + left + x * scale, y: box.y + top + y * scale }
}
const move = async (page: Page, x: number, y: number) => {
  const p = await at(page, x, y)
  await page.mouse.move(p.x, p.y, { steps: 3 })
}
const click = async (page: Page, x: number, y: number) => {
  await move(page, x, y)
  await page.mouse.down()
  await page.mouse.up()
}
const drag = async (page: Page, from: [number, number], to: [number, number], release = true) => {
  await move(page, ...from)
  await page.mouse.down()
  await move(page, ...to)
  if (release) await page.mouse.up()
}
const boxes = (locator: Locator) => locator.evaluateAll((nodes) => nodes.map((n) => n.getBoundingClientRect().toJSON() as DOMRect))
const overlapping = (a: DOMRect, b: DOMRect) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5

test('가구를 골라 미리 본 자리에 놓고, 벽 가까이에서는 벽에 붙고 앞면이 방을 본다', async ({ page }) => {
  const errors = await open(page)
  await page.getByLabel('가구', { exact: true }).selectOption('협탁')
  // 방 3의 아래쪽 벽 가까이
  await move(page, 7300, 4750)
  await expect(part(page, 'clearance')).toHaveCount(1)
  const draft = await part(page, 'clearance').getAttribute('data-id')
  expect(Object.keys((await sceneOf(page)).placements)).not.toContain(draft)
  await page.mouse.down()
  await page.mouse.up()
  await expect(log(page)).toHaveText('1 협탁 놓기')
  const scene = await sceneOf(page)
  const placed = scene.placements[draft!]!
  expect(placed.rotation).toBe(180)
  expect(placed.item.type).toBe('furniture')
  expect(scene.furnitureVersions[(placed.item as { variantVersionId: string }).variantVersionId]!.name).toBe('협탁')
  await expect(selected(page)).toHaveText(`placements:${draft}`)
  // 한 번 놓은 것은 변경 목록 하나다.
  expect((await historyOf(page))[0]!.changes.map((c) => c.kind)).toEqual(['furnitureVersions', 'placements'])
  expect(errors).toEqual([])
})

test('빈 공간도 놓고, 빈 공간에는 크기 손잡이가 있고 가구에는 없다', async ({ page }) => {
  await open(page)
  await click(page, 2050, 1700)
  await expect(selected(page)).toHaveText('placements:sofa')
  await expect(part(page, 'handle')).toHaveCount(1)
  await expect(part(page, 'handle')).toHaveAttribute('data-handle', 'placement-rotate')
  await click(page, 6700, 4300)
  await expect(selected(page)).toHaveText('placements:void')
  await expect(part(page, 'handle')).toHaveCount(5)
  const before = (await sceneOf(page)).placements.void!.size.width
  const handle = canvas(page).locator('[data-handle="placement-side:right"] > g')
  const box = (await handle.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 - 30, box.y + box.height / 2, { steps: 4 })
  await page.mouse.up()
  await expect(log(page)).toHaveText(/1 책상 자리 크기 바꾸기/)
  expect((await sceneOf(page)).placements.void!.size.width).toBeLessThan(before)
})

test('선택하면 네 면의 간격이 보이고, 숫자를 눌러 입력하면 그만큼 옮긴다', async ({ page }) => {
  await open(page)
  await click(page, 2050, 1700)
  await expect(part(page, 'gap')).toHaveCount(4)
  await expect(page.locator('[data-part=lengths]')).toContainText('간격 뒤')
  const label = part(page, 'gap').and(canvas(page).locator('[data-face=front]'))
  const text = await label.textContent()
  expect(text).toMatch(/mm$/)
  await label.click()
  const input = page.getByRole('textbox', { name: '앞 간격' })
  await expect(input).toBeFocused()
  await input.fill('300')
  await input.press('Enter')
  await expect(log(page)).toHaveText('1 소파 간격 맞추기')
  await expect(part(page, 'gap').and(canvas(page).locator('[data-face=front]'))).toHaveAttribute('aria-label', /^앞 간격 300mm/)
  await expect(selected(page)).toHaveText('placements:sofa')
})

test('키보드로도 간격 숫자를 고른다', async ({ page }) => {
  await open(page)
  await click(page, 2050, 1700)
  const label = part(page, 'gap').and(canvas(page).locator('[data-face=back]'))
  await label.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('textbox', { name: '뒤 간격' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('textbox', { name: '뒤 간격' })).toHaveCount(0)
  expect(await historyOf(page)).toEqual([])
})

test('끄는 동안 간격과 자리를 알리고, Shift로 많이 움직인 쪽으로만 옮긴다', async ({ page }) => {
  await open(page)
  await click(page, 2050, 1700)
  await drag(page, [2050, 1700], [2350, 2400], false)
  await page.keyboard.down('Shift')
  await move(page, 2360, 2420)
  await expect(part(page, 'gap')).not.toHaveCount(0)
  await expect(page.getByTestId('moving')).toHaveText(/^sofa@2050,\d+$/)
  await page.mouse.up()
  await page.keyboard.up('Shift')
  await expect(page.getByTestId('moving')).toHaveText('')
  const sofa = (await sceneOf(page)).placements.sofa!
  expect(sofa.position.x).toBe(2050)
  expect(sofa.position.y).not.toBe(1700)
  expect(sofa.position.elevation).toBe(0)
})

test('방향 고정 버튼은 누를 때마다 없음, 가로, 세로로 바뀌고 끌기에 쓰인다', async ({ page }) => {
  await open(page)
  await click(page, 2050, 1700)
  const button = page.getByRole('button', { name: /^방향 고정/ })
  await expect(button).toHaveAccessibleName('방향 고정: 없음')
  await button.click()
  await expect(button).toHaveAccessibleName('방향 고정: 가로로만')
  await expect(button).toHaveAttribute('aria-pressed', 'true')
  await drag(page, [2050, 1700], [2400, 2500])
  expect((await sceneOf(page)).placements.sofa!.position.y).toBe(1700)
  await button.click()
  await expect(button).toHaveAccessibleName('방향 고정: 세로로만')
  await button.click()
  await expect(button).toHaveAccessibleName('방향 고정: 없음')
})

test('좁은 창에서도 고정한 방향으로 끌면 옮겨지고 다른 축은 그대로다', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 })
  await open(page)
  // 버튼을 한 번 누르면 가로로만(y 그대로), 한 번 더 누르면 세로로만(x 그대로)이다.
  for (const kept of ['y', 'x'] as const) {
    const at = (await sceneOf(page)).placements.sofa!.position
    await click(page, at.x, at.y)
    await expect(selected(page)).toHaveText('placements:sofa')
    await page.getByRole('button', { name: /^방향 고정/ }).click()
    const before = (await sceneOf(page)).placements.sofa!.position
    await drag(page, [before.x + 11.3, before.y - 6.3], [before.x + 247.9, before.y + 211.3])
    await expect(message(page)).not.toHaveText(/벗어납니다/)
    const after = (await sceneOf(page)).placements.sofa!.position
    expect(after[kept]).toBe(before[kept])
    expect(after).not.toEqual(before)
  }
})

test('복제, 돌리기, 삭제가 각각 변경 목록 하나다', async ({ page }) => {
  await open(page)
  await click(page, 2050, 1700)
  await canvas(page).focus()
  await page.keyboard.press('Control+d')
  await expect(log(page)).toHaveText('1 소파 복제')
  const copy = (await selected(page).textContent())!.replace('placements:', '')
  expect(copy).not.toBe('sofa')
  const scene = await sceneOf(page)
  expect(scene.placements[copy]!.item).toEqual(scene.placements.sofa!.item)
  await canvas(page).focus()
  await page.keyboard.press('r')
  await expect(log(page)).toHaveText('2 소파 돌리기')
  await page.keyboard.press('Delete')
  await expect(log(page)).toHaveText('3 소파 삭제')
  expect(Object.keys((await sceneOf(page)).placements)).not.toContain(copy)
})

test('충돌한 가구와 침범한 문을 글자와 선으로 구분해 보여주고, 놓는 것은 막지 않는다', async ({ page }) => {
  await open(page)
  await click(page, 3900, 1900)
  await drag(page, [3900, 1900], [2300, 1700])
  await expect(log(page)).toHaveText('1 식탁 옮기기')
  await expect(canvas(page).locator('[data-part=conflict][data-id=table]')).toHaveCount(1)
  await expect(canvas(page).locator('[data-part=conflict][data-id=sofa]')).toHaveCount(1)
  await expect(part(page, 'conflict-label').filter({ hasText: '충돌' }).first()).toBeVisible()
  await expect(page.locator('[data-part=lengths]')).toContainText('충돌: 소파')
  // 문 앞에 둔다.
  await click(page, 6700, 4300)
  await drag(page, [6700, 4300], [6400, 2900])
  await expect(canvas(page).locator('[data-part=conflict][data-kind=openings]')).not.toHaveCount(0)
  await expect(part(page, 'conflict-label').filter({ hasText: /문 열림 침범|문·창 막음/ }).first()).toBeVisible()
})

test('겹친 가구는 다시 눌러 아래 것을 고른다', async ({ page }) => {
  await open(page)
  await page.getByLabel('가구', { exact: true }).selectOption('화분')
  await click(page, 1100, 5000)
  await expect(log(page)).toHaveText('1 화분 놓기')
  await page.getByRole('button', { name: '선택', exact: true }).click()
  const pot = (await selected(page).textContent())!
  expect(pot).toMatch(/^placements:/)
  await canvas(page).focus()
  await page.keyboard.press('Escape')
  await expect(selected(page)).toHaveText('선택 없음')
  // 처음 누르면 위의 작은 것, 다시 누르면 그 아래의 침대, 또 누르면 다시 위의 것이다.
  await click(page, 1100, 5000)
  await expect(selected(page)).toHaveText(pot)
  await click(page, 1100, 5000)
  await expect(selected(page)).toHaveText('placements:bed')
  await click(page, 1100, 5000)
  await expect(selected(page)).toHaveText(pot)
  await page.getByRole('button', { name: '겹친 것 고르기' }).click()
  await expect(selected(page)).toHaveText('placements:bed')
})

test('위에 올린 것은 아래 가구와 함께 옮기고, 끄면 따로 옮긴다', async ({ page }) => {
  await open(page)
  await page.getByLabel('가구', { exact: true }).selectOption('화분')
  await click(page, 1100, 5000)
  await page.getByRole('button', { name: '선택', exact: true }).click()
  await page.getByRole('button', { name: '아래 가구 위에 올리기' }).click()
  await expect(log(page)).toHaveText('2 화분 위에 올리기')
  const pot = (await selected(page).textContent())!.replace('placements:', '')
  expect((await sceneOf(page)).placements[pot]!.position.elevation).toBe(450)
  await click(page, 1100, 5000)
  await expect(selected(page)).toHaveText('placements:bed')
  const before = (await sceneOf(page)).placements[pot]!.position
  await drag(page, [1500, 5000], [1700, 5000])
  await expect(log(page)).toHaveText('3 침대 옮기기')
  expect((await sceneOf(page)).placements[pot]!.position.x).not.toBe(before.x)
  await page.getByRole('button', { name: '얹힌 1개 함께 옮기기' }).click()
  const now = (await sceneOf(page)).placements[pot]!.position
  await drag(page, [1700, 5000], [1500, 5000])
  await expect(log(page)).toHaveText('4 침대 옮기기')
  expect((await sceneOf(page)).placements[pot]!.position).toEqual(now)
})

test('끄는 중에 다른 곳에서 가구가 지워지면 오류 없이 아무것도 바꾸지 않는다', async ({ page }) => {
  const errors = await open(page)
  await click(page, 2050, 1700)
  await drag(page, [2050, 1700], [2500, 2000], false)
  await apply(page, [{ type: 'remove', kind: 'placements', id: 'sofa' }])
  await move(page, 2600, 2100)
  await page.mouse.up()
  await expect(message(page)).toHaveText('끌던 요소가 다른 곳에서 없어져 그만두었습니다.')
  expect(await historyOf(page)).toEqual([])
  await expect(page.getByTestId('moving')).toHaveText('')
  expect(errors).toEqual([])
})

test('보기 전용에서는 고르기만 하고 옮기거나 지우지 못한다', async ({ page }) => {
  await open(page, '&readonly')
  await click(page, 2050, 1700)
  await expect(selected(page)).toHaveText('placements:sofa')
  await expect(part(page, 'handle')).toHaveCount(0)
  await expect(part(page, 'gap')).toHaveCount(4)
  await expect(part(page, 'gap').first()).not.toHaveAttribute('role', 'button')
  await drag(page, [2050, 1700], [2500, 2000])
  await canvas(page).focus()
  await page.keyboard.press('Delete')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('r')
  expect(await historyOf(page)).toEqual([])
  await expect(page.getByRole('button', { name: '삭제' })).toHaveCount(0)
})

test('밖에서 준 임시 위치를 그린다', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: '임시 위치' }).click()
  await expect(part(page, 'ghost')).toHaveCount(1)
  await expect(part(page, 'ghost')).toContainText('다른 사람')
  expect(await historyOf(page)).toEqual([])
})

test.describe('휴대전화', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 700 } })

  test('간격 숫자가 서로 겹치지 않고, 손가락으로 끌어 옮긴다', async ({ page }) => {
    await open(page)
    for (const [x, y] of [[2050, 1700], [3900, 1900], [6700, 4300], [1100, 5000]] as const) {
      const p = await at(page, x, y)
      await page.touchscreen.tap(p.x, p.y)
      await expect(selected(page)).toHaveText(/^placements:/)
      const found = await boxes(part(page, 'gap'))
      for (let i = 0; i < found.length; i++) {
        for (let j = i + 1; j < found.length; j++) expect(overlapping(found[i]!, found[j]!), `${x},${y}`).toBe(false)
      }
    }
    // 작게 확대하면 간격 선이 짧아져도 숫자는 겹치지 않는다.
    for (let i = 0; i < 4; i++) await page.getByRole('button', { name: '축소' }).click()
    const small = await boxes(part(page, 'gap'))
    for (let i = 0; i < small.length; i++) {
      for (let j = i + 1; j < small.length; j++) expect(overlapping(small[i]!, small[j]!)).toBe(false)
    }
  })

  test('고른 가구를 손가락으로 끌면 옮겨지고 화면은 움직이지 않는다', async ({ page }) => {
    await open(page)
    const client = await page.context().newCDPSession(page)
    const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', ...touchPoints: Point[]) => client.send('Input.dispatchTouchEvent', { type, touchPoints })
    const p = await at(page, 2050, 1700)
    await page.touchscreen.tap(p.x, p.y)
    await expect(selected(page)).toHaveText('placements:sofa')
    const before = await canvas(page).locator('> g').first().getAttribute('transform')
    await send('touchStart', p)
    for (let i = 1; i <= 6; i++) await send('touchMove', { x: p.x + i * 6, y: p.y + i * 2 })
    await send('touchEnd')
    await expect(log(page)).toHaveText('1 소파 옮기기')
    // 데모의 도구 줄에 기록이 나타나 화면 높이가 1px쯤 바뀔 수 있으므로, 끈 방향(가로)으로 화면이 움직이지 않았는지 본다.
    const numbers = (text: string | null) => text!.match(/-?[\d.e-]+/g)!.map(Number)
    const [scale, , , , left] = numbers(await canvas(page).locator('> g').first().getAttribute('transform'))
    expect([scale, left]).toEqual([numbers(before)[0], numbers(before)[4]])
    expect((await sceneOf(page)).placements.sofa!.position.x).toBeGreaterThan(2050)
  })
})
