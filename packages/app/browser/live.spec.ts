import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { expect, test, type Browser, type Page, type WebSocketRoute } from '@playwright/test'
import { at, button, plan, shot, side, three, watch } from './support.ts'

/**
 * 서버 집의 실시간 편집(M3-14). 두 브라우저 문맥(서로 다른 사람)으로 같은 집을 연다.
 * 소유자는 이 기기의 예시 집을 서버로 옮기고, 쓰기 링크로 손님을 들인다.
 */

const status = (page: Page) => page.locator('.save.live')
const roomLabel = (page: Page, name: string) => plan(page).locator('[data-label^="room:"]').filter({ hasText: name })
const minimapRoom = (page: Page, name: string) => page.getByRole('group', { name: '미니맵' }).locator('[data-label^="room:"]').filter({ hasText: name })

async function login(page: Page, sub: string) {
  await button(page, 'Google로 로그인').click()
  await expect(page.getByRole('heading', { name: '가짜 로그인(시험용)' })).toBeVisible()
  await page.getByLabel('sub').fill(sub)
  await page.getByLabel('이름').fill(sub === 'owner' ? '집주인' : '손님')
  await page.getByLabel('이메일').fill(`${sub}@example.com`)
  await page.getByRole('button', { name: '로그인' }).click()
  await expect(page.getByText('로그인했습니다.')).toBeVisible()
}

/** 소유자가 예시 집을 서버로 옮기고 편집 화면을 연다. 공간 id를 돌려준다. */
let homes = 0
async function ownerOpens(page: Page): Promise<string> {
  // 시험 서버는 시험 사이에 데이터를 지우지 않으므로 서버 목록에서 이번 집을 알아보게 이름을 다르게 한다.
  const title = `시험 집 ${Date.now()}-${++homes}`
  await page.goto('/')
  await page.getByRole('button', { name: /예시 집/ }).click()
  await page.getByLabel('집 이름').fill(title)
  await page.getByLabel('집 이름').press('Enter')
  await expect(page.locator('.save')).toHaveText('저장됨', { timeout: 15_000 })
  await button(page, '내 집 목록으로').click()
  await login(page, 'owner')
  await button(page, `${title} 서버로 옮기기`).click()
  await page.getByRole('dialog').getByRole('button', { name: '옮기기', exact: true }).click()
  await expect(page.getByText('서버로 옮겼습니다.')).toBeVisible({ timeout: 20_000 })
  await page.getByRole('list', { name: '서버의 집 목록' }).getByRole('button', { name: `${title} 열기` }).click()
  await expect(status(page)).toHaveText('실시간 연결됨', { timeout: 15_000 })
  return decodeURIComponent(new URL(page.url()).hash.split('/')[2]!)
}

/** 이 브라우저의 IndexedDB에 둔 실시간 장면 사본의 방 이름들 */
const cachedRooms = (page: Page) => page.evaluate(() => new Promise<string[]>((resolve, reject) => {
  const open = indexedDB.open('home-renderer-collab')
  open.onerror = () => reject(open.error)
  open.onsuccess = () => {
    const keys = open.result.transaction('scenes', 'readonly').objectStore('scenes').getAllKeys()
    keys.onsuccess = () => {
      resolve((keys.result as string[]).map(String))
      open.result.close()
    }
    keys.onerror = () => reject(keys.error)
  }
}))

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

/** 실시간 연결을 가로챈다. hold를 켜면 탭이 보낸 편집(submit)을 서버로 넘기지 않고 쥐고 있는다(보내지 못한 변경 만들기). */
async function interceptLive(page: Page) {
  const state = {
    hold: false, sockets: [] as WebSocketRoute[],
    /** 서버가 보낸 메시지를 바꿔 전한다(다른 원인의 교체를 흉내). 없으면 그대로 전한다. */
    rewrite: null as ((message: Record<string, unknown>) => Record<string, unknown>) | null,
  }
  await page.routeWebSocket(/\/live$/, (ws) => {
    const server = ws.connectToServer()
    state.sockets.push(ws)
    ws.onMessage((message) => {
      if (state.hold && typeof message === 'string' && message.includes('"type":"submit"')) return
      server.send(message)
    })
    server.onMessage((message) => {
      ws.send(state.rewrite && typeof message === 'string' ? JSON.stringify(state.rewrite(JSON.parse(message) as Record<string, unknown>)) : message)
    })
  })
  return state
}

