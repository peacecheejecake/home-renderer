import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { button, choose, click, drawWalls, image, plan, saved, shot, side, startExample, storedHomes, storedScene, three, watch } from './support.ts'

const heic = fileURLToPath(new URL('../../floorplan/test/fixtures/quadrants.heic', import.meta.url))
const room = (page: Parameters<typeof plan>[0], name: string) => plan(page).locator('[data-label^="room:"]').filter({ hasText: name })
const selectRoom = async (page: Parameters<typeof plan>[0], name: string) => {
  const box = (await room(page, name).boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await expect(side(page).getByLabel('이름')).toHaveValue(name)
}
const undoKey = 'ControlOrMeta+z'

test('집을 여러 개 만들고 이름을 바꾸고 지우고 이어서 연다', async ({ page }) => {
  await startExample(page)
  await page.getByLabel('집 이름').fill('새 이름')
  await page.keyboard.press('Enter')
  await saved(page)
  await button(page, '내 집 목록으로').click()
  await page.getByRole('button', { name: /빈 집에서/ }).click()
  await saved(page)
  await button(page, '내 집 목록으로').click()
  await expect(page.getByRole('listitem')).toHaveCount(2)
  await expect(page.getByRole('listitem').first()).toContainText('우리 집')
  await shot(page, 'start-homes')

  await button(page, '우리 집 이름 바꾸기').click()
  await page.getByRole('dialog').getByLabel('집 이름').fill('<b>부모님 집</b>')
  await button(page, '바꾸기').click()
  await expect(page.getByText('<b>부모님 집</b>', { exact: true })).toBeVisible()
  await button(page, '<b>부모님 집</b> 지우기').click()
  await page.getByRole('dialog').getByRole('button', { name: '지우기' }).click()
  await expect(page.getByRole('listitem')).toHaveCount(1)
  expect((await storedHomes(page)).map((h) => h.title)).toEqual(['새 이름'])

  await page.getByRole('button', { name: /^새 이름/ }).first().click()
  await expect(room(page, '거실')).toBeVisible()
  await page.goBack()
  await expect(page.getByRole('heading', { name: '이어서 하기' })).toBeVisible()
})

test('실행 취소는 한 동작씩 되돌리고, 입력란에서는 글자 편집이 먼저다', async ({ page }) => {
  await startExample(page)
  await selectRoom(page, '침실')
  const name = side(page).getByLabel('이름')
  await name.fill('안방')
  await page.keyboard.press('Enter')
  await expect(room(page, '안방')).toBeVisible()
  await name.pressSequentially('abc')
  await page.keyboard.press(undoKey)
  // 글자만 되돌아가고 이미 적용한 이름은 그대로다.
  await expect(name).not.toHaveValue('안방abc')
  await expect(room(page, '안방')).toBeVisible()
  await page.keyboard.press('Escape')

  await plan(page).focus()
  await page.keyboard.press(undoKey)
  await expect(room(page, '침실')).toBeVisible()
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect(room(page, '안방')).toBeVisible()
  await button(page, '실행 취소').click()
  await expect(room(page, '침실')).toBeVisible()
  await expect(button(page, '실행 취소')).toBeDisabled()

  // 벽을 그린 뒤 되돌리면 그 벽을 고른 상태로 남지 않는다.
  await selectRoom(page, '침실')
  await side(page).getByRole('button', { name: '방 지우기' }).click()
  await expect(room(page, '침실')).toHaveCount(0)
  await page.getByRole('status').getByRole('button', { name: '실행 취소' }).click()
  await expect(room(page, '침실')).toBeVisible()
})

test('잘못된 값은 적용하지 않고 이유를 보여준다', async ({ page }) => {
  await startExample(page)
  const before = await storedScene(page)
  const height = side(page).getByLabel('천장 높이(mm)')
  for (const [text, message] of [['0', /500/], ['-5', /500|숫자/], ['1e9', /20,?000|숫자/], ['이천', /숫자/], ['', /숫자/]] as const) {
    await height.fill(text)
    await page.keyboard.press('Enter')
    await expect(side(page).getByRole('alert').filter({ hasText: message })).toBeVisible()
    await expect(height).toHaveValue(text)
  }
  await page.keyboard.press('Escape')
  await expect(height).toHaveValue(String(Object.values(before.levels)[0]!.ceilingHeight))
  expect(await storedScene(page)).toEqual(before)

  // 문의 폭을 벽보다 넓게 하면 거절한다.
  const door = Object.values(homeScene.openings).find((o) => o.kind === 'door')!
  await click(page, door.position.x, door.position.y)
  await side(page).getByLabel('폭(mm)').fill('90000')
  await page.keyboard.press('Enter')
  await expect(side(page).locator('.field-problem:not(:empty)')).toBeVisible()
  await shot(page, 'problem')
  expect((await storedScene(page)).openings).toEqual(before.openings)
})

test('HEIC와 JPEG 사진을 방에 붙이고, 보고, 지우고, 되돌린다', async ({ page }) => {
  const problems = watch(page)
  await startExample(page)
  await selectRoom(page, '거실')
  await choose(page, () => side(page).getByRole('button', { name: '사진 올리기' }).click(), heic)
  await expect(side(page).getByRole('button', { name: '거실 사진 1 크게 보기' }).locator('img')).toBeVisible({ timeout: 30_000 })
  const jpeg = await image(page, 3000, 1500, [['#336699', 0, 0, 3000, 1500]], 'image/jpeg')
  const broken = { name: '깨진 사진.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('<script>') }
  await choose(page, () => side(page).getByRole('button', { name: '사진 올리기' }).click(), [jpeg, broken, jpeg])
  await expect(side(page).getByRole('button', { name: /크게 보기/ })).toHaveCount(3)
  await expect(page.getByText(/깨진 사진\.jpg/)).toBeVisible()
  await button(page, '실행 취소').click()
  await expect(side(page).getByRole('button', { name: /크게 보기/ })).toHaveCount(1)
  await button(page, '다시 실행').click()
  await saved(page)
  const photos = Object.values((await storedScene(page)).photos)
  expect(photos).toHaveLength(3)
  expect(photos.some((p) => p.width === 2048 && p.height === 1024)).toBe(true)

  await side(page).getByRole('button', { name: '거실 사진 1 크게 보기' }).click()
  const viewer = page.getByRole('dialog')
  await expect(viewer.getByRole('img')).toBeVisible()
  await shot(page, 'photo')
  await viewer.getByRole('button', { name: '다음' }).click()
  await viewer.getByRole('button', { name: '사진 지우기' }).click()
  await expect(viewer).toContainText('/2')
  await viewer.getByRole('button', { name: '닫기', exact: true }).click()
  await page.getByRole('status').getByRole('button', { name: '실행 취소' }).click()
  await expect(side(page).getByRole('button', { name: /크게 보기/ })).toHaveCount(3)
  await page.reload()
  await selectRoom(page, '거실')
  await expect(side(page).locator('.photo-grid img')).toHaveCount(3)
  expect(problems).toEqual([])
})

test('다른 탭에서 고치면 저장을 멈추고, 고르기 전까지 편집을 잃지 않는다', async ({ page, context }) => {
  await startExample(page)
  const other = await context.newPage()
  await other.goto(page.url())
  await expect(plan(other)).toBeVisible()
  const ceiling = (p: typeof page) => side(p).getByLabel('천장 높이(mm)')
  await ceiling(page).fill('2500')
  await page.keyboard.press('Enter')
  await saved(page)
  await ceiling(other).fill('2700')
  await other.keyboard.press('Enter')
  const dialog = other.getByRole('dialog')
  await expect(dialog).toContainText('다른 탭에서 이 집을 고쳤습니다')
  await shot(other, 'conflict')
  expect(Object.values((await storedScene(page)).levels)[0]!.ceilingHeight).toBe(2500)
  await dialog.getByRole('button', { name: /나중에/ }).click()
  await expect(ceiling(other)).toHaveValue('2700')
  await button(other, '고르기').click()
  await dialog.getByRole('button', { name: /둘 다 남기기/ }).click()
  await saved(other)
  const heights = (await storedHomes(other)).map((h) => Object.values(h.scene.levels)[0]!.ceilingHeight).sort()
  expect(heights).toEqual([2500, 2700])
  // 새 집에서 계속 편집하고 저장한다.
  await ceiling(other).fill('2800')
  await other.keyboard.press('Enter')
  await saved(other)
  await expect.poll(async () => Object.values((await storedScene(other)).levels)[0]!.ceilingHeight).toBe(2800)
})

test('저장하지 못하면 알리고, 떠나기 전에 묻고, 다시 저장할 수 있다', async ({ page }) => {
  await page.addInitScript(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args) {
      if ((window as { full?: boolean }).full) throw new DOMException('가득 참', 'QuotaExceededError')
      return put.apply(this, args as [unknown])
    }
  })
  await startExample(page)
  await page.evaluate(() => { (window as { full?: boolean }).full = true })
  await side(page).getByLabel('천장 높이(mm)').fill('2500')
  await page.keyboard.press('Enter')
  await expect(page.locator('.notice')).toContainText(/저장하지 못했습니다.*공간/)
  await expect(page.locator('.save')).toHaveText('저장 안 됨')
  await shot(page, 'save-failed')
  await button(page, '내 집 목록으로').click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await button(page, '계속 편집').click()
  await expect(side(page).getByLabel('천장 높이(mm)')).toHaveValue('2500')
  await page.evaluate(() => { (window as { full?: boolean }).full = false })
  await button(page, '다시 저장').click()
  await saved(page)
  expect(Object.values((await storedScene(page)).levels)[0]!.ceilingHeight).toBe(2500)

  // 창을 닫으려 하면 한 번 더 저장해 보므로, 저장할 수 없는 상태로 둔 채 묻는지 본다.
  await page.evaluate(() => { (window as { full?: boolean }).full = true })
  await side(page).getByLabel('천장 높이(mm)').fill('2600')
  await page.keyboard.press('Enter')
  await expect(page.locator('.save')).toHaveText('저장 안 됨')
  const asked = page.waitForEvent('dialog')
  await page.close({ runBeforeUnload: true })
  const dialog = await asked
  expect(dialog.type()).toBe('beforeunload')
  await dialog.dismiss()
  await expect(side(page).getByLabel('천장 높이(mm)')).toHaveValue('2600')
})

