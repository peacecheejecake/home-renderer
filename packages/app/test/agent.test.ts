import 'fake-indexeddb/auto'
import type { ImageRequest, ToolReply } from '@home-renderer/mcp'
import { PlatformError, type Platform } from '@home-renderer/platform'
import { createWebPlatform } from '@home-renderer/platform/web'
import { addEntity, applyChanges, removeEntity, updateEntity, type ElementRef, type Scene } from '@home-renderer/scene-core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppConnection, answer, type AgentEvent } from '../src/agent/connection.ts'
import { describeItems } from '../src/agent/items.ts'
import { readAgentSettings } from '../src/state/agent-settings.ts'
import { createBackup } from '../src/state/backup.ts'
import { Cleanup } from '../src/state/cleanup.ts'
import { Desk, openHome } from '../src/state/desk.ts'
import { blankScene, documentName, listHomes, parseHome, renameHome, toDocument } from '../src/state/homes.ts'
import type { LogEntry } from '../src/state/library-log.ts'
import { LocalHomeSession } from '../src/state/session.ts'
import { inTurn, leavePage, returnToPage } from '../src/state/tabs.ts'
import { plainText } from '../src/state/names.ts'

let number = 0
let database: string
const desks: Desk[] = []
beforeEach(() => { database = `app-agent-${number++}` })
// 열어 둔 집의 표시는 저장소와 관계없이 남는다.
afterEach(async () => {
  for (const desk of desks.splice(0)) desk.show(null)
  await vi.waitFor(async () => expect((await navigator.locks.query()).held!.filter((l) => l.name!.includes('/open/'))).toEqual([]))
})

/** 탭 하나. 부를 때마다 저장소와 화면을 따로 가진 다른 탭이다. */
function openTab({ patience = 400 } = {}) {
  const platform: Platform = createWebPlatform(database)
  const desk = new Desk(platform)
  desks.push(desk)
  const state = { busy: false, using: [] as ElementRef[], write: true, events: [] as AgentEvent[], library: [] as LogEntry[], images: [] as ImageRequest[] }
  const connect = () => new AppConnection({
    documents: platform.documents, tab: desk.tab, open: () => {
      const session = desk.get()?.session
      return session instanceof LocalHomeSession ? session : null
    },
    activity: { busy: () => state.busy, using: () => state.using }, canWrite: () => state.write, onDone: (e) => state.events.push(e),
    library: desk.workspace.get().library, assets: platform.assets, onLibrary: (e) => state.library.push(e),
    // 이 시험은 브라우저가 아니라 그리지 못한다. 그림은 브라우저 시험(agent.spec.ts)에서 본다.
    render: async (request) => {
      state.images.push(request)
      return { data: 'AA==', mimeType: 'image/png', width: 1, height: 1 }
    },
  }, patience)
  let connection = connect()
  return {
    platform, desk, state,
    get connection() { return connection },
    reconnect() { connection = connect() },
    call: (tool: string, input: Record<string, unknown>, agent = 'Claude Code') =>
      answer(connection, { tool, input: { ...input, ...(typeof input.request_id === 'string' && { request_id: requestId(input.request_id) }) }, agent }),
    async enter(id: string) {
      const home = (await openHome(platform, id, desk.tab))!
      desk.show(home)
      return home.session
    },
    async leave() {
      await desk.get()?.session.flush()
      desk.show(null)
    },
  }
}
/** 연결 프로그램은 짧거나 번호 같은 요청 id를 받지 않는다. 시험에서 부르는 이름마다 무작위 id 하나를 쓴다. */
const requestIds = new Map<string, string>()
const requestId = (name: string) => requestIds.get(name) ?? requestIds.set(name, `${name}-${crypto.randomUUID()}`).get(name)!
type TabUnderTest = ReturnType<typeof openTab>

const store = (tab: TabUnderTest, id: string, scene: Scene = homeScene) =>
  tab.platform.documents.save(documentName(id), toDocument({ title: id, scene }), null)
const load = async (id: string) => parseHome((await createWebPlatform(database).documents.load(documentName(id)))!.data)
const colorIn = (scene: Scene) => scene.rooms['room-living']!.floorColor

const paint = (home: string, request: string, color: string) => ({
  request_id: request, home_id: home, label: '거실 바닥 색', edits: [{ action: 'update_room', room: 'room-living', floor_color: color }],
  allow_overwrite: [{ kind: 'rooms', id: 'room-living', field: 'floorColor' }],
})
/** 다시 적용되면 또 움직이는 편집 */
const push = (home: string, request: string) => ({
  request_id: request, home_id: home, label: '창고', edits: [{ action: 'add_fixture', kind: 'other', name: '상자', center: { x: 1000, y: 1000 }, size: { width: 300, depth: 300, height: 300 } }],
})
const boxes = (scene: Scene) => Object.values(scene.fixtures).filter((f) => f.name === '상자').length
const codeOf = (reply: ToolReply) => reply.body.code

