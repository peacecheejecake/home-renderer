import { expect, test, type Browser, type Page } from '@playwright/test'
import { button, choose, plan, planImage, saved, shot, side, startExample, storedScene, watch } from './support.ts'

/**
 * 앱 AI 공통 화면(M4-5). 시험 서버는 개발 설정의 가짜 AI(HOME_RENDERER_AI_FAKE)라 바깥으로 요청하지 않는다.
 * 시험 기능 TEST_SUGGEST는 앱이 보낸 제안 초안을 그대로 돌려준다. 초안은 지금 층의 방 두 개(id 순: 방 3, 욕실)로 만든다.
 * - floor-1: 방 3 바닥 색(비어 있어 기본으로 고름), name-1: 방 3 이름(직접 정한 값이라 고르지 않음)
 * - floor-2: 욕실 바닥 색, fixture: 욕실 가운데 새 설비 'AI 시험 설비'
 */

const dialog = (page: Page) => page.getByRole('dialog')
const suggestionRow = (page: Page, name: string | RegExp) => dialog(page).getByRole('list', { name: '제안 목록' }).getByRole('listitem').filter({ hasText: name })

async function login(page: Page, sub: string) {
  await expect(page.getByRole('heading', { name: '가짜 로그인(시험용)' })).toBeVisible()
  await page.getByLabel('sub').fill(sub)
  await page.getByLabel('이름').fill(sub)
  await page.getByLabel('이메일').fill(`${sub}@example.com`)
  await page.getByRole('button', { name: '로그인' }).click()
}

/** 첫 화면에서 로그인한다. */
async function loginFromStart(page: Page, sub: string) {
  await page.goto('/')
  await button(page, 'Google로 로그인').click()
  await login(page, sub)
  await expect(page.getByText('로그인했습니다.')).toBeVisible()
  // 서버 집 목록을 읽는 중에 다른 주소로 가면 WebKit이 끊긴 요청을 오류로 남긴다.
  await page.waitForLoadState('networkidle')
}

/** 예시 집에 평면도 그림(보낼 이미지)을 깐다. */
async function exampleWithPlan(page: Page, title?: string) {
  await startExample(page)
  if (title) {
    await page.getByLabel('집 이름').fill(title)
    await page.getByLabel('집 이름').press('Enter')
  }
  await button(page, '평면도 그림').click()
  await choose(page, () => button(page, '평면도 올리기').click(), await planImage(page))
  await button(page, '적용').click()
  // 적용을 누르기 전에도 '저장됨'이므로 그림이 집에 들어갈 때까지 기다린다.
  await expect.poll(async () => Object.values((await storedScene(page)).levels)[0]!.underlay, { timeout: 15_000 }).toBeDefined()
  await saved(page)
}

async function openAi(page: Page) {
  await page.getByRole('button', { name: '메뉴' }).click()
  await page.getByRole('button', { name: 'AI 작업과 사용량' }).click()
  await expect(dialog(page).getByRole('heading', { name: 'AI 작업과 사용량' })).toBeVisible()
}

/** 시험 분석을 시작해 비용을 확인하고 보낸다. 처음이면 전송에 동의한다. */
async function runTest(page: Page, { first = false } = {}) {
  await dialog(page).getByRole('button', { name: 'AI 시험 분석 시작' }).click()
  await expect(dialog(page).getByRole('heading', { name: 'AI 시험 분석: 보내기 전 확인' })).toBeVisible()
  await expect(dialog(page).getByRole('img', { name: '보낼 이미지 1' })).toBeVisible()
  if (first) {
    await expect(dialog(page).getByText(/Anthropic\(Claude를 만든 회사\)으로 전송됩니다/).first()).toBeVisible()
    await expect(button(page, '동의하고 비용 보기')).toBeDisabled()
    await dialog(page).getByLabel('이 기능에서 이미지를 보내는 데 동의합니다').check()
    await button(page, '동의하고 비용 보기').click()
  }
}

