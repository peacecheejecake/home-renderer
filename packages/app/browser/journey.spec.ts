import { expect, test } from '@playwright/test'
import { button, choose, click, drawWalls, image, pixel, plan, planImage, saved, shot, side, storedScene, three, watch } from './support.ts'

test('빈 화면에서 평면도를 올리고, 축척을 맞추고, 방 두 개를 그리고, 색을 정하고, 3D로 걷고, 새로 고쳐도 그대로다', async ({ page }) => {
  const problems = watch(page)
  await page.goto('/')
  await expect(page.getByRole('heading', { name: '어떻게 시작할까요?' })).toBeVisible()
  await shot(page, 'start')

  await test.step('평면도를 올리고 다듬는다', async () => {
    const file = await planImage(page)
    await choose(page, () => page.getByRole('button', { name: /평면도로 시작/ }).click(), file)
    await expect(page.getByRole('heading', { name: '평면도 다듬기' })).toBeVisible()
    await expect(button(page, '적용')).toBeVisible()
    await shot(page, 'upload')
    await button(page, '적용').click()
    await expect(plan(page).locator('image')).toBeVisible()
  })

  await test.step('안내를 따라 바로 축척을 맞춘다', async () => {
    await expect(side(page).getByRole('heading', { name: '실제 크기 맞추기' })).toBeVisible()
    // 처음 축척은 폭을 10m로 본 어림값이라 1px이 12.5mm다. 가로 벽은 600px이고 실제로는 6m다.
    await click(page, 100 * 12.5, 100 * 12.5)
    await click(page, 700 * 12.5, 100 * 12.5)
    await page.getByLabel('실제 길이').fill('6000')
    await shot(page, 'scale')
    await button(page, '적용').click()
    await expect(side(page).getByRole('heading', { name: '벽 그리기' })).toBeVisible()
    await saved(page)
    const { underlay } = Object.values((await storedScene(page)).levels)[0]!
    expect(underlay!.mmPerPixel).toBeCloseTo(10, 1)
  })

  const { position, mmPerPixel } = Object.values((await storedScene(page)).levels)[0]!.underlay!
  const px = (x: number, y: number): [number, number] => [position.x + x * mmPerPixel, position.y + y * mmPerPixel]

  await test.step('그림을 따라 방 두 개를 그린다', async () => {
    await side(page).getByRole('button', { name: '벽 그리기', exact: true }).click()
    await drawWalls(page, px(100, 100), px(700, 100), px(700, 500), px(100, 500), px(100, 100))
    await drawWalls(page, px(400, 100), px(400, 500))
    await page.keyboard.press('Escape')
    await side(page).getByRole('button', { name: '문 놓기' }).click()
    await click(page, ...px(400, 300))
    await page.getByRole('button', { name: '문·창' }).click()
    await button(page, '창').click()
    await click(page, ...px(250, 100))
    await saved(page)
    const scene = await storedScene(page)
    expect(Object.keys(scene.rooms)).toHaveLength(2)
    expect(Object.values(scene.openings).map((o) => o.kind).sort()).toEqual(['door', 'window'])
  })

  await test.step('방 종류와 바닥 색을 정하고, 벽 색은 사진에서 찍는다', async () => {
    await button(page, '선택').click()
    await click(page, ...px(250, 350))
    await side(page).getByLabel('종류').selectOption('거실')
    await expect(side(page).getByLabel('이름')).toHaveValue('거실')
    await button(page, '월넛').click()
    await side(page).getByRole('group', { name: '색을 정할 곳' }).getByRole('button', { name: '벽' }).click()
    await button(page, '사진에서 고르기').click()
    const photo = await image(page, 400, 300, [['#2e8b57', 0, 0, 200, 300], ['#d2691e', 200, 0, 200, 300]])
    await choose(page, () => page.getByRole('dialog').getByRole('button', { name: '사진 올리기' }).click(), photo)
    const target = page.getByRole('application', { name: /색을 고를 사진/ })
    const box = (await target.boundingBox())!
    await page.mouse.click(box.x + box.width / 4, box.y + box.height / 2)
    await expect(page.getByText('#2e8b57')).toBeVisible()
    await shot(page, 'color')
    await button(page, '이 색을 벽에 쓰기').click()
    await shot(page, 'plan')
    await saved(page)
    const room = Object.values((await storedScene(page)).rooms).find((r) => r.name === '거실')!
    expect(room).toMatchObject({ type: 'living', floorColor: '#8a5a3c', wallColor: '#2e8b57' })
  })

  await test.step('3D로 들어가 걷는다', async () => {
    await side(page).getByRole('button', { name: '걸어 보기' }).click()
    await expect(three(page)).toBeVisible()
    await expect(page.getByRole('group', { name: '미니맵' })).toBeVisible()
    const marker = page.getByRole('img', { name: '현재 위치' }).locator('circle')
    await expect(marker).toBeAttached()
    const before = await marker.getAttribute('cy')
    await three(page).focus()
    await page.keyboard.down('KeyW')
    await expect.poll(() => marker.getAttribute('cy')).not.toBe(before)
    await page.keyboard.up('KeyW')
    await shot(page, 'split')
  })

  await test.step('새로 고쳐도 그대로다', async () => {
    const before = await storedScene(page)
    await page.reload()
    await expect(plan(page).locator('image')).toBeVisible()
    expect(await storedScene(page)).toEqual(before)
    await expect(plan(page).locator('[data-label^="room:"]')).toHaveCount(2)
    await button(page, '3D').click()
    await expect(three(page)).toBeVisible()
    // 궤도 시점에서 화면 가운데 근처에 거실 바닥 색이 보인다.
    const box = (await three(page).boundingBox())!
    await expect.poll(async () => {
      for (let i = 2; i < 9; i++) {
        const [r, g, b] = await pixel(page, box.x + (box.width * i) / 12, box.y + box.height * 0.55)
        if (Math.abs(r! - 0x8a) < 25 && Math.abs(g! - 0x5a) < 25 && Math.abs(b! - 0x3c) < 25) return true
      }
      return false
    }, { timeout: 20_000 }).toBe(true)
    await shot(page, '3d')
  })
  expect(problems).toEqual([])
})
