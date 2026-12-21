import type { Point } from '@home-renderer/scene-core'
import { expect, test, type Page } from '@playwright/test'

/** 비교와 인식 신뢰도의 읽기 전용 강조(M5-5a). 강조 목록은 데모가 두 장면의 차이에서 만든다. */

const canvas = (page: Page) => page.getByRole('application', { name: '평면도' })
const part = (page: Page, name: string) => canvas(page).locator(`[data-part=${name}]`)
const mark = (page: Page, name: string, kind: string, id: string) =>
  canvas(page).locator(`[data-part=${name}][data-kind=${kind}][data-id="${id}"]`)

const open = async (page: Page, path: string) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  await page.goto(path)
  await expect(canvas(page).locator('> g').first()).toBeAttached()
  return errors
}
/** 평면 좌표의 화면 위치. 그림 그룹의 transform에서 읽는다. */
const at = async (page: Page, x: number, y: number): Promise<Point> => {
  const box = (await canvas(page).boundingBox())!
  const text = (await canvas(page).locator('g[transform^=matrix]').first().getAttribute('transform'))!
  const [scale, , , , left, top] = text.match(/-?[\d.e-]+/g)!.map(Number) as [number, number, number, number, number, number]
  return { x: box.x + left + x * scale, y: box.y + top + y * scale }
}

test('비교: 추가·변경·이동은 지금 자리에, 삭제와 옮기기 전 자리는 유령으로 그린다', async ({ page }) => {
  const errors = await open(page, '/?scene=furnished')
  await page.getByTestId('marking').selectOption('compare')
  await expect(mark(page, 'emphasis', 'placements', 'desk')).toHaveAttribute('data-tone', 'added')
  await expect(mark(page, 'emphasis', 'rooms', 'room-bedroom')).toHaveAttribute('data-tone', 'changed')
  await expect(mark(page, 'emphasis', 'placements', 'sofa')).toHaveAttribute('data-tone', 'moved')
  // 유령: 가구, 문·창(지워진 창은 지금 벽 위), 벽, 경계선, 방 기준점
  for (const [kind, id, tone] of [
    ['placements', 'bed', 'removed'], ['placements', 'sofa', 'moved'], ['openings', 'window-bedroom', 'removed'],
    ['openings', 'door-bedroom', 'moved'], ['walls', 'wall-entrance-shaft', 'removed'],
    ['dividers', 'divider-living-kitchen', 'moved'], ['rooms', 'room-entrance-shaft', 'removed'], ['rooms', 'room-kitchen', 'moved'],
  ] as const) await expect(mark(page, 'emphasis-ghost', kind, id)).toHaveAttribute('data-tone', tone)
  await expect(mark(page, 'emphasis-ghost', 'placements', 'bed')).toContainText('삭제: 침대')
  // 옛 자리와 지금 자리를 잇는 선
  await expect(canvas(page).locator('[data-part=emphasis-link][data-id=sofa]')).toHaveCount(1)
  expect(errors).toEqual([])
})

test('색 말고도 무늬와 선 모양이 다르다. 이동은 옛 자리에 점선, 삭제는 반투명', async ({ page }) => {
  await open(page, '/?scene=furnished')
  await page.getByTestId('marking').selectOption('compare')
  const look = (name: string, kind: string, id: string) => mark(page, name, kind, id).evaluate((g) => {
    const paths = [...g.querySelectorAll('path')]
    const fill = paths.find((p) => p.getAttribute('fill')?.startsWith('url('))?.getAttribute('fill') ?? null
    const pattern = fill && (g as SVGElement).ownerSVGElement!.querySelector(fill.slice(4, -1))
    return {
      pattern: pattern ? (pattern.querySelector('path')?.getAttribute('d') ?? 'dots') : null,
      dash: paths.at(-1)!.getAttribute('stroke-dasharray'),
      tint: Number(paths[0]!.getAttribute('fill-opacity')),
      opacity: Number(g.getAttribute('opacity') ?? 1),
    }
  })
  const added = await look('emphasis', 'placements', 'desk')
  const moved = await look('emphasis', 'placements', 'sofa')
  const removed = await look('emphasis-ghost', 'placements', 'bed')
  const before = await look('emphasis-ghost', 'placements', 'sofa')
  // 옮기기 전 자리는 점선이고 무늬가 없다.
  expect(before.dash).toBeTruthy()
  expect(before.pattern).toBeNull()
  // 삭제는 무늬를 겹친 반투명이다.
  expect(removed.pattern).toBeTruthy()
  expect(removed.tint).toBeLessThan(1)
  expect(removed.opacity).toBeLessThan(1)
  // 추가, 지금 자리의 이동, 삭제가 모두 무늬나 선이 다르다.
  const keys = [added, moved, removed, before].map((l) => `${l.pattern}|${l.dash}`)
  expect(new Set(keys).size).toBe(4)
  // 변경(방)은 또 다른 무늬다.
  const room = await look('emphasis', 'rooms', 'room-bedroom')
  expect(new Set([...keys, `${room.pattern}|${room.dash}`]).size).toBe(5)
})

