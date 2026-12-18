import { expect, test, type Page } from '@playwright/test'
import { buildWithStandIn, call, homeId, startConnected, useStandIn } from './agent-support.ts'
import { saved, startExample, storedScene, watch } from './support.ts'

test.beforeAll(async () => { await buildWithStandIn() })
test.beforeEach(async ({ context }) => {
  await useStandIn(context)
  await startConnected(context)
})

const furnitureDialog = (page: Page) => page.getByRole('dialog', { name: '가구' })
const bed = { name: '침대', category: 'bed', unit: 'cm', size: { width: 160, depth: 200, height: 40 } }
// 1×1 PNG
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='

test('에이전트가 등록하고 놓은 가구가 집과 라이브러리에 보이고, 가구 창에서 라이브러리 변경을 직전 내용으로 되돌린다', async ({ page }) => {
  const problems = watch(page)
  await startExample(page)
  const id = homeId(page)
  const reply = await call(page, 'register_furniture', { request_id: 'reg', ...bed, place: { home_id: id, room: 'room-living', against: 'up' } })
  expect(reply.body).toMatchObject({ registered: true, placed: true })
  const furnitureId = (reply.body.furniture as { id: string }).id
  await saved(page)
  expect(Object.values((await storedScene(page)).placements).map((p) => p.name)).toContain('침대')
  await expect(page.getByText('가구 라이브러리의 ‘침대’을(를) 등록했습니다')).toBeVisible()

  const updated = await call(page, 'update_furniture', { request_id: 'upd', furniture_id: furnitureId, unit: 'cm', size: { width: 180 } })
  expect(updated.isError).toBe(false)

  await page.getByRole('button', { name: '가구', exact: true }).click()
  await furnitureDialog(page).getByRole('button', { name: '에이전트가 바꾼 가구' }).click()
  const changes = furnitureDialog(page).getByRole('region', { name: '에이전트가 바꾼 가구' })
  await expect(changes.getByRole('row', { name: /너비 1600mm 1800mm/ })).toBeVisible()
  await changes.getByRole('button', { name: '직전 내용으로 되돌리기' }).click()
  await expect(page.getByText('직전 내용으로 되돌렸습니다')).toBeVisible()
  await expect(changes.getByText(/되돌림/)).toBeVisible()
  const after = await call(page, 'get_furniture', { furniture_id: furnitureId })
  expect(after.body).toMatchObject({ furniture: { size: { width: { mm: 1600 } } } })
  // 라이브러리를 되돌려도 놓인 가구는 그대로다.
  expect(Object.values((await storedScene(page)).placements).find((p) => p.name === '침대')!.size.width).toBe(1600)
  expect(problems).toEqual([])
})

test('3D 화면을 열지 않고 탭이 뒤에 있어도 평면도, 입면도, 3D 이미지를 만든다', async ({ page, context }) => {
  const problems = watch(page)
  await startExample(page)
  const id = homeId(page)
  const other = await context.newPage()
  await other.goto('about:blank')
  await other.bringToFront()
  // headless에서는 다른 탭을 앞에 두어도 hidden이 되지 않을 수 있어, 숨은 탭처럼 보이게 한다.
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { get: () => 'hidden', configurable: true })
    Object.defineProperty(document, 'hidden', { get: () => true, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  expect(await page.evaluate(() => document.visibilityState)).toBe('hidden')
  await expect(page.getByRole('application', { name: /^3D 공간/ })).toHaveCount(0)
  const views = [
    { view: 'plan' }, { view: 'plan', room: 'room-living' },
    { view: 'elevation', room: 'room-living', wall: { room: 'room-living', side: 'up' } }, { view: '3d', room: 'room-living' }, { view: '3d' },
  ]
  for (const input of views) {
    const reply = await call(page, 'get_image', { home_id: id, ...input })
    expect(reply.isError, JSON.stringify(reply.body)).toBe(false)
    const [image] = reply.images!
    expect(image!.mimeType).toBe('image/png')
    expect(image!.data.startsWith('iVBORw0KGgo')).toBe(true)
    expect(Math.max(reply.body.width as number, reply.body.height as number)).toBeGreaterThan(500)
    expect(Math.max(reply.body.width as number, reply.body.height as number)).toBeLessThanOrEqual(1568)
    // 비어 있지 않다: 서로 다른 색이 충분히 많다.
    const colors = await page.evaluate(async (data) => {
      const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob())
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
      const ctx = canvas.getContext('2d')!
      ctx.drawImage(bitmap, 0, 0)
      const pixels = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data
      const seen = new Set<number>()
      for (let i = 0; i < pixels.length; i += 4 * 97) seen.add((pixels[i]! << 16) | (pixels[i + 1]! << 8) | pixels[i + 2]!)
      return seen.size
    }, image!.data)
    expect(colors, JSON.stringify(input)).toBeGreaterThan(5)
  }
  await other.close()
  expect(problems).toEqual([])
})

test('연결 프로그램이 읽어 보낸 사진을 다시 그려 가구에 더하고, 이미지가 아니면 거절한다', async ({ page }) => {
  const problems = watch(page)
  await startExample(page)
  const reg = await call(page, 'register_furniture', { request_id: 'reg', ...bed })
  const furnitureId = (reg.body.furniture as { id: string }).id
  const photo = (name: string, data: string) => page.evaluate(([input, file]) => (globalThis as unknown as { fakeLink: { call(c: object): Promise<unknown> } })
    .fakeLink.call({ tool: 'add_furniture_photo', agent: 'Claude Code', input, files: [file] }), [
    { request_id: `${name}-${crypto.randomUUID()}`, furniture_id: furnitureId, path: '/x/sofa.png', primary: true },
    { data, type: 'image/png', bytes: 70 },
  ] as const) as Promise<{ isError: boolean; body: Record<string, unknown> }>
  const added = await photo('ok', PNG)
  expect(added.isError).toBe(false)
  expect(JSON.stringify(added)).not.toContain(PNG.slice(0, 24))
  const bad = await photo('bad', btoa('not an image at all'))
  expect(bad).toMatchObject({ isError: true, body: { code: 'PHOTO_INVALID' } })
  const after = await call(page, 'get_furniture', { furniture_id: furnitureId })
  expect(after.body).toMatchObject({ furniture: { photos: 1 } })

  // 라이브러리 변경 내역에서 대표 사진은 저장된 id(해시)가 아니라 사진으로 보인다.
  await page.getByRole('button', { name: '가구', exact: true }).click()
  await furnitureDialog(page).getByRole('button', { name: '에이전트가 바꾼 가구' }).click()
  const changes = furnitureDialog(page).getByRole('region', { name: '에이전트가 바꾼 가구' })
  const row = changes.getByRole('row', { name: /^대표 사진/ })
  await expect(row).toHaveCount(1)
  await expect(row.getByRole('cell').nth(1)).toHaveText('(없음)')
  const thumb = row.getByRole('img', { name: '대표 사진' })
  await expect(thumb).toBeVisible()
  expect(await thumb.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBe(1)
  expect(await changes.textContent()).not.toMatch(/[0-9a-f]{16}/i)
  // 종류 같은 코드 값도 화면의 이름으로 보인다.
  await expect(changes.getByRole('row', { name: /^종류/ }).getByRole('cell').nth(2)).toHaveText('침대')
  expect(problems).toEqual([])
})
