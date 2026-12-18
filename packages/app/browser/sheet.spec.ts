import { expect, test, type Page } from '@playwright/test'
import { at, button, plan, shot, startExample, storedScene, watch } from './support.ts'

test.use({ viewport: { width: 390, height: 700 }, hasTouch: true, isMobile: true })

const toggle = (page: Page) => page.locator('.sheet-toggle')
const transform = async (page: Page) => (await plan(page).locator('> g').first().getAttribute('transform'))!.match(/-?[\d.e-]+/g)!.map((n) => Number(n).toFixed(3)).join(' ')
const tap = async (page: Page, x: number, y: number) => {
  const p = await at(page, x, y)
  await page.touchscreen.tap(p.x, p.y)
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
}
const pull = async (page: Page, from: { x: number; y: number }, dx: number, dy: number) => {
  const client = await page.context().newCDPSession(page)
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', ...touchPoints: { x: number; y: number }[]) => client.send('Input.dispatchTouchEvent', { type, touchPoints })
  await send('touchStart', from)
  for (let i = 1; i <= 5; i++) await send('touchMove', { x: from.x + (dx * i) / 5, y: from.y + (dy * i) / 5 })
  await send('touchEnd')
}
/** 손잡이마다 그 자리를 누르면 평면도가 받는지. 안내, 시트, 화면 밖이면 거짓이다. */
const reachable = (page: Page) => plan(page).locator('[data-part=handle] > g').evaluateAll((all) => all.map((g) => {
  const { x, y, width, height } = g.getBoundingClientRect()
  return document.elementFromPoint(x + width / 2, y + height / 2)?.closest('[role=application]') != null
}))

/** 고른 뒤의 이름으로 찾는 예시 집의 요소들. 맨 위, 가운데, 맨 아래를 고루 본다. */
async function elements(page: Page) {
  const scene = await storedScene(page)
  return [
    ...Object.values(scene.fixtures).map((f) => ({ id: f.id, x: f.position.x, y: f.position.y })),
    { id: 'wall-top', x: 1500, y: 0 }, { id: 'wall-middle', x: 1000, y: 3100 }, { id: 'wall-bottom', x: 500, y: 6300 },
  ]
}

test('시트를 펼친 동안에는 무엇을 골라도 평면도의 크기와 자리가 그대로이고 시트가 닫히지 않는다', async ({ page }) => {
  const problems = watch(page)
  await startExample(page)
  await toggle(page).tap()
  await page.waitForTimeout(100)
  await tap(page, 1500, 0)
  const box = (await plan(page).boundingBox())!
  const fixed = await transform(page)
  expect(box.height).toBeGreaterThanOrEqual(180)
  await shot(page, 'sheet-top-wall')
  for (const { id, x, y } of await elements(page)) {
    await tap(page, x, y)
    expect(await plan(page).boundingBox(), id).toEqual(box)
    expect(await transform(page), id).toBe(fixed)
    await expect(toggle(page)).toHaveAttribute('aria-expanded', 'true', { timeout: 1000 })
    expect(await reachable(page), id).not.toContain(false)
  }
  // 도구를 고르면 시트가 접힌다. 다시 펼치면 벽 두께 입력이 함께 보여도 평면도의 크기는 같다.
  await button(page, '벽').tap()
  await toggle(page).tap()
  await page.waitForTimeout(100)
  expect(Math.abs((await plan(page).boundingBox())!.height - box.height)).toBeLessThanOrEqual(1)
  expect(problems).toEqual([])
})

test('요소를 고르고 시트를 펼쳐도 손잡이를 모두 잡을 수 있고, 닫으면 처음 자리로 돌아온다', async ({ page, browserName }) => {
  await startExample(page)
  for (const { id, x, y } of await elements(page)) {
    await tap(page, x, y)
    const before = await transform(page)
    await toggle(page).tap()
    await expect(toggle(page)).toHaveAttribute('aria-expanded', 'true')
    await page.waitForTimeout(100)
    if (id === 'wall-top') await shot(page, 'select-then-sheet')
    expect(await reachable(page), id).not.toContain(false)
    await toggle(page).tap()
    await page.waitForTimeout(100)
    expect(await transform(page), id).toBe(before)
  }
  await tap(page, 1500, 0)
  await toggle(page).tap()
  await page.waitForTimeout(100)
  await expect(page.locator('[data-part=lengths]')).toContainText('안목')
  await expect(page.getByRole('group', { name: '편집 도구' })).toContainText('벽 선택됨. 끌어서 옮길 수 있습니다.')
  // 손가락으로 끄는 것은 CDP(Input.dispatchTouchEvent)로만 흉내 낸다. Playwright의 WebKit에는 CDP도 터치 끌기도 없어 Chromium에서만 본다.
  if (browserName !== 'chromium') {
    test.info().annotations.push({ type: 'Chromium 전용', description: '시트를 편 채 손가락으로 끌기(CDP 터치)는 WebKit에서 건너뜀' })
    return
  }
  await pull(page, await at(page, 1500, 0), 0, -15)
  await expect(button(page, '실행 취소')).toBeEnabled()
})

test('휴대폰을 눕혔다 세워도 시트를 편 상태와 접은 상태 모두 그 화면에 맞는 안내가 보인다', async ({ page }) => {
  await startExample(page)
  await tap(page, 1500, 0)
  const remove = page.getByRole('group', { name: '편집 도구' }).getByRole('button', { name: /^삭제/ })
  for (const open of [false, true]) {
    if (open) await toggle(page).tap()
    await expect(remove).toHaveCount(open ? 0 : 1)
    await page.setViewportSize({ width: 740, height: 360 })
    await expect(toggle(page)).toBeHidden()
    await expect(remove).toBeVisible()
    await page.setViewportSize({ width: 390, height: 700 })
    await expect(toggle(page)).toHaveAttribute('aria-expanded', String(open))
    await expect(remove).toHaveCount(open ? 0 : 1)
  }
})

test('740x360에서 모든 설비의 손잡이에 닿는다', async ({ page }) => {
  await page.setViewportSize({ width: 740, height: 360 })
  await startExample(page)
  for (const { id, x, y } of await elements(page)) {
    await tap(page, x, y)
    expect(await reachable(page), id).not.toContain(false)
  }
})

test('펼친 폴더블처럼 중간 크기에서도 시트를 펴면 고른 요소의 손잡이에 닿는다', async ({ page }) => {
  await page.setViewportSize({ width: 673, height: 841 })
  await startExample(page)
  for (const { id, x, y } of await elements(page)) {
    await tap(page, x, y)
    await toggle(page).tap()
    await page.waitForTimeout(100)
    expect(await reachable(page), id).not.toContain(false)
    await toggle(page).tap()
    await page.waitForTimeout(100)
  }
})