test('백업 파일 하나로 내보내고 저장소가 빈 브라우저에서 이미지까지 불러온다', async ({ page, browser }) => {
  await startExample(page)
  await selectRoom(page, '거실')
  await choose(page, () => side(page).getByRole('button', { name: '사진 올리기' }).click(), await image(page, 300, 200, [['#aa3311', 0, 0, 300, 200]]))
  await expect(side(page).locator('.photo-grid img')).toBeVisible()
  await saved(page)
  const waiting = page.waitForEvent('download')
  await button(page, '메뉴').click()
  await button(page, '백업 파일로 내보내기').click()
  const download = await waiting
  // WebKit은 한글 자모를 풀어서 준다.
  expect(download.suggestedFilename().normalize('NFC')).toMatch(/^예시 집-\d{4}-\d\d-\d\d\.homebackup$/)
  const bytes = await readFile(await download.path())

  const context = await browser.newContext()
  const fresh = await context.newPage()
  const problems = watch(fresh)
  await fresh.goto('/')
  const damaged = Buffer.from(bytes)
  damaged[damaged.length - 20]! ^= 1
  const open = () => button(fresh, '백업 파일 불러오기').click()
  for (const buffer of [damaged, bytes.subarray(0, 100), Buffer.from('{}'), Buffer.alloc(0)]) {
    await choose(fresh, open, { name: 'a.homebackup', mimeType: '', buffer })
    await expect(fresh.locator('.toast[data-error]').last()).toBeVisible()
    await expect(button(fresh, '백업 파일 불러오기')).toBeEnabled()
    expect(await storedHomes(fresh)).toEqual([])
  }
  await choose(fresh, open, { name: 'a.homebackup', mimeType: '', buffer: bytes })
  await selectRoom(fresh, '거실')
  await expect(side(fresh).locator('.photo-grid img')).toBeVisible()
  expect(await storedScene(fresh)).toMatchObject({ walls: (await storedScene(page)).walls })
  expect(problems).toEqual([])
  await context.close()
})

