import { expect, test, type Browser, type Page, type WebSocketRoute } from '@playwright/test'
import { button, plan, shot, side, watch } from './support.ts'

/**
 * 병합 화면(M5-8, VC-6, VC-7). 소유자와 쓰기 권한 손님이 서로 다른 브라우저 문맥으로 같은 집에 붙는다.
 * 브랜치에서 고친 것을 main에 병합하면 main을 편집하던 사람의 화면이 바로 바뀌고 알림이 뜬다.
 */

const status = (page: Page) => page.locator('.save.live')
const roomLabel = (page: Page, name: string) => plan(page).locator('[data-label^="room:"]').filter({ hasText: name })
const dialog = (page: Page) => page.getByRole('dialog')
const historyDialog = (page: Page) => page.getByRole('dialog', { name: '이력' })
const mergePanel = (page: Page) => page.getByRole('dialog', { name: /에 병합$/ })
const mark = (page: Page, part: 'emphasis' | 'emphasis-ghost', kind: string) =>
  plan(page).locator(`[data-part="${part}"][data-kind="${kind}"]`)
const BRANCH = '거실 안'

async function fakeLogin(page: Page, sub: string) {
  const heading = page.getByRole('heading', { name: '가짜 로그인(시험용)' })
  await expect(heading).toBeVisible()
  await page.getByLabel('sub').fill(sub)
  await page.getByLabel('이름').fill(sub === 'merge-owner' ? '집주인' : '손님')
  await page.getByLabel('이메일').fill(`${sub}@example.com`)
  await page.getByRole('button', { name: '로그인' }).click()
}

async function login(page: Page, sub: string) {
  await button(page, 'Google로 로그인').click()
  await fakeLogin(page, sub)
  await expect(page.getByText('로그인했습니다.')).toBeVisible()
}

let homes = 0
async function ownerOpens(page: Page) {
  const title = `병합 시험 ${Date.now()}-${++homes}`
  await page.goto('/')
  await page.getByRole('button', { name: /예시 집/ }).click()
  await page.getByLabel('집 이름').fill(title)
  await page.getByLabel('집 이름').press('Enter')
  await expect(page.locator('.save')).toHaveText('저장됨', { timeout: 15_000 })
  await button(page, '내 집 목록으로').click()
  await login(page, 'merge-owner')
  await button(page, `${title} 서버로 옮기기`).click()
  await dialog(page).getByRole('button', { name: '옮기기', exact: true }).click()
  await expect(page.getByText('서버로 옮겼습니다.')).toBeVisible({ timeout: 20_000 })
  await page.getByRole('list', { name: '서버의 집 목록' }).getByRole('button', { name: `${title} 열기` }).click()
  await expect(status(page)).toHaveText('실시간 연결됨', { timeout: 15_000 })
  return title
}

async function menu(page: Page, item: string | RegExp) {
  await button(page, '메뉴').click()
  await page.getByRole('group', { name: '메뉴' }).getByRole('button', { name: item }).click()
}

async function renameRoom(page: Page, from: string, to: string) {
  // 브랜치를 옮긴 직후에는 평면도를 다시 그려 잡은 요소가 바로 사라질 수 있어, 자리를 얻을 때까지 다시 찾는다.
  let box: { x: number; y: number; width: number; height: number } | null = null
  await expect.poll(async () => (box = await roomLabel(page, from).boundingBox()) !== null, { timeout: 15_000 }).toBe(true)
  box = box!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await expect(side(page).getByLabel('이름')).toHaveValue(from)
  await side(page).getByLabel('이름').fill(to)
  await side(page).getByLabel('이름').press('Enter')
  await expect(roomLabel(page, to)).toBeVisible()
}

async function commit(page: Page, message: string) {
  await menu(page, /^이력/)
  const history = historyDialog(page)
  await history.getByLabel('커밋 메시지').fill(message)
  await history.getByRole('button', { name: '커밋', exact: true }).click()
  await expect(history.getByRole('region', { name: '커밋 목록' })).toContainText(message, { timeout: 15_000 })
  await history.getByRole('button', { name: '닫기', exact: true }).click()
}