test('이 기기의 집: 로그인 안내, 동의, 비용, 진행, 제안 적용과 한 번에 되돌리기, 새로고침 뒤 다시 찾기', async ({ page }) => {
  const problems = watch(page)
  await exampleWithPlan(page)

  // 로그인하지 않으면 이유와 로그인 단추를 보인다(기준 1).
  await openAi(page)
  await expect(dialog(page).getByText('AI 분석은 로그인해야 쓸 수 있습니다.')).toBeVisible()
  await dialog(page).getByRole('button', { name: '로그인' }).click()
  await login(page, 'ai-local')
  await expect(plan(page).locator('> g').first()).toBeAttached()

  await openAi(page)
  await expect(dialog(page).getByText(/내 몫/).first()).toBeVisible()
  await expect(dialog(page).getByText('$0 씀 / $3.00 · 남은 금액 $3.00')).toBeVisible()
  await runTest(page, { first: true })
  // 최대·보통 비용(원화 참고)과 남은 금액(기준 2)
  await expect(dialog(page).getByText(/^최대 \$0\.\d\d\(약 [\d,]+원\), 보통 \$0\.\d\d/)).toBeVisible()
  await expect(dialog(page).getByText('이번 달 남은 금액: 내 몫 $3.00 / $3.00, 서버 전체 $10.00')).toBeVisible()
  await shot(page, 'ai-start')
  await button(page, '분석 시작').click()
  await expect(page.getByText('AI 시험 분석을(를) 시작했습니다. 끝나면 알려 드립니다.')).toBeVisible()
  await expect(dialog(page).getByRole('list').filter({ hasText: 'AI 시험 분석' }).getByText(/^끝남 · \$/)).toBeVisible({ timeout: 15_000 })
  await expect(dialog(page).getByText('$0.01 미만 씀 / $3.00 · 남은 금액 $2.99')).toBeVisible()

  // 제안 목록(기준 5): 기본 선택, 직접 정한 값, 지금 값과 제안 값, 근거
  await dialog(page).getByRole('button', { name: 'AI 시험 분석 제안 보기' }).click()
  await expect(dialog(page).getByRole('heading', { name: 'AI 시험 분석 제안' })).toBeVisible()
  const floor = suggestionRow(page, '방 3 바닥 색')
  await expect(floor.getByRole('checkbox')).toBeChecked()
  await expect(floor).toContainText('지금 (비어 있음)')
  await expect(floor).toContainText('제안 #c8a27a')
  await expect(floor).toContainText('신뢰도 80%')
  await expect(floor).toContainText('읽은 글자: “밝은 나무 바닥”')
  await floor.getByRole('button', { name: '근거 보기' }).click()
  await expect(floor.getByRole('img', { name: '근거 영역' })).toBeVisible()
  const name = suggestionRow(page, '방 3 이름')
  await expect(name.getByRole('checkbox')).not.toBeChecked()
  await expect(name).toContainText('직접 정한 값')
  await expect(suggestionRow(page, '새 설비: AI 시험 설비').getByRole('checkbox')).toBeChecked()
  await suggestionRow(page, '욕실 바닥 색').getByRole('checkbox').uncheck()
  await shot(page, 'ai-suggestions')
  await button(page, '고른 제안 2개 적용').click()
  await expect(page.getByText('제안 2개를 적용했습니다.')).toBeVisible()
  // 적용한 것은 목록에서 빠지거나 '이미 만듦'이 된다.
  await expect(suggestionRow(page, '새 설비: AI 시험 설비')).toContainText('이미 만듦')
  await expect(suggestionRow(page, '방 3 바닥 색')).toHaveCount(0)
  await button(page, '닫기').click()
  await saved(page)
  let scene = await storedScene(page)
  expect(scene.rooms['room-3']!.floorColor).toBe('#c8a27a')
  expect(scene.rooms['room-3']!.name).toBe('방 3')
  expect(scene.rooms['room-bath']!.floorColor).toBeUndefined()
  const fixture = Object.values(scene.fixtures).find((f) => f.name === 'AI 시험 설비')!
  expect(fixture.provenance).toMatchObject({ name: { source: 'ai', confidence: 0.7 } })

  // 한 번에 되돌린다.
  await page.getByRole('button', { name: '실행 취소' }).first().click()
  await saved(page)
  scene = await storedScene(page)
  expect(scene.rooms['room-3']!.floorColor).toBeUndefined()
  expect(Object.values(scene.fixtures).some((f) => f.name === 'AI 시험 설비')).toBe(false)

  // 새로고침해도 서버 작업을 다시 찾고(기준 4), 지운 새 요소는 '다시 만들기'로 고르지 않은 상태다(M4-4에서 넘어온 것).
  await page.reload()
  await expect(plan(page).locator('> g').first()).toBeAttached()
  await openAi(page)
  await dialog(page).getByRole('button', { name: 'AI 시험 분석 제안 보기' }).click()
  const again = suggestionRow(page, '새 설비: AI 시험 설비')
  await expect(again).toContainText('지웠던 것 다시 만들기')
  await expect(again.getByRole('checkbox')).not.toBeChecked()
  await expect(suggestionRow(page, '방 3 바닥 색').getByRole('checkbox')).toBeChecked()
  await button(page, '닫기').click()

  // 같은 입력은 비용 없이 이전 결과를 쓴다(기준 2). 다시 분석을 고르면 비용이 다시 보인다.
  await openAi(page)
  await runTest(page)
  await expect(dialog(page).getByText('같은 입력의 이전 결과를 다시 씁니다. 비용 없음')).toBeVisible()
  await dialog(page).getByLabel(/이전 결과를 쓰지 않고 다시 분석/).check()
  await expect(dialog(page).getByText(/^최대 \$0\.\d\d/)).toBeVisible()
  await dialog(page).getByLabel(/이전 결과를 쓰지 않고 다시 분석/).uncheck()
  await button(page, '이전 결과 받기').click()
  await expect(page.getByText('이전 결과를 비용 없이 받았습니다.')).toBeVisible()
  await expect(dialog(page).getByRole('heading', { name: 'AI 시험 분석 제안' })).toBeVisible()
  expect(problems).toEqual([])
})

