import 'fake-indexeddb/auto'
import { createItem } from '@home-renderer/furniture'
import { createWebPlatform } from '@home-renderer/platform/web'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AppConnection, answer } from '../src/agent/connection.ts'
import { Cleanup } from '../src/state/cleanup.ts'
import { Desk } from '../src/state/desk.ts'
import { imagesInDocument } from '../src/state/homes.ts'
import { LIBRARY_LOG, LibraryLog, changedFields, revertEntry, revertible, type LogEntry } from '../src/state/library-log.ts'

let number = 0
let database: string
const desks: Desk[] = []
beforeEach(() => { database = `app-agent-library-${number++}` })
afterEach(() => { for (const desk of desks.splice(0)) desk.show(null) })

/** 탭 하나. 부를 때마다 저장소를 따로 가진 다른 탭이다. */
function openTab() {
  const platform = createWebPlatform(database)
  const desk = new Desk(platform)
  desks.push(desk)
  const { library } = desk.workspace.get()
  const state = { write: true, busy: false, changes: [] as LogEntry[] }
  const connection = new AppConnection({
    documents: platform.documents, tab: desk.tab, open: () => null,
    activity: { busy: () => state.busy, using: () => [] }, canWrite: () => state.write, onDone: () => {},
    library, assets: platform.assets, onLibrary: (entry) => state.changes.push(entry),
    render: async () => ({ data: 'AA==', mimeType: 'image/png', width: 1, height: 1 }),
  }, 200)
  const call = (tool: string, input: Record<string, unknown>, agent = 'Claude Code') => answer(connection, { tool, input, agent })
  return { platform, library, state, call, log: new LibraryLog(platform.documents) }
}
const rid = (name: string) => `${name}-7k2m9qxd`
const bed = { name: '침대', category: 'bed', unit: 'cm', size: { width: 160, depth: 200, height: 40 } }

