import { expect, test, type Page } from '@playwright/test'
import { button, choose, failWrites, image, plan, planImage, saved, setFull, side, startExample, storedHomes, storedScene, watch } from './support.ts'

/** 파일 내용을 읽는 일을 붙잡아 둔다. 올리기와 불러오기가 끝나는 때를 시험이 정한다. */
async function gate(page: Page) {
  await page.addInitScript(() => {
    const state = window as unknown as { held: boolean; release(): void; waiting: number }
    let open = () => {}
    let wait = Promise.resolve()
    state.waiting = 0
    Object.defineProperty(state, 'held', { set: (held: boolean) => { if (held) wait = new Promise((resolve) => { open = resolve }); else open() } })
    const read = Blob.prototype.arrayBuffer
    Blob.prototype.arrayBuffer = async function () {
      state.waiting += 1
      await wait
      return read.call(this)
    }
  })
  const set = (held: boolean) => page.evaluate((h) => { (window as unknown as { held: boolean }).held = h }, held)
  return {
    hold: () => set(true),
    release: () => set(false),
    /** 지금 붙잡힌 것만 보내고, 그다음에 읽는 것을 다시 붙잡는다. */
    step: () => page.evaluate(() => {
      const state = window as unknown as { held: boolean; waiting: number }
      state.waiting = 0
      state.held = false
      state.held = true
    }),
    reached: () => expect.poll(() => page.evaluate(() => (window as unknown as { waiting: number }).waiting)).toBeGreaterThan(0),
  }
}
const selectLiving = async (page: Page) => {
  const box = (await plan(page).locator('[data-label^="room:"]').filter({ hasText: '거실' }).boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
}
const photo = (page: Page) => image(page, 40, 30, [['#336699', 0, 0, 40, 30]])
const ceiling = (page: Page) => side(page).getByLabel('천장 높이(mm)')

async function startUpload(page: Page) {
  const files = await gate(page)
  await startExample(page)
  await selectLiving(page)
  const data = await photo(page)
  await files.hold()
  await choose(page, () => side(page).getByRole('button', { name: '사진 올리기' }).click(), [data, data])
  await files.reached()
  return files
}

test('사진을 올리는 중에 나가려 하면 묻고, 기다리면 사진이 남는다', async ({ page }) => {
  const files = await startUpload(page)
  await button(page, '내 집 목록으로').click()
  await expect(page.getByRole('dialog')).toContainText('아직 올리는 중입니다')
  await button(page, '계속 편집').click()
  await files.release()
  await expect(side(page).getByRole('button', { name: /크게 보기/ })).toHaveCount(2)
  await button(page, '내 집 목록으로').click()
  await expect(page.getByRole('heading', { name: '이어서 하기' })).toBeVisible()
  expect(Object.keys((await storedHomes(page))[0]!.scene.photos)).toHaveLength(2)
})

test('올리는 중에 나가 같은 집을 다시 열고 고쳐도 충돌하지 않고, 붙지 않은 사진을 알린다', async ({ page }) => {
  const problems = watch(page)
  const files = await startUpload(page)
  await page.goBack()
  await button(page, '그만두고 나가기').click()
  await page.getByRole('button', { name: /^예시 집 ?방 \d+개/ }).first().click()
  await ceiling(page).fill('2555')
  await page.keyboard.press('Enter')
  await files.release()
  await expect(page.getByText(/사진을 붙이지 못했습니다/)).toBeVisible()
  await saved(page)
  await ceiling(page).fill('2556')
  await page.keyboard.press('Enter')
  await saved(page)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const scene = await storedScene(page)
  expect(Object.values(scene.levels)[0]!.ceilingHeight).toBe(2556)
  expect(Object.keys(scene.photos)).toHaveLength(0)
  expect(problems).toEqual([])
})

test('올리는 중에 나가 그 집을 지워도 되살아나지 않는다', async ({ page }) => {
  const files = await startUpload(page)
  await button(page, '내 집 목록으로').click()
  await button(page, '그만두고 나가기').click()
  await button(page, '예시 집 지우기').click()
  await page.getByRole('dialog').getByRole('button', { name: '지우기' }).click()
  await expect(page.getByRole('listitem')).toHaveCount(0)
  await files.release()
  await expect(page.getByText(/사진을 붙이지 못했습니다/)).toBeVisible()
  await page.waitForTimeout(800)
  expect(await storedHomes(page)).toEqual([])
})

test('올리는 중에 방을 지우면 사진을 붙이지 않고 알린다', async ({ page }) => {
  const files = await startUpload(page)
  await side(page).getByRole('button', { name: '방 지우기' }).click()
  await files.release()
  await expect(page.getByText(/방이 지워져 붙이지 못했습니다/)).toBeVisible()
  await saved(page)
  expect(Object.keys((await storedScene(page)).photos)).toHaveLength(0)
})

test('평면도를 저장하는 중에 뒤로 가도 닫힌 집을 고치지 않는다', async ({ page }) => {
  const files = await gate(page)
  await startExample(page)
  const before = await storedScene(page)
  await button(page, '평면도 그림').click()
  await choose(page, () => button(page, '평면도 올리기').click(), await planImage(page))
  await expect(button(page, '적용')).toBeVisible()
  await files.hold()
  await page.evaluate(() => { (window as unknown as { waiting: number }).waiting = 0 })
  await button(page, '적용').click()
  // 처음 읽는 것은 다듬는 화면이 결과를 만들 때고, 그다음이 앱이 저장할 때다.
  await files.reached()
  await files.step()
  await files.reached()
  await page.goBack()
  await button(page, '그만두고 나가기').click()
  await page.getByRole('button', { name: /^예시 집 ?방 \d+개/ }).first().click()
  await expect(ceiling(page)).toBeVisible()
  await files.release()
  await expect(page.getByText(/평면도를 올리지 못했습니다/)).toBeVisible()
  await ceiling(page).fill('2555')
  await page.keyboard.press('Enter')
  await saved(page)
  expect((await storedScene(page)).walls).toEqual(before.walls)
  expect(Object.values((await storedScene(page)).levels)[0]!.underlay).toBeUndefined()
})

test('백업을 불러오는 중에 다른 집을 열면 보던 화면을 바꾸지 않는다', async ({ page }) => {
  const files = await gate(page)
  await startExample(page)
  const waiting = page.waitForEvent('download')
  await button(page, '메뉴').click()
  await button(page, '백업 파일로 내보내기').click()
  const path = await (await waiting).path()
  await button(page, '내 집 목록으로').click()
  await files.hold()
  await choose(page, () => button(page, '백업 파일 불러오기').click(), path)
  await page.getByRole('button', { name: /^예시 집 ?방 \d+개/ }).first().click()
  await expect(ceiling(page)).toBeVisible()
  const url = page.url()
  await files.release()
  await expect(page.getByText(/내 집 목록에서 열 수 있습니다/)).toBeVisible()
  expect(page.url()).toBe(url)
  await button(page, '내 집 목록으로').click()
  await expect(page.getByRole('listitem')).toHaveCount(2)
})

test('사진을 크게 보는 창에서 지운 사진을 그 자리에서 되돌린다', async ({ page }) => {
  await startExample(page)
  await selectLiving(page)
  const data = await photo(page)
  await choose(page, () => side(page).getByRole('button', { name: '사진 올리기' }).click(), [data, data])
  await side(page).getByRole('button', { name: '거실 사진 1 크게 보기' }).click()
  const viewer = page.getByRole('dialog')
  await viewer.getByRole('button', { name: '사진 지우기' }).click()
  await expect(viewer).toContainText('1/1')
  await button(page, '실행 취소').last().click()
  await expect(viewer).toContainText('/2')
  await viewer.getByRole('button', { name: '사진 지우기' }).click()
  await button(page, '알림 닫기').click()
  await expect(button(page, '알림 닫기')).toHaveCount(0)
})

test('본문이 깨진 집이 있어도 다른 집은 그대로 보이고, 깨진 집은 지울 수 있다', async ({ page }) => {
  await startExample(page)
  await page.evaluate(() => new Promise<void>((resolve) => {
    const request = indexedDB.open('home-renderer')
    request.onsuccess = () => {
      const tx = request.result.transaction(['documentInfo', 'documentBody'], 'readwrite')
      const info = tx.objectStore('documentInfo').getAll()
      info.onsuccess = () => {
        tx.objectStore('documentInfo').put({ ...info.result[0], name: 'home:broken' })
        tx.objectStore('documentBody').put('{bad', 'home:broken')
      }
      tx.oncomplete = () => { request.result.close(); resolve() }
    }
  }))
  await button(page, '내 집 목록으로').click()
  await expect(page.getByRole('listitem')).toHaveCount(2)
  await expect(page.getByRole('button', { name: /^예시 집 ?방 \d+개/ }).first()).toBeEnabled()
  await button(page, '열 수 없는 집 지우기').click()
  await page.getByRole('dialog').getByRole('button', { name: '지우기' }).click()
  await expect(page.getByRole('listitem')).toHaveCount(1)
})

test('마지막 사진을 지워 창이 닫혀도 알림이 보이고 되돌릴 수 있다', async ({ page }) => {
  const problems = watch(page)
  await startExample(page)
  await selectLiving(page)
  await choose(page, () => side(page).getByRole('button', { name: '사진 올리기' }).click(), await photo(page))
  await side(page).getByRole('button', { name: '거실 사진 1 크게 보기' }).click()
  await page.getByRole('dialog').getByRole('button', { name: '사진 지우기' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.getByRole('status').getByRole('button', { name: '실행 취소' }).click()
  await expect(side(page).getByRole('button', { name: /크게 보기/ })).toHaveCount(1)
  expect(problems).toEqual([])
})

test('창이 닫히며 실패를 알려도 화면이 남는다', async ({ page }) => {
  await failWrites(page)
  const problems = watch(page)
  await startExample(page)
  await button(page, '내 집 목록으로').click()
  await setFull(page, true)
  await button(page, '예시 집 이름 바꾸기').click()
  await page.getByRole('dialog').getByLabel('집 이름').fill('새 이름')
  await button(page, '바꾸기').click()
  await expect(page.getByText(/저장 공간이 부족합니다/)).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await button(page, '알림 닫기').click()
  await button(page, '예시 집 지우기').click()
  await page.getByRole('dialog').getByRole('button', { name: '지우기' }).click()
  await expect(page.getByText(/저장 공간이 부족합니다/)).toBeVisible()
  await expect(page.getByRole('listitem')).toHaveCount(1)
  expect(problems).toEqual([])
})
