import type { Scene } from '@home-renderer/scene-core'
import { expect, test, type Page } from '@playwright/test'
import { at, button, choose, image, plan, saved, shot, side, startExample, storedHomes, storedScene, three, watch } from './support.ts'

/** 가구 창 */
const dialog = (page: Page) => page.locator('dialog.furniture-dialog')
const form = (page: Page) => dialog(page).locator('form.hrf-form')
const listed = (page: Page, name: string | RegExp) => dialog(page).getByRole('list', { name: '찾은 가구' }).getByRole('button', { name })

/** 저장소에 실제로 남은 라이브러리 */
const storedLibrary = (page: Page) => storedHomes(page).then((docs) => docs.filter((d) => d.name.startsWith('furniture:'))
  .map((d) => (d as unknown as { item: { id: string; name: string; size: Record<string, { mm: number }>; photos: { imageId: string }[] } }).item))

async function register(page: Page, name: string, size: [number, number, number], category = 'sofa', mount: 'floor' | 'wall' = 'floor') {
  await page.getByRole('button', { name: '가구', exact: true }).click()
  await dialog(page).getByRole('button', { name: '새 가구 등록' }).click()
  await form(page).getByLabel('이름', { exact: true }).fill(name)
  await form(page).getByLabel('종류').selectOption(category)
  if (mount === 'wall') await form(page).getByLabel('설치').selectOption('wall')
  await form(page).getByLabel('너비(mm)').fill(String(size[0]))
  await form(page).getByLabel('깊이(mm)').fill(String(size[1]))
  await form(page).getByLabel('높이(mm)').fill(String(size[2]))
  await form(page).getByRole('button', { name: /^(저장|등록)$/ }).click()
  // 저장하면 변형 고르기로 넘어간다.
  await expect(dialog(page).getByRole('button', { name: '놓을 자리 고르기' })).toBeVisible()
}

/** 놓을 자리를 평면도에서 누른다. 놓으면 선택 도구로 돌아가고 놓은 가구가 골라진다. */
async function placeAt(page: Page, x: number, y: number) {
  await dialog(page).getByRole('button', { name: '놓을 자리 고르기' }).click()
  await expect(dialog(page)).toHaveCount(0)
  const p = await at(page, x, y)
  await page.mouse.move(p.x - 20, p.y - 20)
  await page.mouse.move(p.x, p.y, { steps: 4 })
  await page.mouse.down()
  await page.mouse.up()
}

const placements = (scene: Scene) => Object.values(scene.placements)

test('가구를 등록하고 평면도에 놓고, 속성에서 숫자로 고치고, 라이브러리를 고치면 알린 뒤 직접 갱신한다', async ({ page }) => {
  const problems = watch(page)
  await startExample(page)
  await register(page, '카이 소파', [2000, 900, 800])
  await placeAt(page, 1300, 2200)
  await saved(page)
  let scene = await storedScene(page)
  const [sofa] = placements(scene)
  expect(sofa).toMatchObject({ name: '카이 소파', size: { width: 2000, depth: 900, height: 800 }, item: { type: 'furniture' } })
  const versionId = sofa!.item.type === 'furniture' ? sofa!.item.variantVersionId : ''
  expect(scene.furnitureVersions[versionId]).toMatchObject({ name: '카이 소파', category: 'sofa' })

  // 속성: 가구는 크기 대신 변형과 교체, 위치·높이·회전은 숫자로
  await expect(side(page).getByRole('heading', { name: '카이 소파' })).toBeVisible()
  await expect(side(page).getByLabel('너비')).toHaveCount(0)
  await side(page).getByLabel('가로 위치(x)').fill('1500')
  await side(page).getByLabel('가로 위치(x)').press('Enter')
  await side(page).getByLabel('돌린 각도').fill('90')
  await side(page).getByLabel('돌린 각도').press('Enter')
  await saved(page)
  scene = await storedScene(page)
  expect(scene.placements[sofa!.id]).toMatchObject({ position: { x: 1500 }, rotation: 90 })

  // 라이브러리를 고쳐도 놓인 가구는 그대로이고, 알림에서 갱신을 고른다.
  await page.getByRole('button', { name: '가구', exact: true }).click()
  await listed(page, /카이 소파/).click()
  await dialog(page).getByRole('button', { name: '이 가구 고치기' }).click()
  await form(page).getByLabel('깊이(mm)').fill('950')
  await form(page).getByRole('button', { name: /^(저장|등록)$/ }).click()
  await expect(dialog(page).getByRole('button', { name: '놓을 자리 고르기' })).toBeVisible()
  await dialog(page).getByRole('button', { name: '닫기' }).last().click()
  await saved(page)
  expect((await storedScene(page)).placements[sofa!.id]!.size.depth).toBe(900)
  await expect(side(page).getByText('라이브러리에서 바뀜')).toBeVisible()
  await side(page).getByRole('button', { name: '이 가구만 갱신' }).click()
  await saved(page)
  scene = await storedScene(page)
  expect(scene.placements[sofa!.id]).toMatchObject({ size: { depth: 950 }, rotation: 90 })
  await expect(side(page).getByText('라이브러리에서 바뀜')).toHaveCount(0)
  // 한 번에 되돌린다.
  await page.locator('button.undo').click()
  await saved(page)
  expect((await storedScene(page)).placements[sofa!.id]!.size.depth).toBe(900)
  await shot(page, 'furniture-placed')
  expect(problems).toEqual([])
})

