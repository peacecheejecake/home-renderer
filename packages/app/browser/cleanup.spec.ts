import { chromium, expect, test, type Download, type Page } from '@playwright/test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { button, choose, failWrites, image, plan, planImage, saved, setFull, shot, side, startExample, storedHomes, storedScene, watch } from './support.ts'

const DB = 'home-renderer'
/** 저장소에 실제로 남은 이미지의 해시 */
const storedImages = (page: Page): Promise<string[]> => page.evaluate((name) => new Promise<string[]>((resolve, reject) => {
  const request = indexedDB.open(name)
  request.onerror = () => reject(request.error)
  request.onsuccess = () => {
    const keys = request.result.transaction('assets').objectStore('assets').getAllKeys()
    keys.onsuccess = () => { request.result.close(); resolve(keys.result as string[]) }
  }
}), DB)
const expectImages = (page: Page, count: number) => expect.poll(async () => (await storedImages(page)).length, { timeout: 10_000 }).toBe(count)
/** 정리할 틈을 충분히 준 뒤에도 남아 있는지 본다. */
const expectKept = async (page: Page, count: number) => {
  await page.waitForTimeout(700)
  expect(await storedImages(page)).toHaveLength(count)
}

const selectLiving = async (page: Page) => {
  const box = (await plan(page).locator('[data-label^="room:"]').filter({ hasText: '거실' }).boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
}
const photoFile = (page: Page, color = '#336699') => image(page, 40, 30, [[color, 0, 0, 40, 30]])
const photos = (page: Page) => side(page).getByRole('button', { name: /크게 보기/ })
async function addPhoto(page: Page, count: number, color?: string) {
  await choose(page, () => side(page).getByRole('button', { name: '사진 올리기' }).click(), await photoFile(page, color))
  await expect(photos(page)).toHaveCount(count)
  await saved(page)
}
async function startWithPhoto(page: Page) {
  await startExample(page)
  await selectLiving(page)
  await addPhoto(page, 1)
}
async function removePhoto(page: Page) {
  await photos(page).first().click()
  await page.getByRole('dialog').getByRole('button', { name: '사진 지우기' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await saved(page)
}
const leave = async (page: Page) => {
  await button(page, '내 집 목록으로').click()
  await expect(page.getByRole('heading', { name: '이어서 하기' })).toBeVisible()
}
const deleteHome = async (page: Page, name: string) => {
  await button(page, `${name} 지우기`).click()
  await page.getByRole('dialog').getByRole('button', { name: '지우기' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
}

test('지운 사진은 되돌릴 수 있는 동안 남고, 집에서 나오면 기기에서 지워진다', async ({ page }) => {
  const problems = watch(page)
  await startWithPhoto(page)
  await removePhoto(page)
  await expectKept(page, 1)
  await button(page, '실행 취소').first().click()
  await expect(side(page).locator('.photo-grid img')).toBeVisible()
  await button(page, '다시 실행').click()
  await saved(page)
  await leave(page)
  await expectImages(page, 0)
  await expect(page.getByText('이 기기에 저장된 이미지가 없습니다.')).toBeVisible()
  expect(problems).toEqual([])
})

test('지운 사진을 되돌린 채 나오면 남고, 다시 열어도 보인다', async ({ page }) => {
  await startWithPhoto(page)
  await removePhoto(page)
  await button(page, '실행 취소').first().click()
  await leave(page)
  await expect(page.getByText(/저장된 이미지: 1장, 1KB/)).toBeVisible()
  await shot(page, 'start-images')
  await expectKept(page, 1)
  await page.getByRole('button', { name: /^예시 집 ?방 \d+개/ }).first().click()
  await selectLiving(page)
  await expect(side(page).locator('.photo-grid img')).toBeVisible()
})

test('사진을 지우고 새로 고치면 되돌릴 수 없으므로 지워진다', async ({ page }) => {
  await startWithPhoto(page)
  await removePhoto(page)
  await page.reload()
  await expect(plan(page)).toBeVisible()
  await expectImages(page, 0)
})

test('집을 지우면 사진과 평면도가 지워지고, 다른 집이 쓰는 이미지는 남는다', async ({ page }) => {
  await page.goto('/')
  await choose(page, () => page.getByRole('button', { name: /평면도로 시작/ }).click(), await planImage(page))
  await button(page, '적용').click()
  await expect(plan(page).locator('image')).toBeVisible()
  await saved(page)
  await leave(page)
  await page.getByRole('button', { name: /예시 집 둘러보기/ }).click()
  await selectLiving(page)
  await addPhoto(page, 1)
  await leave(page)
  await page.getByRole('button', { name: /예시 집 둘러보기/ }).click()
  await selectLiving(page)
  await addPhoto(page, 1)
  await leave(page)
  await expectImages(page, 2)
  await button(page, '우리 집 지우기').click()
  await expect(page.getByRole('dialog')).toContainText('이 집에서만 쓰던 사진과 평면도 파일도 이 기기에서 지웁니다')
  await shot(page, 'delete-home')
  await page.getByRole('dialog').getByRole('button', { name: '지우기' }).click()
  await expectImages(page, 1)
  await deleteHome(page, '예시 집')
  await expectKept(page, 1)
  await deleteHome(page, '예시 집 2')
  await expectImages(page, 0)
  expect(await storedHomes(page)).toEqual([])
})

test('다른 탭이 열어 둔 집의 이미지는 그 탭이 나올 때까지 남는다', async ({ page, context }) => {
  await startWithPhoto(page)
  const other = await context.newPage()
  await other.goto('/')
  await expect(other.getByText(/저장된 이미지: 1장/)).toBeVisible()
  // 한 탭이 사진을 지워 저장했지만 되돌릴 수 있다.
  await removePhoto(page)
  await other.reload()
  await expect(other.getByText(/다른 창에서 열어 둔 집이 쓰는 이미지는/)).toBeVisible()
  await expectKept(other, 1)
  // 집까지 지워도 연 탭에서 되살릴 수 있다.
  await deleteHome(other, '예시 집')
  await expectKept(other, 1)
  await button(page, '실행 취소').first().click()
  await page.getByRole('dialog').getByRole('button', { name: /이 창의 내용으로 다시 만들기/ }).click()
  await saved(page)
  await leave(page)
  await expectKept(other, 1)
  await other.evaluate(() => window.dispatchEvent(new Event('focus')))
  await deleteHome(other, '예시 집')
  await expectImages(other, 0)
})

test('탭을 닫으면 남아 있던 이미지를 다른 탭이 정리한다', async ({ page, context }) => {
  await startWithPhoto(page)
  await removePhoto(page)
  const other = await context.newPage()
  await other.goto('/')
  await expectKept(other, 1)
  await page.close()
  await other.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expectImages(other, 0)
})

test('집에서 나올 때마다 빠짐없이 정리한다', async ({ page }) => {
  // 잠금을 놓은 것이 정리하기 전에 브라우저에 전해지지 않으면 가끔 남는다.
  await startExample(page)
  for (let i = 0; i < 8; i++) {
    await selectLiving(page)
    await addPhoto(page, 1, `#0000${i}0`)
    await removePhoto(page)
    await leave(page)
    await expectImages(page, 0)
    await page.getByRole('button', { name: /^예시 집 ?방 \d+개/ }).first().click()
    await expect(plan(page)).toBeVisible()
  }
})

test('정리하다 실패하거나 도중에 새로 고쳐도 집은 그대로고 다음에 정리한다', async ({ page }) => {
  await failWrites(page)
  await startWithPhoto(page)
  await removePhoto(page)
  const before = await storedScene(page)
  // 이미지를 지우는 일만 실패시킨다.
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.delete
    IDBObjectStore.prototype.delete = function (key) {
      if (this.name === 'assets') throw new DOMException('x', 'UnknownError')
      return original.call(this, key)
    }
  })
  await leave(page)
  await expect(page.getByText(/쓰지 않는 이미지를 정리하지 못했습니다/)).toBeVisible()
  await expectKept(page, 1)
  expect((await storedHomes(page))[0]!.scene).toEqual(before)
  // 지우는 요청을 보낸 바로 그때 화면이 사라진다.
  await page.addInitScript(() => {
    if (sessionStorage.getItem('cut')) return
    const original = IDBObjectStore.prototype.delete
    IDBObjectStore.prototype.delete = function (key) {
      const request = original.call(this, key)
      if (this.name === 'assets') {
        sessionStorage.setItem('cut', '1')
        location.reload()
      }
      return request
    }
  })
  await page.reload()
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('cut')).catch(() => null)).toBe('1')
  await expect(page.getByRole('heading', { name: '이어서 하기' })).toBeVisible()
  await expectImages(page, 0)
  expect((await storedHomes(page))[0]!.scene).toEqual(before)
})

test('열 수 없는 집이 있으면 지우지 않고 이유를 알리며, 그 집을 지우면 정리한다', async ({ page }) => {
  await startWithPhoto(page)
  await removePhoto(page)
  await page.evaluate((name) => new Promise<void>((resolve) => {
    const request = indexedDB.open(name)
    request.onsuccess = () => {
      const tx = request.result.transaction(['documentInfo', 'documentBody'], 'readwrite')
      tx.objectStore('documentInfo').put({ name: 'home:broken', revision: 'x', updatedAt: 1 })
      tx.objectStore('documentBody').put('{bad', 'home:broken')
      tx.oncomplete = () => { request.result.close(); resolve() }
    }
  }), DB)
  await leave(page)
  await expect(page.getByText(/열 수 없는 집이 어떤 이미지를 쓰는지 알 수 없어/)).toBeVisible()
  await shot(page, 'start-damaged')
  await expectKept(page, 1)
  await deleteHome(page, '열 수 없는 집')
  await expectImages(page, 0)
})

test('이전 버전이 남긴 이미지를 정리하고, 집이 쓰는 이미지는 용량까지 그대로 보인다', async ({ page }) => {
  await startWithPhoto(page)
  const { name, title, scene } = (await storedHomes(page))[0]!
  const body = { format: 1, title, scene }
  // 앱이 없는 같은 주소에서 이전 버전의 저장소를 만든다.
  await page.route('**/blank', (route) => route.fulfill({ contentType: 'text/html', body: '' }))
  await page.goto('/blank')
  await page.evaluate(([db, home, text]) => new Promise<void>((resolve, reject) => {
    const read = indexedDB.open(db)
    read.onsuccess = () => {
      const all = read.result.transaction('assets').objectStore('assets')
      const keys = all.getAllKeys()
      const values = all.getAll()
      values.onsuccess = () => {
        read.result.close()
        indexedDB.deleteDatabase(db).onsuccess = () => {
          const old = indexedDB.open(db, 1)
          old.onupgradeneeded = () => {
            old.result.createObjectStore('assets')
            old.result.createObjectStore('documentInfo', { keyPath: 'name' })
            old.result.createObjectStore('documentBody')
          }
          old.onerror = () => reject(old.error)
          old.onsuccess = () => {
            const tx = old.result.transaction(['assets', 'documentInfo', 'documentBody'], 'readwrite')
            keys.result.forEach((key, i) => tx.objectStore('assets').put(values.result[i], key))
            for (let i = 0; i < 5; i++) tx.objectStore('assets').put(new ArrayBuffer(100_000), `leftover${i}`)
            tx.objectStore('documentInfo').put({ name: home, revision: 'old', updatedAt: 1 })
            tx.objectStore('documentBody').put(text, home)
            tx.oncomplete = () => { old.result.close(); resolve() }
          }
        }
      }
    }
  }), [DB, name, JSON.stringify(body)] as const)
  await page.goto('/')
  await expectImages(page, 1)
  await expect(page.getByText(/저장된 이미지: 1장, 1KB/)).toBeVisible()
  await page.getByRole('button', { name: /^예시 집 ?방 \d+개/ }).first().click()
  await selectLiving(page)
  await expect(side(page).locator('.photo-grid img')).toBeVisible()
})

test('다른 탭을 확인할 수 없는 환경에서는 지우지 않고 그대로 알린다', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(Navigator.prototype, 'locks', { value: undefined }))
  await startWithPhoto(page)
  await removePhoto(page)
  await leave(page)
  await expect(page.getByText(/다른 창이 쓰는 이미지인지 확인할 수 없어/)).toBeVisible()
  await expectKept(page, 1)
  await button(page, '예시 집 지우기').click()
  await expect(page.getByRole('dialog')).toContainText('브라우저 설정에서 이 사이트의 데이터를 지우세요')
})