/** 쓰기 링크를 만들어 다른 브라우저 문맥의 손님이 들어와 같은 집을 연다. */
async function guestJoins(browser: Browser, owner: Page, spaceId: string) {
  const origin = new URL(owner.url()).origin
  const created = await owner.request.post(`/api/spaces/${spaceId}/links`, { data: { kind: 'write' }, headers: { origin } })
  const { token } = await created.json() as { token: string }
  const context = await browser.newContext()
  const guest = await context.newPage()
  const live = await interceptLive(guest)
  await guest.goto('/')
  await login(guest, 'guest')
  const opened = await guest.request.post('/api/share/open', { data: { token }, headers: { origin } })
  expect((await opened.json() as { kind: string }).kind).toBe('write')
  const session = await (await guest.request.get('/api/session')).json() as { user: { id: string } }
  await guest.goto(`/#/server/${encodeURIComponent(spaceId)}/main`)
  await expect(status(guest)).toHaveText('실시간 연결됨', { timeout: 15_000 })
  return { guest, context, live, guestId: session.user.id, origin }
}

test('두 브라우저에서 방, 벽, 가구를 고치면 서로의 2D·3D·미니맵에 보이고 시점은 그대로다(기준 1, 2)', async ({ browser, page }) => {
  const problems = watch(page)
  const spaceId = await ownerOpens(page)
  const { guest, context } = await guestJoins(browser, page, spaceId)
  const guestProblems = watch(guest)

  // 접속자 목록과 다른 사람의 선택(RT-2)
  await expect(page.getByRole('button', { name: '접속 중 2명' })).toBeVisible()
  await guest.getByRole('button', { name: '접속 중 2명' }).click()
  await expect(guest.getByRole('list', { name: '접속자 목록' })).toContainText('손님 (나)')
  await expect(guest.getByRole('list', { name: '접속자 목록' })).toContainText('집주인')
  await guest.keyboard.press('Escape')
  await selectRoom(page, '침실')
  await expect(guest.locator('[data-part="presence-selection"]')).toHaveCount(1)
  const box = (await plan(page).boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await expect(guest.locator('[data-part="presence-cursor"]')).toHaveCount(1)
  await shot(guest, 'live-presence')

  // 벽 두께
  const wall = homeScene.walls['wall-left']!
  const p = await at(page, wall.start.x, 4500)
  await page.mouse.click(p.x, p.y)
  await side(page).getByLabel(/^두께/).fill('250')
  await side(page).getByLabel(/^두께/).press('Enter')
  const g = await at(guest, wall.start.x, 4500)
  await guest.mouse.click(g.x, g.y)
  await expect(side(guest).getByLabel(/^두께/)).toHaveValue('250')
  await guest.keyboard.press('Escape')

  // 손님은 나란히 보기에서 확대해 둔 시점을 지킨다.
  await guest.getByRole('button', { name: '나란히' }).click()
  await expect(three(guest)).toBeVisible()
  await plan(guest).focus()
  await guest.keyboard.press('+')
  const transform = () => plan(guest).locator('> g').first().getAttribute('transform')
  await expect.poll(transform).not.toBeNull()
  const kept = await transform()
  const threeBefore = await three(guest).screenshot()

  // 방 이름: 평면도와 미니맵
  await renameRoom(page, '침실', '안방')
  await expect(roomLabel(guest, '안방')).toBeVisible()
  await expect(minimapRoom(guest, '안방')).toBeVisible()

  // 가구(설비)를 끄는 동안 상대 화면에 그 자리가 보이고, 놓으면 장면에 들어온다.
  const shoes = homeScene.fixtures['fixture-shoes']!
  const from = await at(page, shoes.position.x, shoes.position.y)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  const to = await at(page, shoes.position.x - 600, shoes.position.y + 900)
  await page.mouse.move(to.x, to.y, { steps: 8 })
  await expect(guest.locator('[data-part="ghost"]')).toHaveCount(1)
  await expect(guest.locator('[data-part="ghost"]')).toContainText('집주인')
  await page.mouse.up()
  await expect(guest.locator('[data-part="ghost"]')).toHaveCount(0, { timeout: 5000 })
  await expect(status(page)).toHaveText('실시간 연결됨')

  // 3D 화면도 바뀌고, 손님의 평면도 시점은 그대로다.
  await expect.poll(async () => (await three(guest).screenshot()).equals(threeBefore), { timeout: 10_000 }).toBe(false)
  expect(await transform()).toBe(kept)
  await shot(guest, 'live-guest-after')

  // 손님의 편집도 소유자에게 보인다. 실행 취소는 자기 편집만 되돌린다.
  await renameRoom(guest, '방 3', '작은방')
  await expect(roomLabel(page, '작은방')).toBeVisible()
  await guest.keyboard.press('Escape')
  await plan(guest).focus()
  await guest.keyboard.press('ControlOrMeta+z')
  await expect(roomLabel(page, '방 3')).toBeVisible()
  await expect(roomLabel(page, '안방')).toBeVisible()

  expect(problems).toEqual([])
  expect(guestProblems).toEqual([])
  await context.close()
})

test('3D를 보는 다른 사람의 위치와 시선이 미니맵과 3D에 보이고, 따라가면 그 시점을 따라가다 내가 움직이면 멈춘다 (M5-11)', async ({ browser, page }) => {
  const problems = watch(page)
  const spaceId = await ownerOpens(page)
  const { guest, context } = await guestJoins(browser, page, spaceId)
  const guestProblems = watch(guest)
  const ownerMap = page.getByRole('group', { name: '미니맵' })
  const people = () => page.getByRole('button', { name: '접속 중 2명' })
  const followGuest = page.getByRole('button', { name: '손님 님 시점 따라가기' })
  const following = page.getByText('손님 님의 시점을 따라가는 중입니다.')

  await button(page, '나란히').click()
  await expect(three(page)).toBeVisible()
  // 손님이 3D를 보지 않으면 표시도 따라가기 단추도 없다.
  await people().click()
  await expect(page.getByRole('list', { name: '접속자 목록' })).toContainText('손님')
  await expect(followGuest).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(ownerMap.locator('[data-part=viewer]')).toHaveCount(0)

  await button(guest, '3D').click()
  await expect(three(guest)).toBeVisible()
  await expect(ownerMap.locator('[data-part=viewer]')).toHaveAttribute('aria-label', '손님의 위치', { timeout: 10_000 })
  await expect(three(page).locator('[data-viewer]')).toHaveText('손님')
  // 손님 쪽에도 내(집주인) 시점이 보인다.
  await expect(guest.getByRole('group', { name: '미니맵' }).locator('[data-part=viewer]')).toHaveAttribute('aria-label', '집주인의 위치', { timeout: 10_000 })

  // 따라가기를 켜면 손님의 보기 방법과 시점을 따라간다.
  await people().click()
  await followGuest.click()
  await expect(following).toBeVisible()
  await button(guest, '걷기').click()
  await expect(button(page, '걷기')).toHaveAttribute('aria-pressed', 'true')
  await three(guest).focus()
  await guest.keyboard.down('KeyW')
  await guest.waitForTimeout(600)
  await guest.keyboard.up('KeyW')
  const center = async (selector: string) => {
    const box = (await ownerMap.locator(`${selector} circle`).boundingBox())!
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  }
  const gap = async () => {
    const [mine, theirs] = [await center('[data-part=viewpoint]'), await center('[data-part=viewer]')]
    return Math.hypot(mine.x - theirs.x, mine.y - theirs.y)
  }
  await expect.poll(gap, { timeout: 10_000 }).toBeLessThan(1.5)
  // 따라가는 동안 손님의 머리와 이름표가 내 눈앞을 가리지 않는다.
  await expect(three(page).locator('[data-viewer]')).toBeHidden()
  await shot(page, 'live-follow')

  // 내가 3D를 움직이면 멈추고, 손님이 움직여도 더는 따라가지 않는다.
  const box = (await three(page).boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 + 120, box.y + box.height / 2, { steps: 5 })
  await page.mouse.up()
  await expect(following).toHaveCount(0)
  await three(guest).focus()
  await guest.keyboard.down('KeyS')
  await guest.waitForTimeout(600)
  await guest.keyboard.up('KeyS')
  await expect.poll(gap, { timeout: 10_000 }).toBeGreaterThan(5)

  // 다시 따라가다가 손님이 3D를 닫으면 표시가 사라지고 알린 뒤 멈춘다.
  await people().click()
  await followGuest.click()
  await expect(following).toBeVisible()
  await expect.poll(gap, { timeout: 10_000 }).toBeLessThan(1.5)
  await button(guest, '평면도').click()
  await expect(ownerMap.locator('[data-part=viewer]')).toHaveCount(0, { timeout: 10_000 })
  await expect(page.getByText('손님 님이 3D 화면을 닫았거나 나가서 따라가기를 멈췄습니다.')).toBeVisible()
  await expect(following).toHaveCount(0)

  expect(problems).toEqual([])
  expect(guestProblems).toEqual([])
  await context.close()
})

test('끊긴 동안 편집하면 보내지 못한 수가 보이고, 다시 연결되면 보낸다. 화면이 다시 켜지면 새로 연결한다(기준 2, 5)', async ({ browser, page }) => {
  const spaceId = await ownerOpens(page)
  const { guest, context, live, origin } = await guestJoins(browser, page, spaceId)

  // 서버와 끊긴 것처럼 연결을 닫고 다시 연결하지 못하게 한다.
  await context.setOffline(true)
  for (const ws of live.sockets) await ws.close()
  await expect(status(guest)).toHaveText(/^끊김|^연결 중/)
  await renameRoom(guest, '거실', '끊긴 거실')
  await expect(status(guest)).toHaveText(/보내지 못한 변경 1개$/)
  await shot(guest, 'live-offline')
  await expect(roomLabel(page, '끊긴 거실')).toHaveCount(0)
  await context.setOffline(false)
  await guest.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(status(guest)).toHaveText('실시간 연결됨', { timeout: 15_000 })
  await expect(roomLabel(page, '끊긴 거실')).toBeVisible()

  // 화면을 껐다 켠 것처럼 가렸다가 다시 보이면, 연결된 것으로 보여도 새로 연결한다.
  const before = live.sockets.length
  await guest.evaluate(async () => {
    const set = (value: 'hidden' | 'visible') => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value })
      document.dispatchEvent(new Event('visibilitychange'))
    }
    set('hidden')
    await new Promise((resolve) => setTimeout(resolve, 3500))
    set('visible')
  })
  await expect.poll(() => live.sockets.length).toBeGreaterThan(before)
  await expect(status(guest)).toHaveText('실시간 연결됨', { timeout: 15_000 })
  await context.close()
})

