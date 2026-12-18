import 'fake-indexeddb/auto'
import { PlatformError, type DocumentStore } from '@home-renderer/platform'
import { createWebPlatform } from '@home-renderer/platform/web'
import { addEntity, boxVersion, placeFurniture, removeEntity, updateEntity } from '@home-renderer/scene-core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FORMAT, blankScene, documentName, listHomes, parseHome, renameHome, toDocument, uniqueTitle } from '../src/state/homes.ts'
import { LocalHomeSession } from '../src/state/session.ts'

let number = 0
/** 같은 이름으로 두 번 만들면 서로 다른 탭처럼 동작한다. */
const tab = (name: string) => createWebPlatform(name).documents
let name: string
let documents: DocumentStore
beforeEach(() => {
  name = `test-${number++}`
  documents = tab(name)
})
afterEach(() => { vi.useRealTimers() })

const start = async () => {
  const session = LocalHomeSession.create(documents, { title: '우리 집', scene: homeScene })
  await session.flush()
  return session
}
const paint = (session: LocalHomeSession, floorColor: string, room = 'room-living') =>
  session.edit(updateEntity(session.getSnapshot().scene, 'rooms', room, { floorColor }), '바닥 색')
const colorOf = (session: LocalHomeSession) => session.getSnapshot().scene.rooms['room-living']!.floorColor

describe('실행 취소', () => {
  it('편집 한 번이 한 단계로 되돌아가고 다시 실행된다', async () => {
    const session = await start()
    const { scene } = session.getSnapshot()
    session.edit(removeEntity(scene, 'walls', 'wall-left'), '벽 삭제')
    const removed = session.getSnapshot().scene
    expect(removed.openings['window-living']).toBeUndefined()
    expect(session.getSnapshot()).toMatchObject({ undo: '벽 삭제', redo: null })
    session.undo()
    expect(session.getSnapshot().scene).toEqual(scene)
    expect(session.getSnapshot()).toMatchObject({ undo: null, redo: '벽 삭제' })
    session.redo()
    expect(session.getSnapshot().scene).toEqual(removed)
  })

  it('되돌린 뒤 새로 편집하면 다시 실행할 것이 없어진다', async () => {
    const session = await start()
    paint(session, '#111111')
    session.undo()
    paint(session, '#222222')
    expect(session.getSnapshot().redo).toBeNull()
    session.redo()
    expect(colorOf(session)).toBe('#222222')
  })

  it('되돌려서 없어진 요소는 선택에서 빠지고, 다시 실행해도 저절로 선택되지 않는다', async () => {
    const session = await start()
    session.edit(addEntity(homeScene, 'walls', {
      id: 'new', levelId: 'level-1', start: { x: 0, y: 8000 }, end: { x: 900, y: 8000 }, thickness: 100,
    }), '벽 그리기')
    session.select({ kind: 'walls', id: 'new' })
    session.undo()
    expect(session.getSnapshot().selection).toBeNull()
    session.redo()
    expect(session.getSnapshot().selection).toBeNull()
  })

  it('빈 변경은 단계가 되지 않는다', async () => {
    const session = await start()
    session.edit([], '없음')
    expect(session.getSnapshot().undo).toBeNull()
    expect(session.unsaved).toBe(false)
  })
})

describe('자동 저장', () => {
  it('편집하고 잠시 뒤 저장하며, 다시 열면 그대로다', async () => {
    const session = await start()
    paint(session, '#123456')
    expect(session.getSnapshot().save.type).toBe('saving')
    await vi.waitFor(() => expect(session.getSnapshot().save.type).toBe('saved'), 3000)
    const again = await LocalHomeSession.open(tab(name), session.getSnapshot().id)
    expect(again!.getSnapshot().scene).toEqual(session.getSnapshot().scene)
  })

  it('저장은 하나씩 하고, 저장하는 동안의 편집은 돌려받은 revision으로 이어서 저장한다', async () => {
    const session = await start()
    const bases: (string | null)[] = []
    const revisions: string[] = []
    let active = 0
    const save = documents.save
    documents.save = async (...args) => {
      expect(++active).toBe(1)
      bases.push(args[2])
      const info = await save(...args)
      revisions.push(info.revision)
      active -= 1
      return info
    }
    paint(session, '#000001')
    const first = session.flush()
    paint(session, '#000002')
    const second = session.flush()
    expect(await first && await second).toBe(true)
    expect(bases).toHaveLength(2)
    expect(bases[1]).toBe(revisions[0])
    expect(parseHome((await documents.load(documentName(session.getSnapshot().id)))!.data).scene.rooms['room-living']!.floorColor).toBe('#000002')
  })

  it('저장에 실패하면 알리고 편집을 지키며, 다시 시도하면 저장된다', async () => {
    const session = await start()
    const { save } = documents
    documents.save = () => Promise.reject(new PlatformError('STORAGE_FAILED', ''))
    paint(session, '#abcdef')
    expect(await session.flush()).toBe(false)
    const { save: state } = session.getSnapshot()
    expect(state).toMatchObject({ type: 'failed' })
    expect(state.type === 'failed' && state.message).toContain('저장 공간')
    expect(colorOf(session)).toBe('#abcdef')
    documents.save = save
    expect(await session.flush()).toBe(true)
    expect(session.getSnapshot().save.type).toBe('saved')
  })
})