test('라이브러리는 집을 바꿔도 같고, 지워도 놓인 가구는 남는다', async ({ page }) => {
  const problems = watch(page)
  await startExample(page)
  await register(page, '원목 식탁', [1600, 800, 720], 'table')
  await placeAt(page, 1300, 2200)
  await saved(page)
  await button(page, '내 집 목록으로').click()
  await page.getByRole('button', { name: /빈 집/ }).click()
  await expect(plan(page)).toBeVisible()
  await page.getByRole('button', { name: '가구', exact: true }).click()
  await listed(page, /원목 식탁/).click()
  await dialog(page).getByRole('button', { name: '라이브러리에서 지우기' }).click()
  await dialog(page).getByRole('button', { name: '지우기', exact: true }).click()
  await expect(dialog(page).getByText('전체 0개')).toBeVisible()
  expect(await storedLibrary(page)).toEqual([])
  const homes = await storedHomes(page)
  const example = homes.find((h) => Object.keys(h.scene.placements).length > 0)!
  expect(placements(example.scene)[0]!.name).toBe('원목 식탁')
  expect(problems).toEqual([])
})

test('빈 공간을 놓고 들어가는 가구를 찾아 그 자리에 바꿔 넣는다', async ({ page }) => {
  const problems = watch(page)
  await startExample(page)
  await register(page, '책장', [800, 300, 1800], 'bookshelf')
  await dialog(page).getByRole('button', { name: '목록으로' }).click()
  await dialog(page).getByRole('button', { name: '빈 공간 놓기' }).click()
  await dialog(page).getByLabel('이름').fill('책장 자리')
  await dialog(page).getByLabel('너비(mm)').fill('1000')
  await dialog(page).getByLabel('깊이(mm)').fill('400')
  await dialog(page).getByLabel('높이(mm)').fill('2000')
  await dialog(page).getByRole('button', { name: '놓을 자리 고르기' }).click()
  const p = await at(page, 1300, 2200)
  await page.mouse.move(p.x, p.y, { steps: 4 })
  await page.mouse.down()
  await page.mouse.up()
  await saved(page)
  const [space] = placements(await storedScene(page))
  expect(space).toMatchObject({ name: '책장 자리', item: { type: 'void' }, size: { width: 1000, depth: 400, height: 2000 } })
  // 빈 공간은 크기를 고친다.
  await side(page).getByLabel('너비').fill('1100')
  await side(page).getByLabel('너비').press('Enter')
  await side(page).getByRole('button', { name: '들어가는 가구 찾기' }).click()
  await dialog(page).getByRole('button', { name: /800 × 300 × 1800/ }).click()
  await saved(page)
  const replaced = (await storedScene(page)).placements[space!.id]!
  expect(replaced).toMatchObject({ item: { type: 'furniture' }, size: { width: 800, depth: 300, height: 1800 } })
  expect(problems).toEqual([])
})

