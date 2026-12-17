import { expect, test, type Locator, type Page } from '@playwright/test'

const status = (page: Page) => page.getByText(/^결과 \d/)
/** 포인터 좌표를 정수로 반올림하는 브라우저가 있어 화면 1픽셀만큼의 차이를 허용한다. */
const expectSize = async (page: Page, width: number, height: number) => {
  await expect(async () => {
    const [w, h] = (await status(page).innerText()).match(/\d+/g)!.map(Number)
    expect(Math.abs(w! - width)).toBeLessThan(6)
    expect(Math.abs(h! - height)).toBeLessThan(6)
  }).toPass({ timeout: 3000 })
}
const center = async (locator: Locator) => {
  const box = (await locator.boundingBox())!
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}
const drag = async (page: Page, locator: Locator, to: { x: number; y: number }) => {
  const from = await center(locator)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2)
  await page.mouse.move(to.x, to.y)
  await page.mouse.up()
}
const handle = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
/** 결과 이미지의 주소. 이미지가 주소 없이 화면에 나오면 안 된다. */
const resultUrl = async (page: Page) => {
  const url = await page.getByAltText('보정 결과').getAttribute('src')
  expect(url).toMatch(/^blob:/)
  return url!
}
const paper = (page: Page) => page.locator('.fpi-paper')

test.beforeEach(async ({ page }) => {
  await page.goto('/')
  await expect(status(page)).toHaveText('결과 2400 × 1800픽셀')
})

test('네 모서리를 도면에 맞추면 결과가 반듯하고 비율이 맞는다', async ({ page }) => {
  await handle(page, '원근 보정').click()
  const box = (await paper(page).boundingBox())!
  const corners = await page.evaluate(() => [...window.samples.PHOTO_CORNERS])
  const names = ['왼쪽 위', '오른쪽 위', '오른쪽 아래', '왼쪽 아래']
  for (const [i, corner] of corners.entries()) {
    await drag(page, handle(page, `${names[i]} 모서리`), {
      x: box.x + (corner.x / 2400) * box.width, y: box.y + (corner.y / 1800) * box.height,
    })
  }
  await handle(page, '적용').click()
  const image = page.getByAltText('보정 결과')
  await expect(image).toBeVisible()

  // 바깥벽(중심선이 종이 가장자리에서 120)이 반듯한지 여러 줄에서 잰다
  const found = await image.evaluate(async (element: HTMLImageElement) => {
    await element.decode()
    const { naturalWidth: width, naturalHeight: height } = element
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const c = canvas.getContext('2d')!
    c.drawImage(element, 0, 0)
    const { data } = c.getImageData(0, 0, width, height)
    const dark = (x: number, y: number) => data[(Math.round(y) * width + Math.round(x)) * 4]! < 90
    const firstDark = (line: (t: number) => [number, number], length: number) => {
      for (let t = Math.round(length * 0.015); t < length; t++) if (dark(...line(t))) return t / length
      return NaN
    }
    // 가운데에는 치수 글자가 있다
    const rows = [0.2, 0.3, 0.4, 0.7, 0.85]
    return {
      ratio: width / height,
      left: rows.map((r) => firstDark((t) => [t, height * r], width)),
      top: rows.map((r) => firstDark((t) => [width * r, t], height)),
      right: rows.map((r) => firstDark((t) => [width - 1 - t, height * r], width)),
    }
  })
  expect(Math.abs(found.ratio / (2240 / 1740) - 1)).toBeLessThan(0.02)
  for (const [side, expected] of [['left', 104 / 2240], ['right', 104 / 2240], ['top', 104 / 1740]] as const) {
    for (const value of found[side]) expect(Math.abs(value - expected), `${side} ${value}`).toBeLessThan(0.006)
  }
})

test('자르기 영역을 끌고 옮긴 만큼 결과가 잘리고, 처음 상태로 되돌린다', async ({ page }) => {
  const box = (await paper(page).boundingBox())!
  await drag(page, handle(page, '자르기 오른쪽 아래'), { x: box.x + box.width / 2, y: box.y + box.height / 2 })
  await expectSize(page, 1200, 900)
  await drag(page, handle(page, '자르기 영역 옮기기'), { x: box.x + box.width * 2, y: box.y + box.height * 2 })
  await expectSize(page, 1200, 900)
  expect((await center(handle(page, '자르기 오른쪽 아래'))).x).toBeCloseTo(box.x + box.width, 0)

  // 돌린 뒤에는 화면에 보이는 방향대로 움직인다
  await handle(page, '오른쪽으로 90도').click()
  await expectSize(page, 900, 1200)
  const turned = (await paper(page).boundingBox())!
  await drag(page, handle(page, '자르기 위쪽'), { x: turned.x, y: turned.y })
  await expectSize(page, 900, 2400)

  await handle(page, '처음 상태로').click()
  await expect(status(page)).toHaveText('결과 2400 × 1800픽셀')
  await expect(handle(page, '처음 상태로')).toBeDisabled()
})