test('진행 중인 작업을 취소하고 다시 시도한다. 다시 시도할 수 없는 실패는 수동 입력을 안내한다(기준 4)', async ({ page }) => {
  const problems = watch(page)
  await loginFromStart(page, 'ai-retry')
  await exampleWithPlan(page)
  // 첫 작업은 오래 걸리게, 둘째는 거절되게 요청을 바꾼다.
  let turn = 0
  await page.route('**/api/ai/jobs', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    turn++
    const body = route.request().postDataJSON() as { options: Record<string, unknown> }
    if (turn === 1) body.options.waitMs = 60_000
    if (turn === 2) body.options.fail = 'refusal'
    await route.fallback({ postData: JSON.stringify(body) })
  })
  await openAi(page)
  await runTest(page, { first: true })
  await button(page, '분석 시작').click()
  const job = dialog(page).getByRole('list').getByRole('listitem').first()
  await expect(job).toContainText('분석 중…', { timeout: 10_000 })
  await expect(job).toContainText('취소해도 이미 처리된 호출의 비용은 날 수 있습니다.')
  // 다른 화면에 다녀와도 그대로 찾는다.
  await button(page, '닫기').click()
  await button(page, '내 집 목록으로').click()
  await page.getByRole('button', { name: /^예시 집 ?방 \d+개/ }).first().click()
  await openAi(page)
  await expect(job).toContainText('분석 중…')
  await dialog(page).getByRole('button', { name: 'AI 시험 분석 취소' }).click()
  await expect(job).toContainText('취소함')

  await dialog(page).getByRole('button', { name: 'AI 시험 분석 다시 시도' }).click()
  await expect(dialog(page).getByText(/^최대 \$0\.\d\d/)).toBeVisible()
  await button(page, '분석 시작').click()
  await expect(job).toContainText('실패: AI가 이 요청을 처리하지 않았습니다', { timeout: 15_000 })
  await expect(job).toContainText('직접 입력해 주세요')
  // 거절은 다시 해도 같으므로 다시 시도가 없다(앞의 취소한 작업에는 있다).
  await expect(job.getByRole('button', { name: 'AI 시험 분석 다시 시도' })).toHaveCount(0)
  await expect(dialog(page).getByRole('listitem').filter({ hasText: '취소함' }).getByRole('button', { name: 'AI 시험 분석 다시 시도' })).toBeVisible()
  await expect(page.getByText(/AI 시험 분석을\(를\) 하지 못했습니다/)).toBeVisible()

  // 셋째는 그대로 끝난다.
  await runTest(page)
  await button(page, '분석 시작').click()
  await expect(job).toContainText(/끝남 · \$/, { timeout: 15_000 })
  expect(problems).toEqual([])
})

