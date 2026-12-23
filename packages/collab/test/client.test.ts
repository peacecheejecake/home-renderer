import { addEntity, applyChanges, moveCorner, removeEntity, updateEntity, type Scene } from '@home-renderer/scene-core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { describe, expect, it } from 'vitest'
import { CollabStorageError, PROTOCOL_VERSION, type StrandedExport } from '../src/index.ts'
import { ROOM, world, type Tab } from './helpers.ts'

const L = 'level-1'
const rename = (scene: Scene | null, name: string, id = 'room-living') => updateEntity(scene!, 'rooms', id, { name })
const nameOf = (scene: Scene | null, id = 'room-living') => scene!.rooms[id]?.name
const edit = (tab: Tab, name: string, id = 'room-living') => {
  const result = tab.client.submit({ label: '이름', changes: rename(tab.client.view(), name, id) })
  if (!result.ok) throw new Error(result.reason)
  return result.batchId
}

describe('확정과 거절 (기준 1)', () => {
  it('내 편집은 바로 보이고, 확정 뒤 화면이 서버와 같다', async () => {
    const w = world()
    const a = await w.browser().open()
    await w.run()
    expect(a.client.state).toMatchObject({ status: 'online', ready: true, canEdit: true })
    const id = edit(a, '큰 거실')
    expect(nameOf(a.client.view())).toBe('큰 거실')
    expect(nameOf(a.client.confirmed())).not.toBe('큰 거실')
    expect(a.client.state.pending).toBe(1)
    await w.run()
    expect(a.client.state.pending).toBe(0)
    expect(a.client.view()).toEqual(w.room.scene)
    expect(a.of('confirmed').map((e) => e.batch.id)).toEqual([id])
  })

  it('서버가 만든 병합 묶음은 모든 탭에 serverBatch로 알린다. 사람의 묶음과 이름이 server:로 시작하지 않는 서버 묶음은 알리지 않는다(M5-8)', async () => {
    const w = world()
    const [a, b] = [await w.browser().open(), await w.browser().open()]
    await w.run()
    edit(b, '사람이 바꾼 이름')
    await w.run()
    expect(w.room.runServer('정리', rename(w.room.scene, '정리한 이름', 'room-bedroom'))).toBe(true)
    await w.run()
    expect(w.room.runMerge('user-7', '병합: 거실 안', rename(w.room.scene, '병합한 이름'))).toBe(true)
    await w.run()
    for (const tab of [a, b]) {
      expect(nameOf(tab.client.view())).toBe('병합한 이름')
      expect(tab.of('serverBatch')).toEqual([{ type: 'serverBatch', seq: w.room.seq, clientId: 'server:merge', userId: 'user-7', label: '병합: 거실 안' }])
    }
    // 끊긴 사이의 병합은 다시 연결해 따라잡을 때 알린다.
    a.offline()
    await w.run()
    w.room.runMerge('user-7', '병합: 다른 안', rename(w.room.scene, '두 번째 병합'))
    a.online()
    await w.run(3000)
    expect(a.of('serverBatch').map((e) => e.label)).toEqual(['병합: 거실 안', '병합: 다른 안'])
  })

  it('거절된 편집은 화면에서 사라지고 이유를 알린다', async () => {
    const w = world()
    const browser = w.browser()
    const [a, b] = [await browser.open(), await browser.open()]
    await w.run()
    a.offline()
    await w.run()
    // a가 끊긴 사이 b가 방을 지운다. a의 이름 바꾸기는 지워진 요소를 고치므로 묶음째 거절된다(삭제가 이긴다).
    b.client.submit({ label: '방 지우기', changes: removeEntity(b.client.view()!, 'rooms', 'room-living') })
    await w.run()
    const id = edit(a, '사라질 이름')
    expect(nameOf(a.client.view())).toBe('사라질 이름')
    a.online()
    await w.run(3000)
    expect(a.of('rejected')).toEqual([expect.objectContaining({ batch: expect.objectContaining({ id }), rejection: expect.objectContaining({ code: 'GONE' }) })])
    expect(a.client.view()).toEqual(w.room.scene)
    expect(a.client.state.pending).toBe(0)
  })

  it('끊긴 사이 거절된 편집은 다시 연결한 뒤 재연결 응답의 거절 목록으로 이유를 알린다', async () => {
    const w = world({ net: { delay: () => 50, serverNoticeDelay: () => 200 } })
    const [a, b] = [await w.browser().open(), await w.browser().open()]
    await w.run()
    b.client.submit({ label: '방 지우기', changes: removeEntity(b.client.view()!, 'rooms', 'room-living') })
    await w.run(10)
    // a는 아직 지운 것을 모르고 이름을 바꾼다. 서버에 닿아 거절되지만 그 전에 끊겨 거절을 받지 못한다.
    const id = edit(a, '늦은 이름')
    await w.run(10)
    a.offline()
    await w.run(500)
    expect(w.room.rejectedBatches.get(id)).toBe('GONE')
    expect(a.of('rejected')).toEqual([])
    a.online()
    await w.run(3000)
    expect(a.of('rejected')).toEqual([expect.objectContaining({ batch: expect.objectContaining({ id }), rejection: expect.objectContaining({ code: 'GONE' }) })])
    expect(a.of('settled')).toEqual([])
    expect(a.client.view()).toEqual(w.room.scene)
  })

  it('다른 사람의 확정이 내가 그사이 고친 요소와 겹치면 알린다', async () => {
    const w = world()
    const [a, b] = [await w.browser().open(), await w.browser().open()]
    await w.run()
    edit(a, 'A')
    edit(b, 'B')
    await w.run()
    const conflicts = [...a.of('conflict'), ...a.of('confirmed').flatMap((e) => e.conflicts), ...b.of('conflict'), ...b.of('confirmed').flatMap((e) => e.conflicts)]
    expect(conflicts.length).toBeGreaterThanOrEqual(2)
    expect(a.client.view()).toEqual(b.client.view())
  })
})

