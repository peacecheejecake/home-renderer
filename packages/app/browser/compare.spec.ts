import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { expect, test, type Browser, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { button, choose, image, plan, saved, shot, side, three, watch } from './support.ts'

/**
 * 비교 화면(M5-7, VC-5). 서버 집은 두 시점(커밋, 마지막 커밋, 지금 작업본)을 고르고, 읽기 링크는 커밋끼리만,
 * 이 기기의 집은 사본과 비교한다. 비교하는 동안에는 편집이 잠기고 닫으면 원래 시점으로 돌아간다.
 */

const status = (page: Page) => page.locator('.save.live')
const serverPort = Number(process.env.SERVER_PORT ?? Number(process.env.PORT ?? 5304) + 1)
const dialog = (page: Page) => page.getByRole('dialog')
const roomLabel = (page: Page, name: string) => plan(page).locator('[data-label^="room:"]').filter({ hasText: name })
const mark = (page: Page, part: 'emphasis' | 'emphasis-ghost', kind: string, tone: string) =>
  plan(page).locator(`[data-part="${part}"][data-kind="${kind}"][data-tone="${tone}"]`)
const compareList = (page: Page) => page.getByRole('region', { name: '비교 목록' })
const banner = (page: Page) => page.getByText('비교 중 (읽기 전용)')

async function fakeLogin(page: Page, sub: string) {
  const heading = page.getByRole('heading', { name: '가짜 로그인(시험용)' })
  await expect(heading).toBeVisible()
  await page.getByLabel('sub').fill(sub)
  await page.getByLabel('이름').fill(sub)
  await page.getByLabel('이메일').fill(`${sub}@example.com`)
  await page.getByRole('button', { name: '로그인' }).click()
}

let homes = 0
/** 예시 집을 서버로 옮기고 편집 화면을 연다. */
async function ownerOpens(page: Page): Promise<string> {
  const title = `비교 시험 ${Date.now()}-${++homes}`
  await page.goto('/')
  await page.getByRole('button', { name: /예시 집/ }).click()
  await page.getByLabel('집 이름').fill(title)
  await page.getByLabel('집 이름').press('Enter')
  await saved(page)
  await button(page, '내 집 목록으로').click()
  await button(page, 'Google로 로그인').click()
  await fakeLogin(page, 'compare-owner')
  await expect(page.getByText('로그인했습니다.')).toBeVisible()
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

async function selectRoom(page: Page, name: string) {
  const box = (await roomLabel(page, name).boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
}

async function renameRoom(page: Page, from: string, to: string) {
  await selectRoom(page, from)
  await expect(side(page).getByLabel('이름')).toHaveValue(from)
  await side(page).getByLabel('이름').fill(to)
  await side(page).getByLabel('이름').press('Enter')
  await expect(roomLabel(page, to)).toBeVisible()
}

async function commit(page: Page, message: string) {
  await menu(page, /^이력/)
  const history = dialog(page)
  await history.getByLabel('커밋 메시지').fill(message)
  await history.getByRole('button', { name: '커밋', exact: true }).click()
  await expect(history.getByRole('region', { name: '커밋 목록' })).toContainText(message, { timeout: 15_000 })
  await history.getByRole('button', { name: '닫기', exact: true }).click()
}

/** 고르기 창의 한쪽에서 가장 오래된 커밋(서버로 옮길 때 만든 것)을 고른다. 커밋 목록을 읽을 때까지 기다린다. */
async function pickOldest(group: ReturnType<Page['getByRole']>) {
  const select = group.getByLabel('시점')
  await expect(select.locator('option').last()).toContainText('이 기기에서 옮김')
  await select.selectOption((await select.locator('option').last().getAttribute('value'))!)
}

/** 편집이 모두 잠겼는지 본다(M5-7 기준 3). */
async function expectLocked(page: Page) {
  await expect(page.locator('header .undo')).toBeDisabled()
  await expect(button(page, '다시 실행')).toBeDisabled()
  await expect(page.getByRole('button', { name: '가구' })).toBeDisabled()
  await expect(page.getByRole('toolbar')).toHaveCount(0)
  await expect(page.getByLabel('집 이름')).toHaveAttribute('readonly', '')
  // 속성 자리에는 비교 목록이 있어 이름·크기를 고칠 입력란이 없다.
  await expect(side(page).getByLabel('이름')).toHaveCount(0)
}

test('서버 집: 지금 작업본과 main의 마지막 커밋을 목록과 2D·3D 색으로 보고, 잠긴 채 항목으로 가며, 닫으면 돌아온다(기준 1, 3)', async ({ page }) => {
  const problems = watch(page)
  await ownerOpens(page)
  // 커밋하지 않은 편집: 방 이름 바꾸기, 방 하나 지우기
  await renameRoom(page, '침실', '큰방')
  await selectRoom(page, '다용도실')
  await side(page).getByRole('button', { name: '방 지우기' }).click()
  await expect(roomLabel(page, '다용도실')).toHaveCount(0)

  await menu(page, '비교: 두 시점의 차이')
  const setup = dialog(page)
  // 기본은 "main의 마지막 커밋 → 이 브랜치의 지금 작업본"이다.
  await expect(setup.getByRole('group', { name: '이전' }).getByLabel('시점')).toHaveValue('head')
  await expect(setup.getByRole('group', { name: '이후' }).getByLabel('시점')).toHaveValue('work')
  await setup.getByRole('button', { name: '비교', exact: true }).click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(banner(page)).toBeVisible()
  await expect(page.locator('.notice.compare')).toContainText('main · 마지막 커밋')
  await expect(page.locator('.notice.compare')).toContainText('main · 지금 작업본')
  // 비교를 열기 전에 뜬 삭제 알림의 '실행 취소'도 비교 중에는 통하지 않는다.
  await page.getByRole('status').getByRole('button', { name: '실행 취소', exact: true }).click()
  await expect(page.getByText('과거 시점이나 비교를 보는 동안에는 되돌릴 수 없습니다.', { exact: false })).toBeVisible()

  // 목록: 변경(큰방)과 삭제(다용도실). 글자 배지로도 종류를 적는다.
  const list = compareList(page)
  await expect(list.getByRole('button', { name: /변경.*큰방/ })).toBeVisible()
  await expect(list.getByRole('button', { name: /삭제.*다용도실/ })).toBeVisible()
  await expect(page.getByRole('list', { name: '범례' })).toContainText('삭제: 빨간 반투명 유령')

  // 2D 색: 바뀐 방은 강조, 지운 방은 유령
  await expect(mark(page, 'emphasis', 'rooms', 'changed')).toHaveCount(1)
  await expect(mark(page, 'emphasis-ghost', 'rooms', 'removed')).toHaveCount(1)
  await expect(roomLabel(page, '큰방')).toBeVisible()
  await expectLocked(page)
  // 단축키도 통하지 않는다.
  await selectRoom(page, '큰방')
  await page.keyboard.press('Delete')
  await page.keyboard.press('ControlOrMeta+z')
  await expect(roomLabel(page, '큰방')).toBeVisible()
  await shot(page, 'compare-server')

  // 목록의 항목을 누르면 그 요소를 고른다. 지운 항목은 목록에서만 눌린 상태다.
  await list.getByRole('button', { name: /삭제.*다용도실/ }).click()
  await expect(list.getByRole('button', { name: /삭제.*다용도실/ })).toHaveAttribute('aria-pressed', 'true')
  await list.getByRole('button', { name: /변경.*큰방/ }).click()
  await expect(list.getByRole('button', { name: /변경.*큰방/ })).toHaveAttribute('aria-pressed', 'true')

  // 3D에도 같은 장면을 그린다(강조는 덧그림이라 화면이 깨지지 않는지만 본다).
  await button(page, '3D').click()
  await expect(three(page)).toBeVisible({ timeout: 20_000 })

  // 비교 중 메모는 쓰지 못하고 보기만 한다.
  await menu(page, '메모')
  await expect(dialog(page).getByText('평면도나 3D에서 가구, 방, 벽을 고른 뒤 메모를 열면')).toHaveCount(0)
  await dialog(page).getByRole('button', { name: '닫기', exact: true }).click()

  await button(page, '비교 닫기').click()
  await expect(banner(page)).toHaveCount(0)
  // 열기 전의 평면도로 돌아오고 편집이 풀린다. 알림의 실행 취소는 통하지 않았으므로 다용도실은 지워진 채다.
  await expect(button(page, '평면도')).toHaveAttribute('aria-pressed', 'true')
  await expect(roomLabel(page, '다용도실')).toHaveCount(0)
  await expect(plan(page).locator('[data-part="emphasis"]')).toHaveCount(0)
  await expect(page.locator('header .undo')).toBeEnabled()
  await selectRoom(page, '큰방')
  await expect(side(page).getByLabel('이름')).toBeEnabled()
  expect(problems).toEqual([])
})

test('서버 집: 커밋끼리 고르고 다시 고르며, 과거 시점에서 연 비교를 닫으면 그 과거 시점으로 돌아간다(기준 1, 3)', async ({ page }) => {
  const problems = watch(page)
  await ownerOpens(page)
  await renameRoom(page, '침실', '안방')
  await commit(page, '안방으로 바꿈')
  await renameRoom(page, '안방', '작업본 방')

  // 과거 시점(옮길 때 만든 첫 커밋)을 연다.
  await menu(page, /^이력/)
  const history = dialog(page)
  await history.getByRole('region', { name: '커밋 목록' }).getByRole('button').filter({ hasNotText: '안방으로 바꿈' }).first().click()
  await history.getByRole('button', { name: '이 시점 보기' }).click()
  await expect(page.getByText('과거 시점 (읽기 전용)')).toBeVisible()
  await expect(roomLabel(page, '침실')).toBeVisible()

  await menu(page, '비교: 두 시점의 차이')
  const setup = dialog(page)
  const before = setup.getByRole('group', { name: '이전' })
  const after = setup.getByRole('group', { name: '이후' })
  // 이전 = 첫 커밋, 이후 = 마지막 커밋
  await pickOldest(before)
  await expect(before.getByLabel('시점')).not.toHaveValue('head')
  await after.getByLabel('시점').selectOption('head')
  await setup.getByRole('button', { name: '비교', exact: true }).click()
  await expect(banner(page)).toBeVisible()
  await expect(page.getByText('과거 시점 (읽기 전용)')).toHaveCount(0)
  // 커밋끼리라 작업본의 이름(작업본 방)은 보이지 않는다.
  await expect(roomLabel(page, '안방')).toBeVisible()
  await expect(compareList(page).getByRole('button', { name: /변경.*안방/ })).toBeVisible()

  // 다시 고르기: 지난번 고른 것이 남아 있고, 이전과 이후를 바꿀 수 있다.
  await button(page, '다시 고르기').click()
  await expect(dialog(page).getByRole('group', { name: '이후' }).getByLabel('시점')).toHaveValue('head')
  await dialog(page).getByRole('button', { name: '이전과 이후 바꾸기' }).click()
  await dialog(page).getByRole('button', { name: '비교', exact: true }).click()
  await expect(roomLabel(page, '침실')).toBeVisible()
  await expect(compareList(page).getByRole('button', { name: /변경.*침실/ })).toBeVisible()

  await button(page, '비교 닫기').click()
  await expect(page.getByText('과거 시점 (읽기 전용)')).toBeVisible()
  await expect(roomLabel(page, '침실')).toBeVisible()
  await button(page, '과거 보기 닫기').click()
  await expect(roomLabel(page, '작업본 방')).toBeVisible()
  expect(problems).toEqual([])
})

test('서버 집: 비교 중에는 이력의 되돌리기와 에이전트 묶음 되돌리기가 막히고, 닫으면 다시 된다(기준 3)', async ({ page }) => {
  const problems = watch(page)
  const title = await ownerOpens(page)
  const spaceId = decodeURIComponent(new URL(page.url()).hash.split('/')[2]!)
  // 에이전트 토큰으로 서버 /mcp에 붙어 묶음 하나를 만든다.
  await menu(page, '에이전트 토큰')
  const tokens = dialog(page)
  await tokens.getByLabel('이름').fill('비교 시험 에이전트')
  await tokens.getByRole('button', { name: '토큰 만들기' }).click()
  const secret = /'(hra_[^']+)'/.exec(await tokens.getByLabel(/토큰을 만들었습니다/).inputValue())![1]!
  await tokens.getByRole('button', { name: '확인' }).click()
  await tokens.getByRole('button', { name: '닫기', exact: true }).click()
  const client = new Client({ name: 'm5-7-test-agent', version: '1.0.0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${serverPort}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${secret}` } },
  }))
  try {
    expect(JSON.stringify((await client.callTool({ name: 'list_homes', arguments: {} })).content)).toContain(title)
    const made = await client.callTool({ name: 'edit_home', arguments: {
      request_id: randomUUID(), home_id: spaceId, label: '벽장 추가',
      edits: [{ action: 'add_fixture', kind: 'built-in-storage', name: '새 벽장', center: { x: 4000, y: 1500 }, size: { width: 900, depth: 500, height: 2000 } }],
    } })
    expect(made.isError ?? false, JSON.stringify(made.content)).toBe(false)
  } finally {
    await client.close()
  }
  await renameRoom(page, '침실', '되돌릴 방')

  await menu(page, '비교: 두 시점의 차이')
  await dialog(page).getByRole('button', { name: '비교', exact: true }).click()
  await expect(banner(page)).toBeVisible()

  // 에이전트 묶음 되돌리기
  await menu(page, '에이전트가 바꾼 것')
  await expect(dialog(page)).toContainText('벽장 추가', { timeout: 15_000 })
  await expect(dialog(page).getByRole('button', { name: '묶음째 되돌리기' })).toBeDisabled()
  await expect(dialog(page).getByText('비교를 보는 동안에는 되돌릴 수 없습니다', { exact: false })).toBeVisible()
  await dialog(page).getByRole('button', { name: '닫기', exact: true }).click()

  // 이력의 되돌리기(작업본을 바꾼다)와 브랜치 만들기. 커밋 보기는 된다.
  await menu(page, /^이력/)
  const history = dialog(page)
  await history.getByRole('region', { name: '커밋 목록' }).getByRole('button').first().click()
  await expect(history.getByRole('button', { name: /이 시점으로 되돌리기/ })).toBeDisabled()
  await expect(history.getByRole('button', { name: '여기서 브랜치 만들기' })).toBeDisabled()
  await expect(history.getByText('비교하는 동안에는 되돌리기와 브랜치 만들기를 할 수 없습니다.', { exact: false })).toBeVisible()
  await history.getByRole('button', { name: '닫기', exact: true }).click()
  await expect(roomLabel(page, '되돌릴 방')).toBeVisible()

  await button(page, '비교 닫기').click()
  await menu(page, '에이전트가 바꾼 것')
  await expect(dialog(page).getByRole('button', { name: '묶음째 되돌리기' })).toBeEnabled()
  await dialog(page).getByRole('button', { name: '닫기', exact: true }).click()
  await menu(page, /^이력/)
  await dialog(page).getByRole('region', { name: '커밋 목록' }).getByRole('button').first().click()
  await expect(dialog(page).getByRole('button', { name: /이 시점으로 되돌리기/ })).toBeEnabled()
  await dialog(page).getByRole('button', { name: '닫기', exact: true }).click()
  expect(problems).toEqual([])
})

