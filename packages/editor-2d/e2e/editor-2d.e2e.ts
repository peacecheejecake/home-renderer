import { expect, test, type Page } from '@playwright/test'

type Label = '평면도' | '미니맵'
const canvas = (page: Page, label: Label = '평면도') => page.getByRole('application', { name: label })
const selected = (page: Page) => page.getByTestId('selection')

const open = async (page: Page, scene = 'furnished') => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  await page.goto(`/?scene=${scene}`)
  await expect(canvas(page).locator('[data-kind], rect, g').first()).toBeAttached()
  return errors
}

/** 화면에 실제로 적용된 변환 */
const matrix = async (page: Page, label: Label = '평면도') => {
  const box = (await canvas(page, label).boundingBox())!
  const text = (await canvas(page, label).locator('> g').first().getAttribute('transform'))!
  const [scale, , , , left, top] = text.match(/-?[\d.e-]+/g)!.map(Number) as [number, number, number, number, number, number]
  return {
    scale, box,
    /** 평면 좌표의 페이지 위치 */
    at: (x: number, y: number) => ({ x: box.x + left + x * scale, y: box.y + top + y * scale }),
    plan: (p: { x: number; y: number }) => ({ x: (p.x - box.x - left) / scale, y: (p.y - box.y - top) / scale }),
  }
}
const click = async (page: Page, x: number, y: number, label: Label = '평면도') => {
  const p = (await matrix(page, label)).at(x, y)
  await page.mouse.click(p.x, p.y)
}

/** 화면에서 그 자리의 색 */
const colorAt = async (page: Page, p: { x: number; y: number }) => {
  const image = (await page.screenshot({ clip: { x: Math.round(p.x), y: Math.round(p.y), width: 1, height: 1 } })).toString('base64')
  return page.evaluate(async (data) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob())
    const context = new OffscreenCanvas(1, 1).getContext('2d')!
    context.drawImage(bitmap, 0, 0)
    return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)]
  }, image)
}

/** 두 점을 잇는 가로줄이나 세로줄의 색. 글자나 얇은 선이 있는지 본다. */
const colorsBetween = async (page: Page, a: { x: number; y: number }, b: { x: number; y: number }) => {
  const clip = {
    x: Math.round(a.x), y: Math.round(a.y),
    width: Math.max(1, Math.round(b.x - a.x)), height: Math.max(1, Math.round(b.y - a.y)),
  }
  const image = (await page.screenshot({ clip })).toString('base64')
  return page.evaluate(async ([data, width, height]) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob())
    const context = new OffscreenCanvas(width, height).getContext('2d')!
    context.drawImage(bitmap, 0, 0)
    const { data: bytes } = context.getImageData(0, 0, width, height)
    return Array.from({ length: width * height }, (_, i) => [...bytes.slice(i * 4, i * 4 + 3)] as [number, number, number])
  }, [image, clip.width, clip.height] as const)
}

const touch = async (page: Page) => {
  const client = await page.context().newCDPSession(page)
  return (type: 'touchStart' | 'touchMove' | 'touchEnd', ...points: { x: number; y: number }[]) =>
    client.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((p, id) => ({ ...p, id })) })
}