describe('열린 집', () => {
  it('묶음 하나가 실행 취소 한 단계고, 답하기 전에 저장되어 있다', async () => {
    const tab = openTab()
    await store(tab, 'a')
    const session = await tab.enter('a')
    const reply = await tab.call('edit_home', { ...paint('a', 'r1', '#111111'), edits: [...paint('a', '', '#111111').edits, ...push('a', '').edits] })
    expect(reply).toMatchObject({ isError: false, body: { applied: true } })
    expect(colorIn((await load('a')).scene)).toBe('#111111')
    expect(session.getSnapshot()).toMatchObject({ save: { type: 'saved' }, undo: '거실 바닥 색 (Claude Code)', agentLast: { id: reply.body.batch_id } })
    session.undo()
    expect(session.getSnapshot().scene).toEqual(homeScene)
    expect(session.getSnapshot()).toMatchObject({ undo: null, agentLast: null, agentLog: [{ undone: true }] })
    session.redo()
    expect(session.getSnapshot().agentLog[0]!.undone).toBeUndefined()
  })

  it('사용자가 고치고 나면 에이전트는 되돌리지 못하고, 그 편집을 취소하면 다시 되돌릴 수 있다', async () => {
    const tab = openTab()
    await store(tab, 'a')
    const session = await tab.enter('a')
    const { batch_id } = (await tab.call('edit_home', paint('a', 'r1', '#111111'))).body
    session.edit(updateEntity(session.getSnapshot().scene, 'rooms', 'room-living', { wallColor: '#222222' }), '벽 색')
    expect((await tab.connection.readHome('a'))!.lastBatch).toBeNull()
    expect(codeOf(await tab.call('undo_edit', { request_id: 'u1', home_id: 'a', batch_id }))).toBe('NOT_LAST_BATCH')
    expect(session.getSnapshot().scene.rooms['room-living']!.wallColor).toBe('#222222')
    session.undo()
    expect((await tab.call('undo_edit', { request_id: 'u2', home_id: 'a', batch_id })).body).toMatchObject({ undone: true })
    expect(session.getSnapshot().scene).toEqual(homeScene)
    expect((await load('a')).scene).toEqual(homeScene)
  })

  it('저장하지 못하면 성공으로 답하지 않고, 같은 요청이 다시 오면 또 적용하지 않고 저장을 확인한다', async () => {
    const tab = openTab()
    await store(tab, 'a')
    const session = await tab.enter('a')
    const { save } = tab.platform.documents
    tab.platform.documents.save = async () => { throw new PlatformError('STORAGE_FULL', '가득 참') }
    expect(await tab.call('edit_home', push('a', 'r1'))).toMatchObject({ isError: true, body: { code: 'NOT_SAVED' } })
    expect(await tab.call('edit_home', push('a', 'r1'))).toMatchObject({ isError: true, body: { code: 'NOT_SAVED' } })
    expect(boxes(session.getSnapshot().scene)).toBe(1)
    // 화면에는 이미 바뀌었으므로, 누가 바꿨고 저장하지 못했다고 한 번 알린다.
    expect(tab.state.events).toMatchObject([{ saved: false, change: { label: '창고' } }])
    expect(session.unstoredAgentChanges).toMatchObject([{ agent: 'Claude Code', label: '창고' }])
    // 같은 탭에서 연결만 껐다 켜도 마찬가지다.
    tab.reconnect()
    expect(codeOf(await tab.call('edit_home', push('a', 'r1')))).toBe('NOT_SAVED')
    tab.platform.documents.save = save
    expect(await tab.call('edit_home', push('a', 'r1'))).toMatchObject({ isError: false, body: { replayed: true, applied: true } })
    expect(session.unstoredAgentChanges).toEqual([])
    expect(boxes((await load('a')).scene)).toBe(1)
  })

  it('사용자가 취소한 편집이 있어도 에이전트의 변경 뒤에 다시 실행되지 않는다', async () => {
    const tab = openTab()
    await store(tab, 'a')
    const session = await tab.enter('a')
    session.edit(updateEntity(homeScene, 'rooms', 'room-living', { wallColor: '#222222' }), '벽 색')
    session.undo()
    await tab.call('edit_home', push('a', 'r1'))
    expect(session.getSnapshot().redo).toBeNull()
  })

  it('누가 되돌렸는지 남기고, 다시 실행하면 지운다', async () => {
    const tab = openTab()
    await store(tab, 'a')
    const session = await tab.enter('a')
    const { batch_id } = (await tab.call('edit_home', push('a', 'r1'))).body
    await tab.call('undo_edit', { request_id: 'u1', home_id: 'a', batch_id }, 'Codex')
    expect((await load('a')).agent!.log).toMatchObject([{ agent: 'Claude Code', undone: true, undoneBy: 'Codex' }])
    session.redo()
    expect(session.getSnapshot().agentLog[0]).not.toHaveProperty('undoneBy')
    session.undo()
    expect(session.getSnapshot().agentLog[0]).toMatchObject({ undone: true })
    expect(session.getSnapshot().agentLog[0]).not.toHaveProperty('undoneBy')
  })

  it('저장하지 못한 변경을 사용자가 버리고 나갔으면 다시 온 요청을 새로 적용한다', async () => {
    const tab = openTab()
    await store(tab, 'a')
    await tab.enter('a')
    const { save } = tab.platform.documents
    tab.platform.documents.save = async () => { throw new PlatformError('STORAGE_FULL', '가득 참') }
    await tab.call('edit_home', push('a', 'r1'))
    tab.desk.get()!.session.discard()
    tab.desk.show(null)
    tab.platform.documents.save = save
    await vi.waitFor(async () => expect((await tab.desk.tab.holders('a')).mine).toBe(false))
    const reply = await tab.call('edit_home', push('a', 'r1'))
    expect(reply.isError).toBe(false)
    expect(reply.body.replayed).toBeUndefined()
    expect(boxes((await load('a')).scene)).toBe(1)
  })

  it('저장이 부딪혀 멈춘 집은 고치지 않는다', async () => {
    const tab = openTab()
    await store(tab, 'a')
    const session = await tab.enter('a')
    const other = createWebPlatform(database).documents
    await other.save(documentName('a'), toDocument({ title: 'a', scene: homeScene }), (await other.load(documentName('a')))!.revision)
    session.rename('내 이름')
    await session.flush()
    expect(session.getSnapshot().save.type).toBe('conflict')
    expect(codeOf(await tab.call('edit_home', paint('a', 'r1', '#111111')))).toBe('SAVE_CONFLICT')
    expect(session.getSnapshot().scene).toEqual(homeScene)
  })
})