test('같은 벽을 동시에 고치면 알리고 그 벽으로 이동한다(기준 3)', async ({ browser, page }) => {
  const spaceId = await ownerOpens(page)
  const { guest, context, live, origin } = await guestJoins(browser, page, spaceId)

  const wall = homeScene.walls['wall-left']!
  // 손님의 편집을 쥐고 있는 동안 소유자가 같은 벽을 고친다. 손님은 그 편집을 보기 전에 보낸 셈이다.
  live.hold = true
  const g = await at(guest, wall.start.x, 4500)
  await guest.mouse.click(g.x, g.y)
  await side(guest).getByLabel(/^두께/).fill('300')
  await side(guest).getByLabel(/^두께/).press('Enter')
  const p = await at(page, wall.start.x, 4500)
  await page.mouse.click(p.x, p.y)
  await side(page).getByLabel(/^높이/).fill('2300')
  await side(page).getByLabel(/^높이/).press('Enter')
  await plan(page).focus()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('status').filter({ hasText: '선택:' })).toHaveCount(0)
  // 쥔 것을 놓는다: 연결을 끊으면 다시 연결하며 보낸다.
  live.hold = false
  for (const ws of live.sockets) await ws.close()

  const toast = page.locator('.toast').filter({ hasText: '같은 때에' })
  await expect(toast).toBeVisible({ timeout: 15_000 })
  await expect(toast).toContainText('같은 때에 손님도 고쳤습니다')
  await shot(page, 'live-conflict')
  await toast.getByRole('button', { name: '이동' }).click()
  await expect(side(page).getByLabel(/^두께/)).toHaveValue('300')
  await expect(guest.locator('.toast').filter({ hasText: '같은 때에' })).toBeVisible()
  await context.close()
})

