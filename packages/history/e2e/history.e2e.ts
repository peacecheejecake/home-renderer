import { expect, test, type Page } from '@playwright/test'

const list = (page: Page) => page.getByRole('region', { name: '커밋 목록' }).locator('li')
const item = (page: Page, message: string | RegExp) => page.getByRole('region', { name: '커밋 목록' }).getByRole('button', { name: message })
const pick = (page: Page, label: string, option: string) => page.getByLabel(label, { exact: true }).selectOption({ label: option })
const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true })
}

let consoleErrors: string[] = []

test.beforeEach(async ({ page }) => {
  consoleErrors = []
  page.on('console', (message) => { if (message.type() === 'error' || message.type() === 'warning') consoleErrors.push(message.text()) })
  page.on('pageerror', (error) => consoleErrors.push(error.message))
  await page.goto('/')
  await expect(list(page)).toHaveCount(50)
})

test.afterEach(() => {
  expect(consoleErrors).toEqual([])
})

test('커밋 목록을 나눠 불러오고 작성자, 공동 작성자, 시각, 부모를 보여준다', async ({ page }) => {
  const first = list(page).first()
  await expect(first).toContainText('층 이름 바꾸기 120')
  await expect(first).toContainText('최신')
  await expect(first).toContainText('지원')
  await expect(first).toContainText('함께: 친구')
  await expect(first).toContainText('부모')
  await expect(first.locator('time')).toHaveAttribute('datetime', /2026-12-/)
  await page.getByRole('button', { name: '더 보기' }).click()
  await expect(list(page)).toHaveCount(100)
  await page.getByRole('button', { name: '더 보기' }).click()
  await expect(list(page)).toHaveCount(121)
  await expect(page.getByRole('button', { name: '더 보기' })).toHaveCount(0)
  const last = list(page).last()
  await expect(last).toContainText('탈퇴한 사용자')
  await expect(last).toContainText('부모 없음')
  await expect(list(page).nth(1)).toContainText('Claude Code (지원)')
  await shot(page, 'list')
})

test('이전 스키마의 커밋도 과거 시점으로 열고, 다른 사람의 커밋이 과거 화면을 바꾸지 않는다', async ({ page }) => {
  for (let i = 0; i < 2; i++) await page.getByRole('button', { name: '더 보기' }).click()
  await item(page, /처음 만든 집/).click()
  await page.getByRole('button', { name: '이 시점 보기' }).click()
  await expect(page.getByTestId('past-schema')).toHaveText('2')
  await expect(page.getByTestId('past-level')).toHaveText('1층')
  await expect(item(page, /처음 만든 집/)).toContainText('보는 중')
  await page.evaluate(() => (window as unknown as { demo: { otherCommit(name: string): Promise<unknown> } }).demo.otherCommit('남이 바꾼 층'))
  await expect(list(page).first()).toContainText('친구: 남이 바꾼 층')
  await expect(page.getByTestId('past-level')).toHaveText('1층')
  // 목록은 새 커밋부터 다시 불러오지만 고른 커밋의 동작은 그대로 남는다.
  await expect(page.getByRole('region', { name: '커밋 동작' })).toContainText('처음 만든 집')
  await page.getByRole('button', { name: '과거 보기 닫기' }).click()
  await expect(page.getByTestId('past')).toHaveCount(0)
})

test('커밋에서 브랜치를 만들고 전환하면 그 브랜치의 이력만 보인다', async ({ page }) => {
  await item(page, /층 이름 바꾸기 115/).click()
  await page.getByRole('button', { name: '여기서 브랜치 만들기' }).click()
  const name = page.getByLabel('새 브랜치 이름')
  await name.fill('MAIN')
  await expect(page.getByText('같은 이름의 브랜치가 있습니다')).toBeVisible()
  await expect(page.getByRole('button', { name: '만들기', exact: true })).toBeDisabled()
  await name.fill('침실 안')
  await page.getByRole('button', { name: '만들기', exact: true }).click()
  await expect(page.getByTestId('notice')).toHaveText('브랜치 침실 안을(를) 만들었습니다')
  await pick(page, '편집 중인 브랜치', '침실 안')
  await expect(list(page).first()).toContainText('층 이름 바꾸기 115')
  await expect(page.getByTestId('working')).toContainText('편집 115')
  await pick(page, '편집 중인 브랜치', '거실 안')
  await expect(list(page).first()).toContainText('거실 안 3')
  await expect(list(page).nth(3)).toContainText('층 이름 바꾸기 60')
  await expect(page.getByTestId('working')).toContainText('거실 안 3')
})

