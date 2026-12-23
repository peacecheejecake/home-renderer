import { MemoryPendingStore, MemoryTabHub, openCollabClient, type CollabClient } from '@home-renderer/collab'
import { FakeRoom, VirtualClock, VirtualNet, type Endpoint } from '@home-renderer/collab/testing'
import { applyChanges, findEntity, removeEntity, splitLine, updateEntity, type Scene } from '@home-renderer/scene-core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { afterEach, describe, expect, it } from 'vitest'
import { ServerApi } from '../src/state/server/api.ts'
import { ServerHomeSession, type ServerSessionOptions } from '../src/state/server/live-session.ts'
import { conflictTarget, describeEvent, statusLabel, strandedText, upcomingText, upcomingTitle, type LiveNotice } from '../src/state/server/live-text.ts'
import { forgetSpaceScenes, liveTransport, CLOSE_FORBIDDEN } from '../src/state/server/open-server.ts'
import { routeKey, serverRoute, serverRouteOf } from '../src/state/route.ts'
import { ServerImages } from '../src/state/server/server-images.ts'

/**
 * 서버 집의 세션(M3-14)을 가짜 방(collab/testing)에 붙여 시험한다. 가상 시계는 실제 시간 1ms마다 20ms씩 흐른다.
 * 그래서 세션 안의 실제 setTimeout(옮긴 변경 기다리기 등)과 가상 네트워크가 함께 돈다.
 */
function world(scene: Scene = homeScene) {
  const clock = new VirtualClock()
  const rooms = new Map<string, FakeRoom>()
  const nets = new Map<string, VirtualNet>()
  const roomOf = (branch: string) => {
    let room = rooms.get(branch)
    if (!room) {
      room = new FakeRoom(scene, { clock, names: { ann: '앤', bob: '밥' } })
      rooms.set(branch, room)
      nets.set(branch, new VirtualNet(clock, () => room!))
    }
    return room
  }
  roomOf('main')
  let busy = false
  const driver = setInterval(() => {
    if (busy) return
    busy = true
    void clock.advance(20).finally(() => { busy = false })
  }, 1)
  const sessions: ServerHomeSession[] = []

  /** 한 사람의 브라우저 하나에서 연다. */
  const open = async (userId: string, extra: Partial<ServerSessionOptions> = {}) => {
    const store = new MemoryPendingStore()
    const hub = new MemoryTabHub()
    const endpoints: Endpoint[] = []
    const connect = async (branch: string): Promise<CollabClient> => {
      roomOf(branch)
      const endpoint: Endpoint = { online: true, userId }
      endpoints.push(endpoint)
      const client = await openCollabClient({
        room: `space/${branch}`, transport: nets.get(branch)!.transport(endpoint), store, tabs: hub.tab(), clock, random: () => 0.5,
      })
      await until(() => client.state.ready)
      return client
    }
    const client = await connect('main')
    const notices: LiveNotice[] = []
    const session = new ServerHomeSession({
      client, spaceId: 'space', branchId: 'main', title: '우리 집', role: 'writer',
      images: new ServerImages(new ServerApi({ fetch: async () => Response.json({ images: {} }) }), 'space'),
      openBranch: connect, attach: async (ids) => [...ids], checkSignedIn: async () => true, now: () => clock.now(), moveWaitMs: 2000,
      forgetScenes: () => forgetSpaceScenes(store, 'space'), ...extra,
    })
    session.live.onNotice((n) => notices.push(n))
    sessions.push(session)
    return {
      session, client, notices, store,
      offline: () => { for (const e of endpoints) e.online = false; nets.get('main')!.cut(endpoints[0]!) },
      online: () => { for (const e of endpoints) e.online = true; session.live.reconnect() },
    }
  }
  const close = async () => {
    clearInterval(driver)
    for (const s of sessions) await s.dispose()
  }
  return { clock, rooms, room: () => roomOf('main'), roomOf, open, close }
}

async function until(check: () => boolean | Promise<boolean>, ms = 3000) {
  const end = Date.now() + ms
  while (!(await check())) {
    if (Date.now() > end) throw new Error('기다리던 상태가 오지 않았습니다')
    await new Promise((resolve) => { setTimeout(resolve, 2) })
  }
}

let current: ReturnType<typeof world> | null = null
const make = (scene?: Scene) => (current = world(scene))
afterEach(async () => {
  await current?.close()
  current = null
})