test('라이브러리를 사진까지 파일로 내보내고 불러온다. 같은 가구가 있으면 고르게 한다', async ({ page }) => {
  const problems = watch(page)
  await startExample(page)
  await page.getByRole('button', { name: '가구', exact: true }).click()
  await dialog(page).getByRole('button', { name: '새 가구 등록' }).click()
  await form(page).getByLabel('이름', { exact: true }).fill('사진 의자')
  await form(page).getByLabel('종류').selectOption('chair')
  await form(page).getByLabel('너비(mm)').fill('450')
  await form(page).getByLabel('깊이(mm)').fill('500')
  await form(page).getByLabel('높이(mm)').fill('800')
  const photo = await image(page, 300, 200, [['#c33', 50, 50, 200, 100]], 'image/jpeg')
  await choose(page, () => form(page).getByRole('button', { name: '사진 더하기' }).click(), photo)
  await expect(form(page).locator('img').first()).toBeVisible()
  await form(page).getByRole('button', { name: /^(저장|등록)$/ }).click()
  await dialog(page).getByRole('button', { name: '목록으로' }).click()
  const [chair] = await storedLibrary(page)
  expect(chair!.photos).toHaveLength(1)

  const downloading = page.waitForEvent('download')
  await dialog(page).getByRole('button', { name: '라이브러리 내보내기' }).click()
  const file = await (await downloading).path()

  // 고친 뒤 파일을 불러오면 덮어쓰지 않고 묻는다. 기본은 지금 것을 둔다.
  await listed(page, /사진 의자/).click()
  await dialog(page).getByRole('button', { name: '이 가구 고치기' }).click()
  await form(page).getByLabel('이름', { exact: true }).fill('고친 의자')
  await form(page).getByRole('button', { name: /^(저장|등록)$/ }).click()
  await dialog(page).getByRole('button', { name: '목록으로' }).click()
  await choose(page, () => dialog(page).getByRole('button', { name: '파일에서 불러오기' }).click(), file)
  await expect(dialog(page).getByText(/이미 있고 내용이 다릅니다/)).toBeVisible()
  await dialog(page).getByLabel('둘 다 두기').check()
  await dialog(page).getByRole('button', { name: '불러오기', exact: true }).click()
  await expect(listed(page, /고친 의자/)).toBeVisible()
  await expect(listed(page, /사진 의자/)).toBeVisible()
  const library = await storedLibrary(page)
  expect(library.map((i) => i.name).sort()).toEqual(['고친 의자', '사진 의자'])
  expect(problems).toEqual([])
})

/** 저장소에 든 이미지의 바이트와 그 그림의 크기, 몇 곳의 색 */
const storedImage = (page: Page, id: string, points: [number, number][]) => page.evaluate(async ([key, list]) => {
  const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
    const request = indexedDB.open('home-renderer')
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const get = request.result.transaction('assets').objectStore('assets').get(key.split(':')[0]!)
      get.onsuccess = () => { request.result.close(); resolve(get.result as ArrayBuffer) }
    }
  })
  const bitmap = await createImageBitmap(new Blob([bytes]))
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
  const c = canvas.getContext('2d')!
  c.drawImage(bitmap, 0, 0)
  return {
    text: new TextDecoder('latin1').decode(bytes),
    width: bitmap.width,
    height: bitmap.height,
    colors: list.map(([x, y]) => [...c.getImageData(x, y, 1, 1).data.slice(0, 3)]),
  }
}, [id, points] as const)

