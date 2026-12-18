import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { buildWithFaults, serveFaults, setFault } from './faults.ts'
import { button, choose, click, failWrites, image, plan, saved, setFull, shot, side, startExample, storedScene, three } from './support.ts'

/**
 * 화면을 그릴 때 쓰는 브라우저 기능을 망가뜨려 그 부분에서 오류가 나게 한다.
 * 앱에 시험용 코드를 넣지 않고도 실제 그리는 길에서 난다. 다른 부분도 쓰는 기능이면 함께 멈추므로, 그런 것은 faults.ts로 낸다.
 */
const prepare = (page: Page) => page.addInitScript(() => {
  const state = window as unknown as { broken: string }
  const guard = (name: string, owner: object, key: string) => {
    const original = Object.getOwnPropertyDescriptor(owner, key)!
    const wrap = (inner: (...args: unknown[]) => unknown) => function (this: unknown, ...args: unknown[]) {
      if (state.broken === name) throw new Error(`일부러 낸 오류: ${name}`)
      return inner.apply(this, args)
    }
    Object.defineProperty(owner, key, original.get ? { ...original, get: wrap(original.get) } : { ...original, value: wrap(original.value) })
  }
  guard('editor', MediaQueryList.prototype, 'matches')
  guard('dialog', HTMLDialogElement.prototype, 'showModal')
  guard('toast', HTMLElement.prototype, 'showPopover')
  guard('canvas', HTMLCanvasElement.prototype, 'getContext')
})
const breakPart = (page: Page, name: string) => page.evaluate((n) => { (window as unknown as { broken: string }).broken = n }, name)
const ceiling = (page: Page) => side(page).getByLabel('천장 높이(mm)')
const heightOf = async (page: Page) => Object.values((await storedScene(page)).levels)[0]!.ceilingHeight
const failed = (page: Page, what: string) => page.getByRole('alert').filter({ hasText: `‘${what}’ 부분에 문제가 생겼습니다` })

test('저장에 실패하는 동안 편집 화면 전체가 멈춰도 편집을 잃지 않는다', async ({ page }) => {
  await prepare(page)
  await failWrites(page)
  await startExample(page)
  await setFull(page, true)
  // 이 편집을 그리다가 오류가 난다. 값을 넣는 동안은 편집 화면을 다시 그리지 않으므로, 넣은 뒤 망가뜨리고 확정한다.
  // 먼저 망가뜨리면 '저장됨' 뒤에 오는 다시 그리기가 편집보다 먼저 오류를 내 값을 넣지 못한다(WebKit에서 앞 시험들에 따라 그랬다).
  await ceiling(page).fill('2600')
  await breakPart(page, 'editor')
  await page.keyboard.press('Enter')
  await expect(failed(page, '편집 화면')).toContainText('편집한 내용은 남아 있습니다')
  await shot(page, 'crash')

  const waiting = page.waitForEvent('download')
  await button(page, '백업 파일로 내보내기').click()
  expect((await readFile(await (await waiting).path())).toString('latin1')).toContain('"ceilingHeight":2600')

  const asked = page.waitForEvent('dialog')
  await page.close({ runBeforeUnload: true })
  const dialog = await asked
  expect(dialog.type()).toBe('beforeunload')
  await dialog.dismiss()
  await button(page, '내 집 목록으로').click()
  await expect(page.getByRole('dialog')).toContainText('아직 저장하지 못한 내용이 있습니다')
  await button(page, '계속 편집').click()

  // 원인이 그대로면 다시 시도해도 같은 안내로 돌아온다.
  await button(page, '다시 시도').click()
  await expect(failed(page, '편집 화면')).toBeVisible()
  await breakPart(page, '')
  await button(page, '다시 시도').click()
  await expect(ceiling(page)).toHaveValue('2600')
  expect(await heightOf(page)).not.toBe(2600)
  await setFull(page, false)
  await button(page, '다시 저장').click()
  await saved(page)
  expect(await heightOf(page)).toBe(2600)
  await button(page, '실행 취소').click()
  await expect(ceiling(page)).not.toHaveValue('2600')
})

