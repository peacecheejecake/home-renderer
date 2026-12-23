import type { Placement } from '@home-renderer/scene-core'
import { expect, test, type Page } from '@playwright/test'
import { look, near, open, pixels, settle, stage } from './support.ts'

/** 접속 상태(M3-9)의 3D 표시: 다른 사람의 선택 윤곽과 이름표, 그 사람 색의 끄는 자리. 앱 연결은 M3-14 몫이다. */

/** 3D 화면에서 그 색에 가까운 화소 수. skip(CSS 픽셀, 화면 기준) 안은 세지 않는다(이름표). */
async function countColor(page: Page, color: [number, number, number], skip?: { x: number; y: number; width: number; height: number }) {
  const image = (await stage(page).screenshot()).toString('base64')
  return page.evaluate(async ([data, c, s]) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob())
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
    const context = canvas.getContext('2d')!
    context.drawImage(bitmap, 0, 0)
    const { data: px, width } = context.getImageData(0, 0, bitmap.width, bitmap.height)
    let n = 0
    for (let i = 0; i < px.length; i += 4) {
      const x = (i / 4) % width
      const y = Math.floor(i / 4 / width)
      if (s && x >= s.x - 2 && x <= s.x + s.width + 2 && y >= s.y - 2 && y <= s.y + s.height + 2) continue
      if (Math.abs(px[i]! - c[0]) < 40 && Math.abs(px[i + 1]! - c[1]) < 40 && Math.abs(px[i + 2]! - c[2]) < 40) n++
    }
    return n
  }, [image, color, skip ?? null] as const)
}

async function center(page: Page) {
  const box = (await stage(page).boundingBox())!
  return { x: box.x + box.width / 2, y: box.y + box.height / 2, box }
}

test('다른 사람이 고른 가구에 그 사람의 색 윤곽과 이름표를 띄운다. 눌리지 않고 장면은 그대로다', async ({ page }) => {
  const problems = await open(page)
  await look(page, 600, 2400, { eyeHeight: 6000, pitch: -90 })
  await settle(page)
  const { box } = await center(page)
  const red: [number, number, number] = [225, 29, 72]
  const before = await countColor(page, red)
  await page.evaluate(() => window.demo.setMarks([
    { key: 'tab-a', name: '지원', color: '#e11d48', selection: { kind: 'placements', id: 'sofa' } },
    { key: 'tab-b', name: null, color: '#0d9488', selection: { kind: 'placements', id: 'no-such' } },
  ]))
  await settle(page)
  const tag = page.getByText('지원')
  await expect(tag).toBeVisible()
  await expect(page.getByText('이름 없음')).toHaveCount(0)
  // 이름표는 그 사람의 색 바탕이고, 소파 위(화면 가운데 근처)에 뜬다.
  expect(await tag.evaluate((n) => getComputedStyle(n).backgroundColor)).toBe('rgb(225, 29, 72)')
  const t = (await tag.boundingBox())!
  expect(Math.abs(t.x + t.width / 2 - (box.x + box.width / 2))).toBeLessThan(box.width / 4)
  // 이름표 밖에 그 사람 색의 윤곽이 그려졌다.
  const after = await countColor(page, red, { x: t.x - box.x, y: t.y - box.y, width: t.width, height: t.height })
  expect(after).toBeGreaterThan(before + 100)
  const { x, y } = await center(page)
  await page.mouse.click(x, y)
  await expect.poll(() => page.evaluate(() => window.demo.selection)).toEqual({ kind: 'placements', id: 'sofa' })
  expect(await page.evaluate(() => window.demo.edits.length)).toBe(0)
  await page.evaluate(() => window.demo.setMarks([]))
  await expect(page.getByText('지원')).toHaveCount(0)
  expect(problems).toEqual([])
})

test('다른 사람이 끄는 자리를 그 사람의 색으로 덧그린다', async ({ page }) => {
  const problems = await open(page)
  await look(page, 2000, 1600, { eyeHeight: 8000, pitch: -90 })
  const { x, y, box } = await center(page)
  await settle(page)
  const blank = (await pixels(page, [[x - box.x, y - box.y]]))[0]!
  await page.evaluate(() => window.demo.setGhosts([
    { kind: 'placements', id: 'sofa', position: { x: 2000, y: 1600 }, rotation: 0, label: '지원', color: '#e11d48' },
  ]))
  await settle(page)
  await expect(page.getByText('지원')).toBeVisible()
  const ghost = (await pixels(page, [[x - box.x, y - box.y]]))[0]!
  expect(near(ghost, blank, 4)).toBe(false)
  // 빨강 쪽으로 물든다(기본 파랑이 아니다).
  expect(ghost[0]).toBeGreaterThan(ghost[2]!)
  expect(problems).toEqual([])
})