/** main의 마지막 커밋에서 브랜치를 만들고 그 브랜치로 옮긴다. */
async function branchOff(page: Page) {
  await menu(page, /^이력/)
  const history = historyDialog(page)
  await history.getByRole('region', { name: '커밋 목록' }).getByRole('button').first().click()
  await history.getByRole('button', { name: '여기서 브랜치 만들기' }).click()
  await history.getByLabel('새 브랜치 이름').fill(BRANCH)
  await history.getByRole('button', { name: '만들기', exact: true }).click()
  await expect(page.getByText(`브랜치 ‘${BRANCH}’을(를) 만들었습니다.`)).toBeVisible()
  await history.getByLabel('편집 중인 브랜치').selectOption({ label: BRANCH })
  await expect(status(page)).toHaveText('실시간 연결됨', { timeout: 15_000 })
  expect(decodeURIComponent(new URL(page.url()).hash)).not.toMatch(/\/main$/)
}

/** 소유자가 쓰기 링크를 만들고, 손님이 로그인해 main을 연다. */
async function guestJoins(browser: Browser, page: Page) {
  await menu(page, /^공유/)
  const share = dialog(page)
  await share.getByRole('radio', { name: /^쓰기:/ }).check()
  await share.getByRole('button', { name: '쓰기 링크 만들기' }).click()
  const url = await share.getByLabel(/링크를 만들었습니다/).inputValue()
  await share.getByRole('button', { name: '확인' }).click()
  await share.getByRole('button', { name: '닫기', exact: true }).click()
  const context = await browser.newContext()
  const guest = await context.newPage()
  await guest.goto('/')
  await login(guest, `merge-guest-${homes}`)
  await guest.goto(url)
  await expect(status(guest)).toHaveText('실시간 연결됨', { timeout: 20_000 })
  return { context, guest }
}

async function startMerge(page: Page, label: RegExp | string) {
  await menu(page, /^이력/)
  const history = historyDialog(page)
  await history.getByRole('region', { name: '병합' }).getByRole('button', { name: label }).click()
  await expect(historyDialog(page)).toHaveCount(0)
  await expect(mergePanel(page)).toBeVisible({ timeout: 15_000 })
}