describe('끊김과 새로고침 (기준 2, 3)', () => {
  it('끊긴 동안 편집하고 새로고침해도 변경이 보이고, 다시 연결되면 한 번만 적용된다', async () => {
    const w = world()
    const browser = w.browser()
    const a = await browser.open()
    await w.run(3000) // 확정 장면이 저장소에 저장된다
    a.offline()
    await w.run()
    const id = edit(a, '끊긴 동안')
    await a.close()
    const seq = w.room.seq
    // 새로고침한 탭도 끊겨 있다. 저장된 장면과 대기 묶음으로 보여준다.
    const reloaded = await browser.open({ endpoint: { online: false } })
    await w.run()
    expect(reloaded.client.clientId).not.toBe(a.client.clientId)
    expect(reloaded.client.state).toMatchObject({ status: 'offline', ready: true, pending: 1, adopted: [a.client.clientId] })
    expect(nameOf(reloaded.client.view())).toBe('끊긴 동안')
    reloaded.online()
    await w.run(3000)
    expect(w.room.seq).toBe(seq + 1)
    expect(w.room.confirmedBatches.get(id)).toBe(1)
    expect(nameOf(w.room.scene)).toBe('끊긴 동안')
    expect(reloaded.client.state).toMatchObject({ pending: 0, adopted: [] })
    expect(await browser.store.clients(ROOM)).not.toContain(a.client.clientId)
  })

  it('확정 응답만 잃어도 다시 연결하면 두 번 적용되지 않는다', async () => {
    const w = world({ net: { delay: () => 50 } })
    const a = await w.browser().open()
    await w.run()
    const id = edit(a, '응답 잃음')
    await w.run(60) // 서버에는 닿았고 확정은 오는 중이다
    expect(w.room.confirmedBatches.get(id)).toBe(1)
    a.offline()
    a.online()
    await w.run(3000)
    expect(w.room.confirmedBatches.get(id)).toBe(1)
    expect(a.client.state.pending).toBe(0)
    expect(a.client.view()).toEqual(w.room.scene)
  })

  it('오래 끊겨 서버 기록이 지워졌으면 장면 전체를 받고, 응답을 받지 못한 묶음은 처리됨으로 알린다', async () => {
    const w = world({ net: { delay: () => 50 } })
    const [a, b] = [await w.browser().open(), await w.browser().open()]
    await w.run()
    const id = edit(a, '처리됨')
    await w.run(60)
    a.offline()
    for (let i = 0; i < 5; i++) { edit(b, `b${i}`, 'room-bedroom'); await w.run() }
    w.room.trim(0)
    const before = a.of('snapshot').length
    a.online()
    await w.run(3000)
    expect(a.of('snapshot')).toHaveLength(before + 1)
    expect(a.of('settled').flatMap((e) => e.batches.map((x) => x.id))).toEqual([id])
    expect(w.room.confirmedBatches.get(id)).toBe(1)
    expect(a.client.view()).toEqual(w.room.scene)
  })

  it('서버가 재시작해도 기다리던 묶음을 다시 보내 복구한다', async () => {
    const w = world({ net: { delay: () => 30 } })
    const a = await w.browser().open()
    await w.run()
    const ids = [edit(a, '하나'), edit(a, '둘', 'room-bedroom')]
    w.room.restart()
    w.net.dropAll()
    await w.run(5000)
    expect(a.client.state).toMatchObject({ status: 'online', pending: 0 })
    for (const id of ids) expect(w.room.confirmedBatches.get(id)).toBe(1)
    expect(a.client.view()).toEqual(w.room.scene)
  })

  it('확정 번호의 빈틈이 gapTimeoutMs 넘게 채워지지 않으면 다시 연결해 맞춘다', async () => {
    let drop = true
    const w = world({ net: { dropServerMessage: (m) => drop && m.type === 'confirm' && m.seq === 1 && (drop = false, true) } })
    const [a, b] = [await w.browser().open(), await w.browser().open()]
    await w.run()
    edit(b, '첫째')
    await w.run(100)
    edit(b, '둘째', 'room-bedroom')
    await w.run(100)
    // 둘 중 하나의 연결만 seq 1을 잃었다.
    const lagging = [a, b].find((t) => t.client.state.seq === 0)!
    expect(lagging).toBeDefined()
    await w.run(4000)
    expect(lagging.client.state.seq).toBe(0)
    await w.run(2000)
    expect(lagging.client.state.seq).toBe(2)
    expect(lagging.client.view()).toEqual(w.room.scene)
  })

  it('보낸 묶음에 ackTimeoutMs 동안 응답이 없으면 다시 연결한다', async () => {
    // tick이 먼저 빈틈을 알리지 않게 방의 tick을 끈다(tick은 tick.test.ts).
    const w = world({ room: { tickMs: 1e9 }, net: { dropServerMessage: (m) => m.type === 'confirm' && m.clientId === 'tab1' && m.seq === 1 } })
    const a = await w.browser().open()
    await w.run()
    edit(a, '응답 없음')
    await w.run(15_000)
    expect(a.client.state.pending).toBe(1)
    await w.run(10_000)
    expect(a.client.state.pending).toBe(0)
    expect(a.client.view()).toEqual(w.room.scene)
  })
})

