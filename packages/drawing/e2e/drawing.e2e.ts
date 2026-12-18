import { expect, test, type Page } from '@playwright/test'

interface Demo { demo: { drawing: { title: string; shapes: unknown[]; notices: { code: string }[] }; png: { width: number; height: number; url: string } | null } }

const open = async (page: Page, query = '') => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  await page.goto(`/${query}`)
  return errors
}
const canvas = (page: Page) => page.getByRole('img')
const demo = (page: Page) => page.evaluate(() => (window as unknown as Demo).demo)

/** 캔버스에서 흰색이 아닌 픽셀의 비율 */
const inked = (page: Page) => canvas(page).evaluate((element) => {
  const c = element as HTMLCanvasElement
  const data = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data
  let count = 0
  for (let i = 0; i < data.length; i += 4) if (data[i]! < 200 || data[i + 1]! < 200 || data[i + 2]! < 200) count++
  return count / (data.length / 4)
})

test('평면도 전체와 방 하나를 캔버스로 그린다', async ({ page }) => {
  const errors = await open(page)
  await expect(canvas(page)).toHaveAttribute('aria-label', '1층 평면도')
  expect(await inked(page)).toBeGreaterThan(0.02)
  const whole = Number(await canvas(page).getAttribute('data-shapes'))

  await page.getByLabel('방').selectOption({ label: '거실' })
  await expect(canvas(page)).toHaveAttribute('aria-label', '거실 평면도')
  expect(Number(await canvas(page).getAttribute('data-shapes'))).toBeLessThan(whole)
  expect(await inked(page)).toBeGreaterThan(0.02)

  // 이름을 끄면 도형이 줄어든다.
  const before = Number(await canvas(page).getAttribute('data-shapes'))
  await page.getByLabel('이름').uncheck()
  await expect(canvas(page)).not.toHaveAttribute('data-shapes', String(before))
  expect(errors).toEqual([])
})

test('입면도: 방과 벽을 고르고 깊이를 바꾼다', async ({ page }) => {
  const errors = await open(page, '?kind=elevation&room=room-living')
  await expect(canvas(page)).toHaveAttribute('aria-label', '거실 입면도')
  const walls = page.getByLabel('벽', { exact: true })
  await expect(walls.locator('option')).toHaveCount(3)
  // 소파가 붙은 서쪽 벽
  await walls.selectOption({ index: 1 })
  expect((await demo(page)).drawing.notices).toEqual([])
  await page.getByLabel('깊이(mm)').fill('0')
  await expect.poll(async () => (await demo(page)).drawing.notices.map((n) => n.code)).toEqual([])
  await walls.selectOption({ index: 0 })
  await page.getByLabel('깊이(mm)').fill('100')
  await expect.poll(async () => (await demo(page)).drawing.notices.map((n) => n.code)).toEqual(['NO_FURNITURE'])
  await expect(page.getByRole('status')).toContainText('가구가 없습니다')
  expect(await inked(page)).toBeGreaterThan(0.01)
  expect(errors).toEqual([])
})

test('PNG를 만들고 크기가 맞다', async ({ page }) => {
  const errors = await open(page, '?kind=elevation&room=room-bedroom')
  await page.getByRole('button', { name: 'PNG 만들기' }).click()
  const link = page.getByRole('link', { name: /내려받기/ })
  await expect(link).toBeVisible()
  const { png } = await demo(page)
  expect(png!.width * png!.height).toBeLessThanOrEqual(16_777_216)
  const decoded = await page.evaluate(async (url) => {
    const blob = await (await fetch(url)).blob()
    const bitmap = await createImageBitmap(blob)
    const c = new OffscreenCanvas(bitmap.width, bitmap.height)
    const ctx = c.getContext('2d')!
    ctx.drawImage(bitmap, 0, 0)
    const data = ctx.getImageData(0, 0, c.width, c.height).data
    let dark = 0
    for (let i = 0; i < data.length; i += 4) if (data[i]! < 128) dark++
    return { type: blob.type, width: bitmap.width, height: bitmap.height, dark }
  }, png!.url)
  expect(decoded).toMatchObject({ type: 'image/png', width: png!.width, height: png!.height })
  expect(decoded.dark).toBeGreaterThan(1000)
  await expect(link).toHaveAttribute('download', '침실 입면도.png')
  expect(errors).toEqual([])
})

test('빈 장면은 이유를 알리고 PNG를 만들지 않는다', async ({ page }) => {
  const errors = await open(page, '?scene=empty')
  await expect(page.getByRole('status')).toContainText('그릴 것이 없습니다')
  await expect(canvas(page)).toHaveCount(0)
  await page.getByRole('button', { name: 'PNG 만들기' }).click()
  await expect(page.getByRole('link', { name: /내려받기/ })).toHaveCount(0)
  expect(errors).toEqual([])
})
