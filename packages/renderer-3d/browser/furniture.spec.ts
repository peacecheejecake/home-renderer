import { applyChanges, placeFurniture, updateEntity } from '@home-renderer/scene-core'
import { expect, test, type Page } from '@playwright/test'
import { editScene, look, open, reportCount, settle, stage } from './support.ts'

/** 궤도에서 화살표를 누르고 있는 동안의 초당 프레임. 움직이는 동안 프레임마다 시점 알림이 온다. */
async function framesPerSecond(page: Page, seconds = 3): Promise<number> {
  await stage(page).focus()
  const before = await reportCount(page)
  await page.keyboard.down('ArrowLeft')
  await page.waitForTimeout(seconds * 1000)
  await page.keyboard.up('ArrowLeft')
  const frames = (await reportCount(page)) - before
  await settle(page)
  return frames / seconds
}

test('가구 50개를 부품으로 그리고, 하나를 옮기면 기하를 새로 만들지 않는다. 초당 프레임을 잰다', async ({ page }, info) => {
  const problems = await open(page)
  await look(page, 3750, 9000, { eyeHeight: 9000, heading: 0, pitch: -50 })
  const empty = await framesPerSecond(page)
  await page.evaluate(() => window.demo.setScene(window.demo.furnish(50)))
  await settle(page)
  const placements = await page.evaluate(() => Object.keys(window.demo.scene.placements).length)
  expect(placements).toBe(53)
  const full = await framesPerSecond(page)

  const created = () => page.evaluate(() => window.gpu.created)
  const start = await created()
  for (let i = 0; i < 10; i++) {
    await editScene(page, (s) => applyChanges(s, updateEntity(s, 'placements', 'many-0', {
      position: { x: 700 + i * 50, y: 900, elevation: 0 }, rotation: i * 10,
    })))
  }
  expect(await created()).toBe(start)
  // 같은 사본을 하나 더 놓으면 그 가구의 기하(위치, 법선, 색)만 만든다.
  await editScene(page, (s) => {
    const item = s.placements['many-1']!.item
    if (item.type !== 'furniture') throw new Error('가구가 아니다')
    return applyChanges(s, placeFurniture(s, item.variantVersionId, {
      levelId: 'level-1', id: 'one-more', position: { x: 3000, y: 3000, elevation: 0 }, rotation: 0,
    }))
  })
  expect(await created()).toBeGreaterThan(start)
  expect(await created()).toBeLessThanOrEqual(start + 3)

  const result = { emptyFps: empty, furnishedFps: full }
  info.annotations.push({ type: '측정', description: JSON.stringify(result) })
  console.log('측정', JSON.stringify(result))
  expect(full).toBeGreaterThan(0)
  expect(problems).toEqual([])
})

test('부품 가구를 눌러도 배치 전체가 선택되고, 사본이 없는 가구도 그린다', async ({ page }) => {
  const problems = await open(page)
  await page.evaluate(() => {
    const scene = window.demo.furnish(1)
    const table = scene.placements['many-0']!
    const gone = { ...table, id: 'gone', position: { x: 2600, y: 5000, elevation: 0 }, item: { type: 'furniture' as const, variantVersionId: 'fv-none' } }
    window.demo.setScene({
      ...scene,
      placements: { ...scene.placements, 'many-0': { ...table, position: { x: 1500, y: 1300, elevation: 0 } }, gone },
    })
  })
  await look(page, 1500, 1300, { eyeHeight: 6000, pitch: -90 })
  const box = (await stage(page).boundingBox())!
  // 식탁 한가운데(상판)와, 상판 모서리 가까이(다리 위)
  for (const [dx, dy] of [[0, 0], [-85, -48]] as const) {
    await page.evaluate(() => window.demo.setSelection(null))
    await page.mouse.click(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy)
    await expect.poll(() => page.evaluate(() => window.demo.selection)).toEqual({ kind: 'placements', id: 'many-0' })
  }
  await look(page, 2600, 5000, { eyeHeight: 6000, pitch: -90 })
  await page.evaluate(() => window.demo.setSelection(null))
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await expect.poll(() => page.evaluate(() => window.demo.selection)).toEqual({ kind: 'placements', id: 'gone' })
  expect(problems).toEqual([])
})