test('커밋하지 않은 변경이 있으면 자동 커밋을 남기고 되돌린다', async ({ page }) => {
  await page.getByRole('button', { name: '작업본 고치기' }).click()
  await item(page, /층 이름 바꾸기 100/).click()
  await page.getByRole('button', { name: 'main을(를) 이 시점으로 되돌리기' }).click()
  const dialog = page.getByRole('alertdialog', { name: '되돌리기 확인' })
  await expect(dialog).toContainText('자동 커밋')
  await shot(page, 'revert-confirm')
  await dialog.getByRole('button', { name: '실행' }).click()
  await expect(page.getByTestId('notice')).toHaveText('2개 커밋을 만들었습니다')
  await expect(list(page).first()).toContainText('시점으로 되돌리기')
  await expect(list(page).first()).toContainText('되돌리기')
  await expect(list(page).nth(1)).toContainText('되돌리기 전 자동 커밋')
  await expect(list(page).nth(1)).toContainText('함께: 친구')
  await expect(page.getByTestId('working')).toContainText('편집 100')
})

test('같은 내용으로 되돌리면 아무것도 만들지 않는다', async ({ page }) => {
  await item(page, /층 이름 바꾸기 120/).click()
  await page.getByRole('button', { name: 'main을(를) 이 시점으로 되돌리기' }).click()
  await expect(page.getByRole('alertdialog')).toContainText('바뀌는 것이 없습니다')
  await page.getByRole('button', { name: '취소' }).click()
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
})

test('다른 브랜치의 커밋으로 main을 통째로 바꾼다', async ({ page }) => {
  await pick(page, '목록', '거실 안')
  await item(page, /거실 안 3/).click()
  await page.getByRole('button', { name: '이 커밋으로 main 바꾸기' }).click()
  await expect(page.getByRole('alertdialog')).toContainText('통째로')
  await page.getByRole('button', { name: '실행' }).click()
  await expect(page.getByTestId('notice')).toHaveText('1개 커밋을 만들었습니다')
  await expect(page.getByLabel('목록', { exact: true })).toHaveValue('main')
  await expect(list(page).first()).toContainText('다른 브랜치로 바꿈')
  await expect(list(page).first()).toContainText('거실 안의')
  await expect(list(page).nth(1)).toContainText('층 이름 바꾸기 120')
  await expect(page.getByTestId('working')).toContainText('거실 안 3')
})

test('갈라지기 전 커밋은 다른 브랜치 목록에서 골라도 되돌리기다', async ({ page }) => {
  await pick(page, '목록', '거실 안')
  await item(page, /층 이름 바꾸기 60/).click()
  await expect(page.getByRole('button', { name: 'main을(를) 이 시점으로 되돌리기' })).toBeVisible()
})

test('커밋 메시지를 적어 커밋하고, 바뀐 것이 없으면 쓰던 메시지를 남긴 채 알린다', async ({ page }) => {
  const message = page.getByLabel('커밋 메시지')
  const commit = page.getByRole('button', { name: '커밋', exact: true })
  await expect(commit).toBeDisabled()
  await message.fill('그대로')
  await commit.click()
  await expect(page.getByRole('alert')).toContainText('바뀐 것이 없습니다')
  await expect(message).toHaveValue('그대로')
  await page.getByRole('button', { name: '작업본 고치기' }).click()
  await message.fill('  소파 옮김  ')
  await commit.click()
  await expect(page.getByTestId('notice')).toHaveText('커밋했습니다')
  await expect(message).toHaveValue('')
  await expect(list(page).first()).toContainText('소파 옮김')
  await expect(list(page).first()).toContainText('함께: 친구')
})

test('읽기 링크에서는 보기만 되고 커밋, 브랜치, 되돌리기가 막힌다', async ({ page }) => {
  await page.getByLabel('읽기 링크로 보기').check()
  await expect(page.getByRole('button', { name: '커밋', exact: true })).toBeDisabled()
  await item(page, /층 이름 바꾸기 110/).click()
  await expect(page.getByRole('button', { name: '여기서 브랜치 만들기' })).toBeDisabled()
  await expect(page.getByRole('button', { name: 'main을(를) 이 시점으로 되돌리기' })).toBeDisabled()
  await page.getByRole('button', { name: '이 시점 보기' }).click()
  await expect(page.getByTestId('past-level')).toHaveText('편집 110')
})

test('키보드로 커밋을 고르고 과거 시점을 연다', async ({ page }) => {
  await item(page, /층 이름 바꾸기 119/).focus()
  await page.keyboard.press('Enter')
  await expect(item(page, /층 이름 바꾸기 119/)).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: '이 시점 보기' }).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('past-level')).toHaveText('편집 119')
})

test('휴대폰 폭에서 가로로 넘치지 않는다', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 740 })
  await item(page, /층 이름 바꾸기 120/).click()
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow).toBeLessThanOrEqual(0)
  await shot(page, 'mobile')
})