test('강조와 유령은 누를 수 없다. 아래 요소가 골라지고 유령만 있는 곳은 빈 곳이다', async ({ page }) => {
  await open(page, '/?scene=furnished')
  await page.getByTestId('marking').selectOption('compare')
  // 지금 소파 위(강조)를 누르면 소파
  const sofa = await at(page, 1500, 2500)
  await page.mouse.click(sofa.x, sofa.y)
  await expect(page.getByTestId('selection')).toHaveText('placements:sofa')
  // 지워진 침대의 유령만 있는 곳은 방이 골라진다.
  const bed = await at(page, 600, 4400)
  await page.mouse.click(bed.x, bed.y)
  await expect(page.getByTestId('selection')).toHaveText('rooms:room-bedroom')
})

test('편집기: 유령은 편집 도구와 단축키가 잡지 않는다', async ({ page }) => {
  const errors = await open(page, '/?edit&scene=furnished')
  await page.evaluate(() => {
    const { demo } = window as unknown as { demo: { scene: { placements: Record<string, unknown> }; setGhosts(g: unknown[]): void; setEmphasis(e: unknown[]): void } }
    demo.setGhosts([
      { kind: 'placements', tone: 'removed', entity: { ...(demo.scene.placements.bed as object), id: 'old-bed', position: { x: 5800, y: 4400, elevation: 0 } } },
      { kind: 'placements', id: 'sofa', position: { x: 3000, y: 3000 }, rotation: 0, label: '다른 사람' },
    ])
    demo.setEmphasis([{ kind: 'placements', id: 'table', tone: 'changed' }])
  })
  await expect(mark(page, 'emphasis-ghost', 'placements', 'old-bed')).toHaveCount(1)
  await expect(mark(page, 'emphasis', 'placements', 'table')).toHaveCount(1)
  // 다른 사람이 끄는 자리(기존 유령)도 함께 그린다.
  await expect(part(page, 'ghost')).toHaveCount(1)
  // 유령 위를 눌러도 그 아래 방이 골라지고, Delete와 끌기가 장면을 바꾸지 않는다.
  const ghost = await at(page, 5800, 4400)
  await page.mouse.click(ghost.x, ghost.y)
  await expect(page.getByTestId('selection')).toHaveText('rooms:room-3')
  await page.keyboard.press('Escape')
  await page.mouse.move(ghost.x, ghost.y)
  await page.mouse.down()
  await page.mouse.move(ghost.x + 60, ghost.y + 40, { steps: 5 })
  await page.mouse.up()
  await page.keyboard.press('Delete')
  await expect(page.getByTestId('log')).toHaveText('0')
  // 강조한 식탁은 그대로 골라지고 옮겨진다. 강조는 지금 자리를 따라간다.
  const table = await at(page, 3900, 1900)
  await page.mouse.move(table.x, table.y)
  await page.mouse.down()
  await page.mouse.move(table.x + 40, table.y, { steps: 5 })
  await page.mouse.up()
  await expect(page.getByTestId('log')).toHaveText(/^1 /)
  const box = (await mark(page, 'emphasis', 'placements', 'table').boundingBox())!
  expect(Math.abs(box.x + box.width / 2 - (table.x + 40))).toBeLessThan(4)
  expect(errors).toEqual([])
})

