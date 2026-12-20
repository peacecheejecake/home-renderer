import { expect, test, type Page } from '@playwright/test'
import { APP_ORIGIN, SERVER_ORIGIN } from '../playwright.app.config.ts'

/**
 * 웹뷰 앱 빌드의 로그인(M5-13). 앱(localhost)과 서버(127.0.0.1)는 다른 사이트다.
 * 시스템 브라우저 대신 같은 탭이 서버로 갔다가 앱 주소로 돌아오며, 앱은 돌아온 주소의 한 번 쓰는 코드를 앱 세션 토큰으로 바꾼다.
 * 그 뒤 서버 요청은 Authorization, 실시간 연결은 WebSocket 하위 프로토콜로 토큰을 보낸다. 앱 출처에는 쿠키가 없다.
 */

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const status = (page: Page) => page.locator('.save.live')

/** 오류와 앱·서버 밖으로 나가는 요청을 모은다. */
function watch(page: Page): string[] {
  const problems: string[] = []
  page.on('pageerror', (e) => problems.push(e.message))
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()) })
  page.on('request', (r) => {
    const url = r.url()
    if (!url.startsWith(`${APP_ORIGIN}/`) && !url.startsWith(`${SERVER_ORIGIN}/`) && !/^(data|blob):/.test(url)) problems.push(`외부 요청 ${url}`)
  })
  return problems
}

/** 앱에서 로그인을 눌러 서버의 가짜 로그인과 확인 화면을 거쳐 앱으로 돌아온다. */
async function signIn(page: Page, sub: string) {
  await button(page, 'Google로 로그인').click()
  await expect(page.getByRole('heading', { name: '가짜 로그인(시험용)' })).toBeVisible()
  expect(new URL(page.url()).origin).toBe(SERVER_ORIGIN)
  await page.getByLabel('sub').fill(sub)
  await page.getByLabel('이름').fill('앱 사용자')
  await page.getByLabel('이메일').fill(`${sub}@example.com`)
  await page.getByRole('button', { name: '로그인' }).click()
  await expect(page.getByRole('heading', { name: 'home-renderer 앱에 로그인할까요?' })).toBeVisible()
  await page.getByRole('button', { name: '앱에 로그인' }).click()
  await expect(page.getByText('앱 사용자 (' + sub + '@example.com)로 로그인했습니다.')).toBeVisible()
}

const storedToken = (page: Page) => page.evaluate(() => sessionStorage.getItem('home-renderer.secret.app-session'))

let homes = 0
test('앱 로그인 뒤 서버 집을 옮기고 실시간으로 열며, 로그아웃하면 토큰이 사라진다', async ({ page, context }) => {
  const problems = watch(page)
  const title = `앱 집 ${Date.now()}-${++homes}`
  await page.goto('/')
  // 앱 빌드에는 메신저 안 브라우저 안내와 에이전트 연결이 없다.
  await expect(page.getByText('메신저 안에서 열어 로그인이 안 되나요?')).toHaveCount(0)
  await page.getByRole('button', { name: /예시 집/ }).click()
  await page.getByLabel('집 이름').fill(title)
  await page.getByLabel('집 이름').press('Enter')
  await expect(page.locator('.save')).toHaveText('저장됨', { timeout: 15_000 })
  await button(page, '내 집 목록으로').click()

  await signIn(page, 'app-owner')
  // 한 번 쓰는 코드는 주소에 남지 않는다(앱 안 경로 #/만 남는다).
  expect(page.url()).toMatch(new RegExp(`^${APP_ORIGIN}/(#/)?$`))
  const token = await storedToken(page)
  expect(token).toMatch(/^[\w-]{43}$/)
  // 앱 출처에는 쿠키가 없고, 서버의 브라우저 세션 쿠키와 앱 토큰은 다른 값이다.
  expect(await context.cookies(APP_ORIGIN)).toEqual([])
  const serverCookies = await context.cookies(SERVER_ORIGIN)
  expect(serverCookies.map((c) => c.name)).toContain('hr_session')
  expect(serverCookies.map((c) => c.value)).not.toContain(token)

  // 서버 요청에 토큰이 붙고 쿠키는 붙지 않는다.
  const sent = page.waitForRequest((r) => r.url().startsWith(`${SERVER_ORIGIN}/api/moves`) && r.method() === 'POST')
  await button(page, `${title} 서버로 옮기기`).click()
  await page.getByRole('dialog').getByRole('button', { name: '옮기기', exact: true }).click()
  const headers = await (await sent).allHeaders()
  expect(headers.authorization).toBe(`Bearer ${token}`)
  expect(headers.cookie).toBeUndefined()
  await expect(page.getByText('서버로 옮겼습니다.')).toBeVisible({ timeout: 20_000 })

  // 실시간 연결: 토큰은 주소가 아니라 하위 프로토콜로 간다.
  const socket = page.waitForEvent('websocket', (ws) => ws.url().endsWith('/branches/main/live'))
  await page.getByRole('list', { name: '서버의 집 목록' }).getByRole('button', { name: `${title} 열기` }).click()
  expect((await socket).url()).not.toContain(token!)
  await expect(status(page)).toHaveText('실시간 연결됨', { timeout: 15_000 })

  await button(page, '내 집 목록으로').click()
  await button(page, '로그아웃').click()
  await expect(button(page, 'Google로 로그인')).toBeVisible()
  expect(await storedToken(page)).toBeNull()
  const after = await page.evaluate(async ([server, old]) => (await fetch(`${server}/api/me`, { headers: { authorization: `Bearer ${old}` } })).status, [SERVER_ORIGIN, token])
  expect(after).toBe(401)
  // 앱의 로그아웃은 시스템 브라우저의 세션은 건드리지 않는다.
  expect((await context.cookies(SERVER_ORIGIN)).map((c) => c.name)).toContain('hr_session')
  expect(problems.filter((p) => !/401/.test(p))).toEqual([])
})