test.describe('데스크톱', () => {
  test.use({ viewport: { width: 1280, height: 860 } })

  test('벽, 바닥 색, 문이 열리는 쪽이 뒤집히지 않고 제자리에 보인다', async ({ page }) => {
    const errors = await open(page)
    const { at } = await matrix(page)
    const wall = [61, 68, 81]
    const floor = { bedroom: [201, 176, 138], bath: [188, 211, 220] }
    expect(await colorAt(page, at(1000, 0))).toEqual(wall)
    // 직각 모서리의 바깥쪽 조각
    expect(await colorAt(page, at(-35, -12))).toEqual(wall)
    expect(await colorAt(page, at(2500, 3600))).toEqual(floor.bedroom)
    expect(await colorAt(page, at(3600, 4250))).toEqual(floor.bath)
    expect(await colorAt(page, at(7000, 1000))).toEqual([255, 255, 255])
    // 현관문은 오른쪽 바깥으로, 침실 문은 아래로 열린다.
    const box = async (id: string) => (await canvas(page).locator(`[data-id="${id}"] [data-part=swing]`).boundingBox())!
    const entrance = await box('door-entrance')
    expect(entrance.x).toBeGreaterThan(at(6320, 0).x)
    expect(entrance.y + entrance.height).toBeCloseTo(at(0, 1785).y, -1)
    const bedroom = await box('door-bedroom')
    expect(bedroom.y).toBeGreaterThan(at(0, 3120).y)
    expect(bedroom.x + bedroom.width).toBeCloseTo(at(3350, 0).x, -1)
    // 호의 가운데 점은 경첩에서 문의 폭만큼 떨어져 있다. 반대로 휘면 경첩 쪽으로 다가온다.
    const middle = (id: string) => canvas(page).locator(`[data-id="${id}"] [data-part=swing]`).evaluate((path) => {
      const { x, y } = (path as SVGPathElement).getPointAtLength((path as SVGPathElement).getTotalLength() / 2)
      return [Math.round(x / 10), Math.round(y / 10)]
    })
    expect(await middle('door-entrance')).toEqual([683, 130])
    expect(await middle('door-bedroom')).toEqual([289, 361])
    expect(errors).toEqual([])
  })

  test('창, 경계선, 설비, 가구와 빈 공간이 구분되어 보인다', async ({ page }) => {
    await open(page)
    let { at } = await matrix(page)
    const dark = ([r, g, b]: [number, number, number]) => r + g + b < 480
    // 경계선은 점선이므로 절반 남짓이 칠해져 있다.
    const divider = await colorsBetween(page, at(2620, 2000), at(2620, 3000))
    expect(divider.filter(dark).length / divider.length).toBeGreaterThan(0.4)
    expect(divider.filter(dark).length / divider.length).toBeLessThan(0.9)

    const [r, , b] = await colorAt(page, at(6300, 4330)) as [number, number, number]
    expect(b).toBeGreaterThan(r)
    expect(await colorAt(page, at(1900, 1200))).toEqual([240, 220, 184])
    // 세면대는 90도 돌아가 있어 안쪽 도형이 세로로 길다.
    expect(await colorAt(page, at(4760, 4237))).toEqual([255, 255, 255])
    expect(await colorAt(page, at(4560, 4037))).toEqual([223, 229, 236])

    const window = at(0, 1500)
    await page.mouse.move(window.x, window.y)
    for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -250)
    await expect.poll(async () => (await matrix(page)).scale).toBeGreaterThan(0.6)
    at = (await matrix(page)).at
    const across = (await colorsBetween(page, at(-70, 1500), at(70, 1500))).map(dark)
    expect(across.filter((d, i) => d && !across[i - 1])).toHaveLength(4)
  })

  test('배경 이미지가 장면의 위치와 축척대로 깔리고 투명도를 따른다', async ({ page }) => {
    await open(page, 'underlay')
    const { at } = await matrix(page)
    const image = canvas(page).locator('[data-part=underlay]')
    const box = (await image.boundingBox())!
    expect(box.x).toBeCloseTo(at(-500, 0).x, 1)
    expect(box.y).toBeCloseTo(at(0, -500).y, 1)
    expect(box.x + box.width).toBeCloseTo(at(8000, 0).x, 1)
    expect(box.y + box.height).toBeCloseTo(at(0, 7000).y, 1)
    await expect(image).toHaveAttribute('opacity', '0.5')
    await page.getByLabel('배경').fill('0')
    await expect(image).toHaveCount(0)
  })

  test('휠은 커서 자리를 중심으로 확대하고, 끌면 그만큼 옮긴다', async ({ page }) => {
    await open(page)
    const cursor = { x: 900, y: 300 }
    const before = await matrix(page)
    const held = before.plan(cursor)
    await page.mouse.move(cursor.x, cursor.y)
    for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -120)
    await expect.poll(async () => (await matrix(page)).scale).toBeGreaterThan(before.scale * 2)
    const zoomed = await matrix(page)
    expect(zoomed.at(held.x, held.y).x).toBeCloseTo(cursor.x, 1)
    expect(zoomed.at(held.x, held.y).y).toBeCloseTo(cursor.y, 1)

    await page.mouse.down()
    await page.mouse.move(700, 450, { steps: 5 })
    await page.mouse.up()
    const moved = await matrix(page)
    expect(moved.at(held.x, held.y).x).toBeCloseTo(700, 1)
    expect(moved.at(held.x, held.y).y).toBeCloseTo(450, 1)
    await expect(selected(page)).toHaveText('선택 없음')

    await page.getByRole('button', { name: '전체 보기' }).first().click()
    expect((await matrix(page)).scale).toBeCloseTo(before.scale, 6)
  })

  test('버튼은 화면 가운데를 중심으로 확대한다', async ({ page }) => {
    await open(page)
    const before = await matrix(page)
    const middle = { x: before.box.x + before.box.width / 2, y: before.box.y + before.box.height / 2 }
    const held = before.plan(middle)
    await page.getByRole('button', { name: '확대' }).first().click()
    const after = await matrix(page)
    expect(after.scale).toBeGreaterThan(before.scale)
    expect(after.at(held.x, held.y).x).toBeCloseTo(middle.x, 1)
    await page.getByRole('button', { name: '축소' }).first().click()
    expect((await matrix(page)).scale).toBeCloseTo(before.scale, 6)
  })

  test('눌러서 선택하고 빈 곳을 눌러 해제한다. 끌었다가 제자리로 와도 선택하지 않는다', async ({ page }) => {
    await open(page)
    await click(page, 2050, 1700)
    await expect(selected(page)).toHaveText('placements:sofa')
    // 강조는 평면도와 미니맵에 함께 나온다.
    await expect(page.locator('[data-part=selection]')).toHaveCount(2)
    await click(page, 5050, 2450)
    await expect(selected(page)).toHaveText('openings:door-room3')
    await click(page, 5050, 3500)
    await expect(selected(page)).toHaveText('walls:wall-room3-left')

    const { at } = await matrix(page)
    const p = at(2050, 1700)
    await page.mouse.move(p.x, p.y)
    await page.mouse.down()
    await page.mouse.move(p.x + 50, p.y)
    await page.mouse.move(p.x, p.y)
    await page.mouse.up()
    await expect(selected(page)).toHaveText('walls:wall-room3-left')
    await page.mouse.click(p.x, p.y, { button: 'right' })
    await expect(selected(page)).toHaveText('walls:wall-room3-left')

    await click(page, 7300, 1000)
    await expect(selected(page)).toHaveText('선택 없음')
    await expect(page.locator('[data-part=selection]')).toHaveCount(0)
  })

  test('아주 작게 축소해도 선택 표시와 글자 크기가 유지된다', async ({ page }) => {
    await open(page)
    await click(page, 4110, 4455)
    await expect(selected(page)).toHaveText('fixtures:fixture-shower')
    await page.mouse.move(600, 400)
    for (let i = 0; i < 12; i++) await page.mouse.wheel(0, 300)
    await expect.poll(async () => (await matrix(page)).scale).toBeCloseTo(0.01, 5)
    const { at } = await matrix(page)
    const p = at(4110, 4455)
    const [r, g, b] = await colorAt(page, p) as [number, number, number]
    expect(b - r, `${r},${g},${b}`).toBeGreaterThan(80)
    for (let i = 0; i < 30; i++) await page.mouse.wheel(0, -300)
    await expect.poll(async () => (await matrix(page)).scale).toBeCloseTo(2, 5)
    for (const size of await canvas(page).locator('text').evaluateAll((all) => all.map((t) => Number(t.getAttribute('font-size'))))) {
      expect(size).toBeGreaterThan(8.9)
      expect(size).toBeLessThanOrEqual(13)
    }
  })

  test('글자의 실제 크기가 방 안쪽을 벗어나지 않는다', async ({ page }) => {
    await open(page, 'home')
    const button = page.getByRole('button', { name: '축소' }).first()
    for (let i = 0; i < 5; i++) {
      const outside = await canvas(page).evaluate((svg) => [...svg.querySelectorAll('[data-label^="room:"]')].filter((label) => {
        const floor = svg.querySelector(`[data-kind=rooms][data-id="${label.getAttribute('data-label')!.slice(5)}"]`)!
        const a = label.getBoundingClientRect()
        const b = floor.getBoundingClientRect()
        return a.left < b.left || a.right > b.right || a.top < b.top || a.bottom > b.bottom
      }).map((l) => l.textContent))
      expect(outside).toEqual([])
      await button.click()
    }
  })

  test('키보드로 옮기고 확대하고 선택한다', async ({ page }) => {
    await open(page)
    await canvas(page).focus()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Shift+Tab')
    await expect(canvas(page).locator('[data-part=crosshair]')).toBeVisible()
    const before = await matrix(page)
    await page.keyboard.press('ArrowRight')
    const after = await matrix(page)
    expect(after.at(0, 0).x).toBeCloseTo(before.at(0, 0).x - 60, 1)
    await page.keyboard.press('+')
    expect((await matrix(page)).scale).toBeGreaterThan(before.scale)
    await page.keyboard.press('0')
    await page.keyboard.press('Enter')
    await expect(selected(page)).toHaveText('openings:door-bath')
    await expect(page.getByText('선택: 문')).toBeAttached()
    await page.keyboard.press('Escape')
    await expect(selected(page)).toHaveText('선택 없음')
  })

  test('미니맵에서 누른 지점, 방 이름, 벽으로 시점을 옮긴다', async ({ page }) => {
    await open(page)
    const viewpoint = page.getByTestId('viewpoint')
    const { at, plan } = await matrix(page, '미니맵')
    const spot = at(6900, 2400)
    await page.mouse.click(spot.x, spot.y)
    const [x, y] = (await viewpoint.textContent())!.split(',').map(Number) as [number, number]
    expect(Math.hypot(x - plan(spot).x, y - plan(spot).y)).toBeLessThan(2)
    const dot = (await canvas(page, '미니맵').locator('[data-part=viewpoint] circle').boundingBox())!
    expect(dot.x + dot.width / 2).toBeCloseTo(spot.x, 0)
    expect(dot.y + dot.height / 2).toBeCloseTo(spot.y, 0)
    await expect(selected(page)).toHaveText('선택 없음')

    const label = (await canvas(page, '미니맵').locator('[data-label="room:room-bedroom"]').boundingBox())!
    await page.mouse.click(label.x + 3, label.y + label.height / 2)
    const named = await viewpoint.textContent()
    await page.mouse.click(label.x + label.width - 3, label.y + label.height / 2)
    await expect(viewpoint).toHaveText(named!)

    await click(page, 1000, 3130, '미니맵')
    await expect(viewpoint).toHaveText(/^\d+,3450$/)
  })

  test('미니맵의 시선 방향은 0이 위, 90이 오른쪽이다', async ({ page }) => {
    await open(page)
    const marker = canvas(page, '미니맵').locator('[data-part=viewpoint]')
    const offset = async () => {
      const dot = (await marker.locator('circle').boundingBox())!
      const cone = (await marker.locator('path').boundingBox())!
      return { x: cone.x + cone.width / 2 - dot.x - dot.width / 2, y: cone.y + cone.height / 2 - dot.y - dot.height / 2 }
    }
    expect((await offset()).x).toBeGreaterThan(8)
    await page.getByLabel('방향').fill('0')
    expect((await offset()).y).toBeLessThan(-8)
    expect(Math.abs((await offset()).x)).toBeLessThan(1)
  })

  test('미니맵을 확대하고 전체 화면으로 키운다', async ({ page }) => {
    await open(page)
    const map = page.getByLabel('미니맵', { exact: true }).first()
    const before = await matrix(page, '미니맵')
    await page.mouse.move(before.at(3000, 3000).x, before.at(3000, 3000).y)
    await page.mouse.wheel(0, -200)
    await expect.poll(async () => (await matrix(page, '미니맵')).scale).toBeGreaterThan(before.scale)
    await map.getByRole('button', { name: '전체 보기' }).click()
    await map.getByRole('button', { name: '전체 화면' }).click()
    expect(await map.boundingBox()).toEqual({ x: 0, y: 0, width: 1280, height: 860 })
    // 크기 변화는 다음 프레임에 반영되므로 기다린다.
    await expect.poll(async () => (await matrix(page, '미니맵')).scale).toBeGreaterThan(before.scale * 3)
    await click(page, 6000, 3000, '미니맵')
    await expect(page.getByTestId('viewpoint')).toHaveText('6000,3000')
    await page.keyboard.press('Escape')
    expect((await map.boundingBox())!.width).toBe(220)
    await expect.poll(async () => (await matrix(page, '미니맵')).scale).toBeCloseTo(before.scale, 6)
  })

  test('도구가 끌기를 가로채고 화면 위에 그린다', async ({ page }) => {
    await open(page)
    await page.getByLabel('도구 예시').check()
    const before = await matrix(page)
    const a = before.at(500, 500)
    const b = before.at(2000, 1500)
    await page.mouse.move(a.x, a.y)
    await page.mouse.down()
    await page.mouse.move(b.x, b.y, { steps: 4 })
    const box = (await page.getByTestId('box').boundingBox())!
    expect(box.x + box.width / 2).toBeCloseTo((a.x + b.x) / 2, 0)
    expect(box.y + box.height / 2).toBeCloseTo((a.y + b.y) / 2, 0)
    await page.mouse.up()
    await expect(page.getByTestId('log')).toHaveText('끝: sofa')
    expect((await matrix(page)).at(0, 0)).toEqual(before.at(0, 0))
    await expect(selected(page)).toHaveText('선택 없음')

    // 잡지 않은 끌기는 이동이고, 누름은 도구가 받는다.
    await page.keyboard.down('Shift')
    await page.mouse.move(a.x, a.y)
    await page.mouse.down()
    await page.mouse.move(a.x + 80, a.y, { steps: 3 })
    await page.mouse.up()
    expect((await matrix(page)).at(0, 0).x).toBeCloseTo(before.at(0, 0).x + 80, 1)
    await page.mouse.click(b.x, b.y)
    await page.keyboard.up('Shift')
    await expect(page.getByTestId('dot')).toHaveCount(1)
    const dot = (await page.getByTestId('dot').boundingBox())!
    expect(dot.x + dot.width / 2).toBeCloseTo(b.x, 0)
    await expect(selected(page)).toHaveText('선택 없음')

    // 가운데 버튼은 도구가 있어도 화면을 옮긴다.
    const start = await matrix(page)
    await page.mouse.move(a.x, a.y)
    await page.mouse.down({ button: 'middle' })
    await page.mouse.move(a.x, a.y + 60, { steps: 3 })
    await page.mouse.up({ button: 'middle' })
    expect((await matrix(page)).at(0, 0).y).toBeCloseTo(start.at(0, 0).y + 60, 1)
  })

  test('화면 크기가 바뀌면 손대기 전에는 전체 보기를, 옮긴 뒤에는 보던 곳을 유지한다', async ({ page }) => {
    await open(page)
    const before = await matrix(page)
    await page.setViewportSize({ width: 800, height: 600 })
    await expect.poll(async () => (await matrix(page)).scale).toBeLessThan(before.scale)
    await page.getByRole('button', { name: '확대' }).first().click()
    const zoomed = await matrix(page)
    const middle = zoomed.plan({ x: zoomed.box.x + zoomed.box.width / 2, y: zoomed.box.y + zoomed.box.height / 2 })
    await page.setViewportSize({ width: 1000, height: 700 })
    // 가운데 있던 점이 새 화면의 가운데에 올 때까지 남은 거리
    await expect.poll(async () => {
      const { at, box } = await matrix(page)
      return box.width < 900 ? Infinity : Math.abs(at(middle.x, middle.y).x - box.x - box.width / 2)
    }).toBeLessThan(0.1)
    expect((await matrix(page)).scale).toBe(zoomed.scale)
  })

  test('편집하는 동안 내용이 늘어나도 평면도는 움직이지 않고, 미니맵은 따라간다', async ({ page }) => {
    await open(page)
    const before = await matrix(page)
    const map = await matrix(page, '미니맵')
    await page.getByRole('button', { name: '멀리 추가' }).click()
    await expect.poll(async () => (await matrix(page, '미니맵')).scale).toBeLessThan(map.scale * 0.8)
    const after = await matrix(page)
    expect([after.scale, after.at(0, 0)]).toEqual([before.scale, before.at(0, 0)])
    // 한 번 눌렀으면 화면 크기가 바뀌어도 전체 보기로 돌아가지 않는다.
    await click(page, 1300, 1000)
    await page.setViewportSize({ width: 900, height: 700 })
    await expect.poll(async () => (await matrix(page)).at(0, 0).x).not.toBe(before.at(0, 0).x)
    expect((await matrix(page)).scale).toBe(before.scale)
  })

  test('조작 중에 도구가 바뀌면 하던 조작을 취소한다', async ({ page }) => {
    await open(page)
    const toggle = page.getByLabel('도구 예시')
    await toggle.check()
    const before = await matrix(page)
    await page.mouse.move(400, 300)
    await page.mouse.down()
    await page.mouse.move(450, 350)
    await expect(page.getByTestId('box')).toHaveCount(1)
    await toggle.evaluate((input) => (input as HTMLInputElement).click())
    await expect(page.getByTestId('log')).toHaveText('취소')
    await page.mouse.move(500, 400)
    await page.mouse.up()
    await expect(selected(page)).toHaveText('선택 없음')
    expect((await matrix(page)).at(0, 0)).toEqual(before.at(0, 0))
  })

  test('끄는 동안의 키 입력은 도구의 좌표, 화면, 선택을 바꾸지 않는다', async ({ page }) => {
    await open(page)
    await page.mouse.click(1100, 250)
    const before = await matrix(page)
    await page.mouse.move(400, 300)
    await page.mouse.down()
    await page.mouse.move(450, 300)
    await page.keyboard.press('Enter')
    await page.keyboard.press('ArrowRight')
    await page.mouse.up()
    await expect(selected(page)).toHaveText('선택 없음')
    expect((await matrix(page)).at(0, 0).x).toBeCloseTo(before.at(0, 0).x + 50, 1)

    await page.getByLabel('도구 예시').check()
    await page.mouse.click(1100, 250)
    await expect(page.getByTestId('dot')).toHaveCount(1)
    await page.mouse.move(400, 300)
    await page.mouse.down()
    await page.mouse.move(450, 350)
    const box = await page.getByTestId('box').boundingBox()
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('Enter')
    expect(await page.getByTestId('box').boundingBox()).toEqual(box)
    await page.mouse.up()
    await expect(page.getByTestId('dot')).toHaveCount(1)
  })

  test('전체 화면 미니맵은 어떻게 열어도 키보드를 받고, 닫으면 포커스를 돌려준다', async ({ page }) => {
    await open(page)
    const map = page.getByLabel('미니맵', { exact: true }).first()
    await page.mouse.click(1100, 250)
    await expect(canvas(page)).toBeFocused()
    // 버튼을 누르지 않고 앱이 속성으로 연다.
    await page.keyboard.press('f')
    await expect(canvas(page, '미니맵')).toBeFocused()
    const plan = (await matrix(page)).at(0, 0)
    const before = (await matrix(page, '미니맵')).scale
    await page.keyboard.press('+')
    await expect.poll(async () => (await matrix(page, '미니맵')).scale).toBeGreaterThan(before)
    expect((await matrix(page)).at(0, 0)).toEqual(plan)
    for (let i = 0; i < 7; i++) {
      await page.keyboard.press(i < 5 ? 'Tab' : 'Shift+Tab')
      expect(await map.evaluate((m) => m.contains(document.activeElement))).toBe(true)
    }
    // Safari처럼 포커스가 사라져도 닫힌다.
    await page.evaluate(() => (document.activeElement as HTMLElement).blur())
    await page.keyboard.press('Escape')
    expect((await map.boundingBox())!.width).toBe(220)
    await expect(canvas(page)).toBeFocused()
    await page.getByRole('button', { name: '전체 화면' }).click()
    await expect(canvas(page, '미니맵')).toBeFocused()
    await page.keyboard.press('Escape')
    expect((await map.boundingBox())!.width).toBe(220)
    await expect(page.getByRole('button', { name: '전체 화면' })).toBeFocused()
  })

  test('미니맵은 다른 층의 시점을 숨기고, 화면 밖의 시점은 가장자리에 표시한다', async ({ page }) => {
    await open(page)
    const marker = canvas(page, '미니맵').locator('[data-part=viewpoint]')
    const { box } = await matrix(page, '미니맵')
    await page.mouse.move(box.x + 150, box.y + 60)
    await page.mouse.down()
    await page.mouse.move(box.x - 200, box.y + 60, { steps: 4 })
    await page.mouse.up()
    const dot = (await marker.locator('circle').boundingBox())!
    expect(dot.x + dot.width / 2).toBeCloseTo(box.x + 10, 0)
    await expect(marker).toHaveAttribute('opacity', '0.55')
    await page.goto('/?viewpointLevel=level-2')
    await expect(canvas(page, '미니맵').locator('[data-kind=walls]').first()).toBeAttached()
    await expect(marker).toHaveCount(0)
  })

  test('미니맵에 다른 사람의 위치와 시선 방향을 그 사람의 색과 이름으로 표시하고, 다른 층의 것은 숨긴다 (M5-11)', async ({ page }) => {
    await page.goto('/?viewers')
    await expect(canvas(page, '미니맵').locator('[data-kind=walls]').first()).toBeAttached()
    const map = canvas(page, '미니맵')
    await expect(map.locator('[data-part=viewer]')).toHaveCount(2)
    await expect(map.locator('[data-viewer=tab-c]')).toHaveCount(0)
    const ji = map.locator('[data-viewer=tab-a]')
    await expect(ji).toHaveAttribute('aria-label', '지원의 위치')
    await expect(map.locator('[data-viewer=tab-b]')).toHaveAttribute('aria-label', '이름 없음의 위치')
    expect(await ji.locator('circle').getAttribute('fill')).toBe('#16a34a')
    const { at } = await matrix(page, '미니맵')
    const spot = at(6000, 2400)
    const dot = (await ji.locator('circle').boundingBox())!
    expect(dot.x + dot.width / 2).toBeCloseTo(spot.x, 0)
    expect(dot.y + dot.height / 2).toBeCloseTo(spot.y, 0)
    // 방향 180은 아래(+y), 270은 왼쪽(-x)이다.
    const offset = async (marker: typeof ji) => {
      const c = (await marker.locator('circle').boundingBox())!
      const cone = (await marker.locator('path').boundingBox())!
      return { x: cone.x + cone.width / 2 - c.x - c.width / 2, y: cone.y + cone.height / 2 - c.y - c.height / 2 }
    }
    expect((await offset(ji)).y).toBeGreaterThan(6)
    expect((await offset(map.locator('[data-viewer=tab-b]'))).x).toBeLessThan(-6)
    // 내 시점은 그대로 따로 보이고, 누르면 다른 사람 표시와 관계없이 그곳으로 옮긴다.
    await expect(map.locator('[data-part=viewpoint]')).toHaveCount(1)
    await page.mouse.click(spot.x, spot.y)
    await expect(page.getByTestId('viewpoint')).not.toHaveText('1300,1550')
  })

  test('부모의 스타일과 관계없이 페이지를 넘치게 하지 않는다', async ({ page }) => {
    await open(page)
    expect(await page.evaluate(() => {
      const stage = document.querySelector('.stage') as HTMLElement
      document.querySelector('.minimap')!.remove()
      document.querySelector('.bar')!.remove()
      document.querySelector('main')!.style.cssText = 'display: block; padding: 0; height: 100vh'
      stage.style.cssText = 'position: static; overflow: visible; height: 100vh'
      return document.documentElement.scrollHeight - window.innerHeight
    })).toBe(0)
  })

  test('빈 장면과 닫히지 않은 방도 열린다', async ({ page }) => {
    const errors = await open(page, 'empty')
    await page.mouse.click(600, 300)
    await page.getByLabel('장면').selectOption('angled')
    await page.getByRole('button', { name: '전체 보기' }).first().click()
    await click(page, 9800, 2000)
    await expect(selected(page)).toHaveText('rooms:open')
    await click(page, 3000, 4200)
    await expect(selected(page)).toHaveText('placements:lamp')
    expect(errors).toEqual([])
  })
})