const roomName = (s: ServerHomeSession) => s.getSnapshot().scene.rooms['room-living']!.name

describe('서버 집의 세션 (M3-14)', () => {
  it('편집은 바로 보이고, 다른 사람의 편집도 화면 장면에 들어온다. 실행 취소는 내 편집만 되돌린다', async () => {
    const w = make()
    const a = await w.open('ann')
    const b = await w.open('bob')
    const sa = a.session
    sa.edit(updateEntity(sa.getSnapshot().scene, 'rooms', 'room-living', { name: '앤의 거실' }), '이름 바꾸기')
    expect(roomName(sa)).toBe('앤의 거실')
    expect(sa.getSnapshot().live!.pending).toBe(1)
    await until(() => roomName(b.session) === '앤의 거실')
    await until(() => sa.getSnapshot().live!.pending === 0)
    expect(sa.getSnapshot().undo).toBe('이름 바꾸기')
    expect(b.session.getSnapshot().undo).toBeNull()

    b.session.edit(updateEntity(b.session.getSnapshot().scene, 'walls', 'wall-left', { thickness: 170 }), '벽 두께')
    await until(() => sa.getSnapshot().scene.walls['wall-left']!.thickness === 170)
    sa.undo()
    await until(() => roomName(b.session) !== '앤의 거실')
    // 남이 고친 벽 두께는 그대로다.
    expect(b.session.getSnapshot().scene.walls['wall-left']!.thickness).toBe(170)
    expect(w.room().scene).toEqual(sa.getSnapshot().scene)
  })

  it('보낸 편집을 확정 전에 실행 취소하면 확정을 기다렸다가 되돌린다', async () => {
    const w = make()
    const a = await w.open('ann')
    const sa = a.session
    sa.edit(updateEntity(sa.getSnapshot().scene, 'rooms', 'room-living', { name: '곧 되돌림' }), '이름 바꾸기')
    expect(sa.getSnapshot().live!.pending).toBe(1)
    sa.undo()
    await until(() => w.room().scene.rooms['room-living']!.name === homeScene.rooms['room-living']!.name && sa.getSnapshot().live!.pending === 0)
    expect(roomName(sa)).toBe(homeScene.rooms['room-living']!.name)
    expect(a.notices).toEqual([])
  })

  it('끊긴 동안 편집하면 보내지 못한 변경 수가 보이고, 다시 연결하면 한 번만 반영된다', async () => {
    const w = make()
    const a = await w.open('ann')
    a.offline()
    await until(() => a.session.getSnapshot().live!.status === 'offline')
    a.session.edit(updateEntity(a.session.getSnapshot().scene, 'rooms', 'room-living', { name: '끊긴 동안' }), '이름')
    const live = a.session.getSnapshot().live!
    expect(live.pending).toBe(1)
    expect(statusLabel(live).text).toBe('끊김 · 보내지 못한 변경 1개')
    expect(a.session.unsaved).toBe(false)
    expect(await a.session.flush()).toBe(true)
    a.online()
    await until(() => a.session.getSnapshot().live!.status === 'online' && a.session.getSnapshot().live!.pending === 0)
    expect(w.room().scene.rooms['room-living']!.name).toBe('끊긴 동안')
    expect(w.room().confirmedBatches.size).toBe(1)
  })

  it('같은 벽을 동시에 고치면 양쪽에 알리고 그 벽으로 이동할 수 있다(기준 3)', async () => {
    const w = make()
    const a = await w.open('ann')
    const b = await w.open('bob')
    await until(() => a.client.presence.users().length === 2 && b.client.presence.users().length === 2)
    // 서로의 편집을 보기 전에 둘 다 보낸다.
    a.session.edit(updateEntity(a.session.getSnapshot().scene, 'walls', 'wall-left', { height: 2500 }), '벽 높이')
    b.session.edit(updateEntity(b.session.getSnapshot().scene, 'walls', 'wall-left', { thickness: 150 }), '벽 두께')
    await until(() => a.notices.length > 0 && b.notices.length > 0)
    for (const { notices } of [a, b]) {
      expect(notices[0]!.target).toEqual({ kind: 'walls', id: 'wall-left' })
      expect(notices[0]!.error).toBe(true)
    }
    // 양쪽 모두 상대의 이름(서버가 정한 접속자 이름)으로 알린다. 앤이 먼저 보냈으므로 밥의 편집이 나중에 반영된다.
    expect(a.notices[0]!.text).toMatch(/^벽: 같은 때에 밥도 고쳤습니다\. 같은 값을 고쳤다면 밥의 값이 남았습니다/)
    expect(b.notices[0]!.text).toMatch(/^벽: 같은 때에 앤도 고쳤습니다\. 같은 값을 고쳤다면 내가 고친 값이 남았습니다/)
  })

  it('나누기와 삭제가 겹치면 지운 쪽에 알리고 남은 벽으로 이동할 수 있다(기준 3)', async () => {
    const w = make()
    const a = await w.open('ann')
    const b = await w.open('bob')
    const wall = homeScene.walls['wall-left']!
    const length = Math.hypot(wall.end.x - wall.start.x, wall.end.y - wall.start.y)
    // 밥이 먼저 나누고, 앤은 나누기를 보기 전에 원래 벽을 지운다.
    b.session.edit(splitLine(b.session.getSnapshot().scene, 'walls', 'wall-left', Math.round(length / 2), 'wall-left-2'), '벽 나누기')
    a.session.edit(removeEntity(a.session.getSnapshot().scene, 'walls', 'wall-left'), '벽 삭제')
    await until(() => a.notices.length > 0)
    expect(findEntity(a.session.getSnapshot().scene, 'walls', 'wall-left')).toBeUndefined()
    expect(a.notices[0]!.target).toEqual({ kind: 'walls', id: 'wall-left-2' })
    expect(a.notices[0]!.text).toContain('나뉘었거나 지워졌습니다')
    await until(() => b.notices.length > 0)
    expect(b.notices[0]!.target).toEqual({ kind: 'walls', id: 'wall-left-2' })
  })

  it('지운 벽을 고친 편집은 거절 이유를 알린다', async () => {
    const w = make()
    const a = await w.open('ann')
    const b = await w.open('bob')
    b.session.edit(removeEntity(b.session.getSnapshot().scene, 'walls', 'wall-left'), '벽 삭제')
    a.session.edit(updateEntity(a.session.getSnapshot().scene, 'walls', 'wall-left', { thickness: 180 }), '벽 두께')
    await until(() => a.notices.some((n) => n.text.includes('반영하지 못했습니다')))
    expect(a.notices.find((n) => n.text.includes('반영하지 못했습니다'))!.text).toBe('‘벽 두께’을(를) 반영하지 못했습니다. 다른 사람이 그사이 지운 것을 고치려 했습니다.')
  })

  it('권한이 회수되면 편집을 막고, 보내지 못한 변경은 파일로만 저장하게 한다(기준 4)', async () => {
    const w = make()
    const a = await w.open('ann')
    // 이 기기에는 이 공간의 두 브랜치와 다른 공간의 장면 사본이 있다.
    await until(async () => (await a.store.readScene('space/main')) !== null)
    await a.store.writeScene('space/draft', { scene: homeScene, seq: 1, epoch: 1 })
    await a.store.writeScene('other/main', { scene: homeScene, seq: 1, epoch: 1 })
    a.offline()
    await until(() => a.session.getSnapshot().live!.status === 'offline')
    a.session.edit(updateEntity(a.session.getSnapshot().scene, 'rooms', 'room-living', { name: '보내지 못함' }), '이름')
    w.room().revoke()
    a.online()
    await until(() => a.session.getSnapshot().live!.status === 'forbidden')
    const live = a.session.getSnapshot().live!
    expect(live).toMatchObject({ canEdit: false, stranded: 1, strandedReason: 'forbidden', canMove: false, pending: 0 })
    expect(statusLabel(live).text).toBe('권한 없음')
    // 그 공간의 장면 사본은 지우고, 보내지 못한 변경과 다른 공간의 사본은 남긴다.
    await until(async () => (await a.store.readScene('space/main')) === null && (await a.store.readScene('space/draft')) === null)
    expect(await a.store.readScene('other/main')).not.toBeNull()
    expect((await a.store.read('space/main', a.client.clientId)).batches).toHaveLength(1)
    const file = a.session.live!.exportStranded()
    expect(file.format).toBe('home-renderer-unsent')
    expect(file.batches.map((b) => b.batch.label)).toEqual(['이름'])
    a.session.edit(updateEntity(a.session.getSnapshot().scene, 'rooms', 'room-living', { name: '또' }), '또 이름')
    expect(a.notices.at(-1)!.text).toContain('권한이 없습니다')
    await a.session.live!.discardStranded()
    expect(a.session.getSnapshot().live!.stranded).toBe(0)
  })

  it('되돌리기 예고를 보여 주고, 되돌린 뒤 보내지 못한 변경을 되돌리기 전 브랜치로 옮긴다', async () => {
    const w = make()
    const a = await w.open('ann')
    w.room().upcoming('reset', 3000)
    await until(() => a.session.getSnapshot().live!.upcoming !== null)
    expect(a.session.getSnapshot().live!.upcoming!.action).toBe('reset')
    a.offline()
    await until(() => a.session.getSnapshot().live!.status === 'offline')
    a.session.edit(updateEntity(a.session.getSnapshot().scene, 'rooms', 'room-living', { name: '되돌리기 전에 고침' }), '이름')
    // 서버가 되돌리며 자동 커밋 브랜치를 만들었다. 그 브랜치의 장면은 되돌리기 전 장면이다.
    w.roomOf('auto-1')
    const reverted = structuredClone(homeScene)
    reverted.rooms['room-living']!.name = '되돌린 거실'
    w.room().reset(reverted, 'auto-1')
    a.online()
    await until(() => a.session.getSnapshot().live!.stranded === 1)
    expect(a.session.getSnapshot().live).toMatchObject({ strandedReason: 'epoch', autoCommitBranch: 'auto-1', canMove: true, upcoming: null })
    expect(roomName(a.session)).toBe('되돌린 거실')
    const result = await a.session.live!.moveStranded()
    expect(result).toEqual({ branchId: 'auto-1', moved: 1, kept: 0, waiting: 0 })
    expect(w.roomOf('auto-1').scene.rooms['room-living']!.name).toBe('되돌리기 전에 고침')
    expect(a.session.getSnapshot().live!.stranded).toBe(0)
    expect(w.room().scene.rooms['room-living']!.name).toBe('되돌린 거실')
  })

  it('브랜치 삭제를 예고하고, 지워지면 편집을 막고 보내지 못한 변경은 파일로 저장하거나 버리게 한다', async () => {
    const w = make()
    const a = await w.open('ann')
    // 예고 시각이 한참 뒤여도 지워지면 바로 예고를 내린다.
    w.room().upcoming('branchGone', 60_000)
    await until(() => a.session.getSnapshot().live!.upcoming !== null)
    expect(a.session.getSnapshot().live!.upcoming!.action).toBe('branchGone')
    expect(upcomingText('branchGone', 60)).toBe('60초 뒤 이 브랜치가 지워집니다. 그때까지 보내지 못한 변경은 파일로 저장하거나 버릴 수 있습니다.')
    a.offline()
    await until(() => a.session.getSnapshot().live!.status === 'offline')
    a.session.edit(updateEntity(a.session.getSnapshot().scene, 'rooms', 'room-living', { name: '지워지기 전에 고침' }), '이름')
    w.room().removeBranch()
    a.online()
    await until(() => a.session.getSnapshot().live!.status === 'branch-gone')
    expect(a.session.getSnapshot().live).toMatchObject({
      canEdit: false, stranded: 1, strandedReason: 'branch-gone', canMove: false, autoCommitBranch: null, upcoming: null,
    })
    expect(statusLabel(a.session.getSnapshot().live!).text).toBe('브랜치 없음')
    expect(a.session.live!.exportStranded().batches.map((b) => b.batch.label)).toEqual(['이름'])
    await a.session.live!.discardStranded()
    expect(a.session.getSnapshot().live!.stranded).toBe(0)
  })

  it('소유자가 사진을 지우면 그 사진을 ‘삭제된 사진’으로 알린다', async () => {
    const w = make()
    const a = await w.open('ann')
    const images = a.session.live!.images
    expect(images.deleted('abc:image/png')).toBe(false)
    w.room().purgeImage('abc')
    await until(() => images.deleted('abc:image/png'))
    expect(images.get('abc:image/png')).toBeNull()
    expect(a.notices.some((n) => n.text.includes('삭제된 사진'))).toBe(true)
  })

  it('내가 고른 것을 다른 사람이 지우면 선택을 풀고 누가 지웠는지 알린다', async () => {
    const w = make()
    const a = await w.open('ann')
    const b = await w.open('bob')
    a.session.select({ kind: 'rooms', id: 'room-living' })
    a.client.presence.setLocal({ selection: { kind: 'rooms', id: 'room-living' } })
    await until(() => b.client.presence.selections().length === 1)
    b.session.edit(removeEntity(b.session.getSnapshot().scene, 'rooms', 'room-living'), '방 삭제')
    await until(() => a.session.getSnapshot().selection === null && a.notices.length > 0)
    expect(a.notices[0]!.text).toMatch(/^밥의 편집으로 .+이\(가\) 지워졌습니다\. 선택을 풀었습니다\.$/)
  })
})