test('장면의 문제를 보여주고 누르면 그 요소를 고른다', async ({ page }) => {
  await startExample(page)
  await button(page, '선택').focus()
  // 바깥 벽을 지우면 방이 열린다.
  const outer = Object.values(homeScene.walls)[0]!
  const ends = [outer.start, outer.end]
  await click(page, ends[0]!.x * 0.85 + ends[1]!.x * 0.15, ends[0]!.y * 0.85 + ends[1]!.y * 0.15)
  await side(page).getByRole('button', { name: '벽 지우기' }).click()
  const issues = page.getByRole('button', { name: /확인할 곳 \d+개/ })
  await issues.click()
  await shot(page, 'issues')
  await page.getByRole('button', { name: /^문제: 거실/ }).click()
  await expect(side(page).getByLabel('이름')).toHaveValue('거실')
})

test('선택은 평면도, 3D, 미니맵에서 같고, 미니맵을 누르면 그곳으로 걸어 들어간다', async ({ page }) => {
  await startExample(page)
  await button(page, '나란히').click()
  await expect(three(page)).toBeVisible()
  await selectRoom(page, '침실')
  const map = page.getByRole('group', { name: '미니맵' })
  const target = map.locator('[data-label^="room:"]').filter({ hasText: '거실' })
  const box = (await target.boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await expect(button(page, '걷기')).toHaveAttribute('aria-pressed', 'true')
  await page.waitForTimeout(400)
  await shot(page, '3d-minimap')
  // 3D에서 누른 요소가 평면도와 속성에도 나타난다.
  await side(page).getByRole('button', { name: '방 지우기' }).waitFor()
  const view = (await three(page).boundingBox())!
  await page.mouse.click(view.x + view.width * 0.35, view.y + view.height * 0.4)
  await expect(side(page).getByRole('heading', { level: 2 })).not.toHaveText('침실')
})

test('키보드만으로 벽을 그리고 되돌리고 고치고 3D에서 걷는다', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: /빈 집에서/ }).focus()
  await page.keyboard.press('Enter')
  await saved(page)
  await button(page, '벽').focus()
  await page.keyboard.press('Space')
  await plan(page).focus()
  for (const key of ['Enter', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'Enter', 'Escape']) await page.keyboard.press(key)
  await expect.poll(async () => Object.keys((await storedScene(page)).walls).length).toBeGreaterThan(0)
  await page.keyboard.press(undoKey)
  await expect.poll(async () => Object.keys((await storedScene(page)).walls).length).toBe(0)
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await button(page, '3D').focus()
  await page.keyboard.press('Enter')
  await button(page, '걷기').focus()
  await page.keyboard.press('Enter')
  await expect(button(page, '걷기')).toHaveAttribute('aria-pressed', 'true')
})

