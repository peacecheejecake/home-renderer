import { expect, test, type Browser, type Page, type WebSocketRoute } from '@playwright/test'
import { button, plan, shot, side, three, watch } from './support.ts'

/**
 * 이력, 공유, 메모, 에이전트 화면(M3-15). 시험 서버(가짜 로그인)에 소유자와 손님이 서로 다른 브라우저 문맥으로 붙는다.
 */

const status = (page: Page) => page.locator('.save.live')
const roomLabel = (page: Page, name: string) => plan(page).locator('[data-label^="room:"]').filter({ hasText: name })
const dialog = (page: Page) => page.getByRole('dialog')

/** 가짜 로그인 화면에서 로그인한다. 로그인 단추는 이미 누른 뒤다. */
async function fakeLogin(page: Page, sub: string) {
  const heading = page.getByRole('heading', { name: '가짜 로그인(시험용)' })
  // 서버는 로그인 요청을 주소마다 1분에 30번으로 막는다. 앞의 시험 파일까지 모두 돌리면 넘을 수 있어, 막히면 1분 기다려 다시 연다.
  await expect(heading.or(page.getByText('"error":"RATE"'))).toBeVisible()
  if (!(await heading.isVisible())) {
    test.info().setTimeout(test.info().timeout + 70_000)
    await page.waitForTimeout(61_000)
    await page.reload()
  }
  await expect(heading).toBeVisible()
  await page.getByLabel('sub').fill(sub)
  await page.getByLabel('이름').fill(sub === 'owner' ? '집주인' : sub === 'guest' ? '손님' : sub)
  await page.getByLabel('이메일').fill(`${sub}@example.com`)
  await page.getByRole('button', { name: '로그인' }).click()
}

async function login(page: Page, sub: string) {
  await button(page, 'Google로 로그인').click()
  await fakeLogin(page, sub)
  await expect(page.getByText('로그인했습니다.')).toBeVisible()
}

let homes = 0
/** 소유자가 예시 집을 서버로 옮기고 편집 화면을 연다. 공간 id와 집 이름을 돌려준다. */
async function ownerOpens(page: Page, sub = 'owner', prepare?: (page: Page, title: string) => Promise<void>): Promise<{ spaceId: string; title: string }> {
  const title = `화면 시험 ${Date.now()}-${++homes}`
  await page.goto('/')
  await page.getByRole('button', { name: /예시 집/ }).click()
  await page.getByLabel('집 이름').fill(title)
  await page.getByLabel('집 이름').press('Enter')
  await expect(page.locator('.save')).toHaveText('저장됨', { timeout: 15_000 })
  await button(page, '내 집 목록으로').click()
  if (prepare) {
    await prepare(page, title)
    await page.reload()
  }
  await login(page, sub)
  await button(page, `${title} 서버로 옮기기`).click()
  await dialog(page).getByRole('button', { name: '옮기기', exact: true }).click()
  await expect(page.getByText('서버로 옮겼습니다.')).toBeVisible({ timeout: 20_000 })
  await page.getByRole('list', { name: '서버의 집 목록' }).getByRole('button', { name: `${title} 열기` }).click()
  await expect(status(page)).toHaveText('실시간 연결됨', { timeout: 15_000 })
  return { spaceId: decodeURIComponent(new URL(page.url()).hash.split('/')[2]!), title }
}