test('쓸 수 없는 까닭(허용 안 됨, 키 없음, 상한 도달)과 수동으로 하는 길을 보인다(기준 1)', async ({ page }) => {
  const problems = watch(page)
  await loginFromStart(page, 'ai-stranger')
  await exampleWithPlan(page)
  await openAi(page)
  await expect(dialog(page).getByText('AI 분석은 운영자가 허용한 사람만 쓸 수 있습니다.')).toBeVisible()
  await button(page, '닫기').click()

  await page.route('**/api/ai/usage', (route) => route.fulfill({ json: { status: 'disabled' } }))
  await openAi(page)
  await expect(dialog(page).getByText('이 서버에는 AI 분석이 설정되어 있지 않습니다.')).toBeVisible()
  await button(page, '닫기').click()

  const view = { limitUsd: 2, usedUsd: 2, reservedUsd: 0, remainingUsd: 0 }
  await page.unroute('**/api/ai/usage')
  await page.route('**/api/ai/usage', (route) => route.fulfill({
    json: { status: 'ok', month: '2026-12', resetsAt: Date.UTC(2026, 11, 31, 15), server: { ...view, limitUsd: 5, usedUsd: 3, remainingUsd: 2 }, user: view, features: ['TEST_SUGGEST'], krwPerUsd: null },
  }))
  await openAi(page)
  await expect(dialog(page).getByRole('button', { name: 'AI 시험 분석 시작' })).toBeDisabled()
  await expect(dialog(page).getByText('이번 달 AI 사용 한도에 닿았습니다. 1월 1일에 다시 찹니다. ‘속성에서 직접 고치기’으로 직접 할 수 있습니다.')).toBeVisible()
  await dialog(page).getByRole('button', { name: '속성에서 직접 고치기' }).click()
  await expect(dialog(page)).toHaveCount(0)
  expect(problems.filter((p) => !p.includes('401'))).toEqual([])
})

/** 쓰기 링크로 다른 브라우저 문맥의 편집자가 같은 집을 연다. */
async function editorJoins(browser: Browser, owner: Page, spaceId: string) {
  const origin = new URL(owner.url()).origin
  const created = await owner.request.post(`/api/spaces/${spaceId}/links`, { data: { kind: 'write' }, headers: { origin } })
  const { token } = await created.json() as { token: string }
  const context = await browser.newContext()
  const other = await context.newPage()
  await loginFromStart(other, 'ai-other')
  const opened = await other.request.post('/api/share/open', { data: { token }, headers: { origin } })
  expect((await opened.json() as { kind: string }).kind).toBe('write')
  await other.goto(`/#/server/${encodeURIComponent(spaceId)}/main`)
  await expect(other.locator('.save.live')).toHaveText('실시간 연결됨', { timeout: 15_000 })
  return { other, context }
}