describe('다른 탭과의 충돌', () => {
  const conflict = async () => {
    const mine = await start()
    const { id } = mine.getSnapshot()
    const theirs = (await LocalHomeSession.open(tab(name), id))!
    paint(theirs, '#aaaaaa')
    await theirs.flush()
    paint(mine, '#bbbbbb')
    expect(await mine.flush()).toBe(false)
    expect(mine.getSnapshot().save).toEqual({ type: 'conflict', other: 'changed' })
    return { mine, id }
  }
  const stored = async (id: string) => (await LocalHomeSession.open(tab(name), id))?.getSnapshot()

  it('고르기 전에는 덮어쓰지 않고, 이어서 편집해도 잃지 않는다', async () => {
    const { mine, id } = await conflict()
    paint(mine, '#cccccc')
    expect(await mine.flush()).toBe(false)
    expect((await stored(id))!.scene.rooms['room-living']!.floorColor).toBe('#aaaaaa')
    expect(colorOf(mine)).toBe('#cccccc')
  })

  it('내 편집으로 덮어쓸 수 있다', async () => {
    const { mine, id } = await conflict()
    expect(await mine.overwrite()).toBe(true)
    expect((await stored(id))!.scene.rooms['room-living']!.floorColor).toBe('#bbbbbb')
    paint(mine, '#dddddd')
    expect(await mine.flush()).toBe(true)
  })

  it('내 편집을 새 집으로 남기면 둘 다 남는다', async () => {
    const { mine, id } = await conflict()
    expect(await mine.keepAsCopy()).toBe(true)
    expect(mine.getSnapshot()).toMatchObject({ title: '우리 집 (사본)' })
    expect(mine.getSnapshot().id).not.toBe(id)
    expect((await stored(id))!.scene.rooms['room-living']!.floorColor).toBe('#aaaaaa')
    expect((await stored(mine.getSnapshot().id))!.scene.rooms['room-living']!.floorColor).toBe('#bbbbbb')
  })

  it('다른 탭에서 지운 집이면 지워졌다고 알리고 다시 만들 수 있다', async () => {
    const mine = await start()
    const { id } = mine.getSnapshot()
    await tab(name).delete(documentName(id))
    paint(mine, '#bbbbbb')
    await mine.flush()
    expect(mine.getSnapshot().save).toEqual({ type: 'conflict', other: 'deleted' })
    expect(await mine.overwrite()).toBe(true)
    expect(await stored(id)).toBeDefined()
  })
})

describe('집 목록', () => {
  it('이름을 바꾸고, 읽을 수 없는 집도 지울 수 있게 목록에 남긴다', async () => {
    const session = await start()
    const { id } = session.getSnapshot()
    await renameHome(documents, id, '  새 이름  ')
    await documents.save(documentName('broken'), { format: 1, title: '깨짐', scene: {} }, null)
    const homes = await listHomes(documents)
    expect(homes.find((h) => h.id === id)!.home).toEqual({ title: '새 이름', rooms: 9 })
    expect(homes.find((h) => h.id === 'broken')!.home).toBeNull()
    await expect(LocalHomeSession.open(documents, 'broken')).rejects.toThrow('손상')
    expect(await LocalHomeSession.open(documents, 'none')).toBeNull()
  })

  it('층이 없거나 더 새로운 형식이면 열지 않는다', () => {
    const blank = toDocument({ title: '집', scene: blankScene() })
    expect(parseHome(blank).title).toBe('집')
    expect(() => parseHome({ ...blank, scene: { ...blank.scene, levels: {} } })).toThrow('층')
    expect(() => parseHome({ ...blank, format: FORMAT + 1 })).toThrow('새로운 버전')
    expect(() => parseHome({ ...blank, scene: { ...blank.scene, schemaVersion: 3 } })).toThrow('새로운 버전')
    expect(() => parseHome({ ...blank, scene: { ...blank.scene, schemaVersion: 'x' } })).toThrow('손상')
    expect(() => parseHome(null)).toThrow()
  })

  it('같은 이름에는 번호를 붙인다', () => {
    expect(uniqueTitle('우리 집', [])).toBe('우리 집')
    expect(uniqueTitle('우리 집', ['우리 집', '우리 집 2'])).toBe('우리 집 3')
  })
})

