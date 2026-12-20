import { expect, test, type Page } from '@playwright/test'

const panel = (page: Page) => page.getByRole('dialog', { name: /main에 병합/ })
const conflict = (page: Page, title: string | RegExp) => panel(page).getByRole('group', { name: title })
const summary = (page: Page) => page.getByTestId('merge-summary')
const mergeButton = (page: Page) => panel(page).getByRole('button', { name: '병합', exact: true })
const notice = (page: Page) => page.getByTestId('notice')
const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/merge-${name}.png`, fullPage: true })
}

let consoleErrors: string[] = []

test.beforeEach(async ({ page }) => {
  consoleErrors = []
  page.on('console', (message) => { if (message.type() === 'error' || message.type() === 'warning') consoleErrors.push(message.text()) })
  page.on('pageerror', (error) => consoleErrors.push(error.message))
  await page.goto('/merge.html')
  await expect(summary(page)).toContainText('충돌 4개')
})

test.afterEach(() => {
  expect(consoleErrors).toEqual([])
})

test('충돌을 양쪽 값과 함께 보이고, 필드·기하 충돌을 모두 골라야 병합할 수 있다', async ({ page }) => {
  await expect(summary(page)).toContainText('고를 것 3개')
  const sofa = conflict(page, '소파 (가구)')
  await expect(sofa).toContainText('양쪽이 위치을(를) 서로 다르게 바꿨습니다.')
  await expect(sofa).toContainText('위치 (1,300, 1,900)')
  await expect(sofa).toContainText('위치 (1,700, 1,500)')
  await expect(sofa).toContainText('아직 고르지 않았습니다.')
  // 삭제 충돌은 기본이 살리기다(사용자 결정 D).
  const bed = conflict(page, '침대 (가구)')
  await expect(bed.getByRole('radio', { name: /살리기 \(거실 안 쪽\)/ })).toBeChecked()
  await expect(bed).toContainText('고침: 위치')
  await expect(bed).toContainText('기본은 살리기입니다.')
  await expect(conflict(page, /벽 · 길이 .* 외 3개/)).toContainText('따로 합치면: 끝이 다른 벽에 닿지 않았습니다.')
  await expect(mergeButton(page)).toBeDisabled()
  await expect(panel(page)).toContainText('충돌을 모두 고르면 자동으로 정한 것과 새 문제를 보입니다.')
  await expect(panel(page)).toContainText('거실 안 브랜치에 커밋하지 않은 편집 2개는 병합에 들지 않습니다.')

  await panel(page).getByRole('button', { name: '모두 거실 안 쪽' }).click()
  await expect(summary(page)).not.toContainText('고를 것')
  await expect(summary(page)).toContainText('자동으로 정한 것 3개')
  await conflict(page, '큰 거실 (방)').getByRole('radio', { name: /main 쪽/ }).check()
  await expect(conflict(page, '큰 거실 (방)').getByRole('radio', { name: /main 쪽/ })).toBeChecked()
  const auto = panel(page).getByRole('region', { name: '자동으로 정한 것' })
  await expect(auto).toContainText('책상 (가구)')
  await expect(auto).toContainText('식탁 (가구)')
  await expect(auto).not.toContainText('소파')
  await expect(panel(page).getByRole('region', { name: '새 문제' })).toContainText('병합해도 새로 생기는 문제가 없습니다.')
  await shot(page, 'conflicts')
  await expect(mergeButton(page)).toBeEnabled()
  await mergeButton(page).click()
  await expect(notice(page)).toContainText('병합 커밋을 만들었습니다: 거실 안을(를) main에 병합')
  await expect(page.getByTestId('merged')).toBeVisible()
  const compare = page.getByRole('region', { name: '비교 목록' })
  // 방 이름은 main 쪽을 골라 그대로이고, 침대는 살렸다.
  await expect(compare.getByRole('region', { name: '큰 거실' })).toContainText('소파 (가구)')
  await expect(compare).not.toContainText('가족실')
  await expect(compare.getByRole('region', { name: '침실' })).toContainText('침대 (가구)')
})

test('"모두 main 쪽"은 삭제 충돌도 main 쪽(지우기)으로 고른다', async ({ page }) => {
  await panel(page).getByRole('button', { name: '모두 main 쪽' }).click()
  await expect(conflict(page, '침대 (가구)').getByRole('radio', { name: /지우기 \(main 쪽\)/ })).toBeChecked()
  await expect(summary(page)).toContainText('자동으로 정한 것')
  await expect(mergeButton(page)).toBeEnabled()
})

test('고른 뒤 그 충돌의 값이 바뀌면 다시 고르게 하고 병합을 막는다', async ({ page }) => {
  await panel(page).getByRole('button', { name: '모두 거실 안 쪽' }).click()
  await expect(mergeButton(page)).toBeEnabled()
  await page.getByRole('button', { name: '그사이 main 작업본 고치기' }).click()
  const living = conflict(page, '거실 (그사이 바뀜) (방)')
  await expect(living).toContainText('고른 뒤에 값이 바뀌었습니다. 다시 고르세요.')
  await expect(living).toContainText('“거실 (그사이 바뀜)”')
  await expect(living.getByRole('radio', { checked: true })).toHaveCount(0)
  await expect(summary(page)).toContainText('고를 것 1개')
  await expect(mergeButton(page)).toBeDisabled()
  await living.getByRole('radio', { name: /거실 안 쪽/ }).check()
  await expect(mergeButton(page)).toBeEnabled()
})

test('결과가 넘어와도 고를 것이 남으면 병합 창이 스스로 막는다(지난 결과를 잠깐 받는 경우)', async ({ page }) => {
  await panel(page).getByRole('button', { name: '모두 거실 안 쪽' }).click()
  await expect(mergeButton(page)).toBeEnabled()
  await page.evaluate(() => (window as unknown as { demo: { stickyOutcome(): void } }).demo.stickyOutcome())
  await page.getByRole('button', { name: '그사이 main 작업본 고치기' }).click()
  await expect(summary(page)).toContainText('고를 것 1개')
  // 지난 결과가 그대로 보이지만 병합할 수 없다.
  await expect(panel(page).getByRole('region', { name: '자동으로 정한 것' })).toBeVisible()
  await expect(mergeButton(page)).toBeDisabled()
})

test('삭제 충돌의 지정이 없어도 병합할 때 기본(살리기)을 채워 보낸다', async ({ page }) => {
  await panel(page).getByRole('button', { name: '모두 거실 안 쪽' }).click()
  await page.evaluate(() => (window as unknown as { demo: { dropDeleteChoices(): void } }).demo.dropDeleteChoices())
  await expect(conflict(page, '침대 (가구)').getByRole('radio', { name: /살리기/ })).toBeChecked()
  await expect(mergeButton(page)).toBeEnabled()
  // 데모의 mergeBranch는 모든 충돌의 지정이 없으면 병합하지 않고 다시 고르게 한다.
  await mergeButton(page).click()
  await expect(notice(page)).toContainText('병합 커밋을 만들었습니다')
})

test('구조 문제가 생기면 기본 단추가 "병합하지 않기"이고 세 길을 고른다', async ({ page }) => {
  await page.getByLabel('시나리오').selectOption({ label: '구조 문제' })
  await expect(summary(page)).toContainText('충돌 1개')
  await panel(page).getByRole('button', { name: '모두 main 쪽' }).click()
  const issues = panel(page).getByRole('region', { name: '새 문제' })
  await expect(issues.getByRole('region', { name: '구조 문제' })).toContainText('다른 문이나 창과 겹칩니다.')
  await expect(issues.getByRole('region', { name: '확인할 것' })).toContainText('다른 가구나 설비와 부딪힙니다.')
  await expect(panel(page).getByRole('alert')).toContainText('병합하면 구조 문제가 1개 생깁니다.')
  const actions = panel(page).getByRole('group', { name: '병합 동작' }).getByRole('button')
  await expect(actions).toHaveText(['병합하지 않기', '먼저 거실 안에서 맞추기', '그래도 병합'])
  await expect(mergeButton(page)).toHaveCount(0)
  await shot(page, 'structure')

  await issues.getByRole('button', { name: /창 · 폭/ }).click()
  await expect(notice(page)).toContainText('문제: 창 · 폭 1,200 mm, 창 · 폭 1,200 mm')

  await panel(page).getByRole('button', { name: '먼저 거실 안에서 맞추기' }).click()
  await expect(notice(page)).toContainText('먼저 거실 안에서 맞추기를 골랐습니다')
  await expect(panel(page)).toHaveCount(0)
  await page.getByRole('button', { name: '병합 창 다시 열기' }).click()
  await panel(page).getByRole('button', { name: '병합하지 않기' }).click()
  await expect(notice(page)).toHaveText('병합하지 않았습니다')
  await page.getByRole('button', { name: '병합 창 다시 열기' }).click()
  await panel(page).getByRole('button', { name: '그래도 병합' }).click()
  await expect(notice(page)).toContainText('병합 커밋을 만들었습니다 (구조 문제를 알고 병합)')
})

test('충돌이 없으면 바로 병합할 수 있다', async ({ page }) => {
  await page.getByLabel('시나리오').selectOption({ label: '충돌 없음' })
  await expect(summary(page)).toContainText('충돌 0개 · 자동으로 정한 것 1개')
  await expect(panel(page).getByRole('region', { name: '충돌' })).toHaveCount(0)
  await mergeButton(page).click()
  await expect(notice(page)).toContainText('병합 커밋을 만들었습니다')
})

test('기하 묶음의 자리 보기는 묶음의 모든 항목을 넘긴다(M5-8, M5-4에서 넘긴 것)', async ({ page }) => {
  const group = conflict(page, /벽 · 길이 .* 외 3개/)
  await group.getByRole('button', { name: '자리 보기 (4곳)' }).click()
  await expect(notice(page)).toContainText('자리: 4곳 (')
  const listed = (await notice(page).textContent())!.replace(/^.*\(|\)$/g, '').split(', ')
  expect(new Set(listed).size).toBe(4)
  // 항목이 하나인 충돌은 단추 글에 수를 붙이지 않는다.
  await conflict(page, '소파 (가구)').getByRole('button', { name: '자리 보기', exact: true }).click()
  await expect(notice(page)).toHaveText('선택: 소파 (가구)')
})

test('시간 안에 검사하지 못한 결과는 "검사하지 못함"을 보이고 병합은 막지 않으며, 넘겨받은 알림을 보인다(M5-8)', async ({ page }) => {
  await page.getByLabel('시나리오').selectOption({ label: '충돌 없음' })
  await expect(summary(page)).toContainText('충돌 0개')
  await page.evaluate(() => (window as unknown as { demo: { uncheckedOutcome(): void } }).demo.uncheckedOutcome())
  await expect(panel(page)).toContainText('(검사하지 못함)')
  await expect(panel(page)).not.toContainText('병합해도 새로 생기는 문제가 없습니다.')
  await expect(panel(page).getByRole('note').filter({ hasText: '통째로 바꿉니다' })).toBeVisible()
  await mergeButton(page).click()
  await expect(notice(page)).toContainText('병합 커밋을 만들었습니다')
})

test('비교 목록은 방별로 묶고 종류로 거르며 숨긴 항목 수를 보이고, 누르면 선택을 알린다', async ({ page }) => {
  const compare = page.getByRole('region', { name: '비교 목록' })
  await expect(compare.getByRole('region', { name: '방 3' })).toContainText('책상 (가구)')
  await expect(compare.getByRole('region', { name: '벽·문·창' })).toContainText('이동')
  await expect(compare.getByRole('status')).toHaveText('10개 보임 · 숨긴 항목 출처만 바뀜 1개, 가구 정보 1개')
  await compare.getByRole('button', { name: '이동 5' }).click()
  await expect(compare.getByRole('button', { name: '이동 5' })).toHaveAttribute('aria-pressed', 'false')
  await expect(compare.getByRole('status')).toHaveText('5개 보임 · 숨긴 항목 출처만 바뀜 1개, 가구 정보 1개, 거른 종류 5개')
  await expect(compare.getByRole('region', { name: '벽·문·창' })).toHaveCount(0)
  await compare.getByRole('button', { name: '출처·가구 정보도 보기' }).click()
  await expect(compare.getByRole('region', { name: '가구 정보' })).toContainText('책상')
  await expect(compare.getByRole('status')).toHaveText('7개 보임 · 숨긴 항목 거른 종류 5개')
  await expect(compare.getByRole('region', { name: '벽·문·창' })).toContainText('출처만 바뀜: 두께')
  await compare.getByRole('button', { name: /책상 \(가구\)/ }).click()
  await expect(notice(page)).toHaveText('선택: 책상 (가구)')
  await expect(compare.getByRole('button', { name: /책상 \(가구\)/ })).toHaveAttribute('aria-pressed', 'true')
  await conflict(page, '소파 (가구)').getByRole('button', { name: '자리 보기' }).click()
  await expect(notice(page)).toHaveText('선택: 소파 (가구)')
})

test('키보드만으로 고르고 병합하며, Esc로 닫는다', async ({ page, browserName }) => {
  // Safari(WebKit)는 기본 설정에서 Tab이 단추를 건너뛰고 Option+Tab으로 간다.
  const tab = browserName === 'webkit' ? 'Alt+Tab' : 'Tab'
  // 창이 열리면 제목에 초점이 간다.
  await expect(panel(page).getByRole('heading', { level: 2 })).toBeFocused()
  const pressUntilFocused = async (locator: ReturnType<Page['locator']>) => {
    for (let i = 0; i < 80; i++) {
      if (await locator.evaluate((el) => el === document.activeElement)) return
      await page.keyboard.press(tab)
    }
    throw new Error('초점이 닿지 않습니다')
  }
  await pressUntilFocused(panel(page).getByRole('button', { name: '모두 main 쪽' }))
  await page.keyboard.press('Enter')
  await expect(mergeButton(page)).toBeEnabled()
  // 라디오는 화살표로 쪽을 바꾼다.
  const sofa = conflict(page, '소파 (가구)')
  await pressUntilFocused(sofa.getByRole('radio', { name: /main 쪽/ }))
  await page.keyboard.press('ArrowRight')
  await expect(sofa.getByRole('radio', { name: /거실 안 쪽/ })).toBeChecked()
  await page.keyboard.press('Escape')
  await expect(notice(page)).toHaveText('병합하지 않았습니다')
  await page.getByRole('button', { name: '병합 창 다시 열기' }).click()
  await pressUntilFocused(mergeButton(page))
  await page.keyboard.press('Enter')
  await expect(notice(page)).toContainText('병합 커밋을 만들었습니다')
})

test.describe('휴대폰 크기', () => {
  test.use({ viewport: { width: 375, height: 667 }, hasTouch: true })

  test('가로로 넘치지 않고 모든 단추의 높이가 40px 이상이다', async ({ page }) => {
    await panel(page).getByRole('button', { name: '모두 거실 안 쪽' }).tap()
    await expect(mergeButton(page)).toBeEnabled()
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(overflow).toBeLessThanOrEqual(0)
    for (const button of await page.getByRole('button').all()) {
      const box = await button.boundingBox()
      if (box) expect(box.height).toBeGreaterThanOrEqual(40)
    }
    await shot(page, 'phone')
    await mergeButton(page).tap()
    await expect(notice(page)).toContainText('병합 커밋을 만들었습니다')
  })
})
