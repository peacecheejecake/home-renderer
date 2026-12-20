import { expect, test, type Page } from '@playwright/test'
import { buildWithStandIn, call, edit, homeId, linkOf, setState, startConnected, useStandIn } from './agent-support.ts'
import { at, button, click, failWrites, plan, saved, setFull, shot, side, startExample, storedHomes, storedScene, three, watch } from './support.ts'

test.beforeAll(async () => { await buildWithStandIn() })

const dialog = (page: Page) => page.getByRole('dialog', { name: '에이전트 연결' })
const agentMenu = (page: Page) => page.getByRole('button', { name: /^에이전트: / })
const ceiling = (page: Page) => side(page).getByLabel('천장 높이(mm)')
const selectRoom = async (page: Page, name: string) => {
  const box = (await plan(page).locator('[data-label^="room:"]').filter({ hasText: name }).boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
}
const livingColor = async (page: Page) => (await storedScene(page)).rooms['room-living']!.floorColor
const allow = (kind: string, id: string, ...fields: string[]) => ({ allow_overwrite: fields.map((field) => ({ kind, id, field })) })

test.describe('켜고 끄기', () => {
  test('켜기 전에는 아무것도 내려받거나 찾지 않고, 무엇이 어디로 가는지 알린 뒤 한 번만 짝짓는다', async ({ page, context }) => {
    await useStandIn(context)
    const problems = watch(page)
    const scripts: string[] = []
    page.on('request', (r) => { scripts.push(new URL(r.url()).pathname) })
    page.on('websocket', () => problems.push('websocket'))
    await startExample(page)
    await page.waitForTimeout(500)
    expect(scripts.filter((p) => /\/(run|Agent)/.test(p))).toEqual([])
    expect(await linkOf(page)).toBeNull()
    await expect(agentMenu(page)).toHaveCount(0)

    await button(page, '메뉴').click()
    await button(page, '에이전트 연결').click()
    await expect(dialog(page)).toContainText('집 정보가 그 에이전트의 AI 서비스로 전송됩니다')
    await expect(dialog(page)).toContainText('올린 공간 사진, 평면도 원본 그림, 가구 사진')
    await expect(dialog(page)).toContainText('평면도, 입면도, 3D 이미지')
    await shot(page, 'settings-off')
    expect(await linkOf(page)).toBeNull()
    await button(page, '연결 켜기').click()
    await expect(dialog(page).getByLabel('짝짓기 코드')).toBeVisible()
    await shot(page, 'settings-pairing')
    await dialog(page).getByLabel('짝짓기 코드').fill('0000')
    await button(page, '짝짓기').click()
    await expect(dialog(page).getByRole('alert')).toContainText('코드가 맞지 않습니다')
    await shot(page, 'settings-wrong-code')
    await dialog(page).getByLabel('짝짓기 코드').fill('1234')
    await page.keyboard.press('Enter')
    await expect(dialog(page)).toContainText('연결되었습니다')
    await setState(page, { type: 'unreachable' })
    await expect(dialog(page)).toContainText('pnpm mcp')
    await shot(page, 'settings-unreachable')

    await page.reload()
    await expect(page.getByRole('button', { name: '에이전트: 켜짐' })).toBeVisible()
    expect(await linkOf(page)).toMatchObject({ credential: 'credential', live: true })
    await button(page, '메뉴').click()
    await button(page, '에이전트 연결').click()
    await expect(dialog(page)).toContainText('Claude Code')
    await shot(page, 'settings-connected')
    await button(page, '연결 끄기').click()
    expect(await linkOf(page)).toMatchObject({ live: false })
    await page.reload()
    await expect(plan(page)).toBeVisible()
    await page.waitForTimeout(500)
    expect(await linkOf(page)).toBeNull()
    expect(problems).toEqual([])
  })

  test('읽기 전용으로 바꾸면 바로 거절하고, 화면과 저장된 집이 그대로다', async ({ page, context }) => {
    await useStandIn(context)
    await startConnected(context)
    await startExample(page)
    await button(page, '메뉴').click()
    await button(page, '에이전트 연결').click()
    await dialog(page).getByText('보기만').click()
    const before = await storedScene(page)
    const reply = await edit(page, homeId(page), '색', [{ action: 'update_room', room: 'room-living', floor_color: '#111111' }], allow('rooms', 'room-living', 'floorColor'))
    expect(reply).toMatchObject({ isError: true, body: { code: 'READ_ONLY' } })
    expect((await call(page, 'get_home', { home_id: homeId(page) })).isError).toBe(false)
    expect(await storedScene(page)).toEqual(before)
  })

  test('내용 보안 정책은 이 컴퓨터의 연결 하나만 허용한다', async ({ page }) => {
    await page.goto('/')
    const blocked = (url: string) => page.evaluate((u) => new Promise<boolean>((resolve) => {
      document.addEventListener('securitypolicyviolation', () => resolve(true), { once: true })
      try { new WebSocket(u).onclose = () => setTimeout(() => resolve(false), 100) } catch { resolve(true) }
    }), url)
    expect(await blocked('ws://127.0.0.1:5310/app')).toBe(false)
    for (const url of ['ws://127.0.0.1:5310/mcp', 'ws://127.0.0.1:5399/app', 'ws://example.invalid/app']) expect(await blocked(url), url).toBe(true)
    expect(await page.evaluate(() => fetch('http://127.0.0.1:5310/app').then(() => 'ok', () => 'blocked'))).toBe('blocked')
  })
})

test.describe('열린 집', () => {
  test.beforeEach(async ({ context }) => {
    await useStandIn(context)
    await startConnected(context)
  })

  test('비교 중에는 에이전트 기록의 되돌리기 단추가 없고, 닫으면 다시 보인다(M5-7 기준 3)', async ({ page }) => {
    const problems = watch(page)
    await startExample(page)
    // 비교할 사본을 먼저 만든다.
    await button(page, '메뉴').click()
    await page.getByRole('group', { name: '메뉴' }).getByRole('button', { name: '사본 만들기' }).click()
    await expect(page.getByText(/사본\)’을\(를\) 만들었습니다/)).toBeVisible()
    // 이름을 먼저 바꾸고 묶음을 하나 더 하면 두 단추('이전 이름으로', '이 묶음 되돌리기')가 모두 보인다.
    await call(page, 'rename_home', { request_id: 'rename-for-compare', home_id: homeId(page), name: '에이전트가 바꾼 이름' })
    await expect(page.getByLabel('집 이름')).toHaveValue('에이전트가 바꾼 이름')
    const reply = await edit(page, homeId(page), '벽장 추가', [
      { action: 'add_fixture', kind: 'built-in-storage', name: '새 벽장', center: { x: 4000, y: 1500 }, size: { width: 900, depth: 500, height: 2000 } },
    ])
    expect(reply.body).toMatchObject({ applied: true })
    await saved(page)
    const list = page.locator('.agent-changes')
    await agentMenu(page).click()
    await expect(list.getByRole('button', { name: '이 묶음 되돌리기' })).toBeVisible()
    await expect(list.getByRole('button', { name: '이전 이름으로' })).toBeVisible()
    await page.keyboard.press('Escape')

    await button(page, '메뉴').click()
    await page.getByRole('group', { name: '메뉴' }).getByRole('button', { name: '비교: 이 집과 사본' }).click()
    await page.getByRole('dialog').getByLabel('비교할 집').selectOption({ index: 1 })
    await page.getByRole('dialog').getByRole('button', { name: '비교', exact: true }).click()
    await expect(page.getByText('비교 중 (읽기 전용)')).toBeVisible()
    await agentMenu(page).click()
    await expect(list).toContainText('벽장 추가')
    await expect(list.getByRole('button', { name: '이 묶음 되돌리기' })).toHaveCount(0)
    await expect(list.getByRole('button', { name: '이전 이름으로' })).toHaveCount(0)
    await page.keyboard.press('Escape')

    await button(page, '비교 닫기').click()
    await agentMenu(page).click()
    await expect(list.getByRole('button', { name: '이 묶음 되돌리기' })).toBeVisible()
    await expect(list.getByRole('button', { name: '이전 이름으로' })).toBeVisible()
    expect(problems).toEqual([])
  })

  test('바뀐 것이 바로 보이고, 목록에서 누르면 선택되고, 한 번에 되돌아간다', async ({ page }) => {
    const problems = watch(page)
    await startExample(page)
    await selectRoom(page, '거실')
    await side(page).getByRole('button', { name: '오크', exact: true }).click()
    await saved(page)
    const before = await storedScene(page)
    const reply = await edit(page, homeId(page), '거실 바닥을 바꾸고 벽장 추가', [
      { action: 'update_room', room: 'room-living', floor_color: '#4a4d52' },
      { action: 'add_fixture', kind: 'built-in-storage', name: '새 벽장', center: { x: 4000, y: 1500 }, size: { width: 900, depth: 500, height: 2000 } },
    ], allow('rooms', 'room-living', 'floorColor'))
    expect(reply.body).toMatchObject({ applied: true })
    expect(await livingColor(page)).toBe('#4a4d52')
    await expect(page.locator('.toast')).toContainText('Claude Code: 거실 바닥을 바꾸고 벽장 추가')
    await shot(page, 'open-toast')
    await button(page, '알림 닫기').click()
    await agentMenu(page).click()
    const list = page.locator('.agent-changes')
    await expect(list).toContainText('내가 정한 값을 바꿈')
    await expect(list.locator('s')).toHaveText('#c9a26d')
    await expect(list).toContainText('#4a4d52')
    await shot(page, 'changes')
    await list.getByRole('button', { name: /새 벽장/ }).click()
    await expect(side(page).getByRole('heading', { name: '새 벽장' })).toBeVisible()
    await agentMenu(page).click()
    await button(page, '이 묶음 되돌리기').click()
    await expect(list).toContainText('되돌렸습니다')
    await shot(page, 'changes-undone')
    await saved(page)
    expect(await storedScene(page)).toEqual(before)
    expect(problems).toEqual([])
  })

  test('입력란에 적는 중에 같은 값이 바뀌어도 적던 글과 포커스가 남고, 확정하면 사용자의 값이 이긴다', async ({ page }) => {
    await startExample(page)
    await selectRoom(page, '거실')
    const name = side(page).getByLabel('이름')
    await name.fill('우리 거')
    const reply = await edit(page, homeId(page), '방 이름', [{ action: 'update_room', room: 'room-living', name: '라운지' }], allow('rooms', 'room-living', 'name'))
    expect(reply.body).toMatchObject({ applied: true })
    expect((await storedScene(page)).rooms['room-living']!.name).toBe('라운지')
    await expect(name).toBeFocused()
    await expect(name).toHaveValue('우리 거')
    await expect(side(page)).toContainText('적는 동안 값이 라운지(으)로 바뀌었습니다')
    await shot(page, 'typing')
    await page.keyboard.type('실')
    await page.keyboard.press('Enter')
    await saved(page)
    expect((await storedScene(page)).rooms['room-living']!.name).toBe('우리 거실')
    // Esc는 적던 것을 버리고 바뀐 값을 보여준다.
    await name.fill('다른 이름')
    await edit(page, homeId(page), '방 이름', [{ action: 'update_room', room: 'room-living', name: '응접실' }], allow('rooms', 'room-living', 'name'))
    await page.keyboard.press('Escape')
    await expect(name).toHaveValue('응접실')

    const title = page.getByLabel('집 이름')
    await title.fill('적던 이름')
    await call(page, 'rename_home', { request_id: 'rename', home_id: homeId(page), name: '에이전트 이름' })
    await expect(title).toBeFocused()
    await expect(title).toHaveValue('적던 이름')
    await page.keyboard.press('Enter')
    await saved(page)
    expect((await storedHomes(page))[0]!.title).toBe('적던 이름')
  })

  test('적고 있는 요소를 없애는 변경은 다 적을 때까지 기다린다', async ({ page }) => {
    await startExample(page)
    const added = await edit(page, homeId(page), '벽장', [{ action: 'add_fixture', kind: 'other', name: '벽장', center: { x: 4000, y: 1500 }, size: { width: 900, depth: 900, height: 900 } }])
    await click(page, 4000, 1500)
    const width = side(page).getByLabel('너비(mm)')
    await width.fill('70')
    let done = false
    const undoing = call(page, 'undo_edit', { request_id: 'undo', home_id: homeId(page), batch_id: added.body.batch_id }).then((r) => { done = true; return r })
    await page.waitForTimeout(500)
    expect(done).toBe(false)
    await expect(width).toHaveValue('70')
    await page.keyboard.type('0')
    await page.keyboard.press('Enter')
    // 사용자가 고쳤으므로 이제 에이전트가 되돌릴 묶음이 아니다.
    expect(await undoing).toMatchObject({ isError: true, body: { code: 'NOT_LAST_BATCH' } })
    await saved(page)
    expect(Object.values((await storedScene(page)).fixtures).find((f) => f.name === '벽장')!.size.width).toBe(700)
  })

  test('벽을 끄는 중이면 놓은 뒤에 적용하고, 둘 다 남는다', async ({ page }) => {
    await startExample(page)
    const added = await edit(page, homeId(page), '상자', [{ action: 'add_fixture', kind: 'other', name: '상자', center: { x: 4000, y: 1500 }, size: { width: 900, depth: 900, height: 900 } }])
    const id = (added.body.created as { id: string }[])[0]!.id
    await click(page, 4000, 1500)
    const from = await at(page, 4000, 1500)
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(from.x + 30, from.y + 25, { steps: 5 })
    const waiting = edit(page, homeId(page), '거실 색', [{ action: 'update_room', room: 'room-living', wall_color: '#112233' }], allow('rooms', 'room-living', 'wallColor'))
    await page.waitForTimeout(400)
    expect((await storedScene(page)).rooms['room-living']!.wallColor).not.toBe('#112233')
    await page.mouse.move(from.x + 60, from.y + 50, { steps: 5 })
    await page.mouse.up()
    expect((await waiting).body).toMatchObject({ applied: true })
    const scene = await storedScene(page)
    expect(scene.rooms['room-living']!.wallColor).toBe('#112233')
    expect(scene.fixtures[id]!.position.x).toBeGreaterThan(4100)
  })

  test('벽을 그리는 도중에 바뀌어도 그리던 것이 이어진다', async ({ page }) => {
    await page.goto('/')
    await page.getByRole('button', { name: /빈 집에서/ }).click()
    await saved(page)
    await button(page, '벽').click()
    await click(page, 0, 0)
    await click(page, 3000, 0)
    await page.keyboard.type('25')
    expect((await edit(page, homeId(page), '이름', [{ action: 'set_ceiling_height', height: 2500 }], { allow_overwrite: [{ kind: 'levels', id: Object.keys((await storedScene(page)).levels)[0], field: 'ceilingHeight' }] })).body.applied).toBe(true)
    const length = plan(page).locator('xpath=ancestor::*[contains(@class,"pane")]').getByRole('textbox', { name: /길이/ })
    await expect(length).toHaveValue('25')
    await expect(length).toBeFocused()
  })

  test('3D에서도 바로 보이고 걷던 자리가 그대로다', async ({ page }) => {
    await startExample(page)
    await button(page, '3D').click()
    await expect(three(page)).toBeVisible()
    await page.waitForTimeout(800)
    await edit(page, homeId(page), '거실 색', [{ action: 'update_room', room: 'room-living', floor_color: '#aa2222' }], allow('rooms', 'room-living', 'floorColor'))
    await page.waitForTimeout(500)
    await shot(page, 'agent-3d')
    await expect(three(page)).toBeVisible()
  })

  test('저장하지 못하면 에이전트에게 알리고, 화면에도 저장하지 못했다고 남는다', async ({ page }) => {
    await failWrites(page)
    await startExample(page)
    await setFull(page, true)
    const reply = await edit(page, homeId(page), '색', [{ action: 'update_room', room: 'room-living', floor_color: '#111111' }], allow('rooms', 'room-living', 'floorColor'))
    expect(reply).toMatchObject({ isError: true, body: { code: 'NOT_SAVED' } })
    await expect(page.locator('.save')).toHaveText('저장 안 됨')
    await expect(page.locator('.toast')).toContainText('Claude Code: 색. 아직 저장하지 못했습니다.')
    await expect(page.locator('.notice')).toContainText('에이전트 Claude Code이(가) 바꾼 것도 아직 저장되지 않았습니다')
    await agentMenu(page).click()
    await expect(page.locator('.agent-changes')).toContainText('아직 저장하지 못했습니다')
    await shot(page, 'unsaved')
    await setFull(page, false)
    await page.keyboard.press('Escape')
    await button(page, '다시 저장').click()
    await saved(page)
    await agentMenu(page).click()
    await expect(page.locator('.agent-changes')).not.toContainText('아직 저장하지 못했습니다')
    expect(await livingColor(page)).toBe('#111111')
  })

  test('다른 에이전트가 되돌린 것과 내가 만든 것을 지운 것을 목록에서 알 수 있다', async ({ page }) => {
    await startExample(page)
    const added = await edit(page, homeId(page), '색', [{ action: 'update_room', room: 'room-living', floor_color: '#111111' }])
    await call(page, 'undo_edit', { request_id: 'undo-other', home_id: homeId(page), batch_id: added.body.batch_id }, 'Codex')
    const removed = await edit(page, homeId(page), '창 지우기', [{ action: 'remove', target: 'window-living' }], { allow_remove: [{ kind: 'openings', id: 'window-living' }] })
    expect(removed.body.applied).toBe(true)
    await agentMenu(page).click()
    const list = page.locator('.agent-changes ol > li')
    await expect(list.first()).toContainText('내가 만들거나 고친 것')
    await expect(list.last()).toContainText('Codex: 되돌렸습니다')
    await shot(page, 'removed-undone-by')
  })

  test('메뉴를 처음 열어 내용이 늦게 와도 포커스가 안으로 들어가고 Esc로 닫힌다', async ({ page }) => {
    await startExample(page)
    await page.route('**/AgentChanges-*.js', async (route) => {
      await new Promise((r) => setTimeout(r, 400))
      await route.fallback()
    })
    await agentMenu(page).click()
    await expect(page.locator('.agent .menu-list')).toBeFocused()
    await expect(button(page, '연결 설정')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(page.locator('.agent-changes')).toHaveCount(0)
    await expect(agentMenu(page)).toBeFocused()
  })

  test('방향키를 떼는 것을 알 수 없어도 잠시 뒤에는 막지 않고, 조합키와 누른 것은 처음부터 막지 않는다', async ({ page }) => {
    await startExample(page)
    await selectRoom(page, '거실')
    const key = (type: string, init: object) => plan(page).evaluate((e, [t, i]) => {
      e.dispatchEvent(new KeyboardEvent(t as string, { bubbles: true, ...(i as object) }))
    }, [type, init] as const)
    const took = async (n: string) => {
      const start = Date.now()
      const reply = await edit(page, homeId(page), n, [{ action: 'update_room', room: 'room-living', wall_color: n }], allow('rooms', 'room-living', 'wallColor'))
      expect(reply.body).toMatchObject({ applied: true })
      return Date.now() - start
    }
    await key('keydown', { key: 'ArrowUp', metaKey: true })
    expect(await took('#111111')).toBeLessThan(1000)
    await key('keydown', { key: 'ArrowUp' })
    const waited = await took('#222222')
    expect(waited).toBeGreaterThan(1500)
    expect(waited).toBeLessThan(4000)
  })

  test('이름에 태그나 긴 글이 있어도 글자로만 보이고 화면을 벗어나지 않는다', async ({ page }) => {
    const problems = watch(page)
    await startExample(page)
    const bad = '<img src=x onerror=alert(1)>'
    await edit(page, homeId(page), `${bad}${'길'.repeat(50)}`, [{ action: 'update_room', room: 'room-living', name: `${bad}${'W'.repeat(30)}` }], allow('rooms', 'room-living', 'name'), `${bad}${'에'.repeat(30)}`)
    await setState(page, { type: 'connected', agents: [`${bad}${'A'.repeat(500)}`, '\u202Eabc'] })
    await button(page, '알림 닫기').click()
    await agentMenu(page).click()
    await expect(page.locator('.agent-changes')).toContainText(bad)
    expect(await page.locator('.agent-changes').evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true)
    await shot(page, 'hostile')
    await button(page, '연결 설정').click()
    await expect(dialog(page)).toContainText(bad)
    await shot(page, 'hostile-settings')
    expect(await page.locator('img[src=x]').count()).toBe(0)
    expect(problems).toEqual([])
  })
})

test.describe('열지 않은 집과 여러 탭', () => {
  test.beforeEach(async ({ context }) => {
    await useStandIn(context)
    await startConnected(context)
  })

  test('목록을 보는 동안 만든 집이 바로 나타나고, 열면 만든 것이 보이고 한 번에 되돌린다', async ({ page }) => {
    const problems = watch(page)
    await page.goto('/')
    await expect(page.getByText('에이전트 연결: 켜짐.')).toBeVisible()
    const { id } = (await call(page, 'create_home', { request_id: 'c', name: '말로 만든 집' })).body.home as { id: string }
    const made = await edit(page, id, '거실과 침실 만들기', [
      { action: 'add_room', name: '거실', type: 'living', width: 5000, depth: 4000 },
      { action: 'add_room', name: '침실', type: 'bedroom', width: 3000, attach: { room: '거실', side: 'right' } },
      { action: 'add_opening', kind: 'door', wall: { between: ['거실', '침실'] } },
    ])
    expect(made.body).toMatchObject({ applied: true })
    await expect(page.getByRole('listitem').filter({ hasText: '말로 만든 집' })).toContainText('방 2개')
    await expect(page.getByText('사진을 뺀 집 정보는 에이전트의 AI 서비스로 전송될 수 있습니다')).toBeVisible()
    await shot(page, 'start-created')
    await page.locator('.toast').last().getByRole('button', { name: '열기' }).click()
    await expect(plan(page)).toContainText('침실')
    await agentMenu(page).click()
    await expect(page.locator('.agent-changes')).toContainText('집 만들기')
    await expect(page.locator('.agent-changes li button').first()).toContainText('거실 추가')
    await shot(page, 'created-changes')
    await page.keyboard.press('Escape')
    await button(page, '실행 취소').click()
    await expect(plan(page)).not.toContainText('침실')
    await button(page, '다시 실행').click()
    await expect(plan(page)).toContainText('침실')
    await saved(page)
    expect(problems).toEqual([])
  })

  test('빈 집을 열어 두면 만든 방이 화면 안에 들어온다', async ({ page }) => {
    await page.goto('/')
    await page.getByRole('button', { name: /빈 집에서/ }).click()
    await saved(page)
    await edit(page, homeId(page), '큰 거실', [{ action: 'add_room', name: '거실', type: 'living', width: 30000, depth: 20000 }])
    const pane = (await plan(page).boundingBox())!
    await expect.poll(async () => {
      const p = await at(page, 30000, 20000)
      return p.x < pane.x + pane.width && p.y < pane.y + pane.height
    }).toBe(true)
  })

  test('한 탭만 연결하고, 다른 탭이 연 집은 거절하며, 연결을 옮기거나 닫으면 이어진다', async ({ page, context }) => {
    await startExample(page)
    const id = homeId(page)
    expect(await linkOf(page)).toMatchObject({ live: true })
    const other = await context.newPage()
    await other.goto('/')
    await expect(other.getByText('에이전트 연결: 다른 탭에서 연결 중.')).toBeVisible()
    expect(await linkOf(other)).toBeNull()
    await other.getByRole('button', { name: /빈 집에서/ }).click()
    await saved(other)
    const ceilingEdit = [{ action: 'set_ceiling_height', height: 2700 }]
    expect((await edit(page, homeId(other), '천장', ceilingEdit)).body.code).toBe('OPEN_ELSEWHERE')
    await button(other, '메뉴').click()
    await button(other, '에이전트 연결').click()
    await expect(dialog(other)).toContainText('다른 탭')
    await shot(other, 'settings-elsewhere')
    await button(other, '이 탭에서 연결').click()
    await expect(dialog(other)).toContainText('연결되었습니다')
    expect(await linkOf(page)).toMatchObject({ live: false })
    await expect(page.getByRole('button', { name: '에이전트: 다른 탭에서 연결 중' })).toBeVisible()
    expect((await edit(other, id, '색', [{ action: 'update_room', room: 'room-living', floor_color: '#111111' }])).body.code).toBe('OPEN_ELSEWHERE')
    // 한 탭에서 끄면 연결을 맡은 탭이 바로 끊는다.
    await button(page, '메뉴').click()
    await button(page, '에이전트 연결').click()
    await button(page, '연결 끄기').click()
    await expect.poll(() => linkOf(other)).toMatchObject({ live: false })
    await button(page, '연결 켜기').click()
    await expect.poll(async () => [await linkOf(page), await linkOf(other)].filter((l) => l?.live).length).toBe(1)
    await other.close()
    await expect.poll(() => linkOf(page)).toMatchObject({ live: true })
    // 탭이 닫혀 놓은 집은 열지 않고 고칠 수 있다.
    const closed = (await storedHomes(page)).find((h) => h.name !== `home:${id}`)!.name.slice('home:'.length)
    expect((await edit(page, closed, '천장', ceilingEdit)).body.code).toBeUndefined()
  })

  test('거듭 새로 고쳐도 이 탭이 연결을 이어받고, 집이 열리고, 끄면 바로 끊긴다', async ({ page }) => {
    await page.goto('/')
    await page.reload()
    await startExample(page)
    for (let i = 0; i < 3; i++) {
      await page.reload()
      await expect(page.getByRole('button', { name: '에이전트: 켜짐' })).toBeVisible()
      const color = `#11111${i}`
      expect((await edit(page, homeId(page), '색', [{ action: 'update_room', room: 'room-living', floor_color: color }], allow('rooms', 'room-living', 'floorColor'))).body).toMatchObject({ applied: true })
      expect(await livingColor(page)).toBe(color)
    }
    const locks = await page.evaluate(async () => (await navigator.locks.query()).held!.map((l) => l.name!.split('/')[1]))
    expect(locks.filter((n) => n !== 'image').sort()).toEqual(['agent-link', 'open'])
    await button(page, '메뉴').click()
    await button(page, '에이전트 연결').click()
    await button(page, '연결 끄기').click()
    expect(await linkOf(page)).toMatchObject({ live: false })
    await page.keyboard.press('Escape')
    await button(page, '내 집 목록으로').click()
    await page.getByRole('button', { name: /^예시 집 ?방 \d+개/ }).click()
    await expect(plan(page)).toBeVisible()
  })

  test('떠난 화면은 연결과 잠금을 놓고 답하지 않으며, 되살아나면 저장된 것부터 다시 시작한다', async ({ page }) => {
    await startExample(page)
    const id = homeId(page)
    const before = await livingColor(page)
    const answered = await page.evaluate(async (home) => {
      const { fakeLink } = globalThis as unknown as { fakeLink: { call(c: object): Promise<unknown>; live: boolean } }
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
      const closed = !fakeLink.live
      // 연결이 끊긴 것을 모르는 쪽이 요청을 더 넘겨도 처리하지 않는다.
      fakeLink.live = true
      const reply = fakeLink.call({ tool: 'edit_home', agent: 'A', input: { request_id: crypto.randomUUID(), home_id: home, label: 'x', edits: [{ action: 'update_room', room: 'room-living', floor_color: '#999999' }] } })
      const result = await Promise.race([reply.then(() => 'answered'), new Promise((r) => setTimeout(() => r('silent'), 700))])
      const { held, pending } = await navigator.locks.query()
      return { closed, result, locks: [...held!, ...pending!].map((l) => l.name!).filter((n) => n.startsWith('home-renderer/')) }
    }, id)
    expect(answered).toMatchObject({ closed: true, result: 'silent' })
    expect(answered.locks.filter((n) => !n.includes('/image/'))).toEqual([])
    expect(await livingColor(page)).toBe(before)
    await Promise.all([
      page.waitForEvent('load'),
      page.evaluate(() => { window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })) }),
    ])
    expect((await edit(page, id, '색', [{ action: 'update_room', room: 'room-living', floor_color: '#222222' }], allow('rooms', 'room-living', 'floorColor'))).body).toMatchObject({ applied: true })
  })

  test('맡은 탭이 껐다는 알림을 받지 못해도 다른 탭에서 끄면 끊긴다', async ({ page, context }) => {
    await page.addInitScript(() => { window.addEventListener('storage', (e) => e.stopImmediatePropagation(), true) })
    await startExample(page)
    const other = await context.newPage()
    await other.goto('/')
    await button(other, '에이전트 연결').click()
    await button(other, '연결 끄기').click()
    await expect.poll(() => linkOf(page)).toMatchObject({ live: false })
    await expect(page.getByRole('button', { name: /^에이전트: / })).toHaveCount(0)
  })

  test('새로 고친 뒤 같은 요청이 다시 와도 두 번 적용하지 않고, 그 묶음을 되돌릴 수 있다', async ({ page }) => {
    await startExample(page)
    const before = await storedScene(page)
    const request = { request_id: 'same', home_id: homeId(page), label: '상자', edits: [{ action: 'add_fixture', kind: 'other', name: '상자', center: { x: 4000, y: 1500 }, size: { width: 900, depth: 900, height: 900 } }] }
    await call(page, 'edit_home', request)
    await page.reload()
    expect((await call(page, 'edit_home', request)).body).toMatchObject({ replayed: true, applied: true })
    expect(Object.values((await storedScene(page)).fixtures).filter((f) => f.name === '상자')).toHaveLength(1)
    await button(page, '실행 취소').click()
    await saved(page)
    expect(await storedScene(page)).toEqual(before)
  })
})