describe('탭 사이 (기준 4)', () => {
  it('두 탭의 대기 묶음과 실행 취소가 섞이지 않는다', async () => {
    const w = world()
    const browser = w.browser()
    const [a, b] = [await browser.open(), await browser.open()]
    await w.run()
    edit(a, 'A의 이름')
    edit(b, 'B의 침실', 'room-bedroom')
    await w.run()
    expect(a.client.undo().ok).toBe(true)
    await w.run()
    expect(nameOf(w.room.scene)).toBe(homeScene.rooms['room-living']!.name)
    expect(nameOf(w.room.scene, 'room-bedroom')).toBe('B의 침실')
    expect(a.client.undo()).toEqual({ ok: false, reason: 'nothing' })
    expect(b.client.state.canUndo).toBe(true)
  })

  it('닫힌 탭의 대기 묶음은 다른 탭 하나만 이어받아 한 번 보낸다', async () => {
    const w = world()
    const browser = w.browser()
    const tabs = [await browser.open(), await browser.open(), await browser.open()]
    await w.run()
    for (const t of tabs) t.offline()
    await w.run()
    const id = edit(tabs[0]!, '닫힌 탭')
    await tabs[0]!.close()
    await w.run()
    const adopters = tabs.slice(1).filter((t) => t.client.state.adopted.includes(tabs[0]!.client.clientId))
    expect(adopters).toHaveLength(1)
    expect(nameOf(adopters[0]!.client.view())).toBe('닫힌 탭')
    // 이어받은 탭이 끊겨 있는 동안 다른 탭이 새로 열려도 이어받지 못한다.
    const late = await browser.open({ endpoint: { online: false } })
    await w.run()
    expect(late.client.state.adopted).toEqual([])
    for (const t of tabs.slice(1)) t.online()
    await w.run(3000)
    expect(w.room.confirmedBatches.get(id)).toBe(1)
    expect(adopters[0]!.client.state.adopted).toEqual([])
    expect(adopters[0]!.of('confirmed').map((e) => e.batch.id)).toContain(id)
  })

  it('이어받은 묶음이 처리될 때까지 이 탭의 새 묶음을 보내지 않는다(그 위에서 만든 편집이라서)', async () => {
    const w = world()
    const browser = w.browser()
    const [a, b] = [await browser.open(), await browser.open()]
    await w.run()
    a.offline(); b.offline()
    await w.run()
    const wall = { id: 'nw', levelId: L, start: { x: 100, y: 1000 }, end: { x: 2000, y: 1000 }, thickness: 100 }
    a.client.submit({ label: '벽', changes: addEntity(a.client.view()!, 'walls', wall) })
    await a.close()
    await w.run()
    expect(b.client.view()!.walls.nw).toBeDefined()
    // 이어받은 벽 위에 문을 단다. 서버가 벽보다 문을 먼저 받으면 거절된다.
    const door = { id: 'od', position: { wallId: 'nw', x: 1000, y: 1000 }, kind: 'door' as const, width: 700, height: 2000, sillHeight: 0 }
    b.client.submit({ label: '문', changes: addEntity(b.client.view()!, 'openings', door) })
    b.online()
    await w.run(3000)
    expect(b.of('rejected')).toEqual([])
    expect(w.room.scene.openings.od).toBeDefined()
  })
})

