import type { Scene } from '@home-renderer/scene-core'
import { expect, test, type Download, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
// drawing의 시험 도구: PDF를 다시 읽어 글자와 선을 꺼낸다.
import { readPdf } from '../../drawing/test/pdf-check.ts'
import { buildWithStandIn, edit, homeId, startConnected, useStandIn } from './agent-support.ts'
import { at, button, drawWalls, plan, saved, shot, side, startExample, storedHomes, storedScene, watch } from './support.ts'

/** 가구 창 */
const furniture = (page: Page) => page.locator('dialog.furniture-dialog')
const form = (page: Page) => furniture(page).locator('form.hrf-form')
const picker = (page: Page) => furniture(page).locator('.hrf-picker')
/** 캡처 창 */
const capture = (page: Page) => page.getByRole('dialog', { name: '이미지·PDF로 저장' })
const preview = (page: Page, name: RegExp) => capture(page).getByRole('img', { name })

const today = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

async function openCaptureMenu(page: Page) {
  await page.getByRole('button', { name: '메뉴' }).click()
  await page.getByRole('button', { name: '이미지·PDF로 저장' }).click()
}
async function openCapture(page: Page) {
  await openCaptureMenu(page)
  await expect(capture(page)).toBeVisible()
}

/** 내려받기를 눌러 받은 파일 */
async function download(page: Page): Promise<{ name: string; bytes: Buffer }> {
  const waiting = page.waitForEvent('download')
  await capture(page).getByRole('button', { name: '내려받기' }).click()
  const file: Download = await waiting
  // WebKit은 macOS 파일 이름처럼 한글을 풀어 쓴(NFD) 이름을 알려준다.
  return { name: file.suggestedFilename().normalize('NFC'), bytes: await readFile((await file.path())!) }
}

/** PNG의 크기와 서로 다른 색의 수 */
const pngInfo = (page: Page, bytes: Buffer) => page.evaluate(async (data) => {
  const bitmap = await createImageBitmap(new Blob([new Uint8Array(data)], { type: 'image/png' }))
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
  const ctx = canvas.getContext('2d')!
  ctx.drawImage(bitmap, 0, 0)
  const pixels = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data
  const seen = new Set<number>()
  for (let i = 0; i < pixels.length; i += 4 * 31) seen.add((pixels[i]! << 16) | (pixels[i + 1]! << 8) | pixels[i + 2]!)
  return { width: bitmap.width, height: bitmap.height, colors: seen.size }
}, [...bytes])

/** 가구를 등록하는 양식을 연다. 기본 치수까지 적는다. */
async function startRegister(page: Page, name: string, category: string, size: [number, number, number]) {
  await page.getByRole('button', { name: '가구', exact: true }).click()
  await furniture(page).getByRole('button', { name: '새 가구 등록' }).click()
  await form(page).getByLabel('이름', { exact: true }).fill(name)
  await form(page).getByLabel('종류').selectOption(category)
  await form(page).getByLabel('너비(mm)').fill(String(size[0]))
  await form(page).getByLabel('깊이(mm)').fill(String(size[1]))
  await form(page).getByLabel('높이(mm)').fill(String(size[2]))
}
async function saveForm(page: Page) {
  await form(page).getByRole('button', { name: /^(저장|등록)$/ }).click()
  await expect(furniture(page).getByRole('button', { name: '놓을 자리 고르기' })).toBeVisible()
}

/** 고른 변형을 평면도의 (x, y)에 놓는다. */
async function placeAt(page: Page, x: number, y: number) {
  await furniture(page).getByRole('button', { name: '놓을 자리 고르기' }).click()
  await expect(furniture(page)).toHaveCount(0)
  const p = await at(page, x, y)
  await page.mouse.move(p.x - 20, p.y - 20)
  await page.mouse.move(p.x, p.y, { steps: 4 })
  await page.mouse.down()
  await page.mouse.up()
  await saved(page)
}

const placementNamed = (scene: Scene, name: string) => Object.values(scene.placements).find((p) => p.name.startsWith(name))!
const furnitureIssues = (page: Page) => page.getByRole('button', { name: /부딪힙니다/ })

test.describe('캡처 창', () => {
  test('단계 완료: 가구 세 가지를 등록해 한 방에 놓고, 간격을 맞추고 충돌을 확인하고, 평면도와 입면도를 저장하고, 새로 고쳐도 그대로다', async ({ page }) => {
    test.setTimeout(300_000)
    const problems = watch(page)
    const requests: string[] = []
    page.on('request', (r) => requests.push(r.url()))

    await test.step('빈 집에 5m × 4m 거실을 그린다', async () => {
      await page.goto('/')
      await page.getByRole('button', { name: /빈 집에서 시작/ }).click()
      await expect(plan(page)).toBeVisible()
      await page.getByRole('toolbar', { name: '그리기 도구' }).getByRole('button', { name: '벽' }).click()
      await drawWalls(page, [0, 0], [5000, 0], [5000, 4000], [0, 4000], [0, 0])
      await page.keyboard.press('Escape')
      await button(page, '선택').click()
      await saved(page)
      const scene = await storedScene(page)
      expect(Object.keys(scene.rooms)).toHaveLength(1)
      const p = await at(page, 2500, 2000)
      await page.mouse.click(p.x, p.y)
      await side(page).getByLabel('종류').selectOption('거실')
      await expect(side(page).getByLabel('이름')).toHaveValue('거실')
      await page.keyboard.press('Escape')
      await saved(page)
    })

    await test.step('너비 변형이 있는 소파를 등록하고 2200을 골라 위쪽 벽 앞에 놓는다', async () => {
      await startRegister(page, '너비 소파', 'sofa', [2000, 900, 800])
      const f = form(page)
      await f.getByLabel('더할 옵션').selectOption({ label: '치수 (값 목록)' })
      await f.getByRole('button', { name: '옵션 더하기' }).click()
      const widths = f.locator('[data-option-editor=o1]')
      await widths.getByLabel('정하는 치수').selectOption({ label: '너비' })
      await widths.getByLabel(/값\(mm\)/).fill('1800')
      await widths.getByRole('button', { name: '더하기' }).click()
      await widths.getByLabel(/값\(mm\)/).fill('2200')
      await widths.getByRole('button', { name: '더하기' }).click()
      await expect(widths.getByRole('list')).toContainText('2,200mm')
      await saveForm(page)
      await picker(page).getByRole('combobox', { name: '너비' }).selectOption('2200')
      await expect(picker(page).locator('[data-part=result]')).toContainText('2200 × 900 × 800mm')
      await placeAt(page, 2500, 700)
    })

    await test.step('상판에 따라 높이가 바뀌는 식탁을 등록하고 세라믹을 골라 가운데에 놓는다', async () => {
      await startRegister(page, '규칙 식탁', 'table', [1600, 800, 750])
      const f = form(page)
      await f.getByLabel('더할 옵션').selectOption({ label: '선택 (색상, 재질 등)' })
      await f.getByRole('button', { name: '옵션 더하기' }).click()
      const option = f.locator('[data-option-editor=o1]')
      await option.getByLabel('선택 (색상, 재질 등) 이름').fill('상판')
      await option.getByLabel('값 이름').fill('원목')
      await option.getByRole('button', { name: '값 더하기' }).click()
      await option.getByLabel('값 이름').nth(1).fill('세라믹')
      await f.getByRole('button', { name: '규칙 더하기' }).click()
      const rule = f.locator('[data-rule="1"]')
      await rule.getByLabel('세라믹').check()
      await rule.getByLabel('원목').uncheck()
      await rule.getByLabel('값(mm)').fill('740')
      await saveForm(page)
      await picker(page).getByLabel('세라믹').check()
      await expect(picker(page).locator('[data-part=result]')).toContainText('1600 × 800 × 740mm')
      await placeAt(page, 2500, 2000)
    })

    await test.step('모듈 소파를 등록하고 3개를 골라 식탁에 겹치게 놓으면 충돌이 나온다', async () => {
      await startRegister(page, '모듈 소파', 'sofa', [900, 1000, 750])
      const f = form(page)
      await f.getByLabel('치수 방식').selectOption({ label: '모듈 반복 (개수로 너비)' })
      await f.getByLabel('더할 옵션').selectOption({ label: '모듈 개수' })
      await f.getByRole('button', { name: '옵션 더하기' }).click()
      const modules = f.locator('[data-option-editor=o1]')
      await modules.getByLabel('모듈 하나의 너비(mm)').fill('900')
      for (const n of ['2', '3']) {
        await modules.getByLabel('개수 (1~20)').fill(n)
        await modules.getByRole('button', { name: '더하기' }).click()
      }
      await saveForm(page)
      await picker(page).getByLabel('모듈').selectOption('3')
      await expect(picker(page).locator('[data-part=result]')).toContainText('2700 × 1000 × 750mm')
      await placeAt(page, 2500, 2600)
      await page.getByRole('button', { name: /확인할 곳/ }).click()
      await expect(furnitureIssues(page).first()).toBeVisible()
      await page.keyboard.press('Escape')
    })

    await test.step('모듈 소파를 아래 벽 쪽으로 옮겨 충돌을 없애고, 앞 간격을 100mm로 맞춘다', async () => {
      const scene = await storedScene(page)
      const sofa = placementNamed(scene, '모듈 소파')
      expect(sofa.size).toEqual({ width: 2700, depth: 1000, height: 750 })
      await side(page).getByLabel('세로 위치(y)').fill('3300')
      await side(page).getByLabel('세로 위치(y)').press('Enter')
      await saved(page)
      await expect(page.getByRole('button', { name: /확인할 곳/ })).toHaveCount(0)
      const gap = plan(page).getByRole('button', { name: /^앞 간격/ })
      await gap.click()
      const input = page.getByRole('textbox', { name: '앞 간격' })
      await input.fill('100')
      await input.press('Enter')
      await expect(gap).toHaveAttribute('aria-label', /^앞 간격 100mm/)
      await saved(page)
      const moved = (await storedScene(page)).placements[sofa.id]!
      // 벽 안쪽 면은 3950이다. 앞면(+y)이 벽에서 100mm 떨어진다.
      expect(moved.position.y + moved.size.depth / 2).toBe(3850)
      await expect(page.getByRole('button', { name: /확인할 곳/ })).toHaveCount(0)
    })

    const before = await storedScene(page)
    const title = await page.getByRole('textbox', { name: '집 이름' }).inputValue()
    // 메뉴를 열기 전까지 PDF 처리기와 글꼴을 받지 않았다.
    expect(requests.filter((u) => /\.otf|pdfkit|fontkit/.test(u))).toEqual([])

    await test.step('거실 평면도를 간격 치수와 함께 PNG와 축척 PDF로 저장한다', async () => {
      await openCapture(page)
      await capture(page).getByRole('button', { name: '평면도' }).click()
      await capture(page).getByLabel('범위').selectOption({ label: '거실' })
      await capture(page).getByLabel('가구 간격').check()
      await expect(preview(page, /^미리 보기: 거실 평면도$/)).toBeVisible()
      await shot(page, 'capture-plan')
      const png = await download(page)
      expect(png.name).toBe(`${title}-거실 평면도-${today()}.png`)
      const info = await pngInfo(page, png.bytes)
      expect(info.width).toBeGreaterThan(500)
      expect(info.colors).toBeGreaterThan(3)
      // PNG를 만드는 동안에도 PDF 처리기는 받지 않는다.
      expect(requests.filter((u) => /\.otf|pdfkit|fontkit/.test(u))).toEqual([])

      await capture(page).getByRole('button', { name: 'PDF' }).click()
      await expect(preview(page, /^미리 보기: 거실 평면도 1:50 · A4 가로$/)).toBeVisible({ timeout: 30_000 })
      expect(requests.some((u) => u.includes('.otf'))).toBe(true)
      const pdf = await download(page)
      expect(pdf.name).toBe(`${title}-거실 평면도-${today()}.pdf`)
      const content = await readPdf(new Uint8Array(pdf.bytes))
      expect(content.width).toBeCloseTo(297, 3)
      for (const t of [title.replaceAll(' ', ''), '거실', '너비소파', '규칙식탁', '모듈소파', '축척1:50', '검토용,100%로인쇄', today()]) {
        expect(content.text).toContain(t)
      }
      // 벽 안쪽 길이 4900mm가 1:50에서 98mm인 선으로 들어 있다.
      expect(content.segments.some((s) => Math.abs(s.length - 98) <= 0.1)).toBe(true)
    })

    await test.step('평면도에서 아래쪽 벽을 눌러 입면도를 PNG와 PDF로 저장한다', async () => {
      await capture(page).getByRole('button', { name: '입면도' }).click()
      await expect(capture(page).getByLabel('방', { exact: true })).toHaveValue(Object.keys(before.rooms)[0]!)
      await capture(page).getByRole('button', { name: /^아래쪽 벽/ }).click()
      await expect(capture(page).getByRole('button', { name: /^아래쪽 벽/ })).toHaveAttribute('aria-pressed', 'true')
      await capture(page).getByRole('button', { name: 'PNG' }).click()
      await expect(preview(page, /^미리 보기: 거실 입면도 아래쪽 벽$/)).toBeVisible()
      await shot(page, 'capture-elevation')
      const png = await download(page)
      expect(png.name).toBe(`${title}-거실 입면도 아래쪽 벽-${today()}.png`)
      expect((await pngInfo(page, png.bytes)).colors).toBeGreaterThan(3)
      await capture(page).getByRole('button', { name: 'PDF' }).click()
      await expect(preview(page, /^미리 보기: 거실 입면도 아래쪽 벽 1:50/)).toBeVisible({ timeout: 30_000 })
      const pdf = await download(page)
      expect(pdf.name).toBe(`${title}-거실 입면도 아래쪽 벽-${today()}.pdf`)
      const content = await readPdf(new Uint8Array(pdf.bytes))
      // 아래쪽 벽 앞 100mm에 놓인 모듈 소파만 보인다.
      expect(content.text).toContain('모듈소파')
      expect(content.text).not.toContain('너비소파')
      await capture(page).getByRole('button', { name: '닫기', exact: true }).click()
      await expect(capture(page)).toHaveCount(0)
    })

    await test.step('새로 고쳐도 집과 라이브러리가 그대로다', async () => {
      await page.reload()
      await expect(plan(page)).toBeVisible()
      await saved(page)
      expect(await storedScene(page)).toEqual(before)
      const library = (await storedHomes(page)).filter((d) => d.name.startsWith('furniture:'))
      expect(library).toHaveLength(3)
      await expect(page.getByRole('button', { name: /확인할 곳/ })).toHaveCount(0)
      await page.getByRole('button', { name: '가구', exact: true }).click()
      await expect(furniture(page).getByText('전체 3개')).toBeVisible()
    })
    expect(problems).toEqual([])
  })

  test('3D를 보이는 구도로 고른 해상도의 PNG로 저장한다', async ({ page }) => {
    const problems = watch(page)
    await startExample(page)
    await button(page, '3D').click()
    await expect(page.getByRole('application', { name: /^3D 공간/ })).toBeVisible()
    await openCapture(page)
    await expect(capture(page).getByRole('button', { name: '3D' })).toHaveAttribute('aria-pressed', 'true')
    // 3D에는 PDF가 없다.
    await expect(capture(page).getByRole('button', { name: 'PDF' })).toHaveCount(0)
    await capture(page).getByLabel('해상도').selectOption('fhd')
    await expect(preview(page, /^미리 보기: 3D$/)).toBeVisible({ timeout: 30_000 })
    const box = (await page.locator('.editor .three').boundingBox())!
    const file = await download(page)
    expect(file.name).toBe(`예시 집-3D-${today()}.png`)
    const info = await pngInfo(page, file.bytes)
    expect(Math.max(info.width, info.height)).toBe(1920)
    expect(info.width / info.height).toBeCloseTo(box.width / box.height, 1)
    expect(info.colors).toBeGreaterThan(5)
    expect(problems).toEqual([])
  })

  test.describe('공유', () => {
    /** 공유 창 대역. 받은 파일을 남기고, mode에 따라 성공하거나 닫힌 것처럼 끝난다. */
    const fakeShare = (page: Page, mode: 'ok' | 'abort' | 'none') => page.addInitScript((m) => {
      const w = window as unknown as { shared: { name: string; type: string; size: number }[] }
      w.shared = []
      if (m === 'none') {
        // http로 연 휴대폰처럼 공유 창이 없다.
        Object.defineProperty(Navigator.prototype, 'share', { value: undefined, configurable: true })
        Object.defineProperty(Navigator.prototype, 'canShare', { value: undefined, configurable: true })
        return
      }
      Object.defineProperty(Navigator.prototype, 'canShare', { value: () => true, configurable: true })
      Object.defineProperty(Navigator.prototype, 'share', {
        configurable: true,
        value: async (data: ShareData) => {
          for (const f of data.files ?? []) w.shared.push({ name: f.name, type: f.type, size: f.size })
          if (m === 'abort') throw new DOMException('닫음', 'AbortError')
        },
      })
    }, mode)
    const shared = (page: Page) => page.evaluate(() => (window as unknown as { shared: unknown[] }).shared)

    test('공유 창이 있으면 만든 파일을 이름과 종류 그대로 공유한다', async ({ page }) => {
      const problems = watch(page)
      await fakeShare(page, 'ok')
      await startExample(page)
      await openCapture(page)
      await expect(preview(page, /^미리 보기: 평면도$/)).toBeVisible()
      await capture(page).getByRole('button', { name: '공유' }).click()
      await expect(page.getByText('공유했습니다.')).toBeVisible()
      expect(await shared(page)).toEqual([{ name: `예시 집-평면도-${today()}.png`, type: 'image/png', size: expect.any(Number) }])
      expect(problems).toEqual([])
    })

    test('공유 창을 닫으면 오류 없이 그대로 둔다', async ({ page }) => {
      const problems = watch(page)
      let downloads = 0
      page.on('download', () => downloads++)
      await fakeShare(page, 'abort')
      await startExample(page)
      await openCapture(page)
      await expect(preview(page, /^미리 보기: 평면도$/)).toBeVisible()
      await capture(page).getByRole('button', { name: '공유' }).click()
      await expect.poll(() => shared(page)).toHaveLength(1)
      await page.waitForTimeout(300)
      await expect(page.locator('.toast')).toHaveCount(0)
      await expect(capture(page)).toBeVisible()
      expect(downloads).toBe(0)
      expect(problems).toEqual([])
    })

    test('공유 창이 없으면(http로 연 휴대폰 등) 내려받기만 보인다', async ({ page }) => {
      const problems = watch(page)
      await fakeShare(page, 'none')
      await startExample(page)
      await openCapture(page)
      await expect(preview(page, /^미리 보기: 평면도$/)).toBeVisible()
      await expect(capture(page).getByRole('button', { name: '공유' })).toHaveCount(0)
      const file = await download(page)
      expect(file.name).toBe(`예시 집-평면도-${today()}.png`)
      await expect(page.getByText(/내려받기를 시작했습니다/)).toBeVisible()
      expect(problems).toEqual([])
    })
  })

  test('창의 코드를 받는 동안과 받지 못했을 때 안내를 띄우고, 편집 화면을 밀어내지 않는다', async ({ page }) => {
    await startExample(page)
    const before = await plan(page).boundingBox()
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    await page.route(/\/assets\/Capture-[^/]+\.js$/, async (route) => {
      await held
      await route.abort('internetdisconnected')
    })
    await openCaptureMenu(page)
    await expect(page.getByText('저장 창을 여는 중입니다…')).toBeVisible()
    expect(await plan(page).boundingBox()).toEqual(before)
    release()
    // 받지 못한 코드는 다시 받지 않으므로 새로 고침을 안내한다.
    await expect(page.getByRole('alert')).toContainText('‘저장 창’ 부분을 불러오지 못했습니다. 연결을 확인하고 새로 고쳐 주세요.')
    expect(await plan(page).boundingBox()).toEqual(before)
    await page.getByRole('alert').getByRole('button', { name: '닫기' }).click()
    await expect(page.getByRole('alert')).toHaveCount(0)
    expect(await plan(page).boundingBox()).toEqual(before)
  })

  test('들어가지 않는 용지를 고르면 자르지 않고 들어가는 조합을 보여주고, 누르면 그것으로 만든다', async ({ page }) => {
    const problems = watch(page)
    await startExample(page)
    await openCapture(page)
    await capture(page).getByRole('button', { name: 'PDF' }).click()
    await capture(page).getByLabel('축척').selectOption('20')
    await capture(page).getByLabel('방향').selectOption('portrait')
    await expect(capture(page).getByRole('alert')).toContainText('들어가지 않습니다')
    await expect(capture(page).getByRole('button', { name: '내려받기' })).toBeDisabled()
    const choice = capture(page).getByRole('group', { name: '들어가는 조합' }).getByRole('button').first()
    const label = (await choice.textContent())!
    await choice.click()
    await expect(preview(page, new RegExp(`^미리 보기: 평면도 ${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`))).toBeVisible({ timeout: 30_000 })
    expect(problems).toEqual([])
  })
})

test.describe('휴대폰', () => {
  test.use({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true })

  test('휴대폰에서 손가락으로 벽을 눌러 입면도를 고르고 내려받는다', async ({ page }) => {
    const problems = watch(page)
    await startExample(page)
    await page.getByRole('button', { name: '메뉴' }).tap()
    await page.getByRole('button', { name: '이미지·PDF로 저장' }).tap()
    await expect(capture(page)).toBeVisible()
    await capture(page).getByRole('button', { name: '입면도' }).tap()
    await capture(page).getByLabel('방', { exact: true }).selectOption({ label: '침실' })
    const wall = capture(page).getByRole('button', { name: /^왼쪽 벽/ })
    await wall.scrollIntoViewIfNeeded()
    await wall.tap()
    await expect(wall).toHaveAttribute('aria-pressed', 'true')
    await expect(preview(page, /^미리 보기: 침실 입면도 왼쪽 벽$/)).toBeAttached()
    await shot(page, 'capture-phone')
    // 창이 화면 밖으로 넘치지 않고 버튼에 닿는다.
    const box = (await capture(page).boundingBox())!
    expect(box.width).toBeLessThanOrEqual(390)
    const file = await download(page)
    expect(file.name).toBe(`예시 집-침실 입면도 왼쪽 벽-${today()}.png`)
    expect(problems).toEqual([])
  })
})

test.describe('만드는 동안의 편집과 실패', () => {
  test.beforeAll(async () => { await buildWithStandIn() })
  test.beforeEach(async ({ context }) => {
    await useStandIn(context)
    await startConnected(context)
    // PNG로 바꾸는 단계를 멈추거나 한 번 실패시킨다. 도면은 그 전에 다 그려져 있다.
    await context.addInitScript(() => {
      const w = window as unknown as { hold?: Promise<void> | undefined; release?: () => void; failNext?: boolean; waiting: number }
      w.waiting = 0
      const original = OffscreenCanvas.prototype.convertToBlob
      OffscreenCanvas.prototype.convertToBlob = async function (this: OffscreenCanvas, options?: ImageEncodeOptions) {
        if (w.failNext) {
          w.failNext = false
          throw new DOMException('그리지 못함', 'InvalidStateError')
        }
        if (w.hold) {
          w.waiting++
          await w.hold
        }
        return original.call(this, options)
      }
    })
  })
  const hold = (page: Page) => page.evaluate(() => {
    const w = window as unknown as { hold?: Promise<void> | undefined; release?: () => void }
    w.hold = new Promise((resolve) => { w.release = resolve })
  })
  const release = (page: Page) => page.evaluate(() => {
    const w = window as unknown as { hold?: Promise<void> | undefined; release?: () => void }
    w.hold = undefined
    w.release?.()
  })

  test('만드는 동안 에이전트가 집을 바꿔도 시작한 때의 장면으로 만들고, 알린 뒤 다시 만들게 한다', async ({ page }) => {
    const problems = watch(page)
    await startExample(page)
    await openCapture(page)
    await capture(page).getByLabel('범위').selectOption({ label: '거실' })
    await expect(preview(page, /^미리 보기: 거실 평면도$/)).toBeVisible()
    const original = await download(page)

    // 치수를 껐다 켜서 같은 것을 다시 만들게 하고, 그동안 에이전트가 거실에 상자를 놓는다.
    await capture(page).getByLabel('치수').uncheck()
    await expect(preview(page, /^미리 보기: 거실 평면도$/)).toBeVisible()
    await hold(page)
    await capture(page).getByLabel('치수').check()
    await expect(capture(page).getByText('만드는 중입니다…')).toBeVisible()
    await expect.poll(() => page.evaluate(() => (window as unknown as { waiting: number }).waiting)).toBe(1)
    const added = await edit(page, homeId(page), '상자', [{ action: 'add_fixture', kind: 'other', name: '상자', center: { x: 1300, y: 1500 }, size: { width: 900, depth: 900, height: 900 } }])
    expect(added.body.applied).toBe(true)
    await expect(capture(page).getByText('만들기 시작한 뒤 집이 바뀌었습니다')).toBeVisible()
    await release(page)
    await expect(preview(page, /^미리 보기: 거실 평면도$/)).toBeVisible()
    const during = await download(page)
    expect(during.name).toBe(original.name)
    expect(during.bytes.equals(original.bytes)).toBe(true)

    // 지금 내용으로 다시 만들면 상자가 들어간다.
    await capture(page).getByRole('button', { name: '지금 내용으로 다시 만들기' }).click()
    await expect(capture(page).getByText('만들기 시작한 뒤 집이 바뀌었습니다')).toHaveCount(0)
    await expect(preview(page, /^미리 보기: 거실 평면도$/)).toBeVisible()
    const after = await download(page)
    expect(after.bytes.equals(original.bytes)).toBe(false)
    expect(problems).toEqual([])
  })

  test('만들지 못하면 이유와 다시 시도를 보여주고, 다시 시도하면 만든다', async ({ page }) => {
    const problems = watch(page)
    await startExample(page)
    await page.evaluate(() => { (window as unknown as { failNext: boolean }).failNext = true })
    await openCapture(page)
    const alert = capture(page).getByRole('alert')
    await expect(alert).toContainText('만들지 못했습니다')
    await expect(capture(page).getByRole('button', { name: '내려받기' })).toBeDisabled()
    await alert.getByRole('button', { name: '다시 시도' }).click()
    await expect(preview(page, /^미리 보기: 평면도$/)).toBeVisible()
    await expect(capture(page).getByRole('button', { name: '내려받기' })).toBeEnabled()
    await expect(capture(page).getByRole('status').filter({ hasText: '미리 보기를 만들었습니다' })).toBeVisible()

    // 연결이 끊겨 PDF 글꼴을 받지 못하면 그 이유를 알리고, 연결이 돌아온 뒤 다시 시도하면 만든다.
    await page.route(/\.otf(\?|$)/, (route) => route.abort('internetdisconnected'))
    await capture(page).getByRole('button', { name: 'PDF' }).click()
    await capture(page).getByLabel('축척').selectOption('100')
    await expect(alert).toContainText('PDF를 만드는 데 필요한 파일을 받지 못했습니다. 인터넷 연결을 확인하고 다시 시도해 주세요.')
    await expect(capture(page).getByRole('button', { name: '내려받기' })).toBeDisabled()
    await page.unroute(/\.otf(\?|$)/)
    await alert.getByRole('button', { name: '다시 시도' }).click()
    await expect(preview(page, /^미리 보기: 평면도 1:100/)).toBeVisible({ timeout: 30_000 })
    // 글꼴을 받지 못한 요청은 콘솔에 오류로 남는다. 앱의 오류는 없어야 한다.
    expect(problems.filter((p) => !/otf|Failed to load resource|internet/i.test(p))).toEqual([])
  })
})