test('편집 화면이 멈춰 있어도 저장은 이어진다', async ({ page }) => {
  await prepare(page)
  await startExample(page)
  // 위 시험과 같은 까닭으로 값을 넣은 뒤 망가뜨린다.
  await ceiling(page).fill('2600')
  await breakPart(page, 'editor')
  await page.keyboard.press('Enter')
  await expect(failed(page, '편집 화면')).toBeVisible()
  await expect.poll(() => heightOf(page)).toBe(2600)
})

test('속성 칸이 멈추면 그 칸만 안내로 바뀌고, 다른 것을 고르거나 다시 시도하면 돌아온다', async ({ page }) => {
  await buildWithFaults()
  await serveFaults(page)
  await startExample(page)
  await setFault(page, 'Properties')
  const wall = Object.values((await storedScene(page)).walls).find((w) => w.id === 'wall-top')!
  await click(page, wall.start.x * 0.85 + wall.end.x * 0.15, wall.start.y)
  await expect(failed(page, '속성')).toBeVisible()
  await expect(plan(page)).toBeVisible()
  await expect(button(page, '메뉴')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(ceiling(page)).toBeVisible()
  await click(page, wall.start.x * 0.85 + wall.end.x * 0.15, wall.start.y)
  await expect(failed(page, '속성')).toBeVisible()
  await setFault(page, null)
  await side(page).getByRole('button', { name: '다시 시도' }).click()
  await expect(side(page).getByLabel('두께(mm)')).toBeVisible()
})

test('3D가 멈춰도 평면도로 돌아가 편집할 수 있다', async ({ page }) => {
  await prepare(page)
  await startExample(page)
  await breakPart(page, 'canvas')
  await button(page, '3D').click()
  await expect(page.getByRole('alert').first()).toBeVisible()
  await shot(page, 'crash-3d')
  await button(page, '평면도').click()
  await expect(plan(page)).toBeVisible()
  await ceiling(page).fill('2600')
  await page.keyboard.press('Enter')
  await saved(page)
  await breakPart(page, '')
  await button(page, '3D').click()
  await expect(three(page)).toBeVisible()
})

test('3D 코드를 내려받지 못하면 그 자리에 이유가 나오고 편집은 계속된다', async ({ page }) => {
  await page.route(/ThreePane/, (route) => route.abort())
  await startExample(page)
  await button(page, '3D').click()
  await expect(page.getByRole('alert')).toContainText('‘3D 화면’ 부분을 불러오지 못했습니다')
  await button(page, '평면도').click()
  await expect(plan(page)).toBeVisible()
})

test('창이나 알림을 그리지 못해도 나머지 화면은 남는다', async ({ page }) => {
  await prepare(page)
  await startExample(page)
  await breakPart(page, 'dialog')
  await button(page, '메뉴').click()
  await button(page, '오픈소스 라이선스').click()
  await expect(page.getByText(/창을 여는 중에 문제가 생겨 닫았습니다/)).toBeVisible()
  await expect(plan(page)).toBeVisible()
  await breakPart(page, 'toast')
  const box = (await plan(page).locator('[data-label^="room:"]').filter({ hasText: '거실' }).boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await side(page).getByRole('button', { name: '방 지우기' }).click()
  await expect(plan(page).locator('[data-label^="room:"]').filter({ hasText: '거실' })).toHaveCount(0)
  await breakPart(page, '')
  await button(page, '실행 취소').first().click()
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await choose(page, () => side(page).getByRole('button', { name: '사진 올리기' }).click(), await image(page, 30, 30, []))
  await side(page).getByRole('button', { name: /크게 보기/ }).click()
  await expect(page.getByRole('dialog').getByRole('img')).toBeVisible()
})
