import { applyChanges, emptyScene, updateEntity, type Scene } from '@home-renderer/scene-core'
import { expect, test, type Page } from '@playwright/test'
import { editScene, look, near, open, pixels, reportCount, reported, rgb, setMode, settle, stage } from './support.ts'

/** 바로 위에서 내려다볼 때 바닥의 평면 좌표가 놓이는 화면 좌표. 렌더러와 별개로 계산한다. */
async function fromAbove(page: Page, center: { x: number; y: number }, eyeHeight: number) {
  await look(page, center.x, center.y, { eyeHeight, pitch: -90 })
  const { width, height } = (await stage(page).boundingBox())!
  const scale = height / 2 / Math.tan((45 / 2) * (Math.PI / 180)) / eyeHeight
  return (x: number, y: number): [number, number] =>
    [width / 2 + (x - center.x) * scale, height / 2 + (y - center.y) * scale]
}
const middle = async (page: Page) => {
  const box = (await stage(page).boundingBox())!
  return { x: box.x + box.width / 2, y: box.y + box.height / 2, width: box.width, height: box.height }
}
const selected = (page: Page) => page.evaluate(() => window.demo.selection)

test('위에서 내려다본 모습이 평면도와 같고 좌우가 뒤집히지 않는다', async ({ page }) => {
  const problems = await open(page)
  const place = await fromAbove(page, { x: 3750, y: 3150 }, 11_000)
  // 예시 집의 평면도에서 읽은 자리와 그 방의 바닥색
  const spots: [number, number, string][] = [
    [1500, 1300, '#c9a26d'], // 왼쪽 위: 거실
    [4000, 2000, '#d8c7a3'], // 가운데 위: 주방
    [2600, 5000, '#a9825a'], // 왼쪽 아래: 침실
    [6000, 3300, '#b98f68'], // 오른쪽: 방 3
  ]
  const colors = await pixels(page, spots.map(([x, y]) => place(x, y)))
  spots.forEach(([x, y, color], i) => expect(near(colors[i]!, rgb(color)), `(${x}, ${y}) ${colors[i]}`).toBe(true))
  expect(problems).toEqual([])
})

test('방의 벽 색이 양쪽에서 다르고, 경계선에서도 나뉜다', async ({ page }) => {
  await open(page)
  await editScene(page, (scene) => {
    let next = scene
    const paint = (id: string, wallColor: string) => {
      next = applyChanges(next, updateEntity(next, 'rooms', id, { wallColor }))
    }
    paint('room-living', '#ff0000')
    paint('room-kitchen', '#00ff00')
    paint('room-bedroom', '#0000ff')
    return next
  })
  await setMode(page, 'first-person')
  const { width, height } = await middle(page)
  // 거실·주방과 침실 사이의 벽을 북쪽에서 본다. 경계선(x = 2620)의 왼쪽은 거실, 오른쪽은 주방이다.
  await look(page, 2620, 1200, { heading: 180, eyeHeight: 1500 })
  const strongest = (c: number[]) => c.indexOf(Math.max(...c))
  // 남쪽을 보므로 평면의 오른쪽이 화면에서는 왼쪽이다.
  const [kitchen, living] = await pixels(page, [[width / 2 - 15, height * 0.22], [width / 2 + 60, height * 0.35]])
  expect([strongest(kitchen!), strongest(living!)]).toEqual([1, 0])
  await look(page, 1700, 4900, { heading: 0 })
  const [bedroom] = await pixels(page, [[width * 0.4, height / 2]])
  expect(strongest(bedroom!)).toBe(2)
})

test('천장은 걸을 때만 보인다', async ({ page }) => {
  await open(page)
  await editScene(page, (s) => applyChanges(s, updateEntity(s, 'rooms', 'room-living', { ceilingColor: '#ff00ff' })))
  const isCeiling = async () => {
    const { width, height } = await middle(page)
    const [c] = await pixels(page, [[width / 2, height / 2]])
    return c![0]! > 150 && c![1]! < 60 && c![2]! > 150
  }
  await setMode(page, 'first-person')
  await look(page, 1300, 1300, { pitch: 80 })
  expect(await isCeiling()).toBe(true)
  await setMode(page, 'orbit')
  await look(page, 1300, 1300, { pitch: 80 })
  expect(await isCeiling()).toBe(false)
})

