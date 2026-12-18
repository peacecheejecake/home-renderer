import { applyChanges, placeFurniture, type Placement } from '@home-renderer/scene-core'
import { expect, test, type Page } from '@playwright/test'
import { editScene, look, near, open, pixels, reportCount, rgb, setMode, settle, stage } from './support.ts'

/** 화면 가운데(CSS 픽셀, 페이지 기준) */
async function center(page: Page) {
  const box = (await stage(page).boundingBox())!
  return { x: box.x + box.width / 2, y: box.y + box.height / 2, box }
}

const placement = (page: Page, id: string) => page.evaluate((i) => window.demo.scene.placements[i] as Placement | undefined, id)
const edits = (page: Page) => page.evaluate(() => window.demo.edits.map((e) => e.label))
const lastMoving = (page: Page) => page.evaluate(() => window.demo.moving.at(-1))
const movingCount = (page: Page) => page.evaluate(() => window.demo.moving.length)

/** 소파를 바로 위에서 보고 고른다. 화면 가운데가 소파 중심이다. */
async function selectSofaFromAbove(page: Page) {
  await look(page, 600, 2400, { eyeHeight: 6000, pitch: -90 })
  const { x, y } = await center(page)
  await page.mouse.click(x, y)
  await expect.poll(() => page.evaluate(() => window.demo.selection)).toEqual({ kind: 'placements', id: 'sofa' })
  await settle(page)
  return { x, y }
}

/** 단계를 나눠 마우스로 끈다. */
async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, options: { up?: boolean; steps?: number } = {}) {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps: options.steps ?? 12 })
  if (options.up !== false) await page.mouse.up()
  await settle(page)
}

test('선택한 가구를 끌면 바닥과 나란히 옮기고, 놓을 때 한 번만 알린다. 끄는 동안의 자리는 따로 알린다', async ({ page }) => {
  const problems = await open(page)
  const at = await selectSofaFromAbove(page)
  const before = (await placement(page, 'sofa'))!
  const views = await reportCount(page)

  await drag(page, at, { x: at.x + 120, y: at.y }, { up: false })
  // 끄는 동안 장면은 그대로이고 자리만 알린다.
  expect(await edits(page)).toEqual([])
  const during = (await lastMoving(page))!
  expect(during.map((b) => b.id)).toEqual(['sofa'])
  expect(during[0]!.position.x).toBeGreaterThan(before.position.x + 300)
  expect(during[0]!.position.elevation).toBe(0)
  // 끄는 동안 기준선(분홍)이 보인다. 소파 왼쪽 면이 벽에서 떨어졌으므로 다른 선에 맞은 것이 있어야 한다.
  await page.mouse.up()
  await settle(page)

  expect(await edits(page)).toEqual(['소파 옮기기'])
  const after = (await placement(page, 'sofa'))!
  expect(after.position.x).toBe(during[0]!.position.x)
  expect(after.position.y).toBe(during[0]!.position.y)
  expect(after.position.elevation).toBe(before.position.elevation)
  expect(after.rotation).toBe(before.rotation)
  expect(await lastMoving(page)).toEqual([])
  // 시점은 움직이지 않았다.
  expect(await reportCount(page)).toBe(views)
  expect(problems).toEqual([])
})

test('선택하지 않은 가구나 빈 곳을 끌면 지금처럼 시점이 움직인다', async ({ page }) => {
  const problems = await open(page)
  await look(page, 600, 2400, { eyeHeight: 6000, pitch: -90 })
  const at = await center(page)
  const views = await reportCount(page)
  await drag(page, at, { x: at.x + 120, y: at.y + 40 })
  expect(await reportCount(page)).toBeGreaterThan(views)
  expect(await edits(page)).toEqual([])
  expect(await page.evaluate(() => window.demo.moving.length)).toBe(0)
  expect(problems).toEqual([])
})