test('가구 사진은 위치정보를 지우고 긴 변 2048로 줄여 저장하고, 자르면 고른 자리만 남는다', async ({ page }) => {
  const problems = watch(page)
  await startExample(page)
  await page.getByRole('button', { name: '가구', exact: true }).click()
  await dialog(page).getByRole('button', { name: '새 가구 등록' }).click()
  await form(page).getByLabel('이름', { exact: true }).fill('사진 소파')
  // 4000x3000 사진의 (200,100)에서 1200x800이 빨갛다. 줄이면 0.512배다.
  const photo = await image(page, 4000, 3000, [['#f00', 200, 100, 1200, 800]], 'image/jpeg')
  // 휴대폰 사진처럼 SOI 바로 뒤에 GPS 표식이 든 EXIF(APP1)를 붙인다.
  const marker = 'GPSLatitude-37.5665-HOMEMARKER'
  const payload = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), Buffer.from(marker, 'latin1')])
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, (payload.length + 2) >> 8, (payload.length + 2) & 0xff]), payload])
  const withGps = { ...photo, buffer: Buffer.concat([photo.buffer.subarray(0, 2), app1, photo.buffer.subarray(2)]) }
  expect(withGps.buffer.toString('latin1')).toContain(marker)
  await choose(page, () => form(page).getByRole('button', { name: '사진 더하기' }).click(), withGps)
  await expect(form(page).getByRole('button', { name: '사진 1 자르기' })).toBeVisible()
  await form(page).getByRole('button', { name: /^(저장|등록)$/ }).click()
  await dialog(page).getByRole('button', { name: '목록으로' }).click()
  let [item] = await storedLibrary(page)
  const first = item!.photos[0] as unknown as { imageId: string; width: number; height: number }
  expect(first).toMatchObject({ width: 2048, height: 1536 })
  const stored = await storedImage(page, first.imageId, [])
  expect(stored.text).not.toContain(marker)
  expect(stored.text).not.toContain('Exif')
  expect([stored.width, stored.height]).toEqual([2048, 1536])

  // 줄인 사진에서 빨간 네모는 (102,51)~(717,461)이다. (100,50)에서 600x400을 자르면 왼쪽 위 모서리만 희다.
  await listed(page, /사진 소파/).click()
  await dialog(page).getByRole('button', { name: '이 가구 고치기' }).click()
  await form(page).getByRole('button', { name: '사진 1 자르기' }).click()
  const crop = page.getByRole('dialog', { name: '사진 자르기' })
  for (const [label, value] of [['왼쪽(px)', '100'], ['위(px)', '50'], ['너비(px)', '600'], ['높이(px)', '400']] as const) {
    await crop.getByLabel(label).fill(value)
  }
  await crop.getByRole('button', { name: '자르기', exact: true }).click()
  await form(page).getByRole('button', { name: /^(저장|등록)$/ }).click()
  await dialog(page).getByRole('button', { name: '목록으로' }).click()
  ;[item] = await storedLibrary(page)
  const cut = item!.photos[0] as unknown as { imageId: string; width: number; height: number }
  expect(cut).toMatchObject({ width: 600, height: 400 })
  expect(cut.imageId).not.toBe(first.imageId)
  const cropped = await storedImage(page, cut.imageId, [[0, 0], [300, 200], [599, 399]])
  expect([cropped.width, cropped.height]).toEqual([600, 400])
  // Safari는 캔버스 JPEG에 EXIF를 넣는다. 서버가 받지 않으므로 자른 사진에서도 뺀다(M3-13).
  expect(cropped.text).not.toContain('Exif')
  const [corner, middle, far] = cropped.colors as [number[], number[], number[]]
  expect(corner[1]).toBeGreaterThan(200)
  expect(middle[0]).toBeGreaterThan(200)
  expect(middle[1]).toBeLessThan(60)
  expect(far[1]).toBeLessThan(60)
  expect(problems).toEqual([])
})

test('충돌과 문 침범이 공간 문제와 따로 확인할 곳에 나오고, 누르면 고른다', async ({ page }) => {
  const problems = watch(page)
  await startExample(page)
  await register(page, '큰 장', [1500, 600, 2000], 'cabinet')
  await placeAt(page, 1300, 2200)
  await saved(page)
  await page.getByRole('button', { name: '가구', exact: true }).click()
  await listed(page, /큰 장/).click()
  await placeAt(page, 1400, 2300)
  await saved(page)
  await page.getByRole('button', { name: /확인할 곳/ }).click()
  await expect(page.getByText(/가구 배치 \d+개/)).toBeVisible()
  await page.getByRole('button', { name: /부딪힙니다/ }).first().click()
  await expect(side(page).getByRole('heading', { name: '큰 장' })).toBeVisible()
  expect(problems).toEqual([])
})