describe('열지 않은 집', () => {
  it('고치고 저장하며, 나중에 열어도 한 번에 되돌린다', async () => {
    const tab = openTab()
    await store(tab, 'a')
    await tab.call('edit_home', paint('a', 'r1', '#111111'))
    await tab.call('edit_home', push('a', 'r2'))
    expect(tab.state.events).toMatchObject([{ homeId: 'a', session: null }, { homeId: 'a', session: null }])
    const session = await tab.enter('a')
    expect(session.getSnapshot().agentLog.map((c) => c.label)).toEqual(['거실 바닥 색', '창고'])
    session.undo()
    expect(boxes(session.getSnapshot().scene)).toBe(0)
    expect(colorIn(session.getSnapshot().scene)).toBe('#111111')
    session.undo()
    expect(session.getSnapshot().scene).toEqual(homeScene)
  })

  it('에이전트가 닫힌 집의 마지막 묶음을 되돌린다', async () => {
    const tab = openTab()
    await store(tab, 'a')
    const { batch_id } = (await tab.call('edit_home', paint('a', 'r1', '#111111'))).body
    expect((await tab.call('undo_edit', { request_id: 'r2', home_id: 'a', batch_id })).isError).toBe(false)
    expect((await load('a')).scene).toEqual(homeScene)
  })

  it('사용자가 고친 뒤 나간 집은 되돌릴 묶음이 없다', async () => {
    const tab = openTab()
    await store(tab, 'a')
    await tab.call('edit_home', paint('a', 'r1', '#111111'))
    const session = await tab.enter('a')
    session.edit(updateEntity(session.getSnapshot().scene, 'rooms', 'room-living', { wallColor: '#222222' }), '벽 색')
    await tab.leave()
    expect((await tab.connection.readHome('a'))!.lastBatch).toBeNull()
  })

  it('저장하지 못하면 알리고, 다시 온 요청은 처음부터 적용한다', async () => {
    const tab = openTab()
    await store(tab, 'a')
    const { save } = tab.platform.documents
    tab.platform.documents.save = async () => { throw new PlatformError('STORAGE_FULL', '가득 참') }
    expect(codeOf(await tab.call('edit_home', push('a', 'r1')))).toBe('NOT_SAVED')
    expect(codeOf(await tab.call('create_home', { request_id: 'c1', name: '새 집' }))).toBe('NOT_SAVED')
    tab.platform.documents.save = save
    expect((await tab.call('edit_home', push('a', 'r1'))).body.replayed).toBeUndefined()
    expect((await tab.call('create_home', { request_id: 'c1', name: '새 집' })).body.replayed).toBeUndefined()
    expect(boxes((await load('a')).scene)).toBe(1)
    expect(await listHomes(tab.platform.documents)).toHaveLength(2)
  })

  it('없는 집과 손상된 집을 구분해 알린다', async () => {
    const tab = openTab()
    await tab.platform.documents.save('home:bad', { format: 1 }, null)
    expect(codeOf(await tab.call('edit_home', paint('none', 'r1', '#111111')))).toBe('HOME_NOT_FOUND')
    expect(codeOf(await tab.call('edit_home', paint('bad', 'r2', '#111111')))).toBe('HOME_UNREADABLE')
    expect(codeOf(await tab.call('get_home', { home_id: 'bad' }))).toBe('HOME_UNREADABLE')
    expect((await tab.call('list_homes', {})).body.homes).toMatchObject([{ id: 'bad', unreadable: true }])
  })

  it('저장소를 잠깐 읽지 못한 것을 손상이나 내부 오류로 알리지 않는다', async () => {
    const tab = openTab()
    await store(tab, 'a')
    await tab.call('list_homes', {})
    tab.platform.documents.load = async () => { throw new PlatformError('STORAGE_FAILED', '읽기 실패') }
    for (const reply of [await tab.call('get_home', { home_id: 'a' }), await tab.call('edit_home', push('a', 'r1'))]) expect(codeOf(reply)).toBe('STORAGE')
  })
})