test('키보드로 모서리, 자르기, 기울기를 조절한다', async ({ page }) => {
  await handle(page, '자르기 왼쪽').focus()
  await page.keyboard.press('Shift+ArrowRight')
  await expect(status(page)).not.toHaveText('결과 2400 × 1800픽셀')
  await page.getByLabel('기울기', { exact: true }).focus()
  await page.keyboard.press('ArrowRight')
  await expect(page.locator('output')).toHaveText('0.1°')
  await handle(page, '왼쪽으로 0.1도').click()
  await expect(page.locator('output')).toHaveText('0.0°')
  await handle(page, '원근 보정').click()
  const corner = handle(page, '왼쪽 위 모서리')
  const before = await center(corner)
  await corner.focus()
  await page.keyboard.press('Shift+ArrowDown')
  expect((await center(corner)).y).toBeCloseTo(before.y + 10, 0)
})

test('미리보기와 결과의 색이 같은 자리에 있다', async ({ page }) => {
  await page.getByLabel('파일 열기').setInputFiles('test/fixtures/rotated.heic')
  await expect(status(page)).toHaveText('결과 400 × 640픽셀')
  await handle(page, '왼쪽으로 90도').click()
  await page.getByLabel('기울기', { exact: true }).fill('10')
  const shot = await paper(page).screenshot()
  const preview = await colors(page, `data:image/png;base64,${shot.toString('base64')}`)
  await handle(page, '적용').click()
  const url = await resultUrl(page)
  expect(preview).toEqual(await colors(page, url))
  expect(preview).toEqual(['R', 'G', 'RGB', 'B'])
})

test('원근을 보정하며 크게 줄여도 가는 선이 남는다', async ({ page }) => {
  const lost = await page.evaluate(async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 4000
    canvas.height = 3000
    const c = canvas.getContext('2d')!
    c.fillStyle = '#fff'
    c.fillRect(0, 0, 4000, 3000)
    c.fillStyle = '#000'
    for (let x = 97; x < 3900; x += 97) c.fillRect(x, 0, 2, 3000)
    const corners = [{ x: 10, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 3000 }, { x: 0, y: 3000 }] as const
    const size = { width: 4000, height: 3000 }
    const result = await window.internals.renderEdit(canvas, size, { ...window.internals.INITIAL_EDIT, corners }, { maxSide: 1000 })
    const row = result.getContext('2d')!.getImageData(0, Math.floor(result.height / 2), result.width, 1).data
    let lines = 0
    for (let x = 1; x < result.width - 1; x++) {
      const at = (i: number) => row[i * 4]!
      if (at(x) < 225 && at(x) <= at(x - 1) && at(x) < at(x + 1)) lines++
    }
    return { width: result.width, lines }
  })
  expect(lost).toEqual({ width: 1000, lines: 40 })
})

test('끄는 도중 화면이나 방향을 바꿔도 바꾼 값이 남고 다시 끌 수 있다', async ({ page }) => {
  const corner = await center(handle(page, '자르기 오른쪽 아래'))
  await page.mouse.move(corner.x, corner.y)
  await page.mouse.down()
  await page.mouse.move(corner.x - 50, corner.y - 50)
  await handle(page, '원근 보정').press('Enter')
  await page.mouse.up()
  const before = await center(handle(page, '왼쪽 위 모서리'))
  await drag(page, handle(page, '왼쪽 위 모서리'), { x: before.x + 40, y: before.y + 40 })
  expect((await center(handle(page, '왼쪽 위 모서리'))).x).toBeCloseTo(before.x + 40, 0)

  await handle(page, '처음 상태로').click()
  await handle(page, '자르기·회전').click()
  await page.mouse.move(corner.x, corner.y)
  await page.mouse.down()
  await page.mouse.move(corner.x - 10, corner.y - 10)
  await handle(page, '오른쪽으로 90도').press('Enter')
  await page.mouse.move(corner.x - 30, corner.y - 30)
  await page.mouse.up()
  const [width, height] = (await status(page).innerText()).match(/\d+/g)!.map(Number)
  expect(width).toBeLessThan(height!)
})