test('브랜치를 main에 병합하면 main을 편집하던 사람의 화면이 바로 바뀌고 알림이 뜬다. 병합한 브랜치는 두는 것이 기본이다(기준 1, 2, 4)', async ({ browser, page }) => {
  const problems = watch(page)
  await ownerOpens(page)
  const { context, guest } = await guestJoins(browser, page)
  await branchOff(page)
  await renameRoom(page, '거실', '브랜치 거실')
  await commit(page, '거실 이름 바꿈')
  // 그사이 main에도 커밋이 생긴다(두 브랜치가 갈라진다).
  await renameRoom(guest, '침실', '메인 침실')
  await commit(guest, '침실 이름 바꿈')

  await startMerge(page, '이 브랜치를 main에 병합')
  // 결과를 읽기 전용으로 그리고 main에서 바뀌는 곳을 칠한다.
  await expect(page.getByText('병합 확인 중 (읽기 전용)')).toBeVisible()
  await expect(mergePanel(page).getByTestId('merge-summary')).toContainText('충돌 0개')
  await expect(roomLabel(page, '브랜치 거실')).toBeVisible()
  await expect(mark(page, 'emphasis', 'rooms')).toHaveCount(1)
  await expect(roomLabel(page, '메인 침실')).toBeVisible()
  await expect(page.locator('header .undo')).toBeDisabled()
  await expect(mergePanel(page).getByText('병합해도 새로 생기는 문제가 없습니다.')).toBeVisible()
  await shot(page, 'merge-ready')

  // 나란히 보기(M5-9): 왼쪽은 받는 쪽(main) 작업본, 오른쪽은 병합 결과. 바뀌는 방을 양쪽에 칠한다.
  await button(page, '나란히 보기').click()
  const ours = page.locator('.pair-side[data-side=before]')
  const result = page.locator('.pair-side[data-side=after]')
  await expect(ours.locator('.pair-label')).toHaveText('이전 main · 지금 작업본')
  await expect(result.locator('.pair-label')).toHaveText('이후 병합 결과')
  const label = (scope: typeof ours, name: string) => scope.locator('[data-label^="room:"]').filter({ hasText: name })
  await expect(label(ours, '메인 침실')).toBeVisible()
  await expect(label(ours, '브랜치 거실')).toHaveCount(0)
  await expect(label(result, '브랜치 거실')).toBeVisible()
  for (const scope of [ours, result]) await expect(scope.locator('[data-part="emphasis"][data-kind="rooms"]')).toHaveCount(1)
  await button(page, '나란히 보기').click()
  await expect(page.locator('.pair')).toHaveCount(0)

  // 새 구조 문제가 있으면(서버 응답에 문제를 넣어 흉내 낸다) 기본이 "병합하지 않기"이고, 문제를 누르면 그 자리를 칠하며,
  // "먼저 … 에서 맞추기"는 반대 방향(main → 브랜치) 병합 화면을 연다(계획 2.5).
  await mergePanel(page).getByRole('button', { name: '취소', exact: true }).click()
  await page.route('**/merge/preview', async (route) => {
    const response = await route.fetch()
    const body = await response.json()
    if (body.status === 'ready' && body.outcome && body.source.name === BRANCH) {
      const wall = Object.keys(body.scenes.result.walls)[0]
      body.outcome.check = { structural: [{ code: 'OPEN_END', severity: 'error', targets: [{ kind: 'walls', id: wall }] }], review: [] }
    }
    await route.fulfill({ response, json: body })
  })
  await startMerge(page, '이 브랜치를 main에 병합')
  const problem = mergePanel(page).getByRole('region', { name: '구조 문제' })
  await expect(problem).toContainText('끝이 다른 벽에 닿지 않았습니다.')
  await expect(mergePanel(page).getByRole('button', { name: '병합하지 않기' })).toBeVisible()
  await expect(mergePanel(page).getByRole('button', { name: '그래도 병합' })).toBeEnabled()
  await problem.getByRole('button').first().click()
  await expect(mark(page, 'emphasis', 'walls')).toHaveCount(1)
  await expect(mark(page, 'emphasis', 'rooms')).toHaveCount(0)
  await mergePanel(page).getByRole('button', { name: `먼저 ${BRANCH}에서 맞추기` }).click()
  await expect(page.getByRole('heading', { name: `main을(를) ${BRANCH}에 병합` })).toBeVisible({ timeout: 15_000 })
  await mergePanel(page).getByRole('button', { name: '취소', exact: true }).click()
  await expect(page.getByText('병합 확인 중 (읽기 전용)')).toHaveCount(0)
  await page.unroute('**/merge/preview')

  await startMerge(page, '이 브랜치를 main에 병합')
  // 병합 화면이 열린 동안에는 비교를 열 수 없고, 이력의 되돌리기와 브랜치 만들기를 이유와 함께 막는다(비교 중과 같은 원칙).
  await button(page, '메뉴').click()
  await expect(page.getByRole('group', { name: '메뉴' }).getByRole('button', { name: '비교: 두 시점의 차이' })).toBeDisabled()
  await page.keyboard.press('Escape')
  await menu(page, /^이력/)
  const locked = historyDialog(page)
  await locked.getByRole('region', { name: '커밋 목록' }).getByRole('button').filter({ hasNotText: '거실 이름 바꿈' }).first().click()
  await expect(locked.getByText('병합을 확인하는 동안에는 되돌리기와 브랜치 만들기를 할 수 없습니다.', { exact: false })).toBeVisible()
  await expect(locked.getByRole('button', { name: '여기서 브랜치 만들기' })).toBeDisabled()
  await expect(locked.getByRole('button', { name: /이 시점으로 되돌리기|바꾸기/ }).first()).toBeDisabled()
  await locked.getByRole('button', { name: '닫기', exact: true }).click()
  await expect(mergePanel(page)).toBeVisible()

  // 확인한 뒤 main에 커밋이 생기면 409(head)로 바뀐 내용을 다시 계산해 보이고 다시 확인받는다(기준 3).
  await renameRoom(guest, '현관', '메인 현관')
  await commit(guest, '현관 이름 바꿈')
  await mergePanel(page).getByRole('button', { name: '병합', exact: true }).click()
  await expect(mergePanel(page).getByRole('alert')).toContainText('main에 커밋이나 되돌리기, 다른 병합이 있었습니다', { timeout: 15_000 })
  await expect(roomLabel(page, '메인 현관')).toBeVisible()

  // 서버가 병합한 뒤 응답을 잃으면 끊긴 것으로 알리고, 다시 누르면 같은 requestId로 보내 병합은 하나다.
  const sent: string[] = []
  let lose = true
  await page.route('**/merge', async (route) => {
    sent.push(route.request().postDataJSON().requestId)
    if (!lose) return route.continue()
    lose = false
    await route.fetch()
    await route.abort('failed')
  })
  await mergePanel(page).getByRole('button', { name: '병합', exact: true }).click()
  await expect(mergePanel(page).getByRole('alert')).toContainText('서버에 닿지 못했습니다', { timeout: 15_000 })
  await mergePanel(page).getByRole('button', { name: '병합', exact: true }).click()
  await expect(page.getByText(`‘${BRANCH}’을(를) main에 병합했습니다.`)).toBeVisible({ timeout: 20_000 })
  await page.unroute('**/merge')
  expect(sent).toHaveLength(2)
  expect(sent[1]).toBe(sent[0])
  const spaceId = decodeURIComponent(new URL(page.url()).hash.split('/')[2]!)
  const branches = (await (await page.request.get(`/api/spaces/${encodeURIComponent(spaceId)}/branches`)).json()).branches as { id: string; head: string }[]
  const head = branches.find((b) => b.id === 'main')!.head
  const commits = (await (await page.request.get(`/api/spaces/${encodeURIComponent(spaceId)}/commits?from=${head}&limit=20`)).json()).commits as { kind: string }[]
  expect(commits.filter((c) => c.kind === 'merge')).toHaveLength(1)
  await expect(page.getByText('병합 확인 중 (읽기 전용)')).toHaveCount(0)

  // main을 편집하던 손님: 바로 반영되고 이름 뒤에 조사 없는 알림
  await expect(roomLabel(guest, '브랜치 거실')).toBeVisible({ timeout: 15_000 })
  await expect(guest.getByText(`‘${BRANCH}’ 브랜치가 이 브랜치에 병합되었습니다. 화면을 병합한 내용으로 바꿨습니다. 병합한 사람: 집주인.`)).toBeVisible()

  // 소유자에게는 브랜치를 지울지 묻고, 기본은 두기다.
  const question = page.getByRole('dialog', { name: `브랜치 ‘${BRANCH}’을(를) 지울까요?` })
  await expect(question).toBeVisible()
  await expect(question.getByRole('button', { name: '브랜치 두기' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(question).toHaveCount(0)
  await menu(page, /^이력/)
  await expect(historyDialog(page).getByLabel('편집 중인 브랜치').locator('option', { hasText: BRANCH })).toHaveCount(1)
  await historyDialog(page).getByRole('button', { name: '닫기', exact: true }).click()

  // 쓰기 권한 손님은 main에서 그 브랜치를 가져오려 한다. 이미 들어 있어 병합할 것이 없다고 알린다.
  await menu(guest, /^이력/)
  const merging = historyDialog(guest).getByRole('region', { name: '병합' })
  await merging.getByLabel('가져올 브랜치').selectOption({ label: BRANCH })
  await merging.getByRole('button', { name: `‘${BRANCH}’을(를) 이 브랜치로 가져오기` }).click()
  await expect(guest.getByText(`‘${BRANCH}’의 마지막 커밋은 이미 main에 들어 있습니다.`, { exact: false })).toBeVisible({ timeout: 15_000 })
  await context.close()
  // 일부러 받은 409와 끊은 병합 요청은 브라우저가 실패한 요청으로 적는다.
  expect(problems.filter((p) => !/409|ERR_FAILED|Failed to load resource/.test(p))).toEqual([])
})

test('충돌을 고르고 자리를 본 뒤 병합한다. 그사이 값이 바뀌면 409로 다시 고르게 하고, 브랜치를 지우면 main으로 옮긴다(기준 2, 3, 4)', async ({ browser, page }) => {
  await ownerOpens(page)
  const { context, guest } = await guestJoins(browser, page)
  await branchOff(page)
  await renameRoom(page, '거실', '브랜치 거실')
  await commit(page, '거실 이름 바꿈')
  await renameRoom(guest, '거실', '메인 거실')

  await startMerge(page, '이 브랜치를 main에 병합')
  const panel = mergePanel(page)
  await expect(panel.getByTestId('merge-summary')).toContainText('충돌 1개 (고를 것 1개)')
  // 고르기 전에는 병합할 수 없다(사용자 결정 D). 결과가 없어 main 작업본을 칠하지 않고 그린다.
  await expect(panel.getByRole('button', { name: '병합', exact: true })).toBeDisabled()
  await expect(roomLabel(page, '메인 거실')).toBeVisible()
  // 자리 보기: 충돌 대상을 2D에서 칠한다.
  await panel.getByRole('button', { name: /^자리 보기/ }).click()
  await expect(mark(page, 'emphasis', 'rooms')).toHaveCount(1)
  const conflict = panel.getByRole('region', { name: '충돌' }).getByRole('listitem').first()
  await conflict.getByRole('radio').nth(1).check()
  await expect(panel.getByTestId('merge-summary')).not.toContainText('고를 것')
  await expect(roomLabel(page, '브랜치 거실')).toBeVisible({ timeout: 10_000 })
  await expect(panel.getByRole('button', { name: '병합', exact: true })).toBeEnabled()

  // 그사이 손님이 main의 같은 방을 다시 고친다. 병합하면 409로 바뀐 값을 보이고 다시 고르게 한다.
  await renameRoom(guest, '메인 거실', '다시 고친 거실')
  await guest.waitForTimeout(500)
  await panel.getByRole('button', { name: '병합', exact: true }).click()
  await expect(panel.getByRole('alert')).toContainText('고른 뒤에 값이 바뀌었거나 새 충돌이 생겼습니다', { timeout: 15_000 })
  await expect(conflict).toContainText('고른 뒤에 값이 바뀌었습니다. 다시 고르세요.')
  await expect(conflict).toContainText('다시 고친 거실')
  await expect(panel.getByRole('button', { name: '병합', exact: true })).toBeDisabled()
  await shot(page, 'merge-recheck')
  await conflict.getByRole('radio').nth(1).check()
  await expect(panel.getByRole('button', { name: '병합', exact: true })).toBeEnabled({ timeout: 10_000 })
  await panel.getByRole('button', { name: '병합', exact: true }).click()
  await expect(page.getByText(`‘${BRANCH}’을(를) main에 병합했습니다.`)).toBeVisible({ timeout: 20_000 })
  await expect(roomLabel(guest, '브랜치 거실')).toBeVisible({ timeout: 15_000 })
  await expect(guest.getByText(`‘${BRANCH}’ 브랜치가 이 브랜치에 병합되었습니다.`, { exact: false })).toBeVisible()

  // 지우기를 고르면 편집 중이던 브랜치이므로 main으로 옮긴 뒤 지운다.
  const question = page.getByRole('dialog', { name: `브랜치 ‘${BRANCH}’을(를) 지울까요?` })
  await question.getByRole('button', { name: '지우기' }).click()
  await expect(page.getByText(`브랜치 ‘${BRANCH}’을(를) 지웠습니다.`, { exact: false })).toBeVisible({ timeout: 15_000 })
  await expect(page).toHaveURL(/\/main$/)
  await expect(status(page)).toHaveText('실시간 연결됨', { timeout: 15_000 })
  await expect(roomLabel(page, '브랜치 거실')).toBeVisible()
  await context.close()
})

test('휴대폰 크기에서 main을 가져오고, 끊기면 이유와 함께 병합을 막는다(기준 1, 3)', async ({ page }) => {
  const live = { cut: false, sockets: [] as WebSocketRoute[] }
  await page.routeWebSocket(/\/live$/, (ws) => {
    if (live.cut) return void ws.close()
    ws.connectToServer()
    live.sockets.push(ws)
  })
  await ownerOpens(page)
  await renameRoom(page, '침실', '메인 침실')
  await commit(page, '침실 이름 바꿈')
  // 옛 커밋(옮길 때 만든 것)에서 브랜치를 만든다.
  await menu(page, /^이력/)
  const history = historyDialog(page)
  await history.getByRole('region', { name: '커밋 목록' }).getByRole('button').filter({ hasNotText: '침실 이름 바꿈' }).first().click()
  await history.getByRole('button', { name: '여기서 브랜치 만들기' }).click()
  await history.getByLabel('새 브랜치 이름').fill(BRANCH)
  await history.getByRole('button', { name: '만들기', exact: true }).click()
  await history.getByLabel('편집 중인 브랜치').selectOption({ label: BRANCH })
  await expect(status(page)).toHaveText('실시간 연결됨', { timeout: 15_000 })
  await expect(roomLabel(page, '침실')).toBeVisible()

  await page.setViewportSize({ width: 375, height: 740 })
  await startMerge(page, 'main을(를) 이 브랜치로 가져오기')
  const panel = mergePanel(page)
  // 휴대폰에서는 병합 창이 아래 시트에 펼쳐져 있고 가로로 넘치지 않는다.
  await expect(page.locator('.editor')).toHaveAttribute('data-sheet', 'true')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  for (const b of await panel.getByRole('button').all()) {
    if (await b.isVisible()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(40)
  }
  await shot(page, 'merge-phone')

  // 끊기면 병합 단추가 막히고 이유를 보인다.
  live.cut = true
  for (const ws of live.sockets) await ws.close()
  await expect(panel.getByText('서버에 연결되어 있지 않아 병합할 수 없습니다.', { exact: false })).toBeVisible({ timeout: 20_000 })
  await expect(panel.getByRole('button', { name: '병합', exact: true })).toBeDisabled()
  await panel.getByRole('button', { name: '취소', exact: true }).click()
  await expect(page.getByText('병합 확인 중 (읽기 전용)')).toHaveCount(0)
  await menu(page, /^이력/)
  const section = historyDialog(page).getByRole('region', { name: '병합' })
  await expect(section.getByRole('button', { name: 'main을(를) 이 브랜치로 가져오기' })).toBeDisabled()
  await expect(section).toContainText('서버에 연결되어 있지 않아 병합할 수 없습니다.')
  await historyDialog(page).getByRole('button', { name: '닫기', exact: true }).click()

  // 다시 이어지면 가져온다. 이 탭이 받는 브랜치를 편집 중이므로 실시간 알림 대신 병합 화면이 알린다.
  live.cut = false
  await expect(status(page)).toHaveText('실시간 연결됨', { timeout: 30_000 })
  await startMerge(page, 'main을(를) 이 브랜치로 가져오기')
  await mergePanel(page).getByRole('button', { name: '병합', exact: true }).click()
  await expect(page.getByText(`‘main’을(를) ${BRANCH}에 병합했습니다.`)).toBeVisible({ timeout: 20_000 })
  await expect(page.getByText('이 브랜치에 병합되었습니다', { exact: false })).toHaveCount(0)
  await expect(roomLabel(page, '메인 침실')).toBeVisible()
  // main은 지울 수 없으므로 지울지 묻지 않는다.
  await expect(page.getByRole('dialog', { name: /지울까요/ })).toHaveCount(0)
})

test('이 기기의 집은 병합하지 않고 서버로 옮긴 집에서 할 수 있다고 알린다(계획 2.8)', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: /예시 집/ }).click()
  await expect(page.locator('.save')).toHaveText('저장됨', { timeout: 15_000 })
  await menu(page, '병합')
  const info = page.getByRole('dialog', { name: '병합' })
  await expect(info).toContainText('병합은 서버로 옮긴 집에서 할 수 있습니다.')
  await info.getByRole('button', { name: '서버로 옮기러 가기' }).click()
  await expect(page.getByText('‘서버로 옮기기’를 누르면 서버로 옮깁니다.', { exact: false })).toBeVisible()
  await expect(button(page, 'Google로 로그인')).toBeVisible()
})