describe('실시간 문구와 이동할 곳', () => {
  it('상태마다 다른 문구를 보여 준다', () => {
    const base = { pending: 0, stranded: 0, storage: 'ok' as const }
    expect(statusLabel({ ...base, status: 'connecting' }).text).toBe('연결 중')
    expect(statusLabel({ ...base, status: 'online' }).text).toBe('실시간 연결됨')
    expect(statusLabel({ ...base, status: 'online', pending: 2 }).text).toBe('보내는 중 2개')
    expect(statusLabel({ ...base, status: 'offline', pending: 3 }).text).toBe('끊김 · 보내지 못한 변경 3개')
    expect(statusLabel({ ...base, status: 'offline' }, true).text).toBe('로그인 필요')
    expect(statusLabel({ ...base, status: 'forbidden' }).text).toBe('권한 없음')
    expect(statusLabel({ ...base, status: 'outdated' }).text).toBe('새 버전 필요')
    expect(statusLabel({ ...base, status: 'online', storage: 'failed' }).tone).toBe('error')
  })

  it('지워진 벽은 같은 선 위에 남은 벽을 고르고, 다른 선의 벽은 고르지 않는다', () => {
    // wall-left(길이 6300)의 창은 590~2590에 있어 그 밖에서 나눈다.
    const after = applyChanges(homeScene, splitLine(homeScene, 'walls', 'wall-left', 4500, 'piece'))
    const gone = applyChanges(after, removeEntity(after, 'walls', 'wall-left'))
    expect(conflictTarget({ view: gone, before: [after] }, { kind: 'walls', id: 'wall-left' })).toEqual({ kind: 'walls', id: 'piece' })
    const all = applyChanges(gone, removeEntity(gone, 'walls', 'piece'))
    expect(conflictTarget({ view: all, before: [after] }, { kind: 'walls', id: 'wall-left' })).toBeUndefined()
    expect(conflictTarget({ view: gone, before: [] }, { kind: 'walls', id: 'wall-left' })).toBeUndefined()
  })

  it('실행 취소에서 건너뛴 곳과 장면 다시 받기를 알린다', () => {
    const batch = { id: 'c:1', label: '이름', kind: 'undo' as const, actor: { type: 'user' as const }, clientId: 'c', opNo: 1 }
    const ctx = { view: homeScene, before: [], who: () => null }
    expect(describeEvent({ type: 'confirmed', batch, seq: 1, notes: [{ code: 'CHANGED', index: 0, kind: 'rooms', id: 'room-living' }], conflicts: [] }, ctx))
      .toEqual([{ text: '실행 취소: 그사이 다른 사람이 고친 곳은 그대로 두었습니다.' }])
    expect(describeEvent({ type: 'snapshot', seq: 4 }, ctx)[0]!.text).toContain('집 전체를 새로 받았습니다')
    expect(describeEvent({ type: 'change' }, ctx)).toEqual([])
  })
})