describe('집 만들기와 이름', () => {
  it('같은 요청이 다시 와도 집을 하나만 만들고, 겹치는 이름은 바꾼다', async () => {
    const tab = openTab()
    await store(tab, '우리 집')
    const first = await tab.call('create_home', { request_id: 'c1', name: '우리 집' })
    expect(first.body.home).toMatchObject({ name: '우리 집 2' })
    tab.reconnect()
    expect((await tab.call('create_home', { request_id: 'c1', name: '우리 집' })).body).toMatchObject({ replayed: true, home: first.body.home })
    expect(await listHomes(tab.platform.documents)).toHaveLength(2)
  })

  it('이름을 바꾸면 이전 이름과 함께 남고, 열린 집에도 바로 보인다', async () => {
    const tab = openTab()
    await store(tab, 'a')
    const session = await tab.enter('a')
    await tab.call('rename_home', { request_id: 'n1', home_id: 'a', name: '새 이름' })
    expect(session.getSnapshot()).toMatchObject({ title: '새 이름', undo: null, agentLog: [{ type: 'renamed', title: { from: 'a', to: '새 이름' } }] })
    expect((await load('a')).title).toBe('새 이름')
  })
})

describe('같은 요청', () => {
  it('동시에 와도 한 번만 적용하고, 둘 다 저장된 뒤에 답한다', async () => {
    for (const isOpen of [true, false]) {
      const id = `home-${isOpen}`
      const tab = openTab()
      await store(tab, id)
      if (isOpen) await tab.enter(id)
      const replies = await Promise.all([1, 2, 3].map(() => tab.call('edit_home', push(id, id)).then(async (reply) => ({ reply, count: boxes((await load(id)).scene) }))))
      expect(replies.map((r) => r.count)).toEqual([1, 1, 1])
      expect(replies.filter(({ reply }) => reply.body.replayed)).toHaveLength(2)
    }
  })

  it('새로 고쳐 다른 세션이 되어도, 다른 탭이 이어받아도 알아본다', async () => {
    const first = openTab()
    await store(first, 'a')
    await first.enter('a')
    await first.call('edit_home', push('a', 'r1'))
    await first.leave()
    const second = openTab()
    const reply = await second.call('edit_home', push('a', 'r1'))
    expect(reply.body).toMatchObject({ replayed: true, applied: true })
    expect(boxes((await load('a')).scene)).toBe(1)
    expect(codeOf(await second.call('edit_home', { ...push('a', 'r1'), label: '다른 내용' }))).toBe('REQUEST_REUSED')
    // 다른 에이전트가 우연히 같은 id를 쓴 것은 다른 요청이다.
    expect((await second.call('edit_home', push('a', 'r1'), 'Codex')).body.replayed).toBeUndefined()
  })

  it('앞 화면이 닫히며 늦게 저장한 요청도 집에 남은 기록으로 알아본다', async () => {
    const [old, next] = [openTab(), openTab()]
    await store(old, 'a')
    // 새 화면은 앞 화면의 저장이 끝나기 전에 기록을 모았다.
    await next.connection.findRequest({ id: 'x', agent: 'x', fingerprint: 'x' })
    await old.call('edit_home', push('a', 'r1'))
    expect((await next.call('edit_home', push('a', 'r1'))).body).toMatchObject({ replayed: true })
    expect(boxes((await load('a')).scene)).toBe(1)
  })

  it('서로 다른 요청이 같은 닫힌 집에 몰려도 하나도 잃지 않는다', async () => {
    const tab = openTab()
    await store(tab, 'a')
    await Promise.all(Array.from({ length: 6 }, (_, i) => tab.call('edit_home', push('a', `r${i}`))))
    expect(boxes((await load('a')).scene)).toBe(6)
  })
})