test('Shift를 누르면 많이 움직인 쪽으로만, 버튼으로 고른 축으로만 옮긴다', async ({ page }) => {
  const problems = await open(page)
  const at = await selectSofaFromAbove(page)
  const before = (await placement(page, 'sofa'))!
  await page.mouse.move(at.x, at.y)
  await page.mouse.down()
  await page.keyboard.down('Shift')
  await page.mouse.move(at.x + 150, at.y + 40, { steps: 10 })
  await page.mouse.up()
  await page.keyboard.up('Shift')
  await settle(page)
  let after = (await placement(page, 'sofa'))!
  expect(after.position.y).toBe(before.position.y)
  expect(after.position.x).toBeGreaterThan(before.position.x)

  // Shift를 먼저 누르고 끌기 시작해도 화면 이동이 아니라 방향 고정이다.
  await look(page, after.position.x, after.position.y, { eyeHeight: 6000, pitch: -90 })
  const views = await reportCount(page)
  await page.keyboard.down('Shift')
  await page.mouse.move(at.x, at.y)
  await page.mouse.down()
  await page.mouse.move(at.x + 150, at.y + 40, { steps: 10 })
  await page.mouse.up()
  await page.keyboard.up('Shift')
  await settle(page)
  const shifted = (await placement(page, 'sofa'))!
  expect(shifted.position.y).toBe(before.position.y)
  expect(shifted.position.x).toBeGreaterThan(after.position.x)
  expect(await reportCount(page)).toBe(views)
  after = shifted

  // 세로 고정 버튼(없음 → 가로 → 세로)
  const lock = page.getByRole('toolbar').getByRole('button', { name: /고정|옮기기/ })
  await lock.click()
  await expect(lock).toHaveText('가로로만 옮기기')
  await lock.click()
  await expect(lock).toHaveText('세로로만 옮기기')
  const x = after.position.x
  const { x: cx, y: cy } = await center(page)
  await look(page, x, after.position.y, { eyeHeight: 6000, pitch: -90 })
  await drag(page, { x: cx, y: cy }, { x: cx + 150, y: cy + 60 })
  after = (await placement(page, 'sofa'))!
  expect(after.position.x).toBe(x)
  expect(after.position.y).toBeGreaterThan(before.position.y)
  expect(problems).toEqual([])
})

test('Alt를 누르면 맞추지 않고 끈 만큼만 옮긴다', async ({ page }) => {
  const problems = await open(page)
  await page.evaluate(() => window.demo.setSnap({ grid: true, gridSize: 500 }))
  const at = await selectSofaFromAbove(page)
  await page.keyboard.down('Alt')
  await drag(page, at, { x: at.x + 37, y: at.y + 23 })
  await page.keyboard.up('Alt')
  const free = (await placement(page, 'sofa'))!
  // 500mm 격자에도, 벽에도 맞지 않은 자리
  expect(free.position.x % 500).not.toBe(0)
  expect(free.position.y % 500).not.toBe(0)
  expect(problems).toEqual([])
})

test('끄는 중에 그래픽 연결이 끊기거나 Esc를 누르면 원래 자리로 돌아가고 변경이 없다', async ({ page }) => {
  const problems = await open(page)
  const at = await selectSofaFromAbove(page)
  const before = (await placement(page, 'sofa'))!

  await drag(page, at, { x: at.x + 120, y: at.y }, { up: false })
  expect((await lastMoving(page))!.length).toBe(1)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await settle(page)
  expect(await lastMoving(page)).toEqual([])
  expect(await edits(page)).toEqual([])
  // Esc는 끄던 것만 그만두고 선택은 그대로다.
  expect(await page.evaluate(() => window.demo.selection)).toEqual({ kind: 'placements', id: 'sofa' })

  await drag(page, at, { x: at.x + 120, y: at.y }, { up: false })
  expect((await lastMoving(page))!.length).toBe(1)
  await page.evaluate(() => window.gpu.context!.getExtension('WEBGL_lose_context')!.loseContext())
  await expect(page.getByRole('alert')).toBeVisible()
  await page.mouse.move(at.x + 200, at.y, { steps: 4 })
  await page.mouse.up()
  expect(await lastMoving(page)).toEqual([])
  expect(await edits(page)).toEqual([])
  expect((await placement(page, 'sofa'))!.position).toEqual(before.position)
  expect(problems.filter((p) => !/context lost/i.test(p))).toEqual([])
})