describe('서버 집 주소와 연결', () => {
  it('서버 집의 주소는 공간과 브랜치를 담고, 이 기기의 집 주소와 열쇠가 다르다', () => {
    expect(serverRouteOf('sp ace', 'auto/1')).toBe('#/server/sp%20ace/auto%2F1')
    expect(serverRoute('#/server/sp%20ace/auto%2F1')).toEqual({ spaceId: 'sp ace', branchId: 'auto/1' })
    expect(serverRoute('#/server/abc')).toEqual({ spaceId: 'abc', branchId: 'main' })
    expect(serverRoute('#/home/abc')).toBeNull()
    expect(routeKey('#/server/abc')).toBe('server:abc/main')
    expect(routeKey('#/home/abc')).toBe('home:abc')
    expect(routeKey('#/')).toBeNull()
  })

  it('닫기 코드 4403만 받고 closed 메시지를 잃었으면 권한 없음으로 전한다', () => {
    const got: unknown[] = []
    let handlers: Parameters<Parameters<typeof liveTransport>[1] & object>[0] | null = null
    const transport = liveTransport('ws://x', (h) => { handlers = h; return { send() {}, close() {} } })
    transport({ open() {}, message: (m) => got.push(m), close: (info) => got.push(info) })
    handlers!.close({ code: CLOSE_FORBIDDEN, reason: 'FORBIDDEN' })
    expect(got).toEqual([{ type: 'closed', reason: 'FORBIDDEN' }, { code: CLOSE_FORBIDDEN, reason: 'FORBIDDEN' }])

    const again: unknown[] = []
    const second = liveTransport('ws://x', (h) => { handlers = h; return { send() {}, close() {} } })
    second({ open() {}, message: (m) => again.push(m), close: (info) => again.push(info) })
    handlers!.message({ type: 'closed', reason: 'FORBIDDEN' })
    handlers!.close({ code: CLOSE_FORBIDDEN })
    expect(again).toEqual([{ type: 'closed', reason: 'FORBIDDEN' }, { code: CLOSE_FORBIDDEN }])
  })
})

