import type { Change, Point, Scene } from '@home-renderer/scene-core'
import { expect, test, type Page } from '@playwright/test'

/** 접속 상태(M3-9)의 표시 부품: 다른 사람의 커서, 선택, 이름표, 끄는 자리. 앱과 collab 연결은 M3-14 몫이다. */

interface Demo {
  demo: {
    scene: Scene; history: { label: string }[]; apply(changes: Change[]): void
    setMarks(marks: unknown[]): void; setGhosts(ghosts: unknown[]): void
  }
}

const canvas = (page: Page) => page.getByRole('application', { name: '평면도' })
const part = (page: Page, name: string) => canvas(page).locator(`[data-part=${name}]`)
const historyOf = (page: Page) => page.evaluate(() => (window as unknown as Demo).demo.history)
const apply = (page: Page, changes: Change[]) => page.evaluate((c) => (window as unknown as Demo).demo.apply(c), changes)

const open = async (page: Page) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  await page.goto('/?edit&scene=furnished')
  await expect(canvas(page).locator('> g').first()).toBeAttached()
  return errors
}
const at = async (page: Page, x: number, y: number): Promise<Point> => {
  const box = (await canvas(page).boundingBox())!
  const text = (await canvas(page).locator('> g').first().getAttribute('transform'))!
  const [scale, , , , left, top] = text.match(/-?[\d.e-]+/g)!.map(Number) as [number, number, number, number, number, number]
  return { x: box.x + left + x * scale, y: box.y + top + y * scale }
}

test('다른 사람의 커서와 선택을 그 사람의 색과 이름으로 그린다', async ({ page }) => {
  const errors = await open(page)
  await page.getByRole('button', { name: '다른 사람' }).click()
  await expect(part(page, 'presence-cursor')).toHaveCount(2)
  await expect(part(page, 'presence-selection')).toHaveCount(2)
  await expect(part(page, 'presence-cursor').first()).toContainText('지원')
  await expect(part(page, 'presence-selection').nth(1)).toContainText('Kim')
  await expect(part(page, 'presence-selection').nth(1)).toHaveAttribute('data-id', 'table')
  // 색은 그 사람의 것이다.
  const stroke = await part(page, 'presence-selection').nth(1).locator('path').nth(1).getAttribute('stroke')
  expect(stroke).toBe('#0d9488')
  // 커서는 평면 좌표 자리에 그린다(확대해도 따라간다).
  const cursor = (await part(page, 'presence-cursor').first().locator('path').boundingBox())!
  const expected = await at(page, 2600, 2600)
  expect(Math.abs(cursor.x - expected.x)).toBeLessThan(3)
  expect(Math.abs(cursor.y - expected.y)).toBeLessThan(3)
  await page.getByRole('button', { name: '확대' }).click()
  const zoomed = (await part(page, 'presence-cursor').first().locator('path').boundingBox())!
  const after = await at(page, 2600, 2600)
  expect(Math.abs(zoomed.x - after.x)).toBeLessThan(3)
  // 표시는 눌리지 않는다. 다른 사람이 고른 식탁 위를 눌러도 그 아래의 식탁이 골라진다.
  const table = await at(page, 3900, 1900)
  await page.mouse.click(table.x, table.y)
  await expect(page.getByTestId('selection')).toHaveText('placements:table')
  await page.getByRole('button', { name: '다른 사람' }).click()
  await expect(part(page, 'presence-cursor')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('지금 층에 없는 요소의 선택은 그리지 않는다', async ({ page }) => {
  await open(page)
  await page.evaluate(() => (window as unknown as Demo).demo.setMarks([
    { key: 'x', name: null, color: '#e11d48', cursor: null, selection: { kind: 'placements', id: 'no-such' } },
    { key: 'y', name: null, color: '#e11d48', cursor: { x: 100, y: 100 }, selection: { kind: 'walls', id: Object.keys((window as unknown as Demo).demo.scene.walls)[0] } },
  ]))
  await expect(part(page, 'presence-selection')).toHaveCount(1)
  await expect(part(page, 'presence-cursor')).toContainText('이름 없음')
})

test('내 커서의 평면 좌표를 알리고, 평면도를 벗어나면 지운다', async ({ page }) => {
  await open(page)
  const p = await at(page, 3000, 2000)
  await page.mouse.move(p.x, p.y)
  const [x, y] = (await page.getByTestId('cursor').textContent())!.split(',').map(Number) as [number, number]
  expect(Math.abs(x - 3000)).toBeLessThan(30)
  expect(Math.abs(y - 2000)).toBeLessThan(30)
  const box = (await canvas(page).boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y - 30)
  await expect(page.getByTestId('cursor')).toHaveText('커서 없음')
})

test('다른 사람이 끄는 자리를 그 사람의 색으로 그린다', async ({ page }) => {
  await open(page)
  await page.evaluate(() => (window as unknown as Demo).demo.setGhosts([
    { kind: 'placements', id: 'sofa', position: { x: 3000, y: 3000 }, rotation: 0, label: '지원', color: '#e11d48' },
  ]))
  await expect(part(page, 'ghost')).toContainText('지원')
  expect(await part(page, 'ghost').locator('path').nth(1).getAttribute('stroke')).toBe('#e11d48')
})

test('끄는 동안 다른 곳에서 그 요소를 지우면 끄기를 그만두고 알린다', async ({ page }) => {
  await open(page)
  const from = await at(page, 2050, 1700)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  const to = await at(page, 2600, 2300)
  await page.mouse.move(to.x, to.y, { steps: 4 })
  await expect(page.getByTestId('moving')).toContainText('sofa@')
  await apply(page, [{ type: 'remove', kind: 'placements', id: 'sofa' }])
  await expect(page.locator('[data-part=message]')).toContainText('없어져 그만두었습니다')
  await expect(page.getByTestId('moving')).toHaveText('')
  const further = await at(page, 3000, 2600)
  await page.mouse.move(further.x, further.y, { steps: 2 })
  await page.mouse.up()
  expect(await historyOf(page)).toEqual([])
  // 다음 끌기는 평소대로 된다.
  const table = await at(page, 3900, 1900)
  await page.mouse.move(table.x, table.y)
  await page.mouse.down()
  const there = await at(page, 4300, 2300)
  await page.mouse.move(there.x, there.y, { steps: 4 })
  await page.mouse.up()
  expect((await historyOf(page)).map((h) => h.label)).toHaveLength(1)
})