describe('읽기 전용과 끄기', () => {
  it('읽기 전용이면 편집 도구를 모두 거절하고 보기와 미리보기는 된다', async () => {
    const tab = openTab()
    await store(tab, 'a')
    const { batch_id } = (await tab.call('edit_home', paint('a', 'r0', '#111111'))).body
    tab.state.write = false
    const before = await tab.platform.documents.load(documentName('a'))
    for (const [tool, input] of [
      ['edit_home', push('a', 'r1')], ['create_home', { request_id: 'r2', name: 'b' }],
      ['rename_home', { request_id: 'r3', home_id: 'a', name: 'b' }], ['undo_edit', { request_id: 'r4', home_id: 'a', batch_id }],
    ] as const) expect(codeOf(await tab.call(tool, input)), tool).toBe('READ_ONLY')
    const { request_id: _, label: __, ...preview } = push('a', '')
    expect((await tab.call('preview_edits', preview)).isError).toBe(false)
    expect((await tab.call('get_home', { home_id: 'a' })).isError).toBe(false)
    expect(await tab.platform.documents.load(documentName('a'))).toEqual(before)
  })

  it('기다리던 변경은 그사이 끄거나 읽기 전용으로 바꾸면 적용하지 않는다', async () => {
    const tab = openTab({ patience: 5000 })
    await store(tab, 'a')
    const session = await tab.enter('a')
    tab.state.busy = true
    const waiting = tab.call('edit_home', push('a', 'r1'))
    await new Promise((r) => setTimeout(r, 80))
    tab.state.write = false
    tab.state.busy = false
    expect(codeOf(await waiting)).toBe('READ_ONLY')
    tab.state.write = true
    tab.state.busy = true
    const closing = tab.call('edit_home', push('a', 'r2'))
    await new Promise((r) => setTimeout(r, 80))
    tab.connection.close()
    tab.state.busy = false
    expect(codeOf(await closing)).toBe('UNAVAILABLE')
    expect(session.getSnapshot().scene).toEqual(homeScene)
  })
})