describe('다른 사람의 병합 알림 (M5-8 기준 2)', () => {
  const merged = (scene: Scene, name: string) => updateEntity(scene, 'rooms', 'room-living', { name })

  it('병합 확정이 오면 화면이 바로 바뀌고, 병합 커밋을 읽어 누가 어느 브랜치를 병합했는지 조사 없이 알린다', async () => {
    const w = make()
    const a = await w.open('ann', { latestMerge: async () => ({ commitId: 'c9', by: '밥', from: '거실 안' }) })
    w.room().runMerge('bob', '병합: 거실 안', merged(w.room().scene, '병합한 거실'))
    await until(() => a.notices.some((n) => n.text.includes('병합')))
    expect(roomName(a.session)).toBe('병합한 거실')
    expect(a.notices.at(-1)).toEqual({ text: '‘거실 안’ 브랜치가 이 브랜치에 병합되었습니다. 화면을 병합한 내용으로 바꿨습니다. 병합한 사람: 밥.' })
    // 사람 이름 바로 뒤에 받침에 따라 갈리는 조사를 붙이지 않는다.
    expect(a.notices.at(-1)!.text).not.toMatch(/밥(이|가|은|는|을|를|님)/)
  })

  it('병합 커밋을 읽지 못하면 확정의 이름으로 알리고, 이 탭이 보낸 병합이면 알리지 않는다', async () => {
    const w = make()
    const a = await w.open('ann', { latestMerge: async () => { throw new Error('끊김') } })
    let mine = true
    const b = await w.open('bob', { latestMerge: async () => null, mergingHere: () => mine })
    w.room().runMerge('ann', '병합: 다른 안', merged(w.room().scene, '첫 병합'))
    await until(() => a.notices.some((n) => n.text.includes('병합')))
    expect(a.notices.at(-1)!.text).toBe('‘다른 안’ 브랜치가 이 브랜치에 병합되었습니다. 화면을 병합한 내용으로 바꿨습니다.')
    await until(() => roomName(b.session) === '첫 병합')
    await new Promise((resolve) => { setTimeout(resolve, 30) })
    expect(b.notices.filter((n) => n.text.includes('병합'))).toEqual([])
    mine = false
    w.room().runMerge('ann', '병합: 다른 안', merged(w.room().scene, '두 번째 병합'))
    await until(() => b.notices.some((n) => n.text.includes('병합')))
    // 서버의 다른 묶음(에이전트 묶음 되돌리기 등)은 병합으로 알리지 않는다.
    const before = a.notices.length
    w.room().runServer('정리', merged(w.room().scene, '정리'))
    await until(() => roomName(a.session) === '정리')
    await new Promise((resolve) => { setTimeout(resolve, 30) })
    expect(a.notices.slice(before).filter((n) => n.text.includes('병합'))).toEqual([])
  })

  it('큰 병합으로 작업본이 통째로 바뀌면 되돌리기가 아니라 병합으로 알리고, 마지막 커밋이 병합이 아니면 되돌리기로 알린다', async () => {
    const w = make()
    let latest: { commitId: string; by: string | null; from: string | null } | null = { commitId: 'm', by: '밥', from: '큰 안' }
    const a = await w.open('ann', { latestMerge: async () => latest })
    w.room().reset(applyChanges(homeScene, merged(homeScene, '큰 병합')))
    await until(() => a.notices.length > 0)
    expect(roomName(a.session)).toBe('큰 병합')
    expect(a.notices.at(-1)!.text).toContain('‘큰 안’ 브랜치가 이 브랜치에 병합되었습니다.')
    expect(a.notices.at(-1)!.text).not.toContain('되돌려졌')
    latest = null
    w.room().reset(applyChanges(homeScene, merged(homeScene, '되돌림')))
    await until(() => a.notices.length > 1)
    expect(a.notices.at(-1)!.text).toContain('이 집이 되돌려졌습니다')
  })
})