test('신뢰도 낮음(M4-7)도 같은 속성으로 점선과 점무늬로 그린다', async ({ page }) => {
  await open(page, '/?scene=furnished')
  await page.getByTestId('marking').selectOption('uncertain')
  await expect(canvas(page).locator('[data-tone=uncertain]')).toHaveCount(6)
  // 신뢰도 낮음과 늘 확인할 설비를 함께 가리키므로 이름은 '확인 필요'다(M4-1 보고서 5.4).
  await expect(mark(page, 'emphasis', 'openings', 'window-utility')).toContainText('확인 필요: 창')
  const dash = await mark(page, 'emphasis', 'walls', 'wall-shaft-lower').locator('path').last().getAttribute('stroke-dasharray')
  expect(dash).toBe('1 4')
  await expect(canvas(page).locator('pattern circle')).toHaveCount(1)
})

test('무늬는 확대해도 화면에서 같은 간격이다', async ({ page }) => {
  await open(page, '/?scene=furnished')
  await page.getByTestId('marking').selectOption('compare')
  const spacing = () => canvas(page).locator('pattern').first().evaluate((p) => {
    const scale = Number(p.getAttribute('patternTransform')!.match(/\(([\d.e+-]+)\)/)![1])
    const plan = ((p as SVGElement).ownerSVGElement!.querySelector('g[transform^=matrix]') as SVGGElement).transform.baseVal[0]!.matrix.a
    return 8 * scale * plan
  })
  expect(await spacing()).toBeCloseTo(8, 3)
  const before = await canvas(page).locator('g[transform^=matrix]').first().getAttribute('transform')
  const box = (await canvas(page).boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.wheel(0, -300)
  await expect(canvas(page).locator('g[transform^=matrix]').first()).not.toHaveAttribute('transform', before!)
  expect(await spacing()).toBeCloseTo(8, 3)
})

test('가구 100개를 강조해도 옮기고 확대하는 동안 한 프레임 안에 그린다', async ({ page }) => {
  const errors = await open(page, '/?scene=furnished')
  await page.getByTestId('marking').selectOption('many')
  await expect(part(page, 'emphasis')).toHaveCount(100)
  await expect(part(page, 'emphasis-ghost')).toHaveCount(100)
  // 무늬가 가장 많은 경우: 변경 50개(세로줄), 삭제 유령 50개(겹빗금)
  await expect(canvas(page).locator('[data-part=emphasis][data-tone=changed]')).toHaveCount(50)
  await expect(canvas(page).locator('[data-part=emphasis-ghost][data-tone=removed]')).toHaveCount(50)
  const box = (await canvas(page).boundingBox())!
  const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  await page.evaluate(() => { (window as unknown as { renders: number[] }).renders.length = 0 })
  // 화면에서 걸린 시간도 함께 본다. 조작 사이마다 그림이 끝나기를 기다린다.
  const frame = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  await page.mouse.move(center.x, center.y)
  await page.mouse.down()
  for (let i = 1; i <= 20; i++) {
    await page.mouse.move(center.x + i * 6, center.y + i * 3)
    await frame()
  }
  await page.mouse.up()
  for (let i = 0; i < 20; i++) {
    await page.mouse.wheel(0, i < 10 ? -60 : 60)
    await frame()
  }
  const renders = await page.evaluate(() => (window as unknown as { renders: number[] }).renders)
  expect(renders.length).toBeGreaterThan(20)
  const sorted = [...renders].sort((a, b) => a - b)
  console.log(`평면도 다시 그리기 ${renders.length}번, 중앙값 ${sorted[sorted.length >> 1]!.toFixed(1)}ms, 최대 ${sorted.at(-1)!.toFixed(1)}ms`)
  // 개발용 React라 실제보다 느리다. 그래도 한 프레임(16ms) 안이어야 한다.
  expect(sorted.at(-1)!).toBeLessThan(16)
  expect(errors).toEqual([])
})