test('편집 중 권한이 회수되면 집을 감추고, 보내지 못한 변경을 파일로 저장하게 한다(기준 4)', async ({ browser, page }) => {
  const spaceId = await ownerOpens(page)
  const { guest, context, live, guestId, origin } = await guestJoins(browser, page, spaceId)

  await expect.poll(() => cachedRooms(guest), { timeout: 10_000 }).toContain(`${spaceId}/main`)
  live.hold = true
  await renameRoom(guest, '거실', '못 보낸 거실')
  await expect(status(guest)).toHaveText('보내는 중 1개')
  await guest.getByRole('button', { name: '메뉴' }).click()
  await guest.getByRole('button', { name: '이미지·PDF로 저장' }).click()
  await expect(guest.locator('dialog[open]')).toHaveCount(1)
  const removed = await page.request.delete(`/api/spaces/${spaceId}/members/${guestId}`, { headers: { origin } })
  expect(removed.ok()).toBe(true)

  await expect(guest.getByRole('heading', { name: '이 집을 더 볼 수 없습니다' })).toBeVisible({ timeout: 10_000 })
  await expect(guest.locator('dialog[open]')).toHaveCount(0)
  await expect(plan(guest)).toHaveCount(0)
  // 집을 보여 주거나 꺼낼 수 있는 것도 감춘다.
  await expect(guest.getByRole('group', { name: '보기' })).toHaveCount(0)
  await expect(guest.getByRole('button', { name: '가구', exact: true })).toHaveCount(0)
  await guest.getByRole('button', { name: '메뉴' }).click()
  await expect(guest.getByRole('button', { name: '오픈소스 라이선스' })).toBeVisible()
  await expect(guest.getByRole('button', { name: '이미지·PDF로 저장' })).toHaveCount(0)
  await guest.keyboard.press('Escape')
  // 볼 수 없게 된 집의 장면 사본은 이 기기에서 지운다.
  await expect.poll(() => cachedRooms(guest)).not.toContain(`${spaceId}/main`)
  await expect(guest.getByText('이 집을 고칠 권한이 없어져 보내지 못한 변경이 1개 있습니다.')).toBeVisible()
  await expect(guest.getByRole('button', { name: '되돌리기 전 브랜치로 옮기기' })).toHaveCount(0)
  await shot(guest, 'live-forbidden')
  const download = guest.waitForEvent('download')
  await guest.getByRole('button', { name: '파일로 저장' }).click()
  const file = await download
  const data = JSON.parse(await (await file.createReadStream()).toArray().then((chunks) => Buffer.concat(chunks).toString('utf8'))) as {
    format: string; batches: { batch: { label: string } }[]
  }
  expect(data.format).toBe('home-renderer-unsent')
  expect(data.batches.map((b) => b.batch.label)).toEqual(['방 이름 바꾸기'])
  await guest.getByRole('button', { name: '버리기' }).click()
  await guest.getByRole('button', { name: '버리기' }).click()
  await expect(guest.getByText('보내지 못한 변경이 1개')).toHaveCount(0)
  await expect(roomLabel(page, '못 보낸 거실')).toHaveCount(0)
  await context.close()
})