describe('실행 취소 (기준 5)', () => {
  it('남이 그사이 고친 필드는 건너뛰고 알리며, 다시 실행한다', async () => {
    const w = world()
    const [a, b] = [await w.browser().open(), await w.browser().open()]
    await w.run()
    a.client.submit({ label: '방', changes: updateEntity(a.client.view()!, 'rooms', 'room-living', { name: '내 이름', wallColor: '#ffffff' }) })
    await w.run()
    edit(b, '남의 이름')
    await w.run()
    expect(a.client.undo().ok).toBe(true)
    await w.run()
    expect(w.room.scene.rooms['room-living']).toMatchObject({ name: '남의 이름' })
    expect(w.room.scene.rooms['room-living']!.wallColor).toBeUndefined()
    expect(a.of('confirmed').at(-1)!.notes).toEqual([expect.objectContaining({ code: 'CHANGED', fields: ['name'] })])
    expect(a.client.redo().ok).toBe(true)
    await w.run()
    expect(w.room.scene.rooms['room-living']).toMatchObject({ name: '남의 이름', wallColor: '#ffffff' })
  })

  it('남이 끝을 옮긴 벽은 되돌리지 않고 거절을 알린다', async () => {
    const w = world()
    const [a, b] = [await w.browser().open(), await w.browser().open()]
    await w.run()
    a.client.submit({ label: '모서리', changes: moveCorner(a.client.view()!, L, { x: 7500, y: 2030 }, { x: 7600, y: 2030 }) })
    await w.run()
    b.client.submit({ label: '모서리', changes: moveCorner(b.client.view()!, L, { x: 7600, y: 2030 }, { x: 7600, y: 1900 }) })
    await w.run()
    const walls = w.room.scene.walls
    a.client.undo()
    await w.run()
    expect(a.of('rejected').at(-1)!.rejection.code).toBe('ENDPOINT_CHANGED')
    expect(w.room.scene.walls).toEqual(walls)
  })

  it('보내기 전의 편집은 실행 취소하면 빈 묶음으로 바뀌고, 다시 실행하면 되살아난다', async () => {
    const w = world()
    const a = await w.browser().open()
    await w.run()
    a.offline()
    await w.run()
    const id = edit(a, '취소할 이름')
    expect(a.client.undo()).toEqual({ ok: true, batchId: id, cancelled: true })
    expect(nameOf(a.client.view())).toBe(homeScene.rooms['room-living']!.name)
    expect(a.client.redo()).toEqual({ ok: true, batchId: id, cancelled: false })
    expect(nameOf(a.client.view())).toBe('취소할 이름')
    expect(a.client.undo().ok).toBe(true)
    a.online()
    await w.run(3000)
    expect(w.room.confirmedBatches.get(id)).toBe(1)
    expect(nameOf(w.room.scene)).toBe(homeScene.rooms['room-living']!.name)
    // 빈 묶음으로 보낸 뒤의 다시 실행은 원래 변경을 새 묶음으로 보낸다.
    expect(a.client.redo().ok).toBe(true)
    await w.run()
    expect(nameOf(w.room.scene)).toBe('취소할 이름')
  })

  it('실행 취소와 다시 실행은 확정 전에 바로 보인다', async () => {
    const w = world({ net: { delay: () => 50 } })
    const a = await w.browser().open()
    await w.run()
    const original = nameOf(a.client.view())
    edit(a, '되돌릴 이름')
    await w.run()
    expect(a.client.undo().ok).toBe(true)
    expect(a.client.state.pending).toBe(1)
    expect(nameOf(a.client.view())).toBe(original)
    await w.run()
    expect(a.client.redo().ok).toBe(true)
    expect(a.client.state.pending).toBe(1)
    expect(nameOf(a.client.view())).toBe('되돌릴 이름')
    await w.run()
    expect(a.client.view()).toEqual(w.room.scene)
  })

  it('새 편집을 하면 다시 실행 기록을 비운다', async () => {
    const w = world()
    const a = await w.browser().open()
    await w.run()
    edit(a, '하나')
    await w.run()
    a.client.undo()
    await w.run()
    expect(a.client.state.canRedo).toBe(true)
    edit(a, '둘', 'room-bedroom')
    expect(a.client.state.canRedo).toBe(false)
    expect(a.client.redo()).toEqual({ ok: false, reason: 'nothing' })
  })

  it('보냈지만 확정되지 않은 편집은 확정을 기다린다', async () => {
    const w = world({ net: { delay: () => 50 } })
    const a = await w.browser().open()
    await w.run()
    edit(a, '기다림')
    await w.run(10)
    expect(a.client.undo()).toEqual({ ok: false, reason: 'waiting' })
    await w.run()
    expect(a.client.undo().ok).toBe(true)
  })
})