async function readLink(page: Page) {
  await menu(page, /^공유/)
  const share = dialog(page)
  await share.getByRole('radio', { name: /^읽기:/ }).check()
  await share.getByRole('button', { name: '읽기 링크 만들기' }).click()
  const url = await share.getByLabel(/링크를 만들었습니다/).inputValue()
  await share.getByRole('button', { name: '확인' }).click()
  await share.getByRole('button', { name: '닫기', exact: true }).click()
  return url
}

async function guestPage(browser: Browser) {
  const context = await browser.newContext()
  return { context, guest: await context.newPage() }
}

test('읽기 링크: 작업본은 고를 수 없고 커밋끼리 비교하며, 사진 등이 빠진 장면을 본다(기준 1)', async ({ browser, page }) => {
  const title = await ownerOpens(page)
  await renameRoom(page, '침실', '링크 방')
  // 사진은 읽기 링크가 빼는 것 중 하나다(M3-11).
  await selectRoom(page, '거실')
  await choose(page, () => side(page).getByRole('button', { name: '사진 올리기' }).click(), await image(page, 30, 30, [['#c33', 0, 0, 30, 30]]))
  await expect(side(page).getByRole('button', { name: '거실 사진 1 크게 보기' })).toBeVisible({ timeout: 15_000 })
  await commit(page, '링크 방으로 바꿈')
  // 소유자의 비교에는 사진 추가가 보인다.
  await menu(page, '비교: 두 시점의 차이')
  const own = dialog(page)
  await pickOldest(own.getByRole('group', { name: '이전' }))
  await own.getByRole('group', { name: '이후' }).getByLabel('시점').selectOption('head')
  await own.getByRole('button', { name: '비교', exact: true }).click()
  await expect(compareList(page).getByRole('button', { name: /추가.*사진/ })).toBeVisible()
  await button(page, '비교 닫기').click()
  await renameRoom(page, '링크 방', '커밋 안 한 방')
  const url = await readLink(page)

  const { context, guest } = await guestPage(browser)
  const problems = watch(guest)
  await guest.goto(url)
  await expect(guest.getByRole('heading', { name: title })).toBeVisible({ timeout: 15_000 })
  await button(guest, '비교').click()
  const setup = dialog(guest)
  await expect(setup.getByText('이 화면에서는 커밋끼리만 비교합니다.')).toBeVisible()
  // 작업본은 선택지에 없다.
  await expect(setup.getByRole('option', { name: /지금 작업본/ })).toHaveCount(0)
  const before = setup.getByRole('group', { name: '이전' })
  await pickOldest(before)
  await setup.getByRole('button', { name: '비교', exact: true }).click()
  await expect(banner(guest)).toBeVisible()
  await expect(compareList(guest).getByRole('button', { name: /변경.*링크 방/ })).toBeVisible()
  await expect(roomLabel(guest, '커밋 안 한 방')).toHaveCount(0)
  // 링크는 서버가 사진을 뺀 커밋 장면을 받으므로 사진 추가가 없다.
  await expect(compareList(guest).getByRole('button', { name: /사진/ })).toHaveCount(0)
  await expect(mark(guest, 'emphasis', 'rooms', 'changed')).toHaveCount(1)
  // 읽기 링크는 평면도 배경과 사진을 뺀 장면을 받는다(서버가 거른다). 예시 집에는 평면도 배경이 없으므로 장면에 없는지만 본다.
  await expect(plan(guest).locator('image')).toHaveCount(0)
  await shot(guest, 'compare-link')
  // 보기 화면에서도 나란히 본다(M5-9): 왼쪽은 옛 커밋('침실'), 오른쪽은 마지막 커밋('링크 방').
  await button(guest, '나란히 보기').click()
  await expect(guest.locator('.pair')).toHaveAttribute('data-layout', 'both')
  const left = guest.locator('.pair-side[data-side=before]')
  const right = guest.locator('.pair-side[data-side=after]')
  await expect(left.locator('.pair-label')).toContainText('이전')
  await expect(right.locator('.pair-label')).toContainText('링크 방으로 바꿈')
  await expect(left.locator('[data-label^="room:"]').filter({ hasText: '침실' })).toBeVisible()
  await expect(right.locator('[data-label^="room:"]').filter({ hasText: '링크 방' })).toBeVisible()
  await right.getByRole('button', { name: '확대' }).click()
  const zoom = (scope: typeof left) => scope.getByRole('application', { name: '평면도' }).locator('> g').first().getAttribute('transform')
  await expect.poll(async () => (await zoom(left)) === (await zoom(right))).toBe(true)
  await button(guest, '3D').click()
  await expect(guest.locator('.pair canvas')).toHaveCount(2, { timeout: 20_000 })
  await button(guest, '평면도').click()
  await button(guest, '비교 닫기').click()
  await expect(guest.locator('.pair')).toHaveCount(0)
  await expect(guest.getByText('보기 전용', { exact: true })).toBeVisible()
  await expect(roomLabel(guest, '링크 방')).toBeVisible()
  expect(problems).toEqual([])
  await context.close()
})

