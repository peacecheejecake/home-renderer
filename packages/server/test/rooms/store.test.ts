import { COLLAB_LIMITS, type Confirm, type LogEntry, type Reject } from '@home-renderer/collab'
import { applyChanges, emptyScene, type Change, type Scene } from '@home-renderer/scene-core'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createRoomStores, RoomConflictError, type RoomStores } from '../../src/rooms/store.ts'
import { createSqliteStore, type SqliteStore } from '../../src/sqlite-store.ts'
import { smallScene, thickness } from './helpers.ts'

let store: SqliteStore
let rooms: RoomStores
let spaces: string[]

beforeEach(async () => {
  store = createSqliteStore(':memory:')
  rooms = createRoomStores(store.db, { now: () => 1000 })
  const user = await store.upsertUser({ provider: 'fake', subject: 'u', email: null, name: 'u' }, 0)
  spaces = [
    (await store.createSpace({ name: 'a', ownerId: user.id, now: 0 })).id,
    (await store.createSpace({ name: 'b', ownerId: user.id, now: 0 })).id,
  ]
})
afterEach(async () => {
  await store.close()
})

function entry(scene: Scene, seq: number, changes: Change[], epoch = 1, opNo = seq): { scene: Scene; entry: LogEntry } {
  const confirm: Confirm = {
    type: 'confirm', seq, clientId: 'tab', opNo, batchId: `b${seq}`, userId: 'u', actor: { type: 'user' }, kind: 'edit', label: '',
    changes, notes: [], conflicts: [],
  }
  return { scene: applyChanges(scene, changes), entry: { epoch, confirm, before: emptyScene(), at: 1 } }
}