test('궤도에서 끌어 돌리고, 휠로 확대하고, 오른쪽 단추로 옮긴다. 페이지는 스크롤되지 않는다', async ({ page }) => {
  await open(page)
  const { x, y } = await middle(page)
  const first = await reported(page)
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 100, y, { steps: 5 })
  await page.mouse.up()
  await settle(page)
  const turned = await reported(page)
  // 오른쪽으로 끌면 장면이 손을 따라 돈다. 거꾸로 돌면 330도 근처가 된다.
  expect(turned.heading).toBeGreaterThan(10)
  expect(turned.heading).toBeLessThan(90)
  expect(turned.eyeHeight).toBeCloseTo(first.eyeHeight, 3)
  await page.mouse.wheel(0, -300)
  await settle(page)
  const closer = await reported(page)
  expect(closer.eyeHeight).toBeLessThan(turned.eyeHeight)
  await page.mouse.down({ button: 'right' })
  await page.mouse.move(x + 80, y + 40, { steps: 5 })
  await page.mouse.up({ button: 'right' })
  await settle(page)
  const moved = await reported(page)
  expect([moved.heading, moved.pitch, moved.eyeHeight]).toEqual([closer.heading, closer.pitch, closer.eyeHeight])
  expect(moved.position).not.toEqual(closer.position)
  expect(await page.evaluate(() => [scrollX, scrollY])).toEqual([0, 0])
})

test('키보드로 걷고 벽에서 멈추며 문은 지나간다. 한글 입력 상태에서도 된다', async ({ page }) => {
  await open(page)
  await setMode(page, 'first-person')
  await look(page, 1000, 1500)
  await stage(page).focus()
  // 한글 자판에서는 key가 'ㅈ'이고 code만 KeyW다.
  const press = (type: string) => stage(page).dispatchEvent(type, { key: 'ㅈ', code: 'KeyW', bubbles: true })
  await press('keydown')
  await expect.poll(async () => (await reported(page)).position.y, { timeout: 20_000 }).toBeLessThan(200)
  await page.waitForTimeout(500)
  await press('keyup')
  await settle(page)
  expect((await reported(page)).position.y).toBeGreaterThan(50)

  // 침실 문 앞에서 침실로
  await look(page, 3027, 2500, { heading: 180 })
  await page.keyboard.down('ArrowUp')
  await expect.poll(async () => (await reported(page)).position.y, { timeout: 20_000 }).toBeGreaterThan(3600)
  await page.keyboard.up('ArrowUp')
})

test('끌어서 둘러보고, 알린 시점이 되돌아와도 스스로 움직이지 않는다', async ({ page }) => {
  await open(page)
  await setMode(page, 'first-person')
  await look(page, 1300, 1550)
  const { x, y } = await middle(page)
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x - 200, y + 40, { steps: 8 })
  await page.mouse.up()
  await settle(page)
  const view = await reported(page)
  expect(view.heading).toBeGreaterThan(30)
  expect(view.heading).toBeLessThan(90)
  expect(view.pitch).toBeGreaterThan(5)
  const count = await reportCount(page)
  await page.waitForTimeout(1500)
  expect(await reportCount(page)).toBe(count)
  expect(await page.evaluate(() => window.demo.viewpoint)).toEqual(view)
})

test('밖에서 준 시점으로 옮길 때는 알리지 않는다', async ({ page }) => {
  await open(page)
  await setMode(page, 'first-person')
  const before = await reportCount(page)
  await look(page, 1300, 1550, { heading: 45 })
  await look(page, 6275, 3400, { heading: 200 })
  expect(await reportCount(page)).toBe(before)
})