test('손가락으로 끌다가 두 번째 손가락이 닿거나 포인터가 취소되면 원래 자리로 돌아간다', async ({ page }) => {
  const problems = await open(page)
  const at = await selectSofaFromAbove(page)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', points: { x: number; y: number }[]) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((p, i) => ({ x: p.x, y: p.y, id: i })) })

  // 한 손가락으로 끌어 옮긴다.
  await touch('touchStart', [at])
  for (let i = 1; i <= 8; i++) await touch('touchMove', [{ x: at.x + i * 12, y: at.y }])
  await touch('touchEnd', [])
  await settle(page)
  expect(await edits(page)).toEqual(['소파 옮기기'])
  const moved = (await placement(page, 'sofa'))!

  await look(page, moved.position.x, moved.position.y, { eyeHeight: 6000, pitch: -90 })
  // 두 번째 손가락
  const views = await reportCount(page)
  await touch('touchStart', [at])
  for (let i = 1; i <= 6; i++) await touch('touchMove', [{ x: at.x + i * 12, y: at.y }])
  expect((await lastMoving(page))!.length).toBe(1)
  await touch('touchStart', [{ x: at.x + 72, y: at.y }, { x: at.x - 100, y: at.y + 100 }])
  for (let i = 1; i <= 4; i++) await touch('touchMove', [{ x: at.x + 72, y: at.y + i * 10 }, { x: at.x - 100, y: at.y + 100 + i * 20 }])
  await touch('touchEnd', [])
  await settle(page)
  expect(await lastMoving(page)).toEqual([])
  expect(await edits(page)).toEqual(['소파 옮기기'])
  expect((await placement(page, 'sofa'))!.position).toEqual(moved.position)
  // 두 손가락 조작은 시점을 움직인다.
  expect(await reportCount(page)).toBeGreaterThan(views)

  // 포인터 취소
  await look(page, moved.position.x, moved.position.y, { eyeHeight: 6000, pitch: -90 })
  await touch('touchStart', [at])
  for (let i = 1; i <= 6; i++) await touch('touchMove', [{ x: at.x + i * 12, y: at.y }])
  expect((await lastMoving(page))!.length).toBe(1)
  await touch('touchCancel', [])
  await settle(page)
  expect(await lastMoving(page)).toEqual([])
  expect(await edits(page)).toEqual(['소파 옮기기'])
  expect((await placement(page, 'sofa'))!.position).toEqual(moved.position)
  expect(problems).toEqual([])
})

test('수평에 가까운 시선에서 지평선 위나 벽 너머로 끌면 마지막 자리에 머문다. 1인칭에서도 된다', async ({ page }) => {
  const problems = await open(page)
  await setMode(page, 'first-person')
  // 거실 안에서 소파를 비스듬히 본다.
  await look(page, 2000, 2700, { eyeHeight: 1500, heading: 270, pitch: -25 })
  const { x, y, box } = await center(page)
  await page.mouse.click(x, y)
  const picked = await page.evaluate(() => window.demo.selection)
  expect(picked).toEqual({ kind: 'placements', id: 'sofa' })
  await settle(page)
  const before = (await placement(page, 'sofa'))!

  // 화면 맨 위(지평선 위)까지 끈다.
  await drag(page, { x, y }, { x, y: box.y + 5 }, { steps: 30 })
  const after = (await placement(page, 'sofa'))!
  const bounds = await page.evaluate(() => {
    const xs = Object.values(window.demo.scene.walls).flatMap((w) => [w.start.x, w.end.x])
    const ys = Object.values(window.demo.scene.walls).flatMap((w) => [w.start.y, w.end.y])
    return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) }
  })
  // 집 밖으로 날아가지 않았고, 소파 중심은 왼쪽 바깥벽 안쪽에 있다.
  expect(after.position.x).toBeGreaterThanOrEqual(bounds.minX)
  expect(after.position.x).toBeLessThanOrEqual(bounds.maxX)
  expect(after.position.y).toBeGreaterThanOrEqual(bounds.minY)
  expect(after.position.y).toBeLessThanOrEqual(bounds.maxY)
  expect(Math.hypot(after.position.x - before.position.x, after.position.y - before.position.y)).toBeLessThan(3000)
  expect(problems).toEqual([])
})

test('1인칭에서 안쪽 벽 너머(문이 없는 자리의 옆방 바닥)로 끌면 벽 앞에 머문다', async ({ page }) => {
  const problems = await open(page)
  await setMode(page, 'first-person')
  // 거실 위쪽에서 남쪽으로 내려다보면 소파가 가운데 있고, 그 너머에 침실과의 벽(y = 3100)이 있다.
  await look(page, 600, 1000, { eyeHeight: 1500, heading: 180, pitch: -45 })
  const { x, y } = await center(page)
  await page.mouse.click(x, y)
  await expect.poll(() => page.evaluate(() => window.demo.selection)).toEqual({ kind: 'placements', id: 'sofa' })
  await settle(page)
  await page.mouse.move(x, y)
  await page.mouse.down()
  for (let i = 1; i <= 30; i++) await page.mouse.move(x, y - i * 8)
  await page.mouse.up()
  await settle(page)
  // 포인터가 벽 앞에서 멈추므로 소파가 벽 너머 침실로 넘어가지 않는다(벽 가림 검사가 없으면 4200까지 간다).
  const after = (await placement(page, 'sofa'))!
  expect(after.position.y).toBeGreaterThan(2400)
  expect(after.position.y).toBeLessThan(3700)
  expect(await edits(page)).toEqual(['소파 옮기기'])
  expect(problems).toEqual([])
})

