import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { expect, test, type Browser, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { button, plan, shot, side, watch } from './support.ts'

/**
 * M3-18 기준 1: 한 흐름으로 이어지는 전체 과정.
 * 이 기기의 집을 서버로 옮기고 → 공유 창에서 쓰기 링크를 만들고 → 지인(다른 브라우저 문맥, 다른 사람)이 링크로 로그인해 들어오고 →
 * 같은 방에 둘이 동시에 가구를 놓고 → 커밋하고 → 에이전트 토큰으로 서버 /mcp에 붙은 시험 클라이언트가 메모를 쓴다.
 * 로그인은 시험 서버의 가짜 로그인이고, 에이전트는 외부 AI가 아니라 MCP SDK의 클라이언트다.
 */

const status = (page: Page) => page.locator('.save.live')
const dialog = (page: Page) => page.getByRole('dialog')
const furnitureDialog = (page: Page) => page.locator('dialog.furniture-dialog')
const roomLabel = (page: Page, name: string) => plan(page).locator('[data-label^="room:"]').filter({ hasText: name })
/** 평면도에 그려진 가구(설비와 빈 공간은 색이 다르다) */
const furniture = (page: Page) => plan(page).locator('path[fill="#f0dcb8"]')
/** 시험 서버의 주소. 앱은 /api, /auth만 넘기므로 에이전트는 서버에 바로 붙는다(playwright.config.ts와 같은 규칙). */
const serverPort = Number(process.env.SERVER_PORT ?? Number(process.env.PORT ?? 5304) + 1)

async function fakeLogin(page: Page, sub: string, name: string) {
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
  await page.getByLabel('이름').fill(name)
  await page.getByLabel('이메일').fill(`${sub}@example.com`)
  await page.getByRole('button', { name: '로그인' }).click()
}

async function menu(page: Page, item: string | RegExp) {
  await button(page, '메뉴').click()
  await page.getByRole('group', { name: '메뉴' }).getByRole('button', { name: item }).click()
}

/** 라이브러리에 가구를 등록한다. 저장하면 놓을 자리 고르기로 넘어간다. */
async function register(page: Page, name: string, size: [number, number, number]) {
  await page.getByRole('button', { name: '가구', exact: true }).click()
  await furnitureDialog(page).getByRole('button', { name: '새 가구 등록' }).click()
  const form = furnitureDialog(page).locator('form.hrf-form')
  await form.getByLabel('이름', { exact: true }).fill(name)
  await form.getByLabel('너비(mm)').fill(String(size[0]))
  await form.getByLabel('깊이(mm)').fill(String(size[1]))
  await form.getByLabel('높이(mm)').fill(String(size[2]))
  await form.getByRole('button', { name: /^(저장|등록)$/ }).click()
  await expect(furnitureDialog(page).getByRole('button', { name: '놓을 자리 고르기' })).toBeVisible()
}

/** 놓을 자리 고르기를 누르고, 방 이름표에서 가로로 dx px 떨어진 곳에 놓는다. */
async function placeInRoom(page: Page, room: string, dx: number) {
  await furnitureDialog(page).getByRole('button', { name: '놓을 자리 고르기' }).click()
  await expect(furnitureDialog(page)).toHaveCount(0)
  const box = (await roomLabel(page, room).boundingBox())!
  const p = { x: box.x + box.width / 2 + dx, y: box.y + box.height / 2 + 40 }
  await page.mouse.move(p.x - 20, p.y - 20)
  await page.mouse.move(p.x, p.y, { steps: 4 })
  await page.mouse.down()
  await page.mouse.up()
}

async function guestContext(browser: Browser) {
  const context = await browser.newContext()
  return { context, guest: await context.newPage() }
}

test('집을 옮기고, 링크로 지인을 들이고, 같은 방에 동시에 가구를 놓고, 커밋하고, 에이전트가 메모를 쓴다', async ({ browser, page }) => {
  test.setTimeout(180_000)
  const problems = watch(page)
  const title = `함께 쓰는 집 ${Date.now()}`
  let spaceId = ''

  await test.step('이 기기의 집을 서버로 옮긴다', async () => {
    await page.goto('/')
    await page.getByRole('button', { name: /예시 집/ }).click()
    await page.getByLabel('집 이름').fill(title)
    await page.getByLabel('집 이름').press('Enter')
    await expect(page.locator('.save')).toHaveText('저장됨', { timeout: 15_000 })
    await button(page, '내 집 목록으로').click()
    await button(page, 'Google로 로그인').click()
    await fakeLogin(page, 'owner', '집주인')
    await expect(page.getByText('로그인했습니다.')).toBeVisible()
    await button(page, `${title} 서버로 옮기기`).click()
    await dialog(page).getByRole('button', { name: '옮기기', exact: true }).click()
    await expect(page.getByText('서버로 옮겼습니다.')).toBeVisible({ timeout: 20_000 })
    await page.getByRole('list', { name: '서버의 집 목록' }).getByRole('button', { name: `${title} 열기` }).click()
    await expect(status(page)).toHaveText('실시간 연결됨', { timeout: 15_000 })
    spaceId = decodeURIComponent(new URL(page.url()).hash.split('/')[2]!)
    await expect(roomLabel(page, '거실')).toBeVisible()
  })

  let link = ''
  await test.step('공유 창에서 쓰기 링크를 만든다', async () => {
    await menu(page, /^공유/)
    const share = dialog(page)
    await share.getByRole('radio', { name: /^쓰기:/ }).check()
    await share.getByRole('button', { name: '쓰기 링크 만들기' }).click()
    link = await share.getByLabel(/링크를 만들었습니다/).inputValue()
    expect(link).toMatch(/#share=/)
    await share.getByRole('button', { name: '확인' }).click()
    await share.getByRole('button', { name: '닫기', exact: true }).click()
  })

  const { context, guest } = await guestContext(browser)
  const guestProblems = watch(guest)
  await test.step('지인이 링크를 열고 로그인해 같은 집에 들어온다', async () => {
    await guest.goto(link)
    await expect(guest.getByRole('heading', { name: '함께 고치는 집에 초대받았습니다' })).toBeVisible({ timeout: 15_000 })
    expect(guest.url()).not.toContain('share=')
    await button(guest, 'Google로 로그인하고 들어가기').click()
    await fakeLogin(guest, 'friend', '지인')
    await expect(guest.getByText(`‘${title}’ 집에 들어왔습니다.`)).toBeVisible({ timeout: 15_000 })
    await expect(status(guest)).toHaveText('실시간 연결됨', { timeout: 15_000 })
    await expect(page.getByRole('button', { name: '접속 중 2명' })).toBeVisible({ timeout: 15_000 })
  })

  await test.step('둘이 같은 방(거실)에 동시에 가구를 놓으면 둘 다 남고 서로에게 보인다', async () => {
    const before = await furniture(page).count()
    expect(await furniture(guest).count()).toBe(before)
    await register(page, '집주인 소파', [1800, 800, 800])
    await register(guest, '지인 책상', [1200, 600, 720])
    await Promise.all([placeInRoom(page, '거실', -90), placeInRoom(guest, '거실', 90)])
    for (const p of [page, guest]) {
      await expect(furniture(p)).toHaveCount(before + 2, { timeout: 15_000 })
      await expect(status(p)).toHaveText('실시간 연결됨', { timeout: 15_000 })
    }
    await shot(guest, 'together-placed')
  })

  await test.step('커밋하면 두 사람의 가구가 모두 커밋에 들어간다', async () => {
    await menu(page, /^이력/)
    const history = dialog(page)
    await history.getByLabel('커밋 메시지').fill('거실에 함께 가구 놓음')
    await history.getByRole('button', { name: '커밋', exact: true }).click()
    await expect(history.getByRole('region', { name: '커밋 목록' })).toContainText('거실에 함께 가구 놓음', { timeout: 15_000 })
    await history.getByRole('button', { name: '닫기', exact: true }).click()

    // 지인도 이력에서 같은 커밋을 본다.
    await menu(guest, /^이력/)
    await expect(dialog(guest).getByRole('region', { name: '커밋 목록' })).toContainText('거실에 함께 가구 놓음', { timeout: 15_000 })
    await dialog(guest).getByRole('button', { name: '닫기', exact: true }).click()

    // 커밋된 장면을 서버에서 읽어 확인한다(화면이 보여주는 값에 기대지 않는다).
    const branches = await (await page.request.get(`/api/spaces/${spaceId}/branches`)).json() as { branches: { id: string; head: string }[] }
    const head = branches.branches.find((b) => b.id === 'main')!.head
    const commit = await (await page.request.get(`/api/spaces/${spaceId}/commits/${head}`)).json() as {
      commit: { message: string; coAuthors: { name: string | null }[] }; scene: { placements: Record<string, { name: string }> }
    }
    expect(commit.commit.message).toBe('거실에 함께 가구 놓음')
    const names = Object.values(commit.scene.placements).map((p) => p.name)
    expect(names).toEqual(expect.arrayContaining(['집주인 소파', '지인 책상']))
    expect(commit.commit.coAuthors.map((a) => a.name)).toContain('지인')
  })

  let secret = ''
  await test.step('집주인이 에이전트 토큰을 만든다', async () => {
    await menu(page, '에이전트 토큰')
    const tokens = dialog(page)
    await tokens.getByLabel('이름').fill('시험 에이전트')
    await tokens.getByRole('button', { name: '토큰 만들기' }).click()
    const setup = await tokens.getByLabel(/토큰을 만들었습니다/).inputValue()
    secret = /'(hra_[^']+)'/.exec(setup)![1]!
    await tokens.getByRole('button', { name: '확인' }).click()
    await tokens.getByRole('button', { name: '닫기', exact: true }).click()
  })

  await test.step('에이전트가 서버 /mcp에 붙어 거실에 메모를 쓰면 두 사람 모두 본다', async () => {
    const client = new Client({ name: 'm3-18-test-agent', version: '1.0.0' })
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${serverPort}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${secret}` } },
    }))
    try {
      const homes = await client.callTool({ name: 'list_homes', arguments: {} })
      expect(JSON.stringify(homes.content)).toContain(title)
      const made = await client.callTool({
        name: 'create_memo',
        arguments: { request_id: randomUUID(), home_id: spaceId, text: '소파와 책상 사이 통로 폭 재 보기', target: { kind: 'room', room: '거실' } },
      })
      expect(made.isError ?? false, JSON.stringify(made.content)).toBe(false)
      const listed = await client.callTool({ name: 'list_memos', arguments: { home_id: spaceId } })
      expect(JSON.stringify(listed.content)).toContain('소파와 책상 사이 통로 폭 재 보기')
    } finally {
      await client.close()
    }
    for (const p of [page, guest]) {
      await menu(p, '메모')
      const memos = dialog(p).getByRole('region', { name: '메모 목록' })
      await expect(memos).toContainText('소파와 책상 사이 통로 폭 재 보기', { timeout: 15_000 })
      await expect(memos).toContainText('거실')
      await shot(p, p === page ? 'together-memo-owner' : 'together-memo-guest')
      await dialog(p).getByRole('button', { name: '닫기', exact: true }).click()
    }
    // 메모 창을 연 사이에도 둘 다 연결이 살아 있다.
    for (const p of [page, guest]) await expect(status(p)).toHaveText('실시간 연결됨')
    await expect(side(page)).toBeVisible()
  })

  expect(problems).toEqual([])
  expect(guestProblems).toEqual([])
  await context.close()
})