describe('에이전트의 라이브러리 변경', () => {
  it('등록하면 라이브러리에 저장하고 내역을 남기며, 같은 요청은 새로 고친 뒤에도 다시 하지 않는다', async () => {
    const tab = openTab()
    const first = await tab.call('register_furniture', { request_id: rid('reg'), ...bed })
    expect(first.isError).toBe(false)
    const id = (first.body.furniture as { id: string }).id
    expect((await tab.library.store.load(id))!.item.size.width).toMatchObject({ mm: 1600, source: 'ai' })
    expect(tab.state.changes).toMatchObject([{ action: 'registered', furnitureId: id, agent: 'Claude Code', before: null }])

    const other = openTab()
    const again = await other.call('register_furniture', { request_id: rid('reg'), ...bed })
    expect(again.body).toMatchObject({ replayed: true, furniture: first.body.furniture })
    expect(await other.library.store.list()).toHaveLength(1)
    expect(other.state.changes).toEqual([])
  })

  it('고친 내역은 바뀐 필드의 전과 후를 보여주고, 직전 내용으로 되돌린다. 놓인 가구는 건드리지 않는다', async () => {
    const tab = openTab()
    const reg = await tab.call('register_furniture', { request_id: rid('reg'), ...bed })
    const id = (reg.body.furniture as { id: string }).id
    const updated = await tab.call('update_furniture', { request_id: rid('upd'), furniture_id: id, unit: 'cm', size: { width: 180 }, note: '원목' })
    expect(updated.isError).toBe(false)
    const { entries } = await tab.log.read()
    const last = entries.at(-1)!
    expect(last.fields).toEqual(expect.arrayContaining([
      { field: 'size.width', from: '1600mm', to: '1800mm' }, { field: 'note', to: '원목' },
    ]))
    expect(revertible(entries)).toEqual(new Set([last.id]))
    await revertEntry(tab.log, tab.library, last.id)
    const item = (await tab.library.store.load(id))!.item
    expect(item.size.width!.mm).toBe(1600)
    expect(item.note).toBeUndefined()
    expect((await tab.log.read()).entries.at(-1)!.undone).toBe(true)
  })

  it('대표 사진의 id는 화면이 사진을 찾을 수 있게 자르지 않고 남긴다. 긴 글은 자른다', () => {
    const imageId = `${'a'.repeat(64)}.image-png`
    const photo = { imageId, width: 10, height: 10 }
    const before = { ...createItem({ id: 'f', name: '의자' }), photos: [photo] }
    const after = { ...before, primaryPhoto: imageId, note: '가'.repeat(80) }
    expect(changedFields(before, after)).toEqual([
      { field: 'primaryPhoto', to: imageId },
      { field: 'note', to: `${'가'.repeat(60)}…` },
    ])
  })

  it('되돌리기 전에 사용자가 고쳤으면 되돌리지 않는다', async () => {
    const tab = openTab()
    const reg = await tab.call('register_furniture', { request_id: rid('reg'), ...bed })
    const id = (reg.body.furniture as { id: string }).id
    const stored = (await tab.library.store.load(id))!
    await tab.library.store.save({ ...stored.item, name: '사용자가 바꾼 이름' }, stored.revision)
    const [entry] = (await tab.log.read()).entries
    await expect(revertEntry(tab.log, tab.library, entry!.id)).rejects.toThrow('다시 바뀌어')
    expect((await tab.library.store.load(id))!.item.name).toBe('사용자가 바꾼 이름')
  })

  it('등록을 되돌리면 라이브러리에서 지운다', async () => {
    const tab = openTab()
    const reg = await tab.call('register_furniture', { request_id: rid('reg'), ...bed })
    const [entry] = (await tab.log.read()).entries
    await revertEntry(tab.log, tab.library, entry!.id)
    expect(await tab.library.store.load((reg.body.furniture as { id: string }).id)).toBeUndefined()
  })

  it('사용자 값은 시킨 필드만 덮어쓴다', async () => {
    const tab = openTab()
    const mine = createItem({ id: 'mine', name: '내 침대', category: 'bed' })
    await tab.library.store.save({ ...mine, size: { width: { mm: 1500, source: 'user', estimated: false } } }, null)
    const skipped = await tab.call('update_furniture', { request_id: rid('u1'), furniture_id: 'mine', unit: 'mm', size: { width: 1600, depth: 2000 } })
    expect(JSON.stringify(skipped.body)).toContain('size.width')
    expect((await tab.library.store.load('mine'))!.item.size).toMatchObject({ width: { mm: 1500 }, depth: { mm: 2000, source: 'ai' } })
    await tab.call('update_furniture', { request_id: rid('u2'), furniture_id: 'mine', unit: 'mm', size: { width: 1600 }, allow_overwrite: ['size.width'] })
    expect((await tab.library.store.load('mine'))!.item.size.width).toMatchObject({ mm: 1600, source: 'user' })
  })

  it('치수가 아닌 사용자 값도 시킨 필드만 덮어쓰고, 나머지는 에이전트 값으로 둔다', async () => {
    const tab = openTab()
    const mine = createItem({ id: 'mine', name: '내 책상', category: 'desk' })
    await tab.library.store.save({ ...mine, note: '사용자 메모' }, null)
    const skipped = await tab.call('update_furniture', { request_id: rid('n1'), furniture_id: 'mine', name: '에이전트 이름', note: '에이전트 메모', color: '#ffffff' })
    expect(skipped.isError).toBe(false)
    expect(JSON.stringify(skipped.body)).toContain('note')
    expect(JSON.stringify(skipped.body)).toContain('name')
    let item = (await tab.library.store.load('mine'))!.item
    expect(item).toMatchObject({ name: '내 책상', note: '사용자 메모', color: '#ffffff' })
    expect(item.provenance?.color).toEqual({ source: 'ai' })

    await tab.call('update_furniture', { request_id: rid('n2'), furniture_id: 'mine', note: '시킨 메모', link: 'https://example.com/desk', allow_overwrite: ['note'] })
    item = (await tab.library.store.load('mine'))!.item
    expect(item).toMatchObject({ name: '내 책상', note: '시킨 메모', link: 'https://example.com/desk' })
    // 허용한 필드는 사용자 값(기록 없음)이 되고, 허용하지 않은 필드는 에이전트 값이다.
    expect(item.provenance?.note).toBeUndefined()
    expect(item.provenance?.link).toEqual({ source: 'ai' })
  })

  it('놓기가 앱의 거절로 끝나도 등록이 남은 것을 알린다', async () => {
    const tab = openTab()
    const reply = await tab.call('register_furniture', { request_id: rid('half'), ...bed, place: { home_id: 'no-such-home', room: '거실' } })
    expect(reply).toMatchObject({ isError: false, body: { registered: true, placed: false, placement: { code: 'HOME_NOT_FOUND' } } })
    expect(await tab.library.store.list()).toHaveLength(1)
  })

  it('놓기가 사용자가 바쁘다는 거절로 끝나도 등록이 남은 것을 알리고, 같은 요청을 다시 보내면 놓기만 한다', async () => {
    const tab = openTab()
    tab.state.busy = true
    const input = { request_id: rid('busy'), ...bed, place: { home_id: 'no-such-home', room: '거실' } }
    const reply = await tab.call('register_furniture', input)
    expect(reply).toMatchObject({ isError: false, body: { registered: true, placed: false, placement: { code: 'USER_BUSY' } } })
    expect((reply.body.message as string)).toContain('라이브러리에만 남아')
    tab.state.busy = false
    const again = await tab.call('register_furniture', input)
    expect(again.body).toMatchObject({ registered: true, placement: { code: 'HOME_NOT_FOUND' } })
    expect(await tab.library.store.list()).toHaveLength(1)
  })

  it('읽기 전용이면 라이브러리를 바꾸지 않는다', async () => {
    const tab = openTab()
    tab.state.write = false
    const reply = await tab.call('register_furniture', { request_id: rid('reg'), ...bed })
    expect(reply).toMatchObject({ isError: true, body: { code: 'READ_ONLY' } })
    expect(await tab.library.store.list()).toEqual([])
  })

  it('정리는 내역 문서를 알아보고, 되돌릴 때 쓸 사진을 지우지 않는다', async () => {
    const tab = openTab()
    const photo = await tab.platform.assets.put(new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }))
    const before = { ...createItem({ id: 'x', name: '의자', category: 'chair' }), photos: [{ imageId: photo, width: 1, height: 1 }] }
    await tab.log.add({
      id: 'e1', at: 1, agent: 'a', action: 'updated', furnitureId: 'x', name: '의자', before, revision: 'r', fields: [],
      request: { agent: 'a', id: 'q-7k2m9qxd', tool: 'update_furniture', fingerprint: '' } as never, reply: { isError: false, body: { message: 'ok' } },
    })
    const stored = await tab.platform.documents.load(LIBRARY_LOG)
    expect(imagesInDocument({ name: LIBRARY_LOG, data: stored!.data })).toEqual([photo])
    const cleanup = new Cleanup(tab.platform)
    await cleanup.run()
    expect(cleanup.get()?.state).toBe('done')
    expect(await tab.platform.assets.get(photo)).toBeDefined()
  })
})