describe('사용자가 하던 일', () => {
  it('차례를 기다리는 사이에 끌기 시작해도 끄는 도중에는 적용하지 않는다', async () => {
    const tab = openTab({ patience: 200 })
    await store(tab, 'a')
    const session = await tab.enter('a')
    const { holders } = tab.desk.tab
    tab.desk.tab.holders = async (id) => {
      const found = await holders.call(tab.desk.tab, id)
      tab.state.busy = true
      return found
    }
    expect(codeOf(await tab.call('edit_home', push('a', 'r1')))).toBe('USER_BUSY')
    expect(session.getSnapshot().scene).toEqual(homeScene)
  })

  it('집을 읽는 사이에 읽기 전용으로 바꿔도 고치지 않는다', async () => {
    const tab = openTab()
    await store(tab, 'a')
    await tab.connection.findRequest({ id: 'x', agent: 'x', fingerprint: 'x' })
    const { load: read } = tab.platform.documents
    tab.platform.documents.load = async (name) => {
      const stored = await read.call(tab.platform.documents, name)
      tab.state.write = false
      return stored
    }
    expect(codeOf(await tab.call('edit_home', push('a', 'r1')))).toBe('READ_ONLY')
    expect((await load('a')).scene).toEqual(homeScene)
  })

  it('끄는 동안에는 기다렸다가, 놓은 결과 위에서 다시 계산해 적용한다', async () => {
    const tab = openTab({ patience: 5000 })
    await store(tab, 'a')
    const session = await tab.enter('a')
    tab.state.busy = true
    const waiting = tab.call('edit_home', { request_id: 'r1', home_id: 'a', label: '색', edits: [{ action: 'update_room', room: 'room-living', floor_color: '#111111', wall_color: '#333333' }] })
    await new Promise((r) => setTimeout(r, 100))
    expect(session.getSnapshot().scene).toEqual(homeScene)
    session.edit(updateEntity(homeScene, 'rooms', 'room-living', { floorColor: '#abcdef', wallColor: undefined }), '내 색')
    tab.state.busy = false
    expect((await waiting).isError).toBe(false)
    // 그사이 사용자가 정한 값은 허용받지 않았으므로 지킨다.
    expect(colorIn(session.getSnapshot().scene)).toBe('#abcdef')
  })

  it('오래 끌면 적용하지 않고 이유를 알리고, 다시 보낸 같은 요청은 적용한다', async () => {
    const tab = openTab({ patience: 100 })
    await store(tab, 'a')
    const session = await tab.enter('a')
    tab.state.busy = true
    expect(codeOf(await tab.call('edit_home', push('a', 'r1')))).toBe('USER_BUSY')
    expect(session.getSnapshot().scene).toEqual(homeScene)
    tab.state.busy = false
    expect((await tab.call('edit_home', push('a', 'r1'))).body).toMatchObject({ applied: true })
  })

  it('고치고 있는 요소를 없애는 변경만 막고, 다른 변경은 바로 적용한다', async () => {
    const tab = openTab({ patience: 100 })
    await store(tab, 'a')
    const session = await tab.enter('a')
    const done = session.use({ kind: 'openings', id: 'window-living' })
    const remove = (request_id: string) => ({
      request_id, home_id: 'a', label: '창 지우기', edits: [{ action: 'remove', target: 'window-living' }], allow_remove: [{ kind: 'openings', id: 'window-living' }],
    })
    expect(codeOf(await tab.call('edit_home', remove('r1')))).toBe('USER_BUSY')
    expect(session.getSnapshot().scene.openings['window-living']).toBeDefined()
    expect((await tab.call('edit_home', push('a', 'r2'))).body).toMatchObject({ applied: true })
    done()
    expect((await tab.call('edit_home', remove('r1'))).body).toMatchObject({ applied: true })
  })
})

describe('여러 탭', () => {
  it('다른 탭이 연 집은 이유를 알리고 고치지 않으며, 닫으면 고친다', async () => {
    const [link, other] = [openTab(), openTab()]
    await store(link, 'a')
    const session = await other.enter('a')
    expect(codeOf(await link.call('edit_home', push('a', 'r1')))).toBe('OPEN_ELSEWHERE')
    await link.enter('a')
    expect(codeOf(await link.call('edit_home', push('a', 'r1')))).toBe('OPEN_ELSEWHERE')
    session.rename('다른 탭에서')
    expect(await session.flush()).toBe(true)
    expect((await link.call('get_home', { home_id: 'a' })).isError).toBe(false)
    link.desk.show(null)
    await other.leave()
    await vi.waitFor(async () => expect((await link.call('edit_home', push('a', 'r1'))).body.applied).toBe(true))
    expect(await load('a')).toMatchObject({ title: '다른 탭에서' })
  })

  it('고치는 순간에 다른 탭이 열어도 저장이 부딪히지 않는다', async () => {
    const results = new Set<boolean>()
    for (let i = 0; i < 12; i++) {
      const id = `race-${i}`
      const [link, other] = [openTab(), openTab()]
      await store(link, id)
      await link.call('list_homes', {})
      const editing = link.call('edit_home', push(id, id))
      for (let n = 0; n < i * 2; n++) await new Promise((r) => setImmediate(r))
      const session = await other.enter(id)
      const reply = await editing
      session.rename('고침')
      expect(await session.flush(), `${i}`).toBe(true)
      if (reply.isError) expect(codeOf(reply)).toBe('OPEN_ELSEWHERE')
      expect(boxes(session.getSnapshot().scene)).toBe(reply.isError ? 0 : 1)
      expect(boxes((await load(id)).scene)).toBe(reply.isError ? 0 : 1)
      results.add(reply.isError)
    }
    // 먼저 연 경우와 먼저 고친 경우를 모두 지났다.
    expect(results.size).toBe(2)
  })

  it('이 탭에서 여는 순간에 와도 하나도 잃지 않는다', async () => {
    for (let i = 0; i < 12; i++) {
      const id = `open-${i}`
      const tab = openTab({ patience: 3000 })
      await store(tab, id)
      const editing = tab.call('edit_home', push(id, id))
      for (let n = 0; n < i * 2; n++) await new Promise((r) => setImmediate(r))
      const session = await tab.enter(id)
      session.rename('고침')
      expect((await editing).isError).toBe(false)
      expect(await session.flush(), `${i}`).toBe(true)
      expect(boxes(session.getSnapshot().scene)).toBe(1)
      expect(await load(id)).toMatchObject({ title: '고침' })
      expect(boxes((await load(id)).scene)).toBe(1)
    }
  })

  it('목록에서 이름을 바꾸는 순간에 와도 둘 다 남는다', async () => {
    const tab = openTab()
    await store(tab, 'a')
    await Promise.all([tab.call('edit_home', push('a', 'r1')), renameHome(tab.platform.documents, 'a', '새 이름'), tab.call('edit_home', push('a', 'r2'))])
    expect((await load('a')).title).toBe('새 이름')
    expect(boxes((await load('a')).scene)).toBe(2)
  })

  it('사본으로 남기면 사본을 연 것으로 보고 원래 집은 고칠 수 있다', async () => {
    const [link, other] = [openTab(), openTab()]
    await store(link, 'a')
    const session = await other.enter('a')
    await session.keepAsCopy()
    const copy = session.getSnapshot().id
    expect(codeOf(await link.call('edit_home', push(copy, 'r1')))).toBe('OPEN_ELSEWHERE')
    expect((await link.call('edit_home', push('a', 'r2'))).isError).toBe(false)
  })
})