test('이 기기의 집: 사본을 만들어 비교하고, 같은 집에서 나온 사본이 아니면 알린다(기준 2, 3)', async ({ page }) => {
  const problems = watch(page)
  await page.goto('/')
  await page.getByRole('button', { name: /빈 집/ }).click()
  await saved(page)
  await button(page, '내 집 목록으로').click()
  await page.getByRole('button', { name: /예시 집/ }).click()
  await saved(page)

  await menu(page, '사본 만들기')
  await expect(page.getByText(/사본\)’을\(를\) 만들었습니다/)).toBeVisible()
  await renameRoom(page, '침실', '아이 방')
  await saved(page)

  await menu(page, '비교: 이 집과 사본')
  const setup = dialog(page)
  await setup.getByLabel('비교할 집').selectOption({ label: '예시 집 (사본)' })
  await expect(setup.getByText('이전:')).toContainText('예시 집 (사본)')
  await expect(setup.getByText(/같은 집에서 나온 사본이 아닙니다/)).toHaveCount(0)
  await setup.getByRole('button', { name: '비교', exact: true }).click()
  await expect(banner(page)).toBeVisible()
  await expect(compareList(page).getByRole('button', { name: /변경.*아이 방/ })).toBeVisible()
  await expect(page.getByText('두 집만 견주므로 누가 바꿨는지는 알 수 없습니다.')).toBeVisible()
  await expectLocked(page)
  await button(page, '비교 닫기').click()
  await expect(page.locator('header .undo')).toBeEnabled()

  // 3D를 보던 중 비교를 열고 닫으면 3D로 돌아온다.
  await button(page, '3D').click()
  await expect(three(page)).toBeVisible({ timeout: 20_000 })

  // 따로 만든 빈 집은 사본이 아니라고 알린다. 그래도 볼 수는 있다.
  await menu(page, '비교: 이 집과 사본')
  await dialog(page).getByLabel('비교할 집').selectOption({ label: '우리 집' })
  await expect(dialog(page).getByText(/같은 집에서 나온 사본이 아닙니다/)).toBeVisible()
  await dialog(page).getByRole('button', { name: '비교', exact: true }).click()
  await expect(page.locator('.notice.compare')).toContainText('같은 집에서 나온 사본이 아닙니다.')
  await button(page, '평면도').click()
  await expect(mark(page, 'emphasis', 'walls', 'added').first()).toBeAttached()
  await button(page, '비교 닫기').click()
  await expect(banner(page)).toHaveCount(0)
  await expect(button(page, '3D')).toHaveAttribute('aria-pressed', 'true')
  expect(problems).toEqual([])
})