test('위에서 볼 때 바깥벽 너머(집 밖)로 끌어도 집 안의 마지막 자리에 머문다', async ({ page }) => {
  const problems = await open(page)
  const at = await selectSofaFromAbove(page)
  // 소파를 조금 오른쪽으로 뺀 뒤 왼쪽 바깥벽 너머 멀리까지 끈다.
  await drag(page, at, { x: at.x + 60, y: at.y }, { up: false })
  const inside = (await lastMoving(page))![0]!.position
  await page.mouse.move(at.x - 400, at.y, { steps: 40 })
  const outside = (await lastMoving(page))![0]!.position
  await page.mouse.up()
  await settle(page)
  const wall = await page.evaluate(() => Math.min(...Object.values(window.demo.scene.walls).flatMap((w) => [w.start.x, w.end.x])))
  // 잡은 점(소파 가운데)은 바깥벽을 넘지 않는다. 벽과 겹치는 것은 경고일 뿐이라 막지 않는다.
  expect(outside.x).toBeGreaterThanOrEqual(wall)
  expect(outside.x).toBeLessThanOrEqual(inside.x)
  expect((await placement(page, 'sofa'))!.position.x).toBe(outside.x)
  expect(problems).toEqual([])
})

test('벽걸이 가구는 끌어도 높이를 유지한다', async ({ page }) => {
  const problems = await open(page)
  await editScene(page, (s) => {
    const version = { ...s.furnitureVersions[s.placements.sofa!.item.type === 'furniture' ? s.placements.sofa!.item.variantVersionId : '']! }
    return applyChanges(s, placeFurniture(s, version, {
      levelId: 'level-1', id: 'shelf', name: '벽 선반', position: { x: 3200, y: 1400, elevation: 1400 }, rotation: 0,
    }))
  })
  await look(page, 3200, 1400, { eyeHeight: 7000, pitch: -90 })
  const at = await center(page)
  await page.mouse.click(at.x, at.y)
  await expect.poll(() => page.evaluate(() => window.demo.selection)).toEqual({ kind: 'placements', id: 'shelf' })
  await drag(page, at, { x: at.x + 60, y: at.y + 50 })
  const after = (await placement(page, 'shelf'))!
  expect(after.position.elevation).toBe(1400)
  expect(after.position.x).not.toBe(3200)
  expect(await edits(page)).toEqual(['벽 선반 옮기기'])
  expect(problems).toEqual([])
})

test('놓기 도구: 가리킨 곳에 미리 보여주고, 누르면 한 번에 놓고 고른다. Esc로 그만둔다', async ({ page }) => {
  const problems = await open(page)
  // 거실 바닥 한가운데
  await look(page, 2000, 1600, { eyeHeight: 8000, pitch: -90 })
  await page.evaluate(() => window.demo.setTool({ type: 'place', item: { type: 'furniture', version: window.demo.versions[0]! } }))
  await settle(page)
  const { x, y, box } = await center(page)
  const blank = (await pixels(page, [[x - box.x, y - box.y]]))[0]!
  await page.mouse.move(x - 20, y)
  await page.mouse.move(x, y)
  await settle(page)
  const shown = (await pixels(page, [[x - box.x, y - box.y]]))[0]!
  expect(near(shown, blank, 4)).toBe(false)
  expect(await edits(page)).toEqual([])

  await page.mouse.click(x, y)
  await settle(page)
  expect(await edits(page)).toEqual(['식탁 놓기'])
  const selection = await page.evaluate(() => window.demo.selection)
  expect(selection?.kind).toBe('placements')
  const placed = (await placement(page, selection!.id))!
  expect(placed.item).toEqual({ type: 'furniture', variantVersionId: await page.evaluate(() => window.demo.versions[0]!.id) })
  expect(Math.abs(placed.position.x - 2000)).toBeLessThan(400)
  expect(Math.abs(placed.position.y - 1600)).toBeLessThan(400)
  const added = await page.evaluate(() => window.demo.edits[0]!.changes.map((c) => c.kind))
  expect(added).toEqual(['furnitureVersions', 'placements'])

  await stage(page).focus()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('combobox', { name: '놓을 가구' })).toHaveValue('')
  expect(problems).toEqual([])
})