describe('보낼 수 없게 된 묶음 (기준 6)', () => {
  it('끊긴 사이 되돌리기가 있었으면 묶음을 버리지 않고 파일 저장과 다른 브랜치로 옮기기를 준다', async () => {
    const w = world()
    const browser = w.browser()
    const a = await browser.open()
    await w.run()
    edit(a, '먼저 확정')
    await w.run()
    a.offline()
    await w.run()
    const id = edit(a, '되돌리기 전 편집')
    w.room.reset(homeScene, 'auto-1')
    a.online()
    await w.run(3000)
    expect(a.client.state).toMatchObject({ status: 'online', pending: 0, stranded: 1, canUndo: false })
    expect(a.client.view()).toEqual(w.room.scene)
    expect(a.of('stranded')).toEqual([expect.objectContaining({ reason: 'epoch' })])
    const [stranded] = a.client.stranded()
    expect(stranded).toMatchObject({ reason: 'epoch', canMove: true, batch: expect.objectContaining({ id }) })
    const file: StrandedExport = JSON.parse(JSON.stringify(a.client.exportStranded()))
    expect(file).toMatchObject({ format: 'home-renderer-unsent', room: ROOM, batches: [expect.objectContaining({ opNo: stranded!.opNo })] })

    // 다른 방(자동 커밋 브랜치)으로 옮긴다.
    const other = world({ scene: homeScene })
    const target = await other.browser().open()
    await other.run()
    expect(target.client.importBatches(file.batches.map((b) => b.batch))[0]!.ok).toBe(true)
    await other.run()
    expect(nameOf(other.room.scene)).toBe('되돌리기 전 편집')

    await a.client.discardStranded()
    await w.run(3000)
    expect(a.client.state.stranded).toBe(0)
    // 버린 묶음의 번호도 서버가 처리해 다음 편집이 막히지 않는다.
    const next = edit(a, '다음 편집')
    await w.run()
    expect(w.room.confirmedBatches.get(next)).toBe(1)
    expect(await browser.store.read(ROOM, a.client.clientId)).toMatchObject({ batches: [] })
  })

  it('접속 중에 되돌리기가 오면 보내지 않은 묶음을 stranded로 옮기고 자동 커밋 브랜치를 알려 준다', async () => {
    const w = world({ net: { delay: () => 50 } })
    const a = await w.browser().open()
    await w.run()
    edit(a, '오는 중')
    w.room.reset(homeScene, 'auto-7')
    await w.run(3000)
    expect(a.of('reset')).toEqual([expect.objectContaining({ autoCommitBranch: 'auto-7' })])
    expect(a.client.stranded()).toEqual([expect.objectContaining({ reason: 'epoch', autoCommitBranch: 'auto-7' })])
    expect(a.client.state.pending).toBe(0)
    expect(a.of('rejected')).toEqual([])
  })

  it('끊긴 사이 세대 때문에 거절된 묶음은 재연결 응답의 거절 목록으로 알고 stranded로 둔다', async () => {
    const w = world({ net: { delay: () => 50, serverNoticeDelay: () => 200 } })
    const a = await w.browser().open()
    await w.run()
    const id = edit(a, '되돌리기와 겹침')
    await w.run(10)
    a.offline()
    w.room.reset(homeScene, 'auto-1')
    await w.run(500)
    expect(w.room.rejectedBatches.get(id)).toBe('EPOCH')
    a.online()
    await w.run(3000)
    expect(a.client.stranded()).toEqual([expect.objectContaining({ reason: 'epoch', batch: expect.objectContaining({ id }) })])
    expect([...a.of('rejected'), ...a.of('settled')]).toEqual([])
  })

  it('끊긴 사이 되돌리기가 두 번 있어 거절 목록이 비었어도 이전 세대의 묶음을 처리됨으로 버리지 않는다', async () => {
    const w = world({ net: { delay: () => 50, serverNoticeDelay: () => 200 } })
    const a = await w.browser().open()
    await w.run()
    const id = edit(a, '두 번 되돌리기')
    await w.run(10)
    a.offline()
    w.room.reset(homeScene, 'auto-1')
    await w.run(100)
    w.room.reset(homeScene, 'auto-2')
    a.online()
    await w.run(3000)
    expect(w.room.confirmedBatches.get(id)).toBeUndefined()
    expect(a.of('settled')).toEqual([])
    expect(a.client.stranded()).toEqual([expect.objectContaining({ reason: 'epoch', batch: expect.objectContaining({ id }) })])
    // 번호는 서버가 이미 처리했으므로 버려도 다음 편집이 막히지 않는다.
    await a.client.discardStranded()
    const next = edit(a, '다음')
    await w.run()
    expect(w.room.confirmedBatches.get(next)).toBe(1)
  })

  it('이어받은 묶음도 이전 세대의 것이면 처리됨이 아니라 stranded가 된다', async () => {
    const w = world({ net: { delay: () => 50, serverNoticeDelay: () => 200 } })
    const browser = w.browser()
    const [a, b] = [await browser.open(), await browser.open()]
    await w.run()
    const id = edit(a, '닫힌 탭의 편집')
    await w.run(10)
    a.offline()
    b.offline()
    w.room.reset(homeScene, 'auto-1')
    await w.run(100)
    w.room.reset(homeScene, 'auto-2')
    await a.close()
    await w.run()
    expect(b.client.state.adopted).toEqual([a.client.clientId])
    b.online()
    await w.run(3000)
    expect(b.of('settled')).toEqual([])
    expect(b.client.stranded()).toEqual([expect.objectContaining({ reason: 'epoch', clientId: a.client.clientId, batch: expect.objectContaining({ id }) })])
  })

  it('끊긴 사이 세대 때문에 거절된 묶음에도 교체의 원인을 남긴다(M5-8 후속)', async () => {
    const w = world({ net: { delay: () => 50, serverNoticeDelay: () => 200 } })
    const a = await w.browser().open()
    await w.run()
    const id = edit(a, '병합과 겹침')
    await w.run(10)
    a.offline()
    w.room.reset(homeScene, undefined, 'merge')
    await w.run(500)
    expect(w.room.rejectedBatches.get(id)).toBe('EPOCH')
    a.online()
    await w.run(3000)
    expect(a.client.stranded()).toEqual([expect.objectContaining({ reason: 'epoch', cause: 'merge', batch: expect.objectContaining({ id }) })])
  })

  it('이어받은 묶음을 보내는 중에 교체가 와도 그 원인을 남긴다(M5-8 후속)', async () => {
    let closedTab = ''
    let resets = 0
    // 이어받은 묶음의 확정을 잃게 해, 이어받은 연결이 묶음을 쥔 채로 교체(reset)를 받게 한다.
    // 탭 자신의 연결이 받는 첫 reset도 잃게 해, 이어받은 연결의 reset이 먼저 묶음을 보낼 수 없음으로 두는 순서를 만든다.
    const w = world({
      net: {
        delay: () => 50,
        dropServerMessage: (m) => (m.type === 'confirm' && m.clientId === closedTab) || (m.type === 'reset' && ++resets === 1),
      },
    })
    const browser = w.browser()
    const [a, b] = [await browser.open(), await browser.open()]
    await w.run()
    a.offline()
    await w.run()
    closedTab = a.client.clientId
    const own = edit(a, '닫힌 탭의 편집')
    await a.close()
    await w.run(1000)
    expect(b.client.state.adopted).toEqual([closedTab])
    expect(w.room.confirmedBatches.get(own)).toBe(1)
    expect(b.client.stranded()).toEqual([])
    w.room.reset(homeScene, undefined, 'merge')
    await w.run(3000)
    expect(b.client.stranded()).toEqual([expect.objectContaining({ clientId: closedTab, reason: 'epoch', cause: 'merge', batch: expect.objectContaining({ id: own }) })])
  })

  it('권한이 회수되면 파일로만 저장하게 하고 편집을 막는다', async () => {
    const w = world()
    const a = await w.browser().open()
    await w.run()
    a.offline()
    await w.run()
    edit(a, '회수 전 편집')
    w.room.revoke()
    a.online()
    await w.run(3000)
    expect(a.client.state).toMatchObject({ status: 'forbidden', canEdit: false, stranded: 1, pending: 0 })
    expect(a.client.stranded()[0]).toMatchObject({ reason: 'forbidden', canMove: false })
    expect(a.client.submit({ label: 'x', changes: rename(a.client.view(), 'x') })).toEqual({ ok: false, reason: 'forbidden' })
  })

  it('닫힌 탭의 기록을 읽는 사이 권한이 회수되어도 이어받은 묶음을 파일로 꺼낼 수 있다(M3-18 무작위 시험에서 찾음)', async () => {
    const w = world()
    const browser = w.browser()
    const a = await browser.open()
    await w.run()
    a.offline()
    await w.run()
    const id = edit(a, '닫힌 탭의 편집')
    await w.run()
    // 닫힌 탭의 기록 읽기를 붙잡아 둔다. 그사이 새 탭에 회수(FORBIDDEN)가 닿는다.
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const read = browser.store.read.bind(browser.store)
    browser.store.read = async (room, clientId) => {
      if (clientId === a.client.clientId) await gate
      return read(room, clientId)
    }
    w.room.revoke()
    const b = await browser.open()
    await a.close()
    await w.run(3000)
    expect(b.client.state.status).toBe('forbidden')
    release()
    await w.run()
    expect(b.client.state).toMatchObject({ pending: 0, stranded: 1 })
    expect(b.client.stranded()).toEqual([expect.objectContaining({ reason: 'forbidden', clientId: a.client.clientId, batch: expect.objectContaining({ id }) })])
  })

  it('서버가 처리했다고 알린 묶음(settled)은 확정을 받기 전에 회수되면 대기에서 빠지고 저장소에서도 지운다(M3-18 무작위 시험에서 찾음)', async () => {
    let lost = ''
    // 닫힌 탭이 보낸 묶음의 확정을 잃게 해, 이어받은 탭이 '처리됨, 확정 기다림' 상태에 머물게 한다.
    const w = world({ net: { dropServerMessage: (m) => m.type === 'confirm' && m.batchId === lost } })
    const browser = w.browser()
    const [a, b] = [await browser.open(), await browser.open()]
    await w.run()
    lost = edit(a, '확정을 잃은 편집')
    await w.run(100)
    await a.close()
    await w.run(300)
    expect(b.client.state).toMatchObject({ pending: 1, adopted: [a.client.clientId] })
    expect(b.of('settled').flatMap((e) => e.batches.map((x) => x.id))).toEqual([lost])
    w.room.revoke()
    await w.run()
    expect(b.client.state).toMatchObject({ status: 'forbidden', pending: 0, stranded: 0, adopted: [] })
    expect(await browser.store.clients(ROOM)).not.toContain(a.client.clientId)
  })

  it('보낼 수 없는 묶음은 새로고침해도 남는다', async () => {
    const w = world()
    const browser = w.browser()
    const a = await browser.open()
    await w.run()
    a.offline()
    await w.run()
    edit(a, '남을 편집')
    w.room.reset(homeScene)
    a.online()
    await w.run(3000)
    expect(a.client.state.stranded).toBe(1)
    await a.close()
    const b = await browser.open()
    await w.run(3000)
    expect(b.client.stranded()).toEqual([expect.objectContaining({ reason: 'epoch', clientId: a.client.clientId })])
    await b.client.discardStranded()
    await w.run(3000)
    expect(await browser.store.clients(ROOM)).not.toContain(a.client.clientId)
  })
})