describe('집에 남는 기록', () => {
  it('기록이 깨져도 집은 열리고, 장면에 맞지 않는 되돌리기는 버린다', async () => {
    const tab = openTab()
    const broken = [
      'x', { requests: [null, {}], log: [{ id: 1 }], steps: 3 },
      { steps: [{ id: 'b', agent: 'x', label: 'y', changes: [], inverse: [{ type: 'patch', kind: 'walls', id: 'none', set: { thickness: 3 }, unset: [] }, { type: 'bad' }] }] },
    ]
    for (const [i, agent] of broken.entries()) {
      await tab.platform.documents.save(`home:${i}`, { ...toDocument({ title: 'a', scene: homeScene }), agent }, null)
      const session = await tab.enter(String(i))
      session.undo()
      expect(session.getSnapshot().scene).toEqual(homeScene)
      await tab.leave()
    }
  })

  it('되돌리면 다시 쓸 사진은 되돌릴 수 있는 동안 남고, 그 뒤에는 정리된다', async () => {
    const tab = openTab()
    const imageId = await tab.platform.assets.put(new Blob(['p'], { type: 'image/png' }))
    await store(tab, 'a', applyChanges(homeScene, addEntity(homeScene, 'photos', { id: 'p', roomId: 'room-living', imageId, width: 4, height: 3 })))
    const reply = await tab.call('edit_home', {
      request_id: 'r1', home_id: 'a', label: '거실 지우기', edits: [{ action: 'remove', target: 'room-living' }],
      allow_remove: [{ kind: 'rooms', id: 'room-living' }, { kind: 'photos', id: 'p' }],
    })
    expect(reply.body).toMatchObject({ applied: true })
    expect((await load('a')).scene.photos).toEqual({})
    const clean = () => new Cleanup(tab.platform).run()
    await clean()
    expect(await tab.platform.assets.get(imageId)).toBeDefined()
    const session = await tab.enter('a')
    session.undo()
    expect(session.getSnapshot().scene.photos.p).toBeDefined()
    session.redo()
    session.edit(updateEntity(session.getSnapshot().scene, 'levels', 'level-1', { ceilingHeight: 2500 }), '천장')
    await tab.leave()
    await vi.waitFor(async () => {
      await clean()
      expect(await tab.platform.assets.get(imageId)).toBeUndefined()
    })
  })

  it('많이 쌓여도 크기가 묶이고, 백업 파일에는 들어가지 않는다', async () => {
    const tab = openTab()
    await store(tab, 'a')
    const session = await tab.enter('a')
    for (let i = 0; i < 60; i++) await tab.call('edit_home', paint('a', `r${i}`, `#0000${String(10 + i)}`))
    const { agent, scene } = await load('a')
    expect([agent!.requests.length, agent!.log.length, agent!.steps.length]).toEqual([40, 30, 20])
    expect(agent!.requests.at(-1)!.request.id).toBe(requestId('r59'))
    const { file } = await createBackup(session.toHome(), async () => undefined)
    expect(await file.text()).not.toContain('Claude Code')
    expect(colorIn(scene)).toBe('#000069')
  })
})