test('손가락으로 놓을 자리를 끌고 떼면 놓는다. Enter는 화면 가운데에 놓는다', async ({ page }) => {
  const problems = await open(page)
  await look(page, 2000, 1600, { eyeHeight: 8000, pitch: -90 })
  await page.evaluate(() => window.demo.setTool({ type: 'place', item: { type: 'void', size: { width: 600, depth: 600, height: 900 } } }))
  const { x, y } = await center(page)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
  const views = await reportCount(page)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 0 }] })
  for (let i = 1; i <= 6; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + i * 10, y, id: 0 }] })
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await settle(page)
  expect(await edits(page)).toEqual(['빈 공간 놓기'])
  expect(await reportCount(page)).toBe(views)

  await stage(page).focus()
  await page.keyboard.press('Enter')
  await settle(page)
  expect(await edits(page)).toEqual(['빈 공간 놓기', '빈 공간 놓기'])
  expect(problems).toEqual([])
})

test('R로 돌리고, Ctrl+D로 복제하고, Delete로 지운다. 버튼으로도 된다', async ({ page }) => {
  const problems = await open(page)
  await selectSofaFromAbove(page)
  await stage(page).focus()
  await page.keyboard.press('r')
  await settle(page)
  expect((await placement(page, 'sofa'))!.rotation).toBe(0)
  await page.keyboard.press('Shift+R')
  await settle(page)
  expect((await placement(page, 'sofa'))!.rotation).toBe(270)

  await page.keyboard.press('Control+d')
  await settle(page)
  const copy = await page.evaluate(() => window.demo.selection)
  expect(copy?.id).not.toBe('sofa')
  expect((await placement(page, copy!.id))!.size).toEqual((await placement(page, 'sofa'))!.size)

  await page.keyboard.press('Delete')
  await settle(page)
  expect(await placement(page, copy!.id)).toBeUndefined()
  expect(await page.evaluate(() => window.demo.selection)).toBeNull()

  await page.evaluate(() => window.demo.setSelection({ kind: 'placements', id: 'sofa' }))
  const toolbar = page.getByRole('toolbar', { name: '소파 편집' })
  await toolbar.getByRole('button', { name: '90° 돌리기' }).click()
  await toolbar.getByRole('button', { name: '복제' }).click()
  await settle(page)
  expect((await placement(page, 'sofa'))!.rotation).toBe(0)
  await page.getByRole('toolbar').getByRole('button', { name: '삭제' }).click()
  expect(await edits(page)).toEqual(['소파 돌리기', '소파 돌리기', '소파 복제', '소파 삭제', '소파 돌리기', '소파 복제', '소파 삭제'])
  expect(problems).toEqual([])
})

test('읽기 전용에서는 고르고 시점만 움직인다', async ({ page }) => {
  const problems = await open(page)
  await page.evaluate(() => window.demo.setReadOnly(true))
  const at = await selectSofaFromAbove(page)
  await expect(page.getByRole('toolbar')).toHaveCount(0)
  const views = await reportCount(page)
  await drag(page, at, { x: at.x + 120, y: at.y })
  expect(await reportCount(page)).toBeGreaterThan(views)
  await stage(page).focus()
  for (const key of ['r', 'Control+d', 'Delete']) await page.keyboard.press(key)
  await page.evaluate(() => window.demo.setTool({ type: 'place', item: { type: 'void', size: { width: 600, depth: 600, height: 900 } } }))
  const { x, y } = await center(page)
  await page.mouse.click(x, y)
  await settle(page)
  expect(await edits(page)).toEqual([])
  expect(await movingCount(page)).toBe(0)
  expect(problems).toEqual([])
})

test('밖에서 준 임시 자리를 반투명하게 덧그리고 이름을 띄운다. 장면은 그대로다', async ({ page }) => {
  const problems = await open(page)
  await look(page, 2000, 1600, { eyeHeight: 8000, pitch: -90 })
  const { x, y, box } = await center(page)
  const blank = (await pixels(page, [[x - box.x, y - box.y]]))[0]!
  await page.evaluate(() => window.demo.setGhosts([
    { kind: 'placements', id: 'sofa', position: { x: 2000, y: 1600 }, rotation: 0, label: '지민' },
  ]))
  await settle(page)
  await expect(page.getByText('지민')).toBeVisible()
  const ghost = (await pixels(page, [[x - box.x, y - box.y]]))[0]!
  expect(near(ghost, blank, 4)).toBe(false)
  expect(near(ghost, rgb('#e0457b'), 30)).toBe(false)
  expect((await placement(page, 'sofa'))!.position).toEqual({ x: 600, y: 2400, elevation: 0 })
  // 임시 자리는 눌리지 않는다.
  await page.mouse.click(x, y)
  await expect.poll(() => page.evaluate(() => window.demo.selection)).not.toEqual({ kind: 'placements', id: 'sofa' })
  await page.evaluate(() => window.demo.setGhosts([]))
  await expect(page.getByText('지민')).toHaveCount(0)
  expect(problems).toEqual([])
})