describe('방 저장소', () => {
  it('작업본은 공간마다 따로이고, 처음 만들기는 한 번만 된다', async () => {
    const [a, b] = spaces.map((s) => rooms.forSpace(s!))
    expect(await a!.create('main', smallScene())).toBe(true)
    expect(await a!.create('main', emptyScene())).toBe(false)
    expect(await b!.load('main')).toBeNull()
    expect(await a!.load('main')).toEqual({ scene: smallScene(), seq: 0, epoch: 1, lastOpNo: {} })
  })

  it('확정은 바뀐 요소만 쓰고, 번호나 세대가 맞지 않으면 아무것도 쓰지 않는다', async () => {
    const a = rooms.forSpace(spaces[0]!)
    await a.create('main', smallScene())
    await a.claimClient('main', 'tab', 'u')
    const first = entry(smallScene(), 1, [thickness('w1', 150) as Change])
    await a.confirm('main', first)
    const removed = entry(first.scene, 2, [{ type: 'remove', kind: 'walls', id: 'w1' }])
    await expect(a.confirm('main', { ...removed, entry: { ...removed.entry, confirm: { ...removed.entry.confirm, seq: 3 } } }))
      .rejects.toBeInstanceOf(RoomConflictError)
    await expect(a.confirm('main', { ...removed, entry: { ...removed.entry, epoch: 2 } })).rejects.toBeInstanceOf(RoomConflictError)
    expect((await a.load('main'))!.scene.walls.w1!.thickness).toBe(150)
    await a.confirm('main', removed)
    const state = (await a.load('main'))!
    expect(state).toMatchObject({ seq: 2, lastOpNo: { tab: 2 } })
    expect(state.scene).toEqual(removed.scene)
    expect((await a.since('main', 1, 0))!.map((e) => e.confirm.seq)).toEqual([1, 2])
    expect(await a.since('main', 2, 0)).toBeNull()
  })

  it('기록을 지우면 그보다 앞에서 이을 수 없다', async () => {
    const a = rooms.forSpace(spaces[0]!)
    await a.create('main', smallScene())
    let scene = smallScene()
    for (let seq = 1; seq <= 5; seq++) {
      const e = entry(scene, seq, [thickness('w1', 100 + seq) as Change], 1, 0)
      await a.confirm('main', e)
      scene = e.scene
    }
    await a.trim('main', 3)
    expect(await a.since('main', 1, 2)).toBeNull()
    expect((await a.since('main', 1, 3))!.map((e) => e.confirm.seq)).toEqual([4, 5])
    expect(await a.since('main', 1, 6)).toBeNull()
    expect(await a.logRange('main')).toEqual({ floor: 3, seq: 5, count: 2, autoCommitBranch: null, cause: null })
  })

  it('reset은 세대를 올리고 기록과 거절을 비우며 lastOpNo는 남긴다', async () => {
    const a = rooms.forSpace(spaces[0]!)
    await a.create('main', smallScene())
    await a.claimClient('main', 'tab', 'u')
    await a.confirm('main', entry(smallScene(), 1, [thickness('w1', 150) as Change]))
    const reject: Reject = { type: 'reject', clientId: 'tab', opNo: 2, batchId: 'x', rejection: { code: 'GONE', index: 0, reason: '' } }
    await a.reject('main', 1, reject)
    await expect(a.reset('main', { scene: emptyScene(), seq: 1, epoch: 1 })).rejects.toBeInstanceOf(RoomConflictError)
    await a.reset('main', { scene: emptyScene(), seq: 1, epoch: 2 })
    expect(await a.load('main')).toEqual({ scene: emptyScene(), seq: 1, epoch: 2, lastOpNo: { tab: 2 } })
    expect(await a.rejects('main', 'tab')).toEqual([])
    expect(await a.since('main', 2, 1)).toEqual([])
    await expect(a.reject('main', 1, reject)).rejects.toBeInstanceOf(RoomConflictError)
  })

  it('reset의 원인을 남기고 다음 reset이 덮어쓰며, 모르는 값은 원인 모름으로 읽는다(M5-8 후속)', async () => {
    const a = rooms.forSpace(spaces[0]!)
    await a.create('main', smallScene())
    await a.reset('main', { scene: emptyScene(), seq: 0, epoch: 2, cause: 'merge' })
    expect(await a.logRange('main')).toMatchObject({ autoCommitBranch: null, cause: 'merge' })
    await a.reset('main', { scene: emptyScene(), seq: 0, epoch: 3, autoCommitBranch: 'auto' })
    expect(await a.logRange('main')).toMatchObject({ autoCommitBranch: 'auto', cause: null })
    store.db.prepare("UPDATE room_branches SET reset_cause = 'future-cause' WHERE space_id = ?").run(spaces[0]!)
    expect(await a.logRange('main')).toMatchObject({ cause: null })
  })

  it('최근 거절은 정해진 수만 남기고, 클라이언트 id는 처음 쓴 사용자의 것이다', async () => {
    const a = rooms.forSpace(spaces[0]!)
    await a.create('main', smallScene())
    expect(await a.claimClient('main', 'tab', 'u')).toBe(true)
    expect(await a.claimClient('main', 'tab', 'other')).toBe(false)
    expect(await a.claimClient('main', 'tab', 'u')).toBe(true)
    for (let opNo = 1; opNo <= COLLAB_LIMITS.recentRejects + 10; opNo++) {
      await a.reject('main', 1, { type: 'reject', clientId: 'tab', opNo, batchId: `b${opNo}`, rejection: { code: 'GONE', index: 0, reason: '' } })
    }
    const rejects = await a.rejects('main', 'tab')
    expect(rejects).toHaveLength(COLLAB_LIMITS.recentRejects)
    expect(rejects[0]!.opNo).toBe(11)
    expect((await a.load('main'))!.lastOpNo.tab).toBe(COLLAB_LIMITS.recentRejects + 10)
    // 다른 공간의 같은 브랜치·클라이언트 id는 별개다.
    const b = rooms.forSpace(spaces[1]!)
    await b.create('main', smallScene())
    expect(await b.claimClient('main', 'tab', 'other')).toBe(true)
  })

  it('두 공간의 main은 작업본, 기록, 클라이언트, 거절, 지우기, reset이 섞이지 않는다', async () => {
    const [a, b] = spaces.map((s) => rooms.forSpace(s!))
    for (const r of [a!, b!]) {
      await r.create('main', smallScene())
      await r.claimClient('main', 'tab', 'u')
    }
    let sceneA = smallScene()
    for (let seq = 1; seq <= 4; seq++) {
      const e = entry(sceneA, seq, [thickness('w1', 100 + seq) as Change])
      await a!.confirm('main', e)
      sceneA = e.scene
    }
    const eb = entry(smallScene(), 1, [thickness('w1', 900) as Change])
    await b!.confirm('main', eb)
    await b!.reject('main', 1, { type: 'reject', clientId: 'tab', opNo: 7, batchId: 'x', rejection: { code: 'GONE', index: 0, reason: '' } })
    await a!.trim('main', 2)

    expect(await b!.load('main')).toEqual({ scene: eb.scene, seq: 1, epoch: 1, lastOpNo: { tab: 7 } })
    expect((await a!.load('main'))!.lastOpNo).toEqual({ tab: 4 })
    expect((await b!.since('main', 1, 0))!.map((e) => e.confirm.batchId)).toEqual(['b1'])
    expect((await b!.confirmsSince('main', 1, 0, { count: 10, bytes: 1e6 }))!.map((c) => c.seq)).toEqual([1])
    expect(await b!.logRange('main')).toMatchObject({ floor: 0, seq: 1, count: 1 })
    expect(await a!.logRange('main')).toMatchObject({ floor: 2, seq: 4, count: 2 })
    expect(await a!.rejects('main', 'tab')).toEqual([])

    await a!.reset('main', { scene: emptyScene(), seq: 4, epoch: 2 })
    expect(await b!.rejects('main', 'tab')).toHaveLength(1)
    expect((await b!.load('main'))!.scene).toEqual(eb.scene)
    expect((await b!.since('main', 1, 0))!.length).toBe(1)
  })

  it('크기로 기록을 지울 때 다른 공간의 기록 크기를 세지 않는다', async () => {
    const [a, b] = spaces.map((s) => rooms.forSpace(s!))
    for (const r of [a!, b!]) await r.create('main', smallScene())
    let sceneB = smallScene()
    for (let seq = 1; seq <= 2; seq++) {
      const e = entry(sceneB, seq, [thickness('w1', 500 + seq) as Change])
      await b!.confirm('main', e)
      sceneB = e.scene
    }
    let sceneA = smallScene()
    for (let seq = 1; seq <= 4; seq++) {
      const e = entry(sceneA, seq, [thickness('w1', 100 + seq) as Change])
      await a!.confirm('main', e)
      sceneA = e.scene
    }
    const { total } = store.db.prepare('SELECT SUM(bytes) AS total FROM room_log WHERE space_id = ?').get(spaces[1]!) as { total: number }
    await b!.trimToBytes('main', total)
    expect(await b!.logRange('main')).toMatchObject({ floor: 0, seq: 2, count: 2 })
    expect(await a!.logRange('main')).toMatchObject({ floor: 0, seq: 4, count: 4 })
  })

  it('이어 줄 기록이 개수나 크기 한도를 넘으면 읽지 않고 null이며, 크기 한도로 기록을 지운다', async () => {
    const a = rooms.forSpace(spaces[0]!)
    await a.create('main', smallScene())
    let scene = smallScene()
    for (let seq = 1; seq <= 10; seq++) {
      const e = entry(scene, seq, [thickness('w1', 100 + seq) as Change], 1, 0)
      await a.confirm('main', e)
      scene = e.scene
    }
    const one = (store.db.prepare('SELECT bytes FROM room_log WHERE seq = 1').get() as { bytes: number }).bytes
    expect((await a.confirmsSince('main', 1, 5, { count: 5, bytes: one * 5 + 10 }))!.map((c) => c.seq)).toEqual([6, 7, 8, 9, 10])
    expect(await a.confirmsSince('main', 1, 5, { count: 4, bytes: 1e9 })).toBeNull()
    expect(await a.confirmsSince('main', 1, 5, { count: 100, bytes: one * 3 })).toBeNull()
    await a.trimToBytes('main', one * 3 + 10)
    expect(await a.logRange('main')).toMatchObject({ floor: 7, seq: 10, count: 3 })
    await a.trimToBytes('main', 1)
    expect(await a.logRange('main')).toMatchObject({ floor: 9, seq: 10, count: 1 })
  })

  it('drop은 작업본과 기록을 모두 지운다', async () => {
    const a = rooms.forSpace(spaces[0]!)
    await a.create('feature', smallScene())
    await a.confirm('feature', entry(smallScene(), 1, [thickness('w1', 150) as Change], 1, 0))
    expect(await a.drop('feature')).toBe(true)
    expect(await a.load('feature')).toBeNull()
    expect(store.db.prepare('SELECT COUNT(*) AS n FROM room_log').get()).toEqual({ n: 0 })
    expect(store.db.prepare('SELECT COUNT(*) AS n FROM room_entities').get()).toEqual({ n: 0 })
  })

  it('공간을 지우면 방의 표도 함께 지운다', async () => {
    const a = rooms.forSpace(spaces[0]!)
    await a.create('main', smallScene())
    store.db.prepare('DELETE FROM spaces WHERE id = ?').run(spaces[0]!)
    expect(store.db.prepare('SELECT COUNT(*) AS n FROM room_entities').get()).toEqual({ n: 0 })
  })
})