test('되돌리기를 예고하고, 되돌린 뒤 보내지 못한 변경을 되돌리기 전 브랜치로 옮긴다', async ({ browser, page }) => {
  const spaceId = await ownerOpens(page)
  const { guest, context, live, origin } = await guestJoins(browser, page, spaceId)

  // 커밋하지 않은 편집이 있어야 되돌리기 전 브랜치가 생긴다.
  await renameRoom(page, '침실', '안방')
  await expect(roomLabel(guest, '안방')).toBeVisible()
  live.hold = true
  await renameRoom(guest, '거실', '되돌리기 전 거실')

  const { branches } = await (await page.request.get(`/api/spaces/${spaceId}/branches`)).json() as { branches: { id: string; head: string | null }[] }
  const head = branches.find((b) => b.id === 'main')!.head!
  const reverting = page.request.post(`/api/spaces/${spaceId}/branches/main/revert`, {
    data: { target: { commitId: head, branchId: 'main' }, expectedHead: head, requestId: 'revert-request-1' }, headers: { origin },
  })
  await expect(guest.getByText('되돌리기 예고')).toBeVisible()
  await shot(guest, 'live-upcoming')
  expect((await reverting).ok()).toBe(true)
  await expect(roomLabel(guest, '침실')).toBeVisible({ timeout: 10_000 })
  await expect(guest.getByText('되돌리기 예고')).toHaveCount(0)
  await expect(guest.locator('.toast').filter({ hasText: '이 집이 되돌려졌습니다' })).toBeVisible()

  // 쥐고 있던 편집은 다른 세대의 것이 되어 보낼 수 없다. 되돌리기 전 브랜치로 옮긴다.
  live.hold = false
  for (const ws of live.sockets) await ws.close()
  await expect(guest.getByText('그사이 집이 되돌려져 보내지 못한 변경이 1개 있습니다.')).toBeVisible({ timeout: 15_000 })
  await shot(guest, 'live-stranded')
  await guest.getByRole('button', { name: '되돌리기 전 브랜치로 옮기기' }).click()
  const moved = guest.locator('.toast').filter({ hasText: '되돌리기 전 브랜치로 옮겼습니다' })
  await expect(moved).toBeVisible({ timeout: 15_000 })
  await expect(guest.getByText('보내지 못한 변경이 1개')).toHaveCount(0)
  await expect(roomLabel(page, '되돌리기 전 거실')).toHaveCount(0)
  await moved.getByRole('button', { name: '그 브랜치 열기' }).click()
  await expect(roomLabel(guest, '되돌리기 전 거실')).toBeVisible({ timeout: 15_000 })
  await expect(roomLabel(guest, '안방')).toBeVisible()
  await context.close()
})