describe('교체 원인에 맞는 예고와 보내지 못한 변경 문구 (M5-8 후속)', () => {
  const merged = (scene: Scene, name: string) => updateEntity(scene, 'rooms', 'room-living', { name })

  it('예고 문구와 제목은 원인을 따르고, 원인이 없으면(옛 서버) 지금의 되돌리기 문구다', () => {
    const revert = '3초 뒤 다른 사람이 이 집을 되돌립니다. 그때까지 고친 것은 되돌리기 전 기록에 남습니다.'
    expect(upcomingText('reset', 3)).toBe(revert)
    expect(upcomingText('reset', 3, 'revert')).toBe(revert)
    expect(upcomingText('reset', 3, 'merge')).toBe('3초 뒤 병합한 내용으로 이 집을 바꿉니다. 그때까지 보낸 변경은 병합 결과에 들어갑니다.')
    expect(upcomingText('reset', 0, 'move')).toBe('곧 옮기는 중인 집을 다시 올려 서버의 집을 바꿉니다.')
    expect(upcomingText('branchGone', 5, 'merge')).toBe(upcomingText('branchGone', 5))
    expect([upcomingTitle('reset'), upcomingTitle('reset', 'revert'), upcomingTitle('reset', 'merge'), upcomingTitle('reset', 'move'), upcomingTitle('branchGone', 'merge')])
      .toEqual(['되돌리기 예고', '되돌리기 예고', '병합 예고', '집 바꿈 예고', '브랜치 삭제 예고'])
    for (const cause of ['merge', 'move'] as const) expect(upcomingText('reset', 3, cause)).not.toContain('되돌')
  })

  it('보내지 못한 변경의 이유는 원인을 따르고, 원인이 없으면 지금의 되돌리기 문구다', () => {
    expect(strandedText(2, 'epoch', false)).toBe('그사이 집이 되돌려져 보내지 못한 변경이 2개 있습니다. 파일로 저장하거나 버릴 수 있습니다.')
    expect(strandedText(2, 'epoch', true, 'revert')).toBe('그사이 집이 되돌려져 보내지 못한 변경이 2개 있습니다. 파일로 저장하거나 되돌리기 전 브랜치로 옮기거나 버릴 수 있습니다.')
    expect(strandedText(1, 'epoch', false, 'merge')).toBe('그사이 큰 병합으로 집이 바뀌어 보내지 못한 변경이 1개 있습니다. 파일로 저장하거나 버릴 수 있습니다.')
    expect(strandedText(1, 'epoch', false, 'move')).toBe('그사이 옮기는 중인 집이 다시 올라와 보내지 못한 변경이 1개 있습니다. 파일로 저장하거나 버릴 수 있습니다.')
    // 권한·브랜치 삭제가 이유면 원인과 관계없다.
    expect(strandedText(1, 'forbidden', false, 'merge')).toBe(strandedText(1, 'forbidden', false))
    expect(strandedText(1, 'branch-gone', false, 'merge')).toBe(strandedText(1, 'branch-gone', false))
  })

  it('큰 병합의 예고와 교체를 받으면 병합 예고를 보이고, 보내지 못한 변경을 병합 때문이라고 알린다', async () => {
    const w = make()
    // 마지막 커밋을 읽지 못해도 원인으로 병합임을 안다.
    const a = await w.open('ann', { latestMerge: async () => { throw new Error('끊김') } })
    w.room().upcoming('reset', 3000, 'merge')
    await until(() => a.session.getSnapshot().live!.upcoming !== null)
    expect(a.session.getSnapshot().live!.upcoming).toMatchObject({ action: 'reset', cause: 'merge' })
    a.offline()
    await until(() => a.session.getSnapshot().live!.status === 'offline')
    a.session.edit(updateEntity(a.session.getSnapshot().scene, 'rooms', 'room-living', { name: '병합 전에 고침' }), '이름')
    w.room().reset(applyChanges(homeScene, merged(homeScene, '큰 병합')), undefined, 'merge')
    a.online()
    await until(() => a.session.getSnapshot().live!.stranded === 1)
    const live = a.session.getSnapshot().live!
    expect(live).toMatchObject({ strandedReason: 'epoch', strandedCause: 'merge', canMove: false, upcoming: null })
    expect(strandedText(live.stranded, live.strandedReason!, live.canMove, live.strandedCause ?? undefined)).toContain('큰 병합으로 집이 바뀌어')
    await until(() => a.notices.some((n) => n.text.includes('병합')))
    expect(a.notices.at(-1)!.text).toBe('병합한 내용으로 이 집이 바뀌었습니다. 화면을 새 내용으로 바꾸고 실행 취소 기록을 비웠습니다.')
  })

  it('원인이 되돌리기면 마지막 커밋이 병합이어도 되돌리기로, 원인이 병합이면 병합 커밋을 읽어 알린다', async () => {
    const w = make()
    let reads = 0
    const a = await w.open('ann', { latestMerge: async () => { reads += 1; return { commitId: 'm', by: '밥', from: '큰 안' } } })
    w.room().reset(applyChanges(homeScene, merged(homeScene, '되돌림')), undefined, 'revert')
    await until(() => a.notices.length > 0)
    expect(a.notices.at(-1)!.text).toBe('이 집이 되돌려졌습니다. 화면을 새 내용으로 바꾸고 실행 취소 기록을 비웠습니다.')
    expect(reads).toBe(0)
    w.room().reset(applyChanges(homeScene, merged(homeScene, '큰 병합')), undefined, 'merge')
    await until(() => a.notices.length > 1)
    expect(a.notices.at(-1)!.text).toContain('‘큰 안’ 브랜치가 이 브랜치에 병합되었습니다.')
    w.room().reset(applyChanges(homeScene, merged(homeScene, '다시 올림')), undefined, 'move')
    await until(() => a.notices.length > 2)
    expect(a.notices.at(-1)!.text).toBe('옮기는 중인 집을 다시 올려 서버의 집이 바뀌었습니다. 화면을 새 내용으로 바꾸고 실행 취소 기록을 비웠습니다.')
    expect(reads).toBe(1)
  })

  it('이 탭이 보낸 병합의 교체면 커밋을 읽지 못해도 알리지 않는다', async () => {
    const w = make()
    const a = await w.open('ann', { latestMerge: async () => { throw new Error('끊김') }, mergingHere: () => true })
    w.room().reset(applyChanges(homeScene, merged(homeScene, '내 병합')), undefined, 'merge')
    await until(() => roomName(a.session) === '내 병합')
    await new Promise((resolve) => { setTimeout(resolve, 30) })
    expect(a.notices).toEqual([])
  })

  it('보내지 못한 변경의 원인이 섞이면 원인 없이(되돌리기 문구로) 보인다', async () => {
    const w = make()
    const a = await w.open('ann')
    a.offline()
    await until(() => a.session.getSnapshot().live!.status === 'offline')
    a.session.edit(updateEntity(a.session.getSnapshot().scene, 'rooms', 'room-living', { name: '첫째' }), '이름')
    w.room().reset(structuredClone(w.room().scene), undefined, 'merge')
    a.online()
    await until(() => a.session.getSnapshot().live!.stranded === 1)
    expect(a.session.getSnapshot().live!.strandedCause).toBe('merge')
    a.offline()
    await until(() => a.session.getSnapshot().live!.status === 'offline')
    a.session.edit(updateEntity(a.session.getSnapshot().scene, 'rooms', 'room-living', { name: '둘째' }), '이름')
    w.room().reset(structuredClone(w.room().scene), undefined, 'revert')
    a.online()
    await until(() => a.session.getSnapshot().live!.stranded === 2)
    expect(a.session.getSnapshot().live).toMatchObject({ strandedReason: 'epoch', strandedCause: null })
  })
})