test.describe('휴대전화', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 })

  test('두 손가락은 손가락 사이를 중심으로 확대하고, 선택하지 않는다', async ({ page }) => {
    await open(page)
    const send = await touch(page)
    const before = await matrix(page)
    const middle = { x: 180, y: 420 }
    const held = before.plan(middle)
    const fingers = (d: number, dx = 0) => [{ x: middle.x - d + dx, y: middle.y }, { x: middle.x + d + dx, y: middle.y }]
    await send('touchStart', fingers(40)[0]!)
    await send('touchStart', ...fingers(40))
    for (let i = 1; i <= 8; i++) await send('touchMove', ...fingers(40 + i * 5, i * 5))
    await send('touchEnd')
    const after = await matrix(page)
    expect(after.scale / before.scale).toBeCloseTo(2, 2)
    expect(after.at(held.x, held.y).x).toBeCloseTo(middle.x + 40, 0)
    expect(after.at(held.x, held.y).y).toBeCloseTo(middle.y, 0)
    await expect(selected(page)).toHaveText('선택 없음')
  })

  test('한 손가락으로 끌면 페이지가 아니라 평면도가 움직인다', async ({ page }) => {
    await open(page)
    await page.evaluate(() => { document.body.style.height = '3000px' })
    const send = await touch(page)
    const before = await matrix(page)
    await send('touchStart', { x: 200, y: 500 })
    for (let i = 1; i <= 6; i++) await send('touchMove', { x: 200, y: 500 - i * 25 })
    await send('touchEnd')
    expect(await page.evaluate(() => window.scrollY)).toBe(0)
    expect((await matrix(page)).at(0, 0).y).toBeCloseTo(before.at(0, 0).y - 150, 0)
    await expect(selected(page)).toHaveText('선택 없음')
  })

  test('손가락으로 눌러 선택한다', async ({ page }) => {
    await open(page)
    const p = (await matrix(page)).at(2050, 1700)
    await page.touchscreen.tap(p.x, p.y)
    await expect(selected(page)).toHaveText('placements:sofa')
    // 두께가 5px도 안 되는 벽에서 조금 벗어나도 벽이다.
    const wall = (await matrix(page)).at(1000, 3100)
    await page.touchscreen.tap(wall.x, wall.y + 6)
    await expect(selected(page)).toHaveText('walls:wall-middle')
  })

  test('손가락이 조금 흔들려도 누른 것이고, 많이 움직이면 끈 것이다', async ({ page }) => {
    await open(page)
    const send = await touch(page)
    const { x, y } = (await matrix(page)).at(2050, 1700)
    await send('touchStart', { x, y })
    await send('touchMove', { x: x + 5, y: y + 5 })
    await send('touchEnd')
    await expect(selected(page)).toHaveText('placements:sofa')
    await send('touchStart', { x: x + 60, y })
    await send('touchMove', { x: x + 75, y })
    await send('touchEnd')
    await expect(selected(page)).toHaveText('placements:sofa')
  })

  test('도구로 끌다가 두 번째 손가락이 닿으면 취소하고 화면을 움직인다', async ({ page }) => {
    await open(page)
    await page.getByLabel('도구 예시').check()
    const send = await touch(page)
    const before = await matrix(page)
    await send('touchStart', { x: 150, y: 450 })
    await send('touchMove', { x: 170, y: 450 })
    await expect(page.getByTestId('box')).toHaveCount(1)
    await send('touchStart', { x: 170, y: 450 }, { x: 250, y: 450 })
    await expect(page.getByTestId('log')).toHaveText('취소')
    await expect(page.getByTestId('box')).toHaveCount(0)
    await send('touchMove', { x: 130, y: 450 }, { x: 290, y: 450 })
    await send('touchEnd')
    expect((await matrix(page)).scale).toBeGreaterThan(before.scale * 1.8)
    await expect(page.getByTestId('log')).toHaveText('취소')
  })
})