test('3D에서 고른 벽걸이 가구를 정한 높이로 놓는다', async ({ page }) => {
  const problems = watch(page)
  await startExample(page)
  await button(page, '3D').click()
  await expect(three(page)).toBeVisible()
  await register(page, '벽 선반', [800, 250, 400], 'bookshelf', 'wall')
  await dialog(page).getByRole('button', { name: '놓을 자리 고르기' }).click()
  // 벽걸이는 높이를 먼저 정한다. 기본은 가운데가 1400mm다.
  await expect(dialog(page).getByLabel('바닥에서의 높이')).toHaveValue('1200')
  await dialog(page).getByLabel('바닥에서의 높이').fill('1500')
  await dialog(page).getByLabel('바닥에서의 높이').press('Enter')
  await dialog(page).getByRole('button', { name: '놓을 자리 고르기' }).click()
  await expect(dialog(page)).toHaveCount(0)
  // 3D를 보던 채로 놓는다.
  await expect(three(page)).toBeVisible()
  const box = (await three(page).boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x - 20, y)
  await page.mouse.move(x, y, { steps: 3 })
  await page.waitForTimeout(300)
  await page.mouse.click(x, y)
  await saved(page)
  const [shelf] = placements(await storedScene(page))
  expect(shelf).toMatchObject({ name: '벽 선반', position: { elevation: 1500 } })
  await expect(side(page).getByRole('heading', { name: '벽 선반' })).toBeVisible()
  expect(problems).toEqual([])
})

test('다른 탭에서 라이브러리를 바꾸면 떠 있는 가구 창이 다시 읽는다', async ({ page, context }) => {
  const problems = watch(page)
  await startExample(page)
  await page.getByRole('button', { name: '가구', exact: true }).click()
  await expect(dialog(page).getByText('전체 0개')).toBeVisible()
  const other = await context.newPage()
  await other.goto('/')
  await other.getByRole('button', { name: /빈 집/ }).click()
  await register(other, '다른 탭 의자', [450, 500, 800], 'chair')
  await expect(listed(page, /다른 탭 의자/)).toBeVisible()
  expect(problems).toEqual([])
})

test.describe('휴대폰', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('휴대폰 크기에서 등록부터 배치까지 된다', async ({ page }) => {
    const problems = watch(page)
    await startExample(page)
    await register(page, '작은 소파', [1600, 800, 750])
    await dialog(page).getByRole('button', { name: '놓을 자리 고르기' }).click()
    await expect(dialog(page)).toHaveCount(0)
    const p = await at(page, 1300, 2200)
    await page.touchscreen.tap(p.x, p.y)
    await saved(page)
    expect(placements(await storedScene(page))[0]).toMatchObject({ name: '작은 소파' })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await shot(page, 'furniture-phone')
    expect(problems).toEqual([])
  })

  test('휴대폰에서 겹친 가구는 고른 것을 다시 누르거나 더 보기에서 아래 것을 고른다', async ({ page }) => {
    const problems = watch(page)
    await startExample(page)
    // 벽에 맞춰지지 않게 맞춤을 끄고 같은 자리에 두 개를 놓는다.
    await page.getByRole('switch', { name: '맞춤' }).uncheck()
    const placeHere = async () => {
      await dialog(page).getByRole('button', { name: '놓을 자리 고르기' }).click()
      await expect(dialog(page)).toHaveCount(0)
      // 창이 닫히며 평면도 크기가 바뀌는 동안 자리를 재면 어긋난다.
      await page.waitForTimeout(500)
      const p = await at(page, 1300, 2200)
      await page.touchscreen.tap(p.x, p.y)
      await saved(page)
    }
    await register(page, '넓은 침대', [2000, 1500, 450], 'bed')
    await placeHere()
    // 화면에서 아주 작은 가구는 브라우저가 손가락 자리를 곁의 간격 단추로 옮겨, 다시 눌러도 간격 단추가 눌린다.
    await register(page, '탁자', [1200, 1000, 400], 'table')
    await placeHere()
    const p = await at(page, 1300, 2200)
    const chosen = () => page.getByRole('status').filter({ hasText: '선택:' })
    await expect(chosen()).toHaveText('선택: 탁자')
    await page.touchscreen.tap(p.x, p.y)
    await expect(chosen()).toHaveText('선택: 넓은 침대')
    await page.touchscreen.tap(p.x, p.y)
    await expect(chosen()).toHaveText('선택: 탁자')
    await page.getByRole('button', { name: '더 보기' }).tap()
    await page.getByRole('button', { name: '겹친 것 고르기' }).tap()
    await expect(chosen()).toHaveText('선택: 넓은 침대')
    expect(problems).toEqual([])
  })
})