test('눌러서 고르고, 끌면 고르지 않고, 빈 곳을 누르면 해제된다', async ({ page }) => {
  await open(page)
  const place = await fromAbove(page, { x: 3750, y: 3150 }, 11_000)
  const box = (await stage(page).boundingBox())!
  const click = async (x: number, y: number) => {
    const [px, py] = place(x, y)
    await page.mouse.click(box.x + px, box.y + py)
    await settle(page)
  }
  await click(1500, 1300)
  expect(await selected(page)).toEqual({ kind: 'rooms', id: 'room-living' })
  await click(900, 5100)
  expect(await selected(page)).toEqual({ kind: 'placements', id: 'bed' })

  const [px, py] = place(6000, 3300)
  const [before] = await pixels(page, [[px, py]])
  await page.mouse.move(box.x + px, box.y + py)
  await page.mouse.down()
  await page.mouse.move(box.x + px + 60, box.y + py, { steps: 4 })
  await page.mouse.up()
  expect(await selected(page)).toEqual({ kind: 'placements', id: 'bed' })

  await page.evaluate(() => window.demo.setSelection({ kind: 'rooms', id: 'room-3' }))
  await fromAbove(page, { x: 3750, y: 3151 }, 11_000)
  const [after] = await pixels(page, [[px, py]])
  expect(after![2]! - before![2]!).toBeGreaterThan(40)

  await page.mouse.click(box.x + 8, box.y + 8)
  expect(await selected(page)).toBeNull()
})

test('키보드로 가운데 요소를 고르고 Esc로 해제한다', async ({ page }) => {
  await open(page)
  await setMode(page, 'first-person')
  await look(page, 1300, 1550, { heading: 270 })
  await stage(page).focus()
  await page.keyboard.press('Enter')
  expect(await selected(page)).toEqual({ kind: 'openings', id: 'window-living' })
  await page.keyboard.press('Escape')
  expect(await selected(page)).toBeNull()
})

test('움직임이 없으면 다시 그리지 않고, 바뀐 요소의 메모리를 해제하며, 시점을 지킨다', async ({ page }) => {
  await open(page)
  await look(page, 3000, 8000, { eyeHeight: 7000, heading: 10, pitch: -45 })
  const draws = () => page.evaluate(() => window.gpu.draws)
  const buffers = () => page.evaluate(() => window.gpu.buffers)
  const still = await draws()
  await page.waitForTimeout(1000)
  expect(await draws()).toBe(still)

  const start = await buffers()
  const count = await reportCount(page)
  for (let i = 0; i < 12; i++) {
    await editScene(page, (s) => {
      let next = applyChanges(s, updateEntity(s, 'levels', 'level-1', { ceilingHeight: 2300 + (i % 2) * 200 }))
      next = applyChanges(next, updateEntity(next, 'rooms', 'room-living', { floorColor: i % 2 ? '#112233' : '#c9a26d' }))
      return next
    })
  }
  await page.evaluate(() => window.demo.setScene(window.demo.initialScene))
  await settle(page)
  expect(await buffers()).toBe(start)
  expect(await reportCount(page)).toBe(count)
  expect(await draws()).toBeGreaterThan(still)

  await page.evaluate((s) => window.demo.setScene(s), {
    ...emptyScene(), levels: await page.evaluate(() => window.demo.scene.levels),
  } satisfies Scene)
  await settle(page)
  // 삼각형 화면 등 렌더러가 늘 갖고 있는 것만 남는다.
  expect(await buffers()).toBeLessThan(6)
})

test('그래픽 컨텍스트가 끊겼다 돌아오면 같은 화면이 복구된다', async ({ page }) => {
  await open(page)
  await look(page, 3000, 8000, { eyeHeight: 7000, heading: 10, pitch: -45 })
  const before = await stage(page).screenshot()
  const alert = page.getByRole('alert')
  await page.evaluate(() => {
    const extension = window.gpu.context!.getExtension('WEBGL_lose_context')!
    extension.loseContext()
    setTimeout(() => extension.restoreContext(), 1500)
  })
  await expect(alert).toContainText('복구')
  await expect(alert).toBeHidden({ timeout: 10_000 })
  await settle(page)
  expect((await stage(page).screenshot()).equals(before)).toBe(true)
})