describe('떠난 집과 늦게 끝난 일', () => {
  it('닫은 뒤에는 편집, 되돌리기, 이름 바꾸기, 저장이 모두 일어나지 않는다', async () => {
    const session = await start()
    paint(session, '#111111')
    await session.flush()
    const before = session.getSnapshot()
    const stored = await documents.load(documentName(before.id))
    session.dispose()
    paint(session, '#222222')
    session.undo()
    session.rename('다른 이름')
    await session.flush()
    expect(session.getSnapshot()).toBe(before)
    expect(await documents.load(documentName(before.id))).toEqual(stored)
    // 같은 집을 다시 연 세션은 충돌 없이 저장한다.
    const again = (await LocalHomeSession.open(documents, before.id))!
    paint(again, '#333333')
    expect(await again.flush()).toBe(true)
  })

  it('맡은 일이 끝나거나 실패할 때까지 busy다', async () => {
    const session = await start()
    let finish = (_: number) => {}
    const held = session.hold(() => new Promise<number>((resolve) => { finish = resolve }))
    const failed = session.hold(() => Promise.reject(new Error('x')))
    await expect(failed).rejects.toThrow('x')
    expect(session.busy).toBe(true)
    finish(3)
    expect(await held).toBe(3)
    expect(session.busy).toBe(false)
  })

  it('이름이 가장 긴 집도 사본과 구분된다', async () => {
    const session = LocalHomeSession.create(documents, { title: '가'.repeat(60), scene: homeScene })
    await session.keepAsCopy()
    expect(session.getSnapshot().title).toBe(`${'가'.repeat(55)} (사본)`)
  })
})

describe('집 목록', () => {
  const info = { revision: 'r', updatedAt: 1 }
  const store = (broken: unknown): DocumentStore => ({
    ...documents,
    list: async () => [{ name: 'home:good', ...info }, { name: 'home:bad', ...info }],
    load: async (n) => {
      if (n === 'home:bad') throw broken
      return { name: n, ...info, data: toDocument({ title: '멀쩡한 집', scene: homeScene }) }
    },
  })

  it('본문이 깨진 집만 열 수 없는 집으로 남는다', async () => {
    const list = await listHomes(store(new PlatformError('STORAGE_FAILED', 'x', { cause: new SyntaxError('x') })))
    expect(list.map((h) => h.home?.title)).toEqual(['멀쩡한 집', undefined])
  })

  it('저장소를 읽지 못한 것이면 손상된 집으로 보이지 않고 실패한다', async () => {
    await expect(listHomes(store(new PlatformError('STORAGE_FAILED', 'x')))).rejects.toThrow()
  })
})

describe('가구 사본 정리', () => {
  it('이 기기의 집을 열 때 어느 배치도 쓰지 않는 사본을 뺀다. 편집 중에는 빼지 않는다', async () => {
    const version = boxVersion({ width: 500, depth: 500, height: 500 }, '상자')
    const session = await start()
    session.edit(placeFurniture(session.getSnapshot().scene, version, { id: 'c', levelId: 'level-1', position: { x: 1500, y: 1500, elevation: 0 }, rotation: 0 }), '놓기')
    session.edit([{ type: 'remove', kind: 'placements', id: 'c' }], '지우기')
    // 되돌리면 배치가 사본과 함께 돌아와야 하므로 편집 중에는 남긴다.
    expect(session.getSnapshot().scene.furnitureVersions[version.id]).toBeDefined()
    await session.flush()
    const reopened = (await LocalHomeSession.open(documents, session.getSnapshot().id))!
    expect(reopened.getSnapshot().scene.furnitureVersions).toEqual({})
  })
})