for (const viewport of [{ width: 844, height: 390 }, { width: 780, height: 300 }, { width: 320, height: 420 }]) {
  test(`낮은 화면(${viewport.width}x${viewport.height})에서도 적용과 취소를 누를 수 있다`, async ({ page }) => {
    await page.addStyleTag({ content: '.demo-bar { display: none !important }' })
    await page.setViewportSize(viewport)
    for (const name of ['취소', '적용']) {
      const reachable = await handle(page, name).evaluate((button) => {
        const box = button.getBoundingClientRect()
        return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === button && box.bottom <= innerHeight
      })
      expect(reachable, name).toBe(true)
    }
    await handle(page, '처음 상태로').scrollIntoViewIfNeeded()
    await handle(page, '왼쪽으로 90도').click()
    await expect(status(page)).toHaveText('결과 1800 × 2400픽셀')
  })
}

test('원근 보정과 기울기를 함께 쓰면 미리보기와 결과 모두 귀퉁이가 흰색이다', async ({ page }) => {
  await handle(page, '원근 보정').click()
  const box = (await paper(page).boundingBox())!
  await drag(page, handle(page, '왼쪽 위 모서리'), { x: box.x + box.width * 0.3, y: box.y + box.height * 0.3 })
  await handle(page, '자르기·회전').click()
  await page.getByLabel('기울기', { exact: true }).fill('30')
  await expect(page.locator('.fpi-preview canvas')).toBeVisible()
  const corners = [[0.04, 0.04], [0.96, 0.04], [0.96, 0.96], [0.04, 0.96]] as const
  const shot = await paper(page).screenshot()
  expect(await colors(page, `data:image/png;base64,${shot.toString('base64')}`, corners)).toEqual(Array(4).fill('RGB'))
  await handle(page, '적용').click()
  const url = await resultUrl(page)
  expect(await colors(page, url, corners)).toEqual(Array(4).fill('RGB'))
})

// 손잡이와 안내선을 피한 자리
const INSIDE = [[0.3, 0.3], [0.7, 0.3], [0.7, 0.7], [0.3, 0.7]] as const
const colors = (page: Page, url: string, points: readonly (readonly [number, number])[] = INSIDE) => page.evaluate(async ([src, at]) => {
  const image = new Image()
  image.src = src
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = image.width
  canvas.height = image.height
  const c = canvas.getContext('2d')!
  c.drawImage(image, 0, 0)
  return at.map(([x, y]) => {
    const [r, g, b] = c.getImageData(image.width * x, image.height * y, 1, 1).data
    return (r! > 128 ? 'R' : '') + (g! > 128 ? 'G' : '') + (b! > 128 ? 'B' : '')
  })
}, [url, points] as const)

test('PDF에서 쪽을 고르고 다른 쪽으로 돌아간다', async ({ page }) => {
  await handle(page, '예시 PDF').click()
  await expect(page.locator('.fpi-thumbnail canvas')).toHaveCount(3)
  await handle(page, '2쪽').click()
  await expect(status(page)).toHaveText('결과 3508 × 2456픽셀')
  await handle(page, '다른 쪽').click()
  await handle(page, '1쪽').click()
  await expect(status(page)).toHaveText('결과 2476 × 3508픽셀')
  await handle(page, '취소').click()
  await expect(page.getByRole('status')).toHaveText('취소했습니다.')
})

test('읽을 수 없는 파일은 안내하고 닫을 수 있다', async ({ page }) => {
  await page.getByLabel('파일 열기').setInputFiles('package.json')
  await expect(page.getByRole('alert')).toContainText('지원하지 않는 형식')
  await handle(page, '닫기').click()
  await expect(page.getByRole('status')).toHaveText('취소했습니다.')
})

test.describe('터치', () => {
  test.use({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true })
  test.skip(({ browserName }) => browserName !== 'chromium', '터치 이벤트를 직접 보내는 기능은 Chromium에만 있다')

  test('손가락으로 끌면 모서리가 움직이고 페이지는 스크롤되지 않는다', async ({ page }) => {
    await page.addStyleTag({ content: 'body { height: 3000px }' })
    await handle(page, '원근 보정').tap()
    const corner = handle(page, '왼쪽 위 모서리')
    const from = await center(corner)
    const client = await page.context().newCDPSession(page)
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', by?: number) => client.send('Input.dispatchTouchEvent', {
      type, touchPoints: by === undefined ? [] : [{ x: from.x + by, y: from.y + by }],
    })
    await touch('touchStart', 0)
    for (const by of [10, 20, 30, 40]) await touch('touchMove', by)
    await touch('touchEnd')
    const to = await center(corner)
    expect(to.x).toBeCloseTo(from.x + 40, 0)
    expect(to.y).toBeCloseTo(from.y + 40, 0)
    expect(await page.evaluate(() => window.scrollY)).toBe(0)
  })
})