test('끄는 동안 다른 곳에서 그 가구를 지우면 끄기를 그만두고 끄는 자리를 비운다', async ({ page }) => {
  const problems = await open(page)
  await look(page, 600, 2400, { eyeHeight: 6000, pitch: -90 })
  const { x, y } = await center(page)
  await page.mouse.click(x, y)
  await expect.poll(() => page.evaluate(() => window.demo.selection)).toEqual({ kind: 'placements', id: 'sofa' })
  await settle(page)
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 100, y, { steps: 8 })
  await settle(page)
  expect((await page.evaluate(() => window.demo.moving.at(-1)))!.map((b) => b.id)).toEqual(['sofa'])
  await page.evaluate(() => {
    const { sofa: _, ...placements } = window.demo.scene.placements
    window.demo.setScene({ ...window.demo.scene, placements })
  })
  await settle(page)
  expect(await page.evaluate(() => window.demo.moving.at(-1))).toEqual([])
  await page.mouse.move(x + 150, y, { steps: 3 })
  await page.mouse.up()
  await settle(page)
  expect(await page.evaluate(() => window.demo.edits.length)).toBe(0)
  expect(await page.evaluate(() => window.demo.scene.placements.sofa as Placement | undefined)).toBeUndefined()
  expect(problems).toEqual([])
})

test('다른 사람의 3D 시점을 그 사람의 색의 머리와 시선으로 그리고 이름표를 띄운다. 다른 층과 내 눈 바로 앞의 것은 숨긴다 (M5-11)', async ({ page }) => {
  const problems = await open(page)
  await look(page, 2000, 1600, { eyeHeight: 8000, pitch: -90 })
  await settle(page)
  const { box } = await center(page)
  const red: [number, number, number] = [225, 29, 72]
  const before = await countColor(page, red)
  const viewer = (x: number, y: number, extra: Record<string, unknown> = {}) => ({
    key: 'tab-a', name: '지원', color: '#e11d48',
    viewpoint: { levelId: 'level-1', position: { x, y }, eyeHeight: 1500, heading: 90, pitch: 0, ...extra },
  })
  await page.evaluate((v) => window.demo.setViewers([v, { ...v, key: 'tab-b', name: '다른 층', viewpoint: { ...v.viewpoint, levelId: 'level-2' } }]),
    viewer(2000, 1600))
  await settle(page)
  const tag = page.getByText('지원')
  await expect(tag).toBeVisible()
  await expect(tag).toHaveAttribute('data-viewer', 'tab-a')
  await expect(page.getByText('다른 층')).toBeHidden()
  const t = (await tag.boundingBox())!
  expect(Math.abs(t.x + t.width / 2 - (box.x + box.width / 2))).toBeLessThan(box.width / 6)
  const drawn = await countColor(page, red, { x: t.x - box.x, y: t.y - box.y, width: t.width, height: t.height })
  expect(drawn).toBeGreaterThan(before + 100)
  // 시선이 오른쪽(+x)이므로 원뿔이 머리의 오른쪽에 있다: 화면 가운데보다 오른쪽의 빨간 화소가 왼쪽보다 많다.
  // countColor는 skip 안을 세지 않으므로 왼쪽 반을 빼면 오른쪽 반만 센다.
  const rightHalf = await countColor(page, red, { x: 0, y: 0, width: box.width / 2, height: box.height })
  const leftHalf = await countColor(page, red, { x: box.width / 2, y: 0, width: box.width / 2, height: box.height })
  expect(rightHalf).toBeGreaterThan(leftHalf)
  // 눌러도 그림이 고르지 않고 장면은 그대로다.
  const { x, y } = await center(page)
  await page.mouse.click(x, y)
  expect(await page.evaluate(() => window.demo.edits.length)).toBe(0)

  // 내 눈과 같은 자리(따라가는 중)면 머리와 이름표가 시야를 가리지 않게 숨긴다.
  await page.evaluate((v) => window.demo.setViewers([v]), viewer(2000, 1600, { eyeHeight: 8000, pitch: -90 }))
  await settle(page)
  await expect(tag).toBeHidden()
  expect(await countColor(page, red)).toBeLessThan(before + 20)
  await page.evaluate(() => window.demo.setViewers([]))
  await expect(page.getByText('지원')).toHaveCount(0)
  expect(problems).toEqual([])
})

test('시점 알림은 사용자가 움직였는지를 함께 알린다 (M5-11 따라가기)', async ({ page }) => {
  const problems = await open(page)
  await look(page, 2000, 1600, { eyeHeight: 8000, pitch: -90 })
  const { x, y } = await center(page)
  const from = await page.evaluate(() => window.demo.reportedByUser.length)
  await page.evaluate(() => window.demo.setMode('first-person'))
  await settle(page)
  const auto = await page.evaluate((n) => window.demo.reportedByUser.slice(n), from)
  expect(auto.length).toBeGreaterThan(0)
  expect(auto.every((u) => !u)).toBe(true)
  const next = await page.evaluate(() => window.demo.reportedByUser.length)
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 80, y, { steps: 4 })
  await page.mouse.up()
  await settle(page)
  const moved = await page.evaluate((n) => window.demo.reportedByUser.slice(n), next)
  expect(moved.length).toBeGreaterThan(0)
  expect(moved.every((u) => u)).toBe(true)
  expect(problems).toEqual([])
})