describe('앱 버전 (기준 7)', () => {
  it('버전이 맞지 않으면 편집을 막고 대기 묶음을 보존해, 새 버전의 탭이 이어받아 보낸다', async () => {
    const w = world()
    const browser = w.browser()
    const a = await browser.open()
    await w.run()
    a.offline()
    await w.run()
    const id = edit(a, '버전 전 편집')
    w.room.setProtocol(PROTOCOL_VERSION + 1)
    a.online()
    await w.run(3000)
    expect(a.client.state).toMatchObject({ status: 'outdated', canEdit: false, pending: 1 })
    expect(nameOf(a.client.view())).toBe('버전 전 편집')
    expect(a.client.undo()).toEqual({ ok: false, reason: 'outdated' })
    expect((await browser.store.read(ROOM, a.client.clientId)).batches.map((b) => b.batch.id)).toEqual([id])
    // 새로고침: 새 버전의 앱(여기서는 서버를 되돌려 흉내 낸다)
    await a.close()
    w.room.setProtocol(PROTOCOL_VERSION)
    const b = await browser.open()
    await w.run(3000)
    expect(w.room.confirmedBatches.get(id)).toBe(1)
  })
})

describe('저장 공간 (기준 8)', () => {
  it('저장에 실패하면 알리고, 다시 쓸 수 있으면 대기 묶음을 모두 저장한다', async () => {
    const w = world()
    const browser = w.browser()
    const a = await browser.open()
    await w.run()
    a.offline()
    await w.run()
    let full = true
    browser.store.failWrite = () => full && Object.assign(new Error('가득 참'), { name: 'QuotaExceededError' })
    edit(a, '저장 못함')
    await w.run()
    expect(a.client.state.storage).toBe('failed')
    expect(a.of('storage')).toEqual([expect.objectContaining({ ok: false, quota: true })])
    expect((await browser.store.read(ROOM, a.client.clientId)).batches).toEqual([])
    full = false
    await w.run(11_000)
    expect(a.client.state.storage).toBe('ok')
    expect((await browser.store.read(ROOM, a.client.clientId)).batches).toHaveLength(1)
    expect(new CollabStorageError('x', { cause: { name: 'QuotaExceededError' } }).quota).toBe(true)
  })
})

describe('저장소의 읽을 수 없는 줄', () => {
  it('다른 버전의 앱이 쓴 줄은 건너뛰고 알리며 지우지 않는다', async () => {
    const w = world()
    const browser = w.browser()
    browser.store.putRaw(ROOM, 'old-tab', 1, { format: 99, anything: true })
    const a = await browser.open()
    await w.run()
    expect(a.of('unreadable')).toEqual([{ type: 'unreadable', clientId: 'old-tab', count: 1 }])
    expect(await browser.store.clients(ROOM)).toContain('old-tab')
    expect(applyChanges(homeScene, []).rooms).toBeDefined()
  })
})