test('병합 때문인 교체면 병합 예고를 보이고, 보내지 못한 변경을 병합 때문이라고 알린다(M5-8 후속)', async ({ browser, page }) => {
  const spaceId = await ownerOpens(page)
  const { guest, context, live, origin } = await guestJoins(browser, page, spaceId)
  // 큰 병합의 교체 경로는 예고 → reset(자동 커밋 브랜치 없음)으로 온다. 실제 서버의 되돌리기 메시지에서 원인만 병합으로 바꿔 흉내 낸다.
  live.rewrite = (message) => {
    if (message.type !== 'upcoming' && message.type !== 'reset' && message.type !== 'welcome') return message
    const { autoCommitBranch: _, ...rest } = message
    return message.cause === undefined ? message : { ...rest, cause: 'merge' }
  }
  await renameRoom(page, '침실', '안방')
  await expect(roomLabel(guest, '안방')).toBeVisible()
  live.hold = true
  await renameRoom(guest, '거실', '병합 전 거실')

  const { branches } = await (await page.request.get(`/api/spaces/${spaceId}/branches`)).json() as { branches: { id: string; head: string | null }[] }
  const head = branches.find((b) => b.id === 'main')!.head!
  const replacing = page.request.post(`/api/spaces/${spaceId}/branches/main/revert`, {
    data: { target: { commitId: head, branchId: 'main' }, expectedHead: head, requestId: 'revert-request-merge' }, headers: { origin },
  })
  await expect(guest.getByText('병합 예고')).toBeVisible()
  await expect(guest.getByText(/병합한 내용으로 이 집을 바꿉니다/)).toBeVisible()
  await expect(guest.getByText('되돌리기 예고')).toHaveCount(0)
  expect((await replacing).ok()).toBe(true)
  await expect(roomLabel(guest, '침실')).toBeVisible({ timeout: 10_000 })
  await expect(guest.getByText('병합 예고')).toHaveCount(0)
  await expect(guest.locator('.toast').filter({ hasText: '병합한 내용으로 이 집이 바뀌었습니다' })).toBeVisible()
  await expect(guest.locator('.toast').filter({ hasText: '되돌려졌습니다' })).toHaveCount(0)

  live.hold = false
  for (const ws of live.sockets) await ws.close()
  await expect(guest.getByText('그사이 큰 병합으로 집이 바뀌어 보내지 못한 변경이 1개 있습니다.')).toBeVisible({ timeout: 15_000 })
  await expect(guest.getByRole('button', { name: '되돌리기 전 브랜치로 옮기기' })).toHaveCount(0)
  await shot(guest, 'live-stranded-merge')
  await context.close()
})

test('서버 집에서도 지운 뒤 알림의 실행 취소로 되살린다. 그 뒤 내가 다른 편집을 했으면 되돌리지 않는다', async ({ page }) => {
  const problems = watch(page)
  await ownerOpens(page)
  await selectRoom(page, '침실')
  await side(page).getByRole('button', { name: '방 지우기' }).click()
  await expect(roomLabel(page, '침실')).toHaveCount(0)
  // 확정이 와서 장면이 바뀐 뒤에 누른다.
  await page.waitForTimeout(1000)
  await page.locator('.toast').getByRole('button', { name: '실행 취소' }).click()
  await expect(roomLabel(page, '침실')).toBeVisible()

  await selectRoom(page, '욕실')
  await side(page).getByRole('button', { name: '방 지우기' }).click()
  await page.waitForTimeout(500)
  await renameRoom(page, '거실', '큰 거실')
  await page.locator('.toast').filter({ hasText: '욕실' }).getByRole('button', { name: '실행 취소' }).click()
  await expect(page.getByText('그 뒤에 다른 편집을 했습니다.', { exact: false })).toBeVisible()
  await expect(roomLabel(page, '욕실')).toHaveCount(0)
  await expect(roomLabel(page, '큰 거실')).toBeVisible()
  expect(problems).toEqual([])
})