test('휴대폰: 비교 목록은 아래 시트로 열고, 항목을 누르면 시트를 닫고 평면도에서 그 자리를 보인다', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  const page = await context.newPage()
  const problems = watch(page)
  await page.goto('/')
  await page.getByRole('button', { name: /예시 집/ }).click()
  await saved(page)
  await menu(page, '사본 만들기')
  await expect(page.getByText(/만들었습니다/)).toBeVisible()
  // 휴대폰에서는 고른 뒤 아래 시트를 펼쳐 이름을 고친다.
  await selectRoom(page, '침실')
  await page.locator('.sheet-toggle').click()
  await side(page).getByLabel('이름').fill('폰 방')
  await side(page).getByLabel('이름').press('Enter')
  await page.locator('.sheet-toggle').click()
  await expect(roomLabel(page, '폰 방')).toBeVisible()
  await menu(page, '비교: 이 집과 사본')
  await dialog(page).getByLabel('비교할 집').selectOption({ index: 1 })
  await dialog(page).getByRole('button', { name: '비교', exact: true }).click()
  const toggle = page.getByRole('button', { name: /비교 목록/ })
  await expect(toggle).toContainText('달라진 것 1개')
  await toggle.click()
  await compareList(page).getByRole('button', { name: /변경.*폰 방/ }).click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(mark(page, 'emphasis', 'rooms', 'changed')).toHaveCount(1)
  // 가로로 넘치지 않는다.
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await shot(page, 'compare-phone')
  expect(problems).toEqual([])
  await context.close()
})