test('저장 공간이 차면 할 수 있는 일을 사실대로 안내한다', async ({ page }) => {
  await failWrites(page)
  await startExample(page)
  await setFull(page, true)
  await side(page).getByLabel('천장 높이(mm)').fill('2500')
  await page.keyboard.press('Enter')
  await expect(page.locator('.notice')).toContainText('이 앱의 이미지가 쓰는 용량과 정리 상태는 내 집 목록의 아래쪽에서')
  await expect(page.locator('.notice')).not.toContainText('공간은 늘지 않습니다')
})

test.describe('백업을 만드는 중에 집에서 나가도 사진이 모두 들어간다', () => {
  /** 이미지 바이트를 읽는 일을 붙잡아, 첫 장만 저장소에서 꺼낸 채로 멈춘다. */
  const holdBackup = async (page: Page) => {
    await page.evaluate(() => {
      const state = window as unknown as { reading: boolean; go(): void }
      const wait = new Promise<void>((resolve) => { state.go = resolve })
      const read = Blob.prototype.arrayBuffer
      Blob.prototype.arrayBuffer = async function () {
        state.reading = true
        await wait
        return read.call(this)
      }
    })
    return {
      reached: () => expect.poll(() => page.evaluate(() => (window as unknown as { reading?: boolean }).reading)).toBe(true),
      go: () => page.evaluate(() => (window as unknown as { go(): void }).go()),
    }
  }
  const startWithTwo = async (page: Page) => {
    await startWithPhoto(page)
    await addPhoto(page, 2, '#aa3311')
  }
  const expectBoth = async (page: Page, download: Promise<Download>) => {
    const text = (await readFile(await (await download).path())).toString('latin1')
    expect(text.match(/"roomId"/g)).toHaveLength(2)
    expect(text.match(/"crc"/g)).toHaveLength(2)
    await expect(page.getByText('백업 파일을 만들었습니다.', { exact: true })).toBeVisible()
  }

  test('나가서 그 집을 지운다', async ({ page }) => {
    await startWithTwo(page)
    const backup = await holdBackup(page)
    const download = page.waitForEvent('download')
    await button(page, '메뉴').click()
    await button(page, '백업 파일로 내보내기').click()
    await backup.reached()
    await leave(page)
    await deleteHome(page, '예시 집')
    await page.waitForTimeout(700)
    await backup.go()
    await expectBoth(page, download)
    // 다 만든 뒤에는 남기지 않는다.
    await expectImages(page, 0)
  })

  test('다른 탭이 지운 집을 저장하지 않고 나간다', async ({ page, context }) => {
    await startWithTwo(page)
    const other = await context.newPage()
    await other.goto('/')
    await deleteHome(other, '예시 집')
    await side(page).getByLabel('이름').fill('큰방')
    await page.keyboard.press('Enter')
    await page.getByRole('dialog').getByRole('button', { name: /나중에/ }).click()
    await button(page, '내 집 목록으로').click()
    const backup = await holdBackup(page)
    const download = page.waitForEvent('download')
    await button(page, '백업 파일로 내보내기').last().click()
    await button(page, '저장하지 않고 나가기').click()
    await backup.reached()
    await page.waitForTimeout(700)
    await backup.go()
    await expectBoth(page, download)
    await expectImages(page, 0)
  })

  test('다른 탭이 사진을 뺀 내용을 불러온다', async ({ page, context }) => {
    await startWithTwo(page)
    const other = await context.newPage()
    await other.goto(page.url())
    await selectLiving(other)
    await photos(other).first().click()
    const viewer = other.getByRole('dialog')
    await viewer.getByRole('button', { name: '사진 지우기' }).click()
    await expect(viewer).toContainText('1/1')
    await viewer.getByRole('button', { name: '사진 지우기' }).click()
    await expect(viewer).toHaveCount(0)
    await saved(other)
    await leave(other)
    await side(page).getByLabel('이름').fill('큰방')
    await page.keyboard.press('Enter')
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('button', { name: /나중에/ }).click()
    const backup = await holdBackup(page)
    const download = page.waitForEvent('download')
    await button(page, '메뉴').click()
    await button(page, '백업 파일로 내보내기').click()
    await backup.reached()
    await button(page, '고르기').click()
    await dialog.getByRole('button', { name: /다른 탭의 내용 불러오기/ }).click()
    await expect(dialog).toHaveCount(0)
    await page.waitForTimeout(700)
    await backup.go()
    await expectBoth(page, download)
    await expectImages(page, 0)
  })
})