test('3D와 평면도 변환 코드는 쓸 때 불러오고, 라이선스를 앱 안에서 본다', async ({ page }) => {
  const loaded: string[] = []
  page.on('response', (r) => loaded.push(r.url()))
  await startExample(page)
  expect(loaded.filter((u) => /ThreePane|libheif|pdf|Upload|licenses/.test(u))).toEqual([])
  await button(page, '3D').click()
  await expect(three(page)).toBeVisible()
  expect(loaded.some((u) => /ThreePane/.test(u))).toBe(true)
  await button(page, '메뉴').click()
  await button(page, '오픈소스 라이선스').click()
  const item = page.getByRole('dialog').getByRole('listitem').filter({ hasText: 'libheif-js' })
  await item.locator('summary').click()
  await expect(item).toContainText('GNU LESSER GENERAL PUBLIC LICENSE')
  await expect(item).toContainText('https://github.com/')
  await shot(page, 'licenses')
  for (const name of ['three', 'react', 'pdfjs-dist', '@react-three/fiber']) {
    await expect(page.getByRole('dialog').locator('summary').filter({ hasText: new RegExp(`^${name} ?\\d`) })).toHaveCount(1)
  }
})

test('PDF 평면도를 올리고 원본과 같은지 보라고 알린다', async ({ page }) => {
  const problems = watch(page)
  const stream = '100 100 400 300 re S'
  const objects = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>', '<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 500]/Contents 4 0 R/Resources<<>>>>', `<</Length ${stream.length}>>stream\n${stream}\nendstream`]
  let pdf = '%PDF-1.4\n'
  const offsets = objects.map((body, i) => { const at = pdf.length; pdf += `${i + 1} 0 obj\n${body}\nendobj\n`; return at })
  const xref = pdf.length
  pdf += `xref\n0 5\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size 5/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`
  await page.goto('/')
  await choose(page, () => page.getByRole('button', { name: /평면도로 시작/ }).click(), { name: 'plan.pdf', mimeType: 'application/pdf', buffer: Buffer.from(pdf) })
  await expect(button(page, '적용')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByRole('dialog')).toContainText(/PDF.*원본/)
  await button(page, '적용').click()
  await expect(plan(page).locator('image')).toBeVisible()
  // 빈 집의 벽 그리기도 그림 위에서 이어진다.
  await side(page).getByRole('button', { name: '건너뛰기' }).click()
  await button(page, '벽').click()
  await drawWalls(page, [1000, 1000], [4000, 1000])
  await page.keyboard.press('Escape')
  await saved(page)
  expect(Object.keys((await storedScene(page)).walls)).toHaveLength(1)
  expect(problems).toEqual([])
})
