import { expect, test } from '@playwright/test'
import { button, choose, image, plan, saved, shot, side, startExample, storedScene, three, watch } from './support.ts'

test.use({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true })

test('휴대폰에서 방을 눌러 고치고, 3D에서 걷고, 메뉴를 쓴다', async ({ page }) => {
  const problems = watch(page)
  await page.goto('/')
  await shot(page, 'phone-start')
  await startExample(page)
  await shot(page, 'phone-plan')
  // 쓸모 있는 크기의 그림이 남아 있어야 한다.
  expect((await plan(page).boundingBox())!.height).toBeGreaterThan(360)

  const label = (await plan(page).locator('[data-label^="room:"]').first().boundingBox())!
  await page.touchscreen.tap(label.x + label.width / 2, label.y + label.height / 2)
  await page.locator('.sheet-toggle').tap()
  await expect(side(page).getByLabel('이름')).toBeVisible()
  await shot(page, 'phone-room')
  await side(page).getByLabel('이름').fill('큰방')
  // 입력란을 벗어나지 않고 바로 다른 곳을 눌러도 적은 이름이 남는다.
  await button(page, '선택').tap()
  await saved(page)
  expect(Object.values((await storedScene(page)).rooms).map((r) => r.name)).toContain('큰방')

  await button(page, '평면도 그림').or(page.locator('.toolbar').getByRole('button', { name: '평면도' })).first().tap()
  await shot(page, 'phone-plan-menu')
  await page.keyboard.press('Escape')
  await button(page, '벽').tap()
  await expect(page.getByLabel(/새 벽 두께/)).toBeVisible()
  await shot(page, 'phone-wall')

  await button(page, '3D').tap()
  await expect(three(page)).toBeVisible()
  await page.waitForTimeout(800)
  await shot(page, 'phone-3d')
  await button(page, '걷기').tap()
  const joystick = page.getByTestId('joystick')
  await expect(joystick).toBeVisible()
  await page.waitForTimeout(500)
  await shot(page, 'phone-walk')
  const a = (await joystick.boundingBox())!
  for (const selector of ['.three-map', '.three-hint']) {
    const b = (await page.locator(selector).boundingBox())!
    expect(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y, selector).toBe(true)
  }
  await button(page, '메뉴').tap()
  await shot(page, 'phone-menu')
  await button(page, '오픈소스 라이선스').tap()
  await expect(page.getByText('libheif-js').first()).toBeVisible()
  await shot(page, 'phone-licenses')
  // 가로로 넘치는 화면이 없다.
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  expect(problems).toEqual([])
})

test('휴대폰을 눕혀도 평면도와 3D에 쓸 자리가 남고 도구와 속성에 닿는다', async ({ page }) => {
  await page.setViewportSize({ width: 740, height: 360 })
  await startExample(page)
  const size = (await plan(page).boundingBox())!
  expect(size.height).toBeGreaterThan(280)
  expect(size.width).toBeGreaterThan(380)
  await button(page, '문·창').tap()
  await button(page, '창').tap()
  await expect(page.locator('.toolbar [aria-pressed=true]')).toHaveText('문·창')
  await shot(page, 'landscape-plan')
  await button(page, '3D').tap()
  await button(page, '걷기').tap()
  await page.waitForTimeout(500)
  await shot(page, 'landscape-3d')
  const map = (await page.locator('.three-map').boundingBox())!
  expect(map.y + map.height).toBeLessThan(360)
})

test('3D에서 속성을 펼쳐도 미니맵이 시트를 덮지 않고, 사진의 색상값이 한 줄로 보인다', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 664 })
  await startExample(page)
  const label = (await plan(page).locator('[data-label^="room:"]').filter({ hasText: '거실' }).boundingBox())!
  await page.touchscreen.tap(label.x + label.width / 2, label.y + label.height / 2)
  await button(page, '3D').tap()
  await expect(three(page)).toBeVisible()
  await page.locator('.sheet-toggle').tap()
  const map = (await page.locator('.three-map').boundingBox())!
  expect(map.y + map.height).toBeLessThanOrEqual((await page.locator('.sheet-toggle').boundingBox())!.y)
  await shot(page, 'phone-3d-sheet')
  await button(page, '사진에서 고르기').tap()
  await choose(page, () => button(page, '사진 올리기').last().tap(), await image(page, 400, 300, [['#336799', 0, 0, 400, 300]]))
  await page.getByRole('application', { name: /색을 고를 사진/ }).tap()
  expect((await page.getByText('#336799').boundingBox())!.height).toBeLessThan(30)
  await shot(page, 'phone-color')
})