describe('바뀐 내용', () => {
  it('덮어쓴 사용자 값을 이전 값, 새 값과 함께 앞에 세우고 벽은 방의 이름으로 부른다', () => {
    const scene = applyChanges(homeScene, updateEntity(homeScene, 'walls', 'wall-left', { thickness: 150 }))
    const changes = [
      ...addEntity(scene, 'fixtures', { id: 'box', levelId: 'level-1', name: '상자', kind: 'other', position: { x: 0, y: 0, elevation: 0 }, rotation: 0, size: { width: 1, depth: 1, height: 1 } }),
      ...updateEntity(scene, 'walls', 'wall-left', { thickness: 333 }),
    ]
    const reply = { isError: false, body: { message: '' } }
    const { items } = describeItems(scene, applyChanges(scene, changes), changes, reply)
    expect(items[0]).toMatchObject({ type: 'updated', kind: 'walls', id: 'wall-left', fields: [{ field: 'thickness', from: 150, to: 333, user: true }] })
    expect(items[0]!.name).toMatch(/. 벽$/)
    expect(items[1]).toMatchObject({ type: 'added', name: '상자' })
  })

  it('지운 것에 사용자가 정한 값이 있었으면 앞에 세워 알린다', () => {
    const changes = [...removeEntity(homeScene, 'rooms', 'room-living')]
    const { items } = describeItems(homeScene, applyChanges(homeScene, changes), changes, { isError: false, body: { message: '' } })
    expect(items.find((i) => i.id === 'room-living')).toMatchObject({ type: 'removed', user: true })
  })

  it('따라 움직인 벽이 결과에 다 담기지 않을 만큼 많아도 시킨 것과 구분한다', async () => {
    const tab = openTab()
    let scene = blankScene()
    const [levelId] = Object.keys(scene.levels) as [string]
    const line = (x1: number, y1: number, x2: number, y2: number) => {
      const changes = addEntity(scene, 'walls', { levelId, start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: 100 })
      scene = applyChanges(scene, changes)
      return Object.keys(scene.walls).at(-1)!
    }
    const width = 36 * 2000
    line(0, 0, width, 0)
    const bottom = line(0, 4000, width, 4000)
    line(0, 0, 0, 4000)
    line(width, 0, width, 4000)
    for (let i = 1; i <= 35; i++) line(i * 2000, 0, i * 2000, 4000)
    await store(tab, 'a', scene)
    await tab.call('edit_home', {
      request_id: 'r1', home_id: 'a', label: '밀기', edits: [{ action: 'move_wall', wall: bottom, toward: 'down', distance: 500 }],
      allow_overwrite: ['start', 'end'].map((field) => ({ kind: 'walls', id: bottom, field })),
    })
    const { items } = (await load('a')).agent!.log[0]!
    expect(items).toHaveLength(38)
    expect(items.filter((i) => i.fields.some((f) => f.user && !f.followed)).map((i) => i.id)).toEqual([bottom])
    expect(items.slice(1).every((i) => i.fields.every((f) => f.followed))).toBe(true)
  })

  it('글자의 방향을 뒤집거나 줄을 바꿔 꾸민 이름을 한 줄로 만든다', () => {
    expect(plainText('안전\n\n저장됨\u202Egnp\u2066')).toBe('안전 저장됨gnp')
    expect(plainText('가'.repeat(200))).toHaveLength(81)
  })

  it('설정이 없거나 깨졌으면 꺼진 것이다', () => {
    for (const text of [null, '', '{', '{"enabled":"true"}', 'null', '[]']) expect(readAgentSettings(text).enabled).toBe(false)
    expect(readAgentSettings('{"enabled":true,"write":false,"credential":"c"}')).toEqual({ enabled: true, write: false, credential: 'c' })
  })
})

describe('떠난 화면', () => {
  it('쥔 잠금을 모두 놓고, 기다리던 요청도 남은 코드도 집을 고치지 않는다', async () => {
    const tab = openTab({ patience: 3000 })
    await store(tab, 'a')
    const session = await tab.enter('a')
    tab.state.busy = true
    const waiting = tab.call('edit_home', push('a', 'r1'))
    const turn = inTurn(() => new Promise(() => {})).catch(() => 'left')
    await new Promise((r) => setTimeout(r, 60))
    leavePage()
    try {
      tab.state.busy = false
      expect(await turn).toBe('left')
      expect((await waiting).isError).toBe(true)
      expect((await tab.call('edit_home', push('a', 'r2'))).isError).toBe(true)
      expect(session.getSnapshot().scene).toEqual(homeScene)
      const { held = [], pending = [] } = await navigator.locks.query()
      expect([...held, ...pending].filter((l) => l.name!.startsWith('home-renderer/'))).toEqual([])
      await expect(openHome(tab.platform, 'a', tab.desk.tab)).rejects.toThrow()
    } finally {
      returnToPage()
    }
  })
})