test.describe('저장소가 막힌 브라우저', () => {
  const block = (page: Page) => page.addInitScript(() => {
    if (sessionStorage.getItem('allowed')) return
    IDBFactory.prototype.open = () => { throw new DOMException('막힘', 'SecurityError') }
  })
  const unload = async (page: Page) => {
    const asked = page.waitForEvent('dialog')
    await page.close({ runBeforeUnload: true })
    const dialog = await asked
    expect(dialog.type()).toBe('beforeunload')
    await dialog.dismiss()
  }

  test('저장 없이 집을 만들고 사진까지 백업하며, 저장되지 않는다는 것이 계속 보인다', async ({ page, browser }) => {
    const problems = watch(page)
    await block(page)
    await page.goto('/')
    await expect(page.getByRole('alert')).toContainText('이 브라우저에는 집을 저장할 수 없습니다')
    await expect(page.getByRole('button', { name: /예시 집 둘러보기/ })).toHaveCount(0)
    await shot(page, 'start-blocked')
    await button(page, '저장 없이 시작').click()
    await expect(page.getByRole('note')).toContainText('저장되지 않습니다')
    await shot(page, 'start-temporary')
    await page.getByRole('button', { name: /예시 집 둘러보기/ }).click()
    await selectLiving(page)
    await choose(page, () => side(page).getByRole('button', { name: '사진 올리기' }).click(), await photoFile(page))
    await expect(side(page).locator('.photo-grid img')).toBeVisible()
    const notice = page.locator('.notice')
    for (const view of ['평면도', '3D', '나란히']) {
      await button(page, view).click()
      await expect(notice).toContainText('저장되지 않습니다')
      await expect(page.locator('.save')).toHaveText('저장 안 함')
    }
    await shot(page, 'editor-temporary')
    await page.setViewportSize({ width: 390, height: 700 })
    await button(page, '평면도').click()
    await expect(notice).toBeVisible()
    await shot(page, 'editor-temporary-phone')
    await page.setViewportSize({ width: 1360, height: 850 })
    await unload(page)
    const waiting = page.waitForEvent('download')
    await notice.getByRole('button', { name: '백업 파일로 내보내기' }).click()
    const bytes = await readFile(await (await waiting).path())

    // 목록에 다녀와도 이 창 안에서는 남아 있다.
    await button(page, '내 집 목록으로').click()
    await expect(page.getByRole('listitem')).toHaveCount(1)
    await expect(page.getByRole('note')).toContainText('저장되지 않습니다')
    await unload(page)
    await page.getByRole('button', { name: /^예시 집 ?방 \d+개/ }).first().click()
    await selectLiving(page)
    await expect(side(page).locator('.photo-grid img')).toBeVisible()
    expect(problems).toEqual([])

    const context = await browser.newContext()
    const fresh = await context.newPage()
    await fresh.goto('/')
    await choose(fresh, () => button(fresh, '백업 파일 불러오기').click(), { name: 'a.homebackup', mimeType: '', buffer: bytes })
    await selectLiving(fresh)
    await expect(side(fresh).locator('.photo-grid img')).toBeVisible()
    await context.close()
  })

  test('이미 있던 집은 저장 없이 만든 집과 섞이거나 덮어써지지 않는다', async ({ page }) => {
    await startExample(page)
    const before = await storedHomes(page)
    await block(page)
    await page.goto('/')
    await page.reload()
    await button(page, '저장 없이 시작').click()
    await page.getByRole('button', { name: /예시 집 둘러보기/ }).click()
    await side(page).getByLabel('천장 높이(mm)').fill('2555')
    await page.keyboard.press('Enter')
    await expect(page.locator('.save')).toHaveText('저장 안 함')
    await page.waitForTimeout(600)
    await page.evaluate(() => sessionStorage.setItem('allowed', '1'))
    page.on('dialog', (dialog) => void dialog.accept())
    await page.goto('/')
    await page.reload()
    await expect(page.getByRole('listitem')).toHaveCount(1)
    expect(await storedHomes(page)).toEqual(before)
  })

  test('잠깐 읽지 못한 것이면 저장 없이 시작하라고 하지 않는다', async ({ page }) => {
    await startExample(page)
    await page.addInitScript(() => {
      const original = IDBFactory.prototype.open
      const state = window as { healed?: boolean }
      IDBFactory.prototype.open = function (...args) {
        if (state.healed) return original.apply(this, args)
        const request = {} as IDBOpenDBRequest
        Object.defineProperty(request, 'error', { value: new DOMException('잠깐', 'UnknownError') })
        setTimeout(() => request.onerror?.(new Event('error')))
        return request
      }
    })
    await page.goto('/')
    await page.reload()
    await expect(page.getByRole('alert')).toContainText('저장된 집의 목록을 읽지 못했습니다')
    await expect(button(page, '저장 없이 시작')).toHaveCount(0)
    await page.evaluate(() => { (window as { healed?: boolean }).healed = true })
    await button(page, '다시 읽기').click()
    await expect(page.getByRole('listitem')).toHaveCount(1)
  })

  test('Chromium에서 사이트 데이터를 실제로 막아도 저장 없이 시작할 수 있다', async ({ baseURL, browserName }) => {
    // Chromium 프로필의 설정 파일로 사이트 데이터를 막는 시험이다. WebKit에는 같은 설정을 넣을 방법이 없고, 막힌 저장소 자체는 위의 시험들이 흉내로 본다.
    test.skip(browserName !== 'chromium', 'Chromium 프로필 설정(사이트 데이터 차단)을 쓰는 Chromium 전용 시험')
    const profile = await mkdtemp(join(tmpdir(), 'home-renderer-'))
    await mkdir(join(profile, 'Default'))
    // 2는 ‘사이트가 기기에 데이터를 저장하지 못하게 함’이다.
    await writeFile(join(profile, 'Default/Preferences'), JSON.stringify({ profile: { default_content_setting_values: { cookies: 2 } } }))
    const context = await chromium.launchPersistentContext(profile, { channel: 'chromium', locale: 'ko-KR' })
    try {
      const page = await context.newPage()
      await page.goto(baseURL!)
      expect(await page.evaluate(() => { try { return String(localStorage) } catch (error) { return (error as Error).name } })).toBe('SecurityError')
      await button(page, '저장 없이 시작').click()
      await page.getByRole('button', { name: /빈 집에서 시작/ }).click()
      await expect(plan(page)).toBeVisible()
      await expect(page.locator('.save')).toHaveText('저장 안 함')
    } finally {
      await context.close()
      await rm(profile, { recursive: true, force: true })
    }
  })
})

test('브라우저가 멈춰 둔 화면을 되살리면 저장된 집부터 다시 연다', async ({ page }) => {
  await startWithPhoto(page)
  await removePhoto(page)
  const loading = page.waitForEvent('load')
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
  await loading
  await expect(plan(page)).toBeVisible()
  await expect(button(page, '실행 취소')).toBeDisabled()
  await expectImages(page, 0)
})