async function selectRoom(page: Page, name: string) {
  const box = (await roomLabel(page, name).boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await expect(side(page).getByLabel('이름')).toHaveValue(name)
}

async function renameRoom(page: Page, from: string, to: string) {
  await selectRoom(page, from)
  await side(page).getByLabel('이름').fill(to)
  await side(page).getByLabel('이름').press('Enter')
  await expect(roomLabel(page, to)).toBeVisible()
}

async function menu(page: Page, item: string | RegExp) {
  await button(page, '메뉴').click()
  await page.getByRole('group', { name: '메뉴' }).getByRole('button', { name: item }).click()
}

async function commit(page: Page, message: string) {
  await menu(page, /^이력/)
  const history = dialog(page)
  await history.getByLabel('커밋 메시지').fill(message)
  await history.getByRole('button', { name: '커밋', exact: true }).click()
  await expect(history.getByRole('region', { name: '커밋 목록' })).toContainText(message, { timeout: 15_000 })
  return history
}

/** 소유자가 공유 창에서 링크를 만들고 주소를 돌려준다. 창은 닫는다. */
async function makeLink(page: Page, kind: '읽기' | '쓰기', choose?: (share: ReturnType<typeof dialog>) => Promise<void>) {
  await menu(page, /^공유/)
  const share = dialog(page)
  await share.getByRole('radio', { name: new RegExp(`^${kind}:`) }).check()
  await choose?.(share)
  await share.getByRole('button', { name: `${kind} 링크 만들기` }).click()
  const url = await share.getByLabel(/링크를 만들었습니다/).inputValue()
  expect(url).toMatch(/#share=/)
  await share.getByRole('button', { name: '확인' }).click()
  await share.getByRole('button', { name: '닫기', exact: true }).click()
  return url
}

async function guestPage(browser: Browser, options: Parameters<Browser['newContext']>[0] = {}) {
  const context = await browser.newContext(options)
  return { context, guest: await context.newPage() }
}

test('커밋, 과거 보기, 되돌리기, 브랜치 만들기를 화면에서 끝내고 끊기면 이유와 함께 막는다(기준 1)', async ({ page }) => {
  const problems = watch(page)
  // 실시간 연결을 끊을 수 있게 가로챈다. 끊으면 다시 붙으려는 연결도 바로 닫는다.
  const live = { cut: false, sockets: [] as WebSocketRoute[] }
  await page.routeWebSocket(/\/live$/, (ws) => {
    if (live.cut) return void ws.close()
    ws.connectToServer()
    live.sockets.push(ws)
  })
  await ownerOpens(page)
  await renameRoom(page, '침실', '큰방')
  const history = await commit(page, '큰방으로 이름 바꿈')

  // 옛 커밋(옮길 때 만든 것)을 과거 시점으로 본다. 창은 닫히고 화면 위에 읽기 전용 알림이 뜬다.
  const list = history.getByRole('region', { name: '커밋 목록' })
  await list.getByRole('button').filter({ hasNotText: '큰방으로 이름 바꿈' }).first().click()
  await history.getByRole('button', { name: '이 시점 보기' }).click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(page.getByText('과거 시점 (읽기 전용)')).toBeVisible()
  await expect(roomLabel(page, '침실')).toBeVisible()
  // 과거 시점에서는 속성이 잠기고 편집 단축키가 통하지 않는다(M3-4 기준 2).
  await selectRoom(page, '침실')
  await expect(side(page).getByLabel('이름')).toBeDisabled()
  await page.locator('body').click({ position: { x: 5, y: 5 } }).catch(() => {})
  await page.keyboard.press('ControlOrMeta+z')
  await page.keyboard.press('Delete')
  await expect(button(page, '실행 취소')).toBeDisabled()
  await shot(page, 'screens-past')
  await button(page, '과거 보기 닫기').click()
  await expect(roomLabel(page, '큰방')).toBeVisible()

  // 되돌리기: 미리보기와 예고를 거쳐 실행한다. 커밋하지 않은 편집이 있으면 되돌리기 전 상태가 자동 브랜치로 남고 따로 묶여 보인다.
  await renameRoom(page, '거실', '응접실')
  await menu(page, /^이력/)
  await list.getByRole('button').filter({ hasNotText: '큰방으로 이름 바꿈' }).first().click()
  await history.getByRole('button', { name: 'main을(를) 이 시점으로 되돌리기' }).click()
  const confirm = history.getByRole('alertdialog', { name: '되돌리기 확인' })
  await expect(confirm).toBeVisible()
  await confirm.getByRole('button', { name: '실행' }).click()
  await expect(confirm).toHaveCount(0, { timeout: 20_000 })
  await history.getByText(/브랜치 \d+개 관리/).click()
  await expect(history.getByRole('list', { name: '되돌리기 전 자동 브랜치' })).toContainText('되돌리기 전')
  await history.getByRole('button', { name: '닫기', exact: true }).click()
  await expect(roomLabel(page, '침실')).toBeVisible({ timeout: 20_000 })

  // 브랜치 만들기와 전환
  await menu(page, /^이력/)
  await list.getByRole('button').first().click()
  await history.getByRole('button', { name: '여기서 브랜치 만들기' }).click()
  await history.getByLabel('새 브랜치 이름').fill('실험')
  await history.getByRole('button', { name: '만들기', exact: true }).click()
  await expect(page.getByText(/브랜치 ‘실험’을\(를\) 만들었습니다/)).toBeVisible()
  await history.getByLabel('편집 중인 브랜치').selectOption({ label: '실험' })
  await expect(page).toHaveURL(/\/main$|\/[^/]+$/)
  await expect(status(page)).toHaveText('실시간 연결됨', { timeout: 15_000 })
  expect(decodeURIComponent(new URL(page.url()).hash)).not.toMatch(/\/main$/)

  // 끊기면 커밋과 되돌리기를 이유와 함께 막는다.
  live.cut = true
  for (const ws of live.sockets) await ws.close()
  await expect(status(page)).not.toHaveText('실시간 연결됨', { timeout: 20_000 })
  await menu(page, /^이력/)
  const form = dialog(page).getByRole('form', { name: '커밋' })
  await expect(form).toContainText('서버에 연결되어 있지 않아 커밋, 브랜치 만들기, 되돌리기를 할 수 없습니다', { timeout: 15_000 })
  await expect(form.getByRole('button', { name: '커밋', exact: true })).toBeDisabled()
  await shot(page, 'screens-offline')
  expect(problems.filter((p) => !/WebSocket/i.test(p))).toEqual([])
})

test('공유 창에서 링크를 만들기 전에 받는 사람이 볼 내용을 보고, 읽기 링크는 마지막 커밋만 보인다(기준 2)', async ({ browser, page }) => {
  const { title } = await ownerOpens(page)
  await renameRoom(page, '침실', '커밋 안 한 방')

  await menu(page, /^공유/)
  const share = dialog(page)
  const preview = share.getByRole('list', { name: '받는 사람이 볼 내용' })
  await expect(preview).toContainText('커밋하지 않은 편집은 보이지 않습니다')
  await expect(preview).toContainText('평면도 배경')
  await expect(preview).toContainText('빼고 보냄')
  await share.getByRole('checkbox', { name: '메모(읽기만)' }).check()
  await expect(preview).toContainText('읽기만 하도록 함께 보냄')
  await share.getByLabel('만료').selectOption({ label: '7일 뒤' })
  await share.getByLabel('링크 이름(나만 봄)').fill('엄마에게')
  await shot(page, 'screens-share-preview')
  await share.getByRole('button', { name: '읽기 링크 만들기' }).click()
  const url = await share.getByLabel(/링크를 만들었습니다/).inputValue()
  await share.getByRole('button', { name: '확인' }).click()
  await expect(share.getByRole('listitem').filter({ hasText: '엄마에게' })).toContainText('살아 있음')

  // 로그인하지 않은 사람이 읽기 링크를 연다. 토큰은 주소에서 지워지고 마지막 커밋만 보인다.
  const { context, guest } = await guestPage(browser)
  await guest.goto(url)
  await expect(guest.getByRole('heading', { name: title })).toBeVisible({ timeout: 15_000 })
  expect(guest.url()).not.toContain('share=')
  await expect(guest.getByText('보기 전용', { exact: true })).toBeVisible()
  await expect(roomLabel(guest, '침실')).toBeVisible()
  await expect(roomLabel(guest, '커밋 안 한 방')).toHaveCount(0)
  await expect(guest.getByRole('button', { name: '실행 취소' })).toHaveCount(0)
  await button(guest, '3D').click()
  await expect(three(guest)).toBeVisible({ timeout: 20_000 })
  await button(guest, '이력').click()
  await expect(dialog(guest).getByRole('region', { name: '커밋 목록' })).toBeVisible()
  await dialog(guest).getByRole('button', { name: '닫기', exact: true }).click()
  await button(guest, '메모').click()
  await expect(dialog(guest).getByText('공유 링크로는 메모를 읽기만 합니다.')).toBeVisible()

  // 링크를 폐기하면 더는 열리지 않는다.
  await share.getByRole('button', { name: '엄마에게 폐기' }).click()
  await share.getByRole('group', { name: '엄마에게 폐기 확인' }).getByRole('button', { name: '폐기하기' }).click()
  await expect(page.getByText('링크를 폐기했습니다.')).toBeVisible()
  await guest.goto(url)
  await expect(guest.getByText(/만료되었거나 폐기된 링크|없는 링크/)).toBeVisible({ timeout: 15_000 })
  await context.close()
})

test('쓰기 링크를 로그인 전에 열면 로그인 뒤 들어오고, 소유자가 내보내고 다시 허용한다(기준 2, 4)', async ({ browser, page }) => {
  const { title } = await ownerOpens(page)
  const url = await makeLink(page, '쓰기')

  // 메신저 안의 브라우저면 기본 브라우저로 여는 방법을 알리고, 원래 링크로 돌아오게 한다.
  const kakao = await guestPage(browser, { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 KAKAOTALK 10.8.0' })
  await kakao.guest.goto(url)
  await expect(kakao.guest.getByText(/카카오톡 안의 브라우저에서는 Google 로그인이 막힐 수 있습니다/)).toBeVisible({ timeout: 15_000 })
  const external = await kakao.guest.getByRole('link', { name: '기본 브라우저로 열기' }).getAttribute('href')
  expect(external).toBe(`kakaotalk://web/openExternal?url=${encodeURIComponent(url)}`)
  await kakao.context.close()

  const { context, guest } = await guestPage(browser)
  await guest.goto(url)
  await expect(guest.getByRole('heading', { name: '함께 고치는 집에 초대받았습니다' })).toBeVisible({ timeout: 15_000 })
  expect(guest.url()).not.toContain('share=')
  await button(guest, 'Google로 로그인하고 들어가기').click()
  await fakeLogin(guest, 'guest')
  await expect(guest.getByText(`‘${title}’ 집에 들어왔습니다.`)).toBeVisible({ timeout: 15_000 })
  await expect(status(guest)).toHaveText('실시간 연결됨', { timeout: 15_000 })

  // 소유자가 구성원을 내보내면 손님은 더 볼 수 없고, 다시 허용하면 막힌 목록에서 빠진다.
  await menu(page, /^공유/)
  const share = dialog(page)
  await share.getByRole('button', { name: '손님 내보내기' }).click()
  await share.getByRole('group', { name: '손님 내보내기 확인' }).getByRole('button', { name: '내보내기' }).click()
  await expect(guest.getByRole('heading', { name: '이 집을 더 볼 수 없습니다' })).toBeVisible({ timeout: 20_000 })
  await expect(share.getByRole('heading', { name: /내보낸 사람 1명/ })).toBeVisible()
  await share.getByRole('button', { name: '손님 다시 허용' }).click()
  await expect(page.getByText(/다시 허용했습니다/)).toBeVisible()
  await expect(share.getByRole('heading', { name: /내보낸 사람/ })).toHaveCount(0)
  await context.close()
})

test('메모를 누르면 그 집이 열리고 3D 위치로 가며, 지금 브랜치에 없는 대상은 대상 없음이다(기준 3)', async ({ browser, page }) => {
  const { title, spaceId } = await ownerOpens(page)
  await selectRoom(page, '침실')
  await menu(page, '메모')
  const memos = dialog(page)
  await expect(memos.getByRole('form', { name: '메모 쓰기' })).toContainText('침실')
  await memos.getByPlaceholder('메모 내용').fill('침대 자리 재기')
  await memos.getByRole('button', { name: '메모 저장' }).click()
  await expect(memos.getByRole('region', { name: '메모 목록' })).toContainText('침대 자리 재기')
  await memos.getByRole('button', { name: '위치로 이동' }).click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(three(page)).toBeVisible({ timeout: 20_000 })
  await expect(side(page).getByLabel('이름')).toHaveValue('침실')

  // 모든 메모 화면에서 누르면 그 집을 열고 그 위치로 간다.
  await button(page, '내 집 목록으로').click()
  await button(page, '모든 메모').click()
  const board = page.getByRole('region', { name: '메모 목록' })
  await expect(board).toContainText('침대 자리 재기', { timeout: 15_000 })
  await expect(board.getByRole('region', { name: title })).toBeVisible()
  await board.getByRole('button', { name: '위치로 이동' }).first().click()
  await expect(status(page)).toHaveText('실시간 연결됨', { timeout: 15_000 })
  await expect(page).toHaveURL(new RegExp(`#/server/${encodeURIComponent(spaceId)}/main$`))
  await expect(three(page)).toBeVisible({ timeout: 20_000 })
  await expect(side(page).getByLabel('이름')).toHaveValue('침실')

  // 손님은 남이 쓴 메모를 고치거나 지울 수 없다. 완료 표시는 할 수 있다.
  const link = await makeLink(page, '쓰기')
  const { context, guest } = await guestPage(browser)
  await guest.goto('/')
  await login(guest, 'guest')
  await guest.goto(link)
  await expect(status(guest)).toHaveText('실시간 연결됨', { timeout: 20_000 })
  await menu(guest, '메모')
  const guestMemos = dialog(guest)
  await expect(guestMemos.getByRole('region', { name: '메모 목록' })).toContainText('침대 자리 재기')
  await expect(guestMemos.getByRole('button', { name: '고치기' })).toHaveCount(0)
  await expect(guestMemos.getByRole('button', { name: '지우기' })).toHaveCount(0)
  await expect(guestMemos.getByRole('checkbox', { name: '완료' })).toBeVisible()
  await context.close()

  // 대상을 지우면(다른 브랜치에만 남은 것과 같다) 대상 없음으로 보이고, 마지막으로 알던 위치로 간다.
  await selectRoom(page, '침실')
  await side(page).getByRole('button', { name: /지우기/ }).last().click()
  await expect(roomLabel(page, '침실')).toHaveCount(0)
  await menu(page, '메모')
  await expect(dialog(page).getByText('대상 없음')).toBeVisible()
  await dialog(page).getByRole('button', { name: '위치로 이동' }).click()
  await expect(page.getByText(/대상 없음: 메모를 단 것이 지금 브랜치에 없습니다/)).toBeVisible()
})

test('에이전트 토큰은 비밀값을 한 번만 보이고 회수하며, 서버 집의 이름과 휴지통을 다룬다', async ({ page }) => {
  const { title } = await ownerOpens(page)
  await menu(page, '에이전트 토큰')
  const tokens = dialog(page)
  await tokens.getByLabel('이름').fill('노트북의 Claude Code')
  await tokens.getByRole('button', { name: '토큰 만들기' }).click()
  const setup = await tokens.getByLabel(/토큰을 만들었습니다/).inputValue()
  expect(setup).toMatch(/Bearer %s/)
  expect(setup).toMatch(/\/mcp"/)
  await tokens.getByRole('button', { name: '확인' }).click()
  await expect(tokens.getByLabel(/토큰을 만들었습니다/)).toHaveCount(0)
  await tokens.getByRole('button', { name: '노트북의 Claude Code 회수' }).click()
  await tokens.getByRole('button', { name: '회수하기' }).click()
  await expect(tokens.getByRole('listitem').filter({ hasText: '노트북의 Claude Code' })).toContainText('회수함')
  await tokens.getByRole('button', { name: '닫기', exact: true }).click()

  await menu(page, '에이전트가 바꾼 것')
  await expect(dialog(page).getByText('이 브랜치에서 에이전트가 바꾼 것이 없습니다.')).toBeVisible()
  await dialog(page).getByRole('button', { name: '닫기', exact: true }).click()

  // 서버 집의 이름을 편집 화면에서 바꾼다.
  const renamed = `${title} 새 이름`
  await page.getByLabel('집 이름').fill(renamed)
  await page.getByLabel('집 이름').press('Enter')
  await button(page, '내 집 목록으로').click()
  const list = page.getByRole('list', { name: '서버의 집 목록' })
  await expect(list.getByRole('button', { name: `${renamed} 열기` })).toBeVisible({ timeout: 15_000 })

  // 지우면 휴지통에 들어가고 첫 화면에서 복구한다.
  await list.getByRole('button', { name: `${renamed} 열기` }).click()
  await expect(status(page)).toHaveText('실시간 연결됨', { timeout: 15_000 })
  await menu(page, '이 집 지우기')
  await dialog(page).getByRole('button', { name: '휴지통에 넣기' }).click()
  await expect(page.getByText(/휴지통에 넣었습니다/)).toBeVisible()
  await expect(list.getByRole('button', { name: `${renamed} 열기` })).toHaveCount(0, { timeout: 15_000 })
  await page.getByText(/지운 집 \d+개/).click()
  await page.getByRole('button', { name: `${renamed} 복구` }).click()
  await expect(list.getByRole('button', { name: `${renamed} 열기` })).toBeVisible({ timeout: 15_000 })
})

test('휴대폰 크기에서 키보드만으로 커밋하고 공유 링크를 만든다(기준 5)', async ({ page, browserName }) => {
  await ownerOpens(page)
  // 커밋할 변경을 넓은 화면에서 만든 뒤 휴대폰 크기로 줄인다.
  await renameRoom(page, '침실', '아이 방')
  await page.setViewportSize({ width: 390, height: 844 })
  const press = async (key: string) => page.keyboard.press(key)

  // 메뉴는 키보드로 열고 고른다.
  await button(page, '메뉴').focus()
  await press('Enter')
  const item = page.getByRole('group', { name: '메뉴' }).getByRole('button', { name: /^이력/ })
  await item.focus()
  await press('Enter')
  const history = dialog(page)
  const box = (await history.boundingBox())!
  expect(box.width).toBeLessThanOrEqual(390)
  await history.getByLabel('커밋 메시지').focus()
  await page.keyboard.type('휴대폰에서 커밋')
  // Safari(WebKit)는 기본 설정에서 Tab이 입력 칸만 옮겨 다니고, 단추까지 가려면 Option+Tab을 쓴다.
  await press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab')
  await expect(history.getByRole('button', { name: '커밋', exact: true })).toBeFocused()
  await press('Enter')
  await expect(history.getByRole('region', { name: '커밋 목록' })).toContainText('휴대폰에서 커밋', { timeout: 15_000 })
  await shot(page, 'screens-phone-history')
  await press('Escape')
  await expect(dialog(page)).toHaveCount(0)

  await button(page, '메뉴').focus()
  await press('Enter')
  await page.getByRole('group', { name: '메뉴' }).getByRole('button', { name: /^공유/ }).focus()
  await press('Enter')
  const share = dialog(page)
  await expect(share.getByRole('list', { name: '받는 사람이 볼 내용' })).toContainText('휴대폰에서 커밋')
  await share.getByRole('button', { name: '읽기 링크 만들기' }).focus()
  await press('Enter')
  await expect(share.getByLabel(/링크를 만들었습니다/)).toBeVisible()
  const width = (await share.boundingBox())!.width
  expect(width).toBeLessThanOrEqual(390)
  await shot(page, 'screens-phone-share')
})

test('탈퇴하기 전에 지워질 집과 유예 날짜를 보이고, 유예 안에 다시 로그인하면 취소 안내와 되살린 집을 보인다', async ({ page }) => {
  const sub = `떠날사람${Date.now()}`
  const { title } = await ownerOpens(page, sub)
  await button(page, '내 집 목록으로').click()
  await button(page, '탈퇴').click()
  const withdraw = dialog(page)
  await expect(withdraw.getByRole('heading', { name: /지워질 집 1개/ })).toBeVisible()
  await expect(withdraw).toContainText(title)
  await expect(withdraw).toContainText(/\d{4}년 \d+월 \d+일/)
  await expect(withdraw.getByRole('button', { name: '탈퇴하기' })).toBeDisabled()
  await withdraw.getByRole('checkbox', { name: '위 내용을 확인했습니다' }).check()
  await shot(page, 'screens-withdrawal')
  await withdraw.getByRole('button', { name: '탈퇴하기' }).click()
  await expect(page.getByText(/탈퇴했습니다/)).toBeVisible()
  await expect(button(page, 'Google로 로그인')).toBeVisible()

  // 같은 계정으로 다시 로그인하면 탈퇴가 취소되고 집이 돌아온다.
  await button(page, 'Google로 로그인').click()
  await fakeLogin(page, sub)
  await expect(page.getByText('탈퇴가 취소되었습니다.')).toBeVisible({ timeout: 15_000 })
  await expect(page.getByRole('status').filter({ hasText: '탈퇴가 취소되었습니다' })).toContainText(title)
  await expect(page.getByRole('list', { name: '서버의 집 목록' }).getByRole('button', { name: `${title} 열기` })).toBeVisible()
  await page.getByRole('status').filter({ hasText: '탈퇴가 취소되었습니다' }).getByRole('button', { name: '확인' }).click()
  await expect(page.getByText('탈퇴가 취소되었습니다.')).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('list', { name: '서버의 집 목록' })).toBeVisible({ timeout: 15_000 })
  await expect(page.getByText('탈퇴가 취소되었습니다.')).toHaveCount(0)
})

/** 이 기기에 저장된 그 집에 빈 2층을 더한다. 앱에는 층을 더하는 화면이 없어 저장소를 직접 고친다. */
async function addSecondLevel(page: Page, title: string) {
  await page.evaluate((wanted) => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('home-renderer')
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      const tx = db.transaction(['documentBody', 'documentInfo'], 'readwrite')
      const bodies = tx.objectStore('documentBody')
      const keys = bodies.getAllKeys()
      const values = bodies.getAll()
      values.onsuccess = () => {
        values.result.forEach((raw: string, i) => {
          const doc = JSON.parse(raw) as { title: string; scene: { levels: Record<string, { id: string; name: string; elevation: number }> } }
          if (doc.title !== wanted) return
          const [first] = Object.values(doc.scene.levels)
          doc.scene.levels['level-2'] = { ...first!, id: 'level-2', name: '2층', elevation: first!.elevation + 2600 }
          const name = String(keys.result[i])
          bodies.put(JSON.stringify(doc), name)
          const info = tx.objectStore('documentInfo').get(name)
          info.onsuccess = () => tx.objectStore('documentInfo').put({ ...info.result, revision: `test-${Date.now()}` })
        })
      }
      tx.oncomplete = () => { db.close(); resolve() }
      tx.onerror = () => reject(tx.error)
    }
  }), title)
}

test('과거 시점과 고칠 수 없는 상태에서도 층 고르기는 되고, 값을 바꾸는 칸만 잠긴다(리뷰 지적 1)', async ({ page }) => {
  await ownerOpens(page, 'owner', addSecondLevel)
  await menu(page, /^이력/)
  const history = dialog(page)
  await history.getByRole('region', { name: '커밋 목록' }).getByRole('button').first().click()
  await history.getByRole('button', { name: '이 시점 보기' }).click()
  await expect(page.getByText('과거 시점 (읽기 전용)')).toBeVisible()
  const level = side(page).getByLabel('층', { exact: true })
  await expect(level).toBeEnabled()
  await expect(side(page).getByLabel('천장 높이(mm)')).toBeDisabled()
  await level.selectOption({ label: '2층' })
  await expect(level).toHaveValue('level-2')
  await expect(roomLabel(page, '침실')).toHaveCount(0)
  await level.selectOption({ label: '1층' })
  await expect(roomLabel(page, '침실')).toBeVisible()
  // 방을 고르면 이름은 잠기고 지우기 단추는 없다.
  await selectRoom(page, '침실')
  await expect(side(page).getByLabel('이름')).toBeDisabled()
  await expect(side(page).getByRole('button', { name: '방 지우기' })).toHaveCount(0)
  await expect(side(page).getByRole('button', { name: '사진 올리기' })).toHaveCount(0)
})

test('두 탭이 같은 되돌리기를 확인한 뒤 차례로 실행하면, 늦은 쪽은 바뀐 상태로 다시 확인받는다(리뷰 지적 2a)', async ({ page }) => {
  const { spaceId } = await ownerOpens(page)
  await renameRoom(page, '침실', '큰방')
  await commit(page, '큰방으로')
  await dialog(page).getByRole('button', { name: '닫기', exact: true }).click()
  const other = await page.context().newPage()
  await other.goto(`/#/server/${encodeURIComponent(spaceId)}/main`)
  await expect(status(other)).toHaveText('실시간 연결됨', { timeout: 15_000 })

  const prepare = async (tab: Page) => {
    await menu(tab, /^이력/)
    const history = dialog(tab)
    await history.getByRole('region', { name: '커밋 목록' }).getByRole('button').filter({ hasNotText: '큰방으로' }).first().click()
    await history.getByRole('button', { name: 'main을(를) 이 시점으로 되돌리기' }).click()
    const confirm = history.getByRole('alertdialog', { name: '되돌리기 확인' })
    await expect(confirm).toBeVisible()
    return { history, confirm }
  }
  const first = await prepare(page)
  const second = await prepare(other)
  await first.confirm.getByRole('button', { name: '실행' }).click()
  await expect(first.confirm).toHaveCount(0, { timeout: 20_000 })
  await second.confirm.getByRole('button', { name: '실행' }).click()
  await expect(second.history.getByRole('alert').filter({ hasText: '바뀐 상태로 다시 확인했습니다' })).toBeVisible({ timeout: 20_000 })
  await other.close()
})

test('읽기 권한 구성원은 마지막 커밋 보기 화면으로 열고, 편집 주소로 가도 보기 화면으로 바뀐다(리뷰 지적 2b, 4)', async ({ browser, page }) => {
  const { spaceId, title } = await ownerOpens(page)
  const link = await makeLink(page, '쓰기')
  const { context, guest } = await guestPage(browser)
  await guest.goto('/')
  await login(guest, 'guest')
  await guest.goto(link)
  await expect(status(guest)).toHaveText('실시간 연결됨', { timeout: 20_000 })

  // 편집 중에 읽기로 바뀌면 편집은 막히고 보기 화면으로 가는 단추가 보인다.
  await menu(page, /^공유/)
  await dialog(page).getByLabel('손님 역할').selectOption({ label: '읽기' })
  await expect(page.getByText('손님: 역할을 바꿨습니다.')).toBeVisible()
  await expect(guest.getByRole('heading', { name: '이 집을 더 볼 수 없습니다' })).toBeVisible({ timeout: 20_000 })
  await button(guest, '마지막 커밋 보기').click()
  await expect(guest).toHaveURL(new RegExp(`#/view/${encodeURIComponent(spaceId)}$`))
  await expect(guest.getByText('보기 전용', { exact: true })).toBeVisible({ timeout: 15_000 })
  await expect(guest.getByRole('button', { name: '메모' })).toHaveCount(0)

  // 첫 화면의 목록에서 열어도, 편집 주소로 바로 가도 보기 화면이다.
  await button(guest, '첫 화면').click()
  await shot(guest, 'screens-reader-start')
  await guest.getByRole('list', { name: '서버의 집 목록' }).getByRole('button', { name: `${title} 열기` }).click()
  await expect(guest).toHaveURL(new RegExp(`#/view/${encodeURIComponent(spaceId)}$`))
  await expect(roomLabel(guest, '침실')).toBeVisible({ timeout: 15_000 })
  await guest.goto(`/#/server/${encodeURIComponent(spaceId)}/main`)
  await expect(guest).toHaveURL(new RegExp(`#/view/${encodeURIComponent(spaceId)}$`), { timeout: 15_000 })
  await expect(guest.getByText('보기 전용', { exact: true })).toBeVisible({ timeout: 15_000 })
  await expect(guest.getByRole('button', { name: '실행 취소' })).toHaveCount(0)
  await context.close()
})