test('컨텍스트가 돌아오지 않으면 다시 시도해 같은 시점으로 되살린다', async ({ page }) => {
  await open(page)
  await look(page, 3000, 8000, { eyeHeight: 7000, heading: 10, pitch: -45 })
  const before = await stage(page).screenshot()
  await page.evaluate(() => window.gpu.context!.getExtension('WEBGL_lose_context')!.loseContext())
  await page.getByRole('button', { name: '다시 시도' }).click()
  await expect(page.getByRole('alert')).toBeHidden()
  await page.waitForTimeout(500)
  await settle(page)
  await page.mouse.move(0, 0)
  await page.evaluate(() => (document.activeElement as HTMLElement).blur())
  expect((await stage(page).screenshot()).equals(before)).toBe(true)
})

test('WebGL을 쓸 수 없으면 안내를 보여준다', async ({ page }) => {
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
      return type.startsWith('webgl') ? null : (original as (...a: unknown[]) => unknown).call(this, type, ...rest)
    } as typeof original
  })
  await page.goto('/')
  await expect(page.getByRole('alert')).toContainText('3D를 표시할 수 없습니다')
})

test.describe('휴대폰', () => {
  test.use({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true })

  test('한 손가락으로 돌리고 두 손가락으로 확대하며, 조이스틱으로 걷는다', async ({ page }) => {
    await open(page)
    const client = await page.context().newCDPSession(page)
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', ...points: [number, number][]) =>
      client.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) })
    const { x, y } = await middle(page)

    const first = await reported(page)
    await touch('touchStart', [x, y])
    for (let i = 1; i <= 6; i++) await touch('touchMove', [x + i * 15, y + i * 10])
    await touch('touchEnd')
    await settle(page)
    const turned = await reported(page)
    expect(turned.heading).toBeGreaterThan(10)
    expect(turned.heading).toBeLessThan(90)
    expect(await selected(page)).toBeNull()

    await touch('touchStart', [x - 40, y], [x + 40, y])
    for (let i = 1; i <= 6; i++) await touch('touchMove', [x - 40 - i * 10, y], [x + 40 + i * 10, y])
    await touch('touchEnd')
    await settle(page)
    const closer = await reported(page)
    expect(closer.eyeHeight).toBeLessThan(turned.eyeHeight * 0.7)
    expect(first.eyeHeight).toBeGreaterThan(closer.eyeHeight)
    expect(await page.evaluate(() => [scrollX, scrollY, visualViewport!.scale])).toEqual([0, 0, 1])

    await page.touchscreen.tap(x, y)
    await settle(page)
    expect(await selected(page)).not.toBeNull()

    await setMode(page, 'first-person')
    await look(page, 1300, 2500)
    const stick = (await page.getByTestId('joystick').boundingBox())!
    const [sx, sy] = [stick.x + stick.width / 2, stick.y + stick.height / 2]
    await touch('touchStart', [sx, sy])
    await touch('touchMove', [sx, sy - 45])
    await expect.poll(async () => (await reported(page)).position.y, { timeout: 20_000 }).toBeLessThan(1800)
    // 걸으면서 다른 손가락으로 둘러본다.
    await touch('touchStart', [sx, sy - 45], [x + 60, y])
    for (let i = 1; i <= 6; i++) await touch('touchMove', [sx, sy - 45], [x + 60 - i * 12, y])
    await touch('touchEnd')
    await settle(page)
    const end = await reported(page)
    expect(end.heading).toBeGreaterThan(5)
    await page.waitForTimeout(400)
    expect(await reported(page)).toEqual(end)
  })
})