/** 실시간 연결의 편집(submit)을 쥐고 있다가 release로 보낸다. 그사이 다른 사람의 편집이 먼저 확정되게 한다. */
async function holdSubmits(page: Page) {
  const state = { hold: false, held: [] as (() => void)[], release() {
    state.hold = false
    for (const send of state.held.splice(0)) send()
  } }
  await page.routeWebSocket(/\/live$/, (ws) => {
    const server = ws.connectToServer()
    ws.onMessage((message) => {
      if (state.hold && typeof message === 'string' && message.includes('"type":"submit"')) state.held.push(() => server.send(message))
      else server.send(message)
    })
  })
  return state
}

async function selectRoom(page: Page, name: string) {
  const label = plan(page).locator('[data-label^="room:"]').filter({ hasText: name })
  const box = (await label.boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await expect(side(page).getByLabel('이름')).toHaveValue(name)
}

test('서버 집: 다른 편집자가 그사이 고치거나 지운 항목은 건너뛰고 나머지만 적용해 서로 보인다(기준 6)', async ({ page, browser }) => {
  const problems = watch(page)
  const title = `AI 시험 집 ${Date.now()}`
  const live = await holdSubmits(page)
  await loginFromStart(page, 'ai-owner')
  await exampleWithPlan(page, title)
  await button(page, '내 집 목록으로').click()
  await button(page, `${title} 서버로 옮기기`).click()
  await page.getByRole('dialog').getByRole('button', { name: '옮기기', exact: true }).click()
  await expect(page.getByText('서버로 옮겼습니다.')).toBeVisible({ timeout: 20_000 })
  await page.getByRole('list', { name: '서버의 집 목록' }).getByRole('button', { name: `${title} 열기` }).click()
  await expect(page.locator('.save.live')).toHaveText('실시간 연결됨', { timeout: 15_000 })
  const spaceId = decodeURIComponent(new URL(page.url()).hash.split('/')[2]!)
  const { other, context } = await editorJoins(browser, page, spaceId)

  await openAi(page)
  await runTest(page, { first: true })
  // 서버 집은 이미지를 올리지 않고 공간의 이미지를 가리킨다.
  await expect(dialog(page).getByText(/^최대 \$0\.\d\d/)).toBeVisible()
  await button(page, '분석 시작').click()
  await dialog(page).getByRole('button', { name: 'AI 시험 분석 제안 보기' }).click({ timeout: 15_000 })
  await expect(suggestionRow(page, '방 3 이름').getByRole('checkbox')).not.toBeChecked()

  // 다른 편집자가 방 3 이름을 바꾸고 욕실을 지운다.
  await selectRoom(other, '방 3')
  await side(other).getByLabel('이름').fill('작은 방')
  await side(other).getByLabel('이름').press('Enter')
  await selectRoom(other, '욕실')
  await other.keyboard.press('Delete')
  await expect(suggestionRow(page, /작은 방 이름/)).toContainText('그사이 바뀜')
  await expect(suggestionRow(page, '욕실 바닥 색')).toHaveCount(0)
  await expect(suggestionRow(page, /^방 바닥 색/)).toContainText('대상 없음')
  await expect(suggestionRow(page, /작은 방 이름/).getByRole('checkbox')).toBeDisabled()
  // 지금 값으로 다시 보면 고를 수 있다(직접 정한 값이라 기본은 고르지 않음).
  await suggestionRow(page, /작은 방 이름/).getByRole('button', { name: '지금 값으로 다시 보기' }).click()
  await expect(suggestionRow(page, /작은 방 이름/)).toContainText('지금 작은 방')
  await expect(suggestionRow(page, /작은 방 이름/).getByRole('checkbox')).toBeEnabled()
  await expect(suggestionRow(page, /작은 방 이름/).getByRole('checkbox')).not.toBeChecked()

  await button(page, '고른 제안 2개 적용').click()
  // 서버가 확정한 뒤에 알린다.
  const toast = page.locator('.toast').filter({ hasText: '제안 2개를 적용했습니다.' })
  await expect(toast).toBeVisible()
  // 다른 편집자에게도 보인다.
  await expect(plan(other).getByText('AI 시험 설비', { exact: true })).toBeVisible({ timeout: 10_000 })
  // AI가 넣은 설비는 신뢰도와 관계없이 늘 '확인 필요'로 표시한다(M4-1 보고서 5.4).
  await expect(plan(other).getByText('확인 필요: AI 시험 설비')).toHaveCount(1)
  await expect(plan(other).locator('[data-label^="room:"]').filter({ hasText: '작은 방' })).toBeVisible()

  // 알림의 실행 취소로 한 번에 되돌린다(알림은 확정 뒤에 뜬다. 확정 뒤 판정은 live.spec의 알림 실행 취소 시험이 본다).
  await toast.getByRole('button', { name: '실행 취소' }).click()
  await expect(plan(other).getByText('AI 시험 설비', { exact: true })).toHaveCount(0, { timeout: 10_000 })
  await expect(suggestionRow(page, '새 설비: AI 시험 설비').getByRole('checkbox')).toBeEnabled()

  // 보낸 묶음이 서버에서 거절되면(그사이 대상이 지워짐) 적용 기록과 성공 알림을 남기지 않는다.
  live.hold = true
  // 되돌린 항목은 다시 고를 수 있다. 이번에는 이름 하나만 고른다.
  await suggestionRow(page, '작은 방 바닥 색').getByRole('checkbox').uncheck()
  await suggestionRow(page, /작은 방 이름/).getByRole('checkbox').check()
  await button(page, '고른 제안 1개 적용').click()
  await selectRoom(other, '작은 방')
  await side(other).getByRole('button', { name: '방 지우기' }).click()
  await expect(plan(page).locator('[data-label^="room:"]').filter({ hasText: '작은 방' })).toHaveCount(0)
  live.release()
  await expect(page.getByText(/제안을 적용하지 못했습니다/)).toBeVisible({ timeout: 10_000 })
  await expect(page.getByText('제안 1개를 적용했습니다.')).toHaveCount(0)
  await expect(suggestionRow(page, /^방 이름/)).toContainText('대상 없음')
  await context.close()
  expect(problems.filter((p) => !/다른 사람이 그사이 지운/.test(p))).toEqual([])
})

test('휴대폰 크기에서 키보드만으로 제안을 고르고 적용한다(기준 7)', async ({ page }) => {
  const problems = watch(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await loginFromStart(page, 'ai-phone')
  await exampleWithPlan(page)
  await openAi(page)
  await runTest(page, { first: true })
  await expect(dialog(page).getByText(/^최대 \$0\.\d\d/)).toBeVisible()
  await button(page, '분석 시작').focus()
  await page.keyboard.press('Enter')
  // 창이 바뀌어도 포커스는 새 창 안에 있다.
  await expect.poll(() => dialog(page).evaluate((d) => d.contains(document.activeElement))).toBe(true)
  await expect(dialog(page).getByRole('button', { name: 'AI 시험 분석 제안 보기' })).toBeVisible({ timeout: 15_000 })
  await dialog(page).getByRole('button', { name: 'AI 시험 분석 제안 보기' }).focus()
  await page.keyboard.press('Enter')
  const name = suggestionRow(page, '방 3 이름').getByRole('checkbox')
  await name.focus()
  await page.keyboard.press('Space')
  await expect(name).toBeChecked()
  // 창이 화면 안에 있고 가로로 넘치지 않는다.
  const box = (await dialog(page).boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(390)
  expect(await dialog(page).evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(true)
  await shot(page, 'ai-phone')
  await button(page, '고른 제안 4개 적용').focus()
  await page.keyboard.press('Enter')
  await expect(page.getByText('제안 4개를 적용했습니다.')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toHaveCount(0)
  await saved(page)
  expect((await storedScene(page)).rooms['room-3']!.name).toBe('방 3 (AI)')
  expect(problems).toEqual([])
})
