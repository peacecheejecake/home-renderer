import { expect, test, type Locator, type Page } from '@playwright/test'

/** 두 평면도가 확대·이동을 함께 쓴다(camera, onCameraChange. 나란히 비교 M5-9). 데모 ?pair */

const side = (page: Page, name: 'left' | 'right') => page.getByTestId(name)
const canvas = (scope: Locator) => scope.getByRole('application', { name: '평면도' })
const transform = (scope: Locator) => canvas(scope).locator('g[transform^=matrix]').first().getAttribute('transform')
const same = async (page: Page) => (await transform(side(page, 'left'))) === (await transform(side(page, 'right')))

test('한쪽을 확대·이동·전체 보기하면 다른 쪽이 따라가고 되울리지 않으며, 다시 그리면 함께 쓰는 카메라에서 시작한다', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto('/?pair')
  await expect(canvas(side(page, 'right')).locator('g[transform^=matrix]').first()).toBeAttached()
  // 처음에는 각자 전체 보기이고 아무것도 알리지 않는다.
  await expect(page.getByTestId('reports')).toHaveText('0')
  const fitted = await transform(side(page, 'right'))

  await side(page, 'left').getByRole('button', { name: '확대' }).click()
  await expect.poll(() => transform(side(page, 'right'))).not.toBe(fitted)
  await expect.poll(() => same(page)).toBe(true)
  // 받은 쪽은 다시 알리지 않는다(되울림 없음). 확대 한 번에 알림 한 번이다.
  await page.waitForTimeout(300)
  await expect(page.getByTestId('reports')).toHaveText('1')

  const box = (await canvas(side(page, 'right')).boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 - 60, box.y + box.height / 2 + 30, { steps: 4 })
  await page.mouse.up()
  await expect.poll(() => same(page)).toBe(true)
  const moved = await transform(side(page, 'left'))

  // 오른쪽을 껐다 켜면 전체 보기가 아니라 함께 쓰는 카메라에서 시작한다.
  await page.getByTestId('toggle-right').click()
  await expect(canvas(side(page, 'right'))).toHaveCount(0)
  await page.getByTestId('toggle-right').click()
  await expect.poll(() => transform(side(page, 'right'))).toBe(moved)

  // 전체 보기도 양쪽이 함께 돌아간다.
  await side(page, 'right').getByRole('button', { name: '전체 보기' }).click()
  await expect.poll(() => transform(side(page, 'left'))).toBe(fitted)
  await expect.poll(() => same(page)).toBe(true)
  expect(errors).toEqual([])
})
