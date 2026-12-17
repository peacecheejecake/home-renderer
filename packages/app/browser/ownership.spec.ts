import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { buildWithFaults, serveFaults, setFault } from './faults.ts'
import { button, failWrites, plan, saved, setFull, shot, side, startExample, storedScene } from './support.ts'

test.beforeAll(async () => { await buildWithFaults() })

const ceiling = (page: Page) => side(page).getByLabel('천장 높이(mm)')
const heightOf = async (page: Page) => Object.values((await storedScene(page)).levels)[0]!.ceilingHeight
const write = async (page: Page, value: string) => {
  await ceiling(page).fill(value)
  await page.keyboard.press('Enter')
}
/** 저장이 실패하는 채로 2601을 적어 둔다. */
async function startUnsaved(page: Page) {
  await failWrites(page)
  await serveFaults(page)
  await startExample(page)
  await setFull(page, true)
  await write(page, '2601')
  await expect(page.locator('.save')).toHaveText('저장 안 됨')
}
async function expectLeaveWarning(page: Page) {
  const asked = page.waitForEvent('dialog')
  await page.close({ runBeforeUnload: true })
  const dialog = await asked
  expect(dialog.type()).toBe('beforeunload')
  await dialog.dismiss()
}
async function expectBackup(page: Page, value: number) {
  const waiting = page.waitForEvent('download')
  await button(page, '백업 파일로 내보내기').click()
  expect((await readFile(await (await waiting).path())).toString('latin1')).toContain(`"ceilingHeight":${value}`)
}
/** 저장을 되살리고, 편집이 저장소까지 가는지 본다. */
async function expectRecovery(page: Page) {
  await expect(ceiling(page)).toHaveValue('2601')
  await expect(page.locator('.save')).toHaveText('저장 안 됨')
  expect(await heightOf(page)).not.toBe(2601)
  await setFull(page, false)
  await button(page, '다시 저장').click()
  await saved(page)
  expect(await heightOf(page)).toBe(2601)
  // 실행 취소 기록도 이어진다.
  await button(page, '실행 취소').first().click()
  await expect(ceiling(page)).not.toHaveValue('2601')
}

test('저장에 실패하는 동안 App이 무너져도 백업하고, 다시 시도하면 편집이 이어진다', async ({ page }) => {
  await startUnsaved(page)
  await setFault(page, 'App')
  // App이 다시 그려지게 한다. 저장하지 못해 나가지 못하고 묻는 길이다.
  await button(page, '내 집 목록으로').click()
  const notice = page.getByRole('alert').filter({ hasText: '‘앱’ 부분에 문제가 생겼습니다' })
  await expect(notice).toContainText('편집한 내용은 남아 있습니다')
  await expect(page.getByText('저장됨')).toHaveCount(0)
  await shot(page, 'crash-app')
  await expectBackup(page, 2601)
  await expect(notice).toContainText('백업 파일을 만들었습니다')
  await expectLeaveWarning(page)
  await button(page, '다시 시도').click()
  await expect(notice).toBeVisible()
  await setFault(page, null)
  await button(page, '다시 시도').click()
  await expectRecovery(page)
})

test('App이 무너져 있는 동안 저장이 되살아나면 그대로 저장되고, 뒤로 가면 목록이 나온다', async ({ page }) => {
  await startUnsaved(page)
  await setFault(page, 'App')
  await button(page, '내 집 목록으로').click()
  await expect(page.getByRole('alert')).toContainText('‘앱’ 부분에 문제가 생겼습니다')
  await setFull(page, false)
  // 떠나려 하면 남은 것을 저장해 본다.
  await page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })))
  await expect.poll(() => heightOf(page)).toBe(2601)
  await page.goBack()
  await setFault(page, null)
  await button(page, '다시 시도').click()
  await expect(page.getByRole('heading', { name: '이어서 하기' })).toBeVisible()
})

test('알림이 계속 실패해도 편집 화면은 남고, 편집을 저장할 수 있다', async ({ page }) => {
  await startUnsaved(page)
  await setFault(page, 'Toasts')
  await expectBackup(page, 2601)
  await page.waitForTimeout(300)
  await expect(page.getByText(/부분에 문제가 생겼습니다/)).toHaveCount(0)
  await expect(plan(page)).toBeVisible()
  await expectLeaveWarning(page)
  await setFault(page, null)
  // 다음 알림부터는 다시 보인다.
  await expectBackup(page, 2601)
  await expect(page.getByText('백업 파일을 만들었습니다.').first()).toBeVisible()
  await expectRecovery(page)
})

test('집을 나가거나 다른 집을 열면 앞의 집은 닫히고, 같은 집을 다시 열어도 부딪히지 않는다', async ({ page }) => {
  await startExample(page)
  await write(page, '2500')
  await button(page, '내 집 목록으로').click()
  await page.getByRole('button', { name: /빈 집에서/ }).click()
  await saved(page)
  const blank = page.url()
  await write(page, '2400')
  await button(page, '내 집 목록으로').click()
  await page.getByRole('button', { name: /^예시 집 ?방 \d+개/ }).first().click()
  await expect(ceiling(page)).toHaveValue('2500')
  await expect(button(page, '실행 취소')).toBeDisabled()
  await write(page, '2550')
  await saved(page)
  // 주소로 바로 다른 집에 간다.
  await page.evaluate((url) => { location.hash = new URL(url).hash }, blank)
  await expect(ceiling(page)).toHaveValue('2400')
  await write(page, '2450')
  await saved(page)
  expect(await heightOf(page)).toBe(2450)
  await page.goBack()
  await expect(ceiling(page)).toHaveValue('2550')
  await expect(page.getByRole('dialog')).toHaveCount(0)
})