test.describe('휴대폰 크기', () => {
  test.use({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true })
  test('설정과 바뀐 내용을 쓸 수 있고 화면을 벗어나지 않는다', async ({ page, context }) => {
    await useStandIn(context)
    await startConnected(context)
    await page.goto('/')
    await shot(page, 'phone-start')
    await startExample(page)
    await edit(page, homeId(page), '거실을 밝게, 상자 추가', [
      { action: 'update_room', room: 'room-living', floor_color: '#e8dfd0', name: '큰 거실' },
      { action: 'add_fixture', kind: 'other', name: '상자', center: { x: 4000, y: 1500 }, size: { width: 900, depth: 900, height: 900 } },
      { action: 'update_wall', wall: 'wall-left', thickness: 200 },
    ], { allow_overwrite: [...allow('rooms', 'room-living', 'floorColor', 'name').allow_overwrite, ...allow('walls', 'wall-left', 'thickness').allow_overwrite] })
    await shot(page, 'phone-toast')
    await button(page, '알림 닫기').tap()
    await agentMenu(page).tap()
    await expect(page.locator('.agent-changes')).toContainText('큰 거실')
    await shot(page, 'phone-changes')
    await page.locator('.agent-changes').getByRole('button', { name: /상자/ }).tap()
    await expect(page.locator('.sheet-toggle')).toContainText('상자')
    await shot(page, 'phone-selected')
    await agentMenu(page).tap()
    await button(page, '연결 설정').tap()
    await expect(button(page, '연결 끄기')).toBeVisible()
    await shot(page, 'phone-settings')
    const box = (await dialog(page).boundingBox())!
    expect(box.x >= 0 && box.x + box.width <= 390 && box.y + box.height <= 780).toBe(true)
    await button(page, '연결 끄기').scrollIntoViewIfNeeded()
    await button(page, '연결 끄기').tap()
    await shot(page, 'phone-settings-off')
    expect(await linkOf(page)).toMatchObject({ live: false })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  })
})