test('시스템 브라우저에서 모든 기기 로그아웃을 하면 앱의 실시간 연결이 끊기고 앱도 로그아웃된다', async ({ page, context }) => {
  const title = `앱 집 ${Date.now()}-${++homes}`
  await page.goto('/')
  await page.getByRole('button', { name: /예시 집/ }).click()
  await page.getByLabel('집 이름').fill(title)
  await page.getByLabel('집 이름').press('Enter')
  await expect(page.locator('.save')).toHaveText('저장됨', { timeout: 15_000 })
  await button(page, '내 집 목록으로').click()
  await signIn(page, 'app-everywhere')
  await button(page, `${title} 서버로 옮기기`).click()
  await page.getByRole('dialog').getByRole('button', { name: '옮기기', exact: true }).click()
  await expect(page.getByText('서버로 옮겼습니다.')).toBeVisible({ timeout: 20_000 })
  await page.getByRole('list', { name: '서버의 집 목록' }).getByRole('button', { name: `${title} 열기` }).click()
  await expect(status(page)).toHaveText('실시간 연결됨', { timeout: 15_000 })

  // 시스템 브라우저(서버 출처의 쿠키 세션)에서 모든 기기 로그아웃
  const browser = await context.newPage()
  await browser.goto(`${SERVER_ORIGIN}/api/health`)
  expect(await browser.evaluate(async () => (await fetch('/auth/logout-all', { method: 'POST' })).status)).toBe(204)
  await expect(status(page)).toHaveText('권한 없음', { timeout: 15_000 })
  await page.goto('/')
  await expect(button(page, 'Google로 로그인')).toBeVisible()
  expect(await storedToken(page)).toBeNull()
})

test('앱이 시작하지 않은 로그인 응답 주소로 열면 로그인하지 않고 주소를 지운다', async ({ page }) => {
  await page.goto(`/?code=${'a'.repeat(43)}&state=${'b'.repeat(22)}`)
  await expect(button(page, 'Google로 로그인')).toBeVisible()
  expect(page.url()).toMatch(new RegExp(`^${APP_ORIGIN}/(#/)?$`))
  expect(await storedToken(page)).toBeNull()
})

test('확인 화면에서 취소하면 앱으로 돌아와 로그인하지 않은 채로 남는다', async ({ page }) => {
  await page.goto('/')
  await button(page, 'Google로 로그인').click()
  await page.getByLabel('sub').fill('app-cancel')
  await page.getByRole('button', { name: '로그인' }).click()
  await page.getByRole('button', { name: '취소' }).click()
  await expect(button(page, 'Google로 로그인')).toBeVisible()
  expect(page.url()).toMatch(new RegExp(`^${APP_ORIGIN}/(#/)?$`))
  expect(await storedToken(page)).toBeNull()
})
