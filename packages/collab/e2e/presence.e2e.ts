import { expect, test, type Browser, type Page } from '@playwright/test'

/**
 * 접속 상태(M3-9)를 실제 브라우저의 WebSocket으로 본다. 데모 서버의 시험용 방이 주소의 user로 사용자를 정한다.
 * 다른 사람은 다른 브라우저(컨텍스트)로, 같은 사람의 다른 탭은 같은 컨텍스트의 새 페이지로 연다.
 */

interface Presence { setLocal(patch: unknown): void; cursors(levelId?: string): { name: string; point: { x: number; y: number } }[] }
interface Demo { collab: { presence: Presence; users(): { name: string; self: boolean; tabs: number; color: string }[] } }

const open = async (page: Page, user: string) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(`/?user=${user}`)
  await expect(page.locator('body[data-ready=true]')).toBeAttached()
  return errors
}
const users = (page: Page) => page.evaluate(() => (globalThis as unknown as Demo).collab.users())
const usersText = async (page: Page) => (await users(page)).map((u) => `${u.name}${u.self ? '*' : ''}:${u.tabs}`).join(' ')
const person = async (browser: Browser, user: string) => {
  const context = await browser.newContext()
  const page = await context.newPage()
  const errors = await open(page, user)
  return { context, page, errors }
}

test.beforeEach(async ({ request }) => {
  await request.get('/__room/fresh')
})

test('접속자를 사람마다 묶고, 커서가 상대에게 보이며, 탭을 닫으면 사라진다', async ({ browser }) => {
  const min = await person(browser, 'min')
  const ji = await person(browser, 'ji')
  const minTab2 = await min.context.newPage()
  const tab2Errors = await open(minTab2, 'min')
  await expect.poll(() => usersText(ji.page)).toBe('지*:1 민:2')
  await expect.poll(() => usersText(min.page)).toBe('민*:2 지:1')
  const colors = await users(ji.page)
  expect(colors[0]!.color).not.toBe(colors[1]!.color)

  await min.page.evaluate(() => (globalThis as unknown as Demo).collab.presence.setLocal({ levelId: 'level-1', cursor: { x: 1234, y: 567 } }))
  await expect.poll(() => ji.page.evaluate(() => (globalThis as unknown as Demo).collab.presence.cursors('level-1')))
    .toEqual([expect.objectContaining({ name: '민', point: { x: 1234, y: 567 } })])

  await minTab2.close()
  await expect.poll(() => usersText(ji.page)).toBe('지*:1 민:1')
  await min.context.close()
  await expect.poll(() => usersText(ji.page)).toBe('지*:1')
  expect([...ji.errors, ...min.errors, ...tab2Errors]).toEqual([])
  await ji.context.close()
})
