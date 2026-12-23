import { removeEntity, updateEntity } from '@home-renderer/scene-core'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { describe, expect, it } from 'vitest'
import {
  PRESENCE_LIMITS, PresenceTracker, type Confirm, type PresenceBody, type PresenceEvent, type PresencePeer, type PresenceUpdate,
} from '../src/index.ts'
import { VirtualClock } from '../src/testing/index.ts'
import { world, type Tab } from './helpers.ts'

const L = 'level-1'
const TOILET = 'fixture-toilet'
const toilet = homeScene.fixtures[TOILET]!
const body = (x: number, y: number): PresenceBody => ({
  kind: 'fixtures', id: TOILET, position: { x, y, elevation: 0 }, rotation: toilet.rotation, size: { ...toilet.size },
})
const removedEvents = (tab: Tab) => {
  const events: Extract<PresenceEvent, { type: 'removed' }>[] = []
  tab.client.presence.on((e) => { if (e.type === 'removed') events.push(e) })
  return events
}

/** 사용자 둘(민, 지)이 있는 방. 민은 탭 둘, 지는 탭 하나 */
async function people() {
  const w = world({ room: { names: { min: '민', ji: '지' } } })
  const minBrowser = w.browser()
  const min1 = await minBrowser.open({ endpoint: { online: true, userId: 'min' } })
  const min2 = await minBrowser.open({ endpoint: { online: true, userId: 'min' } })
  const ji = await w.browser().open({ endpoint: { online: true, userId: 'ji' } })
  await w.run()
  return { w, min1, min2, ji }
}

describe('접속자, 커서, 선택 (기준 1)', () => {
  it('접속자를 사람마다 묶고, 이름과 색은 서버가 정한다', async () => {
    const { min1, min2, ji } = await people()
    const users = ji.client.presence.users()
    expect(users.map((u) => [u.name, u.self, u.tabs.length])).toEqual([['지', true, 1], ['민', false, 2]])
    const [me, min] = users as [typeof users[0], typeof users[0]]
    expect(min.tabs.map((t) => t.clientId).sort()).toEqual([min1.client.clientId, min2.client.clientId].sort())
    // 같은 사람의 탭은 색이 같고, 다른 사람과는 다르다.
    expect(new Set(min.tabs.map((t) => t.color)).size).toBe(1)
    expect(me.color).not.toBe(min.color)
    expect(min1.client.presence.self()).toMatchObject({ userId: 'min', name: '민', color: min.color })
    // 민의 첫 탭에게 둘째 탭은 같은 사람(self)의 다른 탭이다.
    expect(min1.client.presence.users().map((u) => [u.name, u.self, u.tabs.length])).toEqual([['민', true, 2], ['지', false, 1]])
  })

  it('커서와 선택이 다른 사람에게 보이고, 층이 다르면 걸러낸다', async () => {
    const { w, min1, ji } = await people()
    min1.client.presence.setLocal({ levelId: L, cursor: { x: 1200.4, y: 800.6 }, selection: { kind: 'rooms', id: 'room-living' } })
    await w.run(200)
    expect(ji.client.presence.cursors(L)).toEqual([
      { clientId: min1.client.clientId, userId: 'min', name: '민', color: expect.any(String), point: { x: 1200, y: 801 } },
    ])
    expect(ji.client.presence.selections(L).map((s) => s.selection)).toEqual([{ kind: 'rooms', id: 'room-living' }])
    expect(ji.client.presence.cursors('level-2')).toEqual([])
    min1.client.presence.setLocal({ cursor: null })
    await w.run(200)
    expect(ji.client.presence.cursors(L)).toEqual([])
  })

  it('자주 바꿔도 sendIntervalMs마다 마지막 상태만 보낸다', async () => {
    const { w, min1, ji } = await people()
    const before = w.room.presenceReceived
    for (let i = 0; i < 100; i++) {
      min1.client.presence.setLocal({ levelId: L, cursor: { x: i, y: i } })
      await w.run(1)
    }
    await w.run(200)
    const sent = w.room.presenceReceived - before
    expect(sent).toBeGreaterThan(0)
    expect(sent).toBeLessThanOrEqual(Math.ceil(100 / PRESENCE_LIMITS.sendIntervalMs) + 1)
    expect(ji.client.presence.cursors(L)[0]?.point).toEqual({ x: 99, y: 99 })
  })

  it('다른 사람이 지운 요소의 선택은 보이지 않는다', async () => {
    const { w, min1, ji } = await people()
    min1.client.presence.setLocal({ levelId: L, selection: { kind: 'fixtures', id: TOILET } })
    await w.run(200)
    expect(min1.client.presence.selections(L)).toEqual([])
    expect(ji.client.presence.selections(L)).toHaveLength(1)
    ji.client.submit({ label: '지우기', changes: removeEntity(ji.client.view()!, 'fixtures', TOILET) })
    expect(ji.client.presence.selections(L)).toEqual([])
  })
})

describe('끄는 중간 위치 (기준 2)', () => {
  it('끄는 동안 상대에게 중간 위치가 보이고, 놓으면 확정될 때까지 이어 보이다가 장면에 한 번 기록된다', async () => {
    const { w, min1, ji } = await people()
    const p = min1.client.presence
    p.setLocal({ levelId: L, moving: [body(4000, 3000)] })
    await w.run(100)
    p.setLocal({ moving: [body(3900, 3100)] })
    await w.run(100)
    expect(ji.client.presence.ghosts(L)).toEqual([{
      kind: 'fixtures', id: TOILET, position: { x: 3900, y: 3100 }, rotation: toilet.rotation,
      size: { width: toilet.size.width, depth: toilet.size.depth }, label: '민', color: expect.any(String),
    }])
    expect(ji.client.view()!.fixtures[TOILET]!.position.x).toBe(toilet.position.x)
    // 놓기: 편집 경로로 한 번 보내고 끄던 자리를 지운다. 방이 확정을 늦게 주는 경우를 위해 지의 연결을 늦춘다.
    const result = min1.client.submit({
      label: '옮기기', changes: updateEntity(min1.client.view()!, 'fixtures', TOILET, { position: { x: 3900, y: 3100, elevation: 0 } }),
    })
    p.setLocal({ moving: [] })
    expect(result.ok).toBe(true)
    await w.run(PRESENCE_LIMITS.sendIntervalMs + 20)
    // 확정과 접속 상태 중 무엇이 먼저 오든 지의 화면에서 물체가 원래 자리로 돌아갔다 오지 않는다.
    const seen = ji.client.presence.ghosts(L).length > 0 || ji.client.view()!.fixtures[TOILET]!.position.x === 3900
    expect(seen).toBe(true)
    await w.run(500)
    expect(ji.client.presence.ghosts(L)).toEqual([])
    expect(ji.client.view()!.fixtures[TOILET]!.position).toEqual({ x: 3900, y: 3100, elevation: 0 })
    expect(w.room.confirmedBatches.get((result as { batchId: string }).batchId)).toBe(1)
    expect([...w.room.confirmedBatches.values()].reduce((a, b) => a + b, 0)).toBe(1)
  })

  it('놓지 않고 그만두면 끄던 자리가 바로 사라진다', async () => {
    const { w, min1, ji } = await people()
    min1.client.presence.setLocal({ levelId: L, moving: [body(3900, 3100)] })
    await w.run(100)
    expect(ji.client.presence.ghosts(L)).toHaveLength(1)
    min1.client.presence.setLocal({ moving: [] })
    await w.run(100)
    expect(ji.client.presence.ghosts(L)).toEqual([])
    expect(w.room.confirmedBatches.size).toBe(0)
  })

  it('끄다가 끊기면 상대 화면에서 중간 위치가 사라진다', async () => {
    const { w, min1, ji } = await people()
    min1.client.presence.setLocal({ levelId: L, moving: [body(3900, 3100)] })
    await w.run(100)
    expect(ji.client.presence.ghosts(L)).toHaveLength(1)
    min1.offline()
    await w.run(100)
    expect(ji.client.presence.ghosts(L)).toEqual([])
    expect(ji.client.presence.users().map((u) => [u.name, u.tabs.length])).toEqual([['지', 1], ['민', 1]])
    // 끊긴 쪽도 다른 사람의 상태를 지운다(끊긴 동안의 것은 믿을 수 없다).
    expect(min1.client.presence.users().map((u) => u.name)).toEqual(['민'])
  })

  it('이어받기 연결(passive)은 접속자로 보이지 않는다', async () => {
    const w = world()
    const browser = w.browser()
    const [a, b] = [await browser.open(), await browser.open()]
    await w.run()
    a.offline()
    await w.run()
    a.client.submit({ label: '이름', changes: updateEntity(a.client.view()!, 'rooms', 'room-living', { name: '닫힌 탭' }) })
    await a.close()
    await w.run(3000)
    expect(b.client.state.adopted).toEqual([])
    expect(w.room.hellos.filter((h) => h.clientId === a.client.clientId && h.passive)).not.toHaveLength(0)
    expect(w.room.presence.map((p) => p.clientId)).toEqual([b.client.clientId])
  })
})

describe('지운 요소를 고르거나 끄는 중 (기준 4)', () => {
  it('다른 사람이 지우면 removed로 누가 지웠는지 알리고 내 상태에서 뺀다', async () => {
    const { w, min1, ji } = await people()
    const events = removedEvents(min1)
    min1.client.presence.setLocal({ levelId: L, selection: { kind: 'fixtures', id: TOILET }, moving: [body(3900, 3100)] })
    await w.run(100)
    ji.client.submit({ label: '지우기', changes: removeEntity(ji.client.view()!, 'fixtures', TOILET) })
    await w.run(100)
    expect(events).toEqual([{
      type: 'removed', selection: { kind: 'fixtures', id: TOILET }, moving: [body(3900, 3100)],
      by: { clientId: ji.client.clientId, userId: 'ji', name: '지' },
    }])
    expect(min1.client.presence.local()).toMatchObject({ selection: null, moving: [] })
    await w.run(100)
    expect(ji.client.presence.ghosts(L)).toEqual([])
  })

  it('벽을 지워 딸린 문이 함께 지워져도 알린다', async () => {
    const { w, min1, ji } = await people()
    const opening = Object.values(homeScene.openings)[0]!
    const events = removedEvents(min1)
    min1.client.presence.setLocal({ levelId: L, selection: { kind: 'openings', id: opening.id } })
    ji.client.submit({ label: '벽 지우기', changes: removeEntity(ji.client.view()!, 'walls', opening.position.wallId) })
    await w.run(200)
    expect(events.map((e) => [e.selection, e.by?.name])).toEqual([[{ kind: 'openings', id: opening.id }, '지']])
  })

  it('내가 지운 것은 알리지 않는다. 장면 전체를 받아 사라졌으면 누가 지웠는지 모른 채 알린다', async () => {
    const { w, min1, ji } = await people()
    const events = removedEvents(min1)
    min1.client.presence.setLocal({ levelId: L, selection: { kind: 'fixtures', id: TOILET } })
    min1.client.submit({ label: '지우기', changes: removeEntity(min1.client.view()!, 'fixtures', TOILET) })
    await w.run(200)
    expect(events).toEqual([])
    min1.client.presence.setLocal({ selection: { kind: 'fixtures', id: 'fixture-counter' } })
    min1.offline()
    await w.run()
    ji.client.submit({ label: '지우기', changes: removeEntity(ji.client.view()!, 'fixtures', 'fixture-counter') })
    await w.run()
    w.room.trim()
    min1.online()
    await w.run(1000)
    expect(events.map((e) => [e.selection?.id, e.by])).toEqual([['fixture-counter', null]])
  })
})

describe('놓은 뒤 확정 기다리기 (PresenceTracker)', () => {
  const setup = () => {
    const clock = new VirtualClock()
    const sent: PresenceUpdate[] = []
    let nextOpNo = 1
    const tracker = new PresenceTracker({
      clock, clientId: 'me', send: (m) => sent.push(m), view: () => homeScene, nextOpNo: () => nextOpNo,
    })
    tracker.connected()
    const peer = (state: PresencePeer['state']): PresencePeer => ({ clientId: 'other', userId: 'u2', name: '상대', color: '#e11d48', state })
    const moving = { levelId: L, cursor: null, selection: null, moving: [body(3900, 3100)] }
    const still = { levelId: L, cursor: null, selection: null, moving: [] }
    const confirm = (opNo: number): Confirm => ({
      type: 'confirm', seq: opNo, clientId: 'other', opNo, batchId: `b${opNo}`, userId: 'u2', actor: { type: 'user' }, kind: 'edit',
      label: '옮기기', changes: [], notes: [], conflicts: [],
    })
    return { clock, sent, tracker, peer, moving, still, confirm, bump: () => nextOpNo++ }
  }

  it('접속 상태가 확정보다 먼저 오면 그 확정까지 끄던 자리를 둔다', () => {
    const { tracker, peer, moving, still, confirm } = setup()
    tracker.receive({ type: 'presence', peers: [peer(moving)], gone: [] })
    tracker.receive({ type: 'presence', peers: [peer({ ...still, dropOpNo: 5 })], gone: [] })
    expect(tracker.ghosts(L)).toHaveLength(1)
    tracker.confirmed(confirm(4), homeScene, homeScene)
    expect(tracker.ghosts(L)).toHaveLength(1)
    tracker.confirmed(confirm(5), homeScene, homeScene)
    expect(tracker.ghosts(L)).toEqual([])
  })

  it('확정이 먼저 왔으면 기다리지 않는다', () => {
    const { tracker, peer, moving, still, confirm } = setup()
    tracker.receive({ type: 'presence', peers: [peer(moving)], gone: [] })
    tracker.confirmed(confirm(5), homeScene, homeScene)
    tracker.receive({ type: 'presence', peers: [peer({ ...still, dropOpNo: 5 })], gone: [] })
    expect(tracker.ghosts(L)).toEqual([])
  })

  it('확정이 오지 않으면(거절, 잃음) lingerMs 뒤에 사라진다', async () => {
    const { clock, tracker, peer, moving, still } = setup()
    tracker.receive({ type: 'presence', peers: [peer(moving)], gone: [] })
    tracker.receive({ type: 'presence', peers: [peer({ ...still, dropOpNo: 5 })], gone: [] })
    await clock.advance(PRESENCE_LIMITS.lingerMs - 1)
    expect(tracker.ghosts(L)).toHaveLength(1)
    await clock.advance(1)
    expect(tracker.ghosts(L)).toEqual([])
  })

  it('끄기가 끝날 때 그 사이 만든 묶음이 있으면 dropOpNo로 알린다. 묶음이 끝난 뒤에 와도 같은 차례면 잡는다', async () => {
    const { clock, sent, tracker, bump } = setup()
    tracker.setLocal({ levelId: L, moving: [body(3900, 3100)] })
    await clock.advance(100)
    // renderer-3d는 끄기를 끝낸다고 알린 뒤에 묶음을 만든다.
    tracker.setLocal({ moving: [] })
    bump()
    await clock.advance(100)
    expect(sent.at(-1)?.state).toMatchObject({ moving: [], dropOpNo: 1 })
    // 묶음 없이 그만두면 없다.
    tracker.setLocal({ moving: [body(3800, 3100)] })
    await clock.advance(100)
    tracker.setLocal({ moving: [] })
    await clock.advance(100)
    expect(sent.at(-1)?.state).toEqual({ levelId: L, cursor: null, selection: null, moving: [] })
  })
})

describe('3D 시점 (M5-11)', () => {
  const view = (x: number, heading = 90.04) => ({
    levelId: L, position: { x, y: 2000.6 }, eyeHeight: 1500.4, heading, pitch: -10.06, mode: 'first-person' as const,
  })

  it('시점이 다른 사람에게 보이고, 시점의 층으로 걸러내며, null로 지운다', async () => {
    const { w, min1, ji } = await people()
    min1.client.presence.setLocal({ levelId: L, viewpoint: view(1000.4) })
    await w.run(200)
    expect(ji.client.presence.viewpoints(L)).toEqual([{
      clientId: min1.client.clientId, userId: 'min', name: '민', color: expect.any(String),
      viewpoint: { levelId: L, position: { x: 1000, y: 2001 }, eyeHeight: 1500, heading: 90, pitch: -10.1, mode: 'first-person' },
    }])
    expect(ji.client.presence.viewpoints('level-2')).toEqual([])
    expect(ji.client.presence.viewpoints()).toHaveLength(1)
    // 보고 있는 층(levelId)이 아니라 시점의 층으로 거른다.
    min1.client.presence.setLocal({ viewpoint: { ...view(1000), levelId: 'level-2' } })
    await w.run(200)
    expect(ji.client.presence.viewpoints(L)).toEqual([])
    expect(ji.client.presence.viewpoints('level-2')).toHaveLength(1)
    min1.client.presence.setLocal({ viewpoint: null })
    await w.run(200)
    expect(ji.client.presence.viewpoints()).toEqual([])
    expect(min1.client.presence.local()).not.toHaveProperty('viewpoint')
  })

  it('방향은 0 이상 360 미만으로, 기울기는 -90에서 90으로 맞춘다', async () => {
    const { w, min1, ji } = await people()
    min1.client.presence.setLocal({ viewpoint: { ...view(0, 359.97), pitch: 90.3 } })
    await w.run(200)
    expect(ji.client.presence.viewpoints()[0]?.viewpoint).toMatchObject({ heading: 0, pitch: 90 })
    min1.client.presence.setLocal({ viewpoint: view(0, -90) })
    await w.run(200)
    expect(ji.client.presence.viewpoints()[0]?.viewpoint.heading).toBe(270)
  })

  it('시점을 프레임마다 바꿔도 sendIntervalMs마다 마지막 것만 보낸다', async () => {
    const { w, min1, ji } = await people()
    const before = w.room.presenceReceived
    for (let i = 0; i < 100; i++) {
      min1.client.presence.setLocal({ viewpoint: view(i) })
      await w.run(1)
    }
    await w.run(200)
    const sent = w.room.presenceReceived - before
    expect(sent).toBeGreaterThan(0)
    expect(sent).toBeLessThanOrEqual(Math.ceil(100 / PRESENCE_LIMITS.sendIntervalMs) + 1)
    expect(ji.client.presence.viewpoints()[0]?.viewpoint.position.x).toBe(99)
  })

  it('예전 서버(presenceViewpoint 없음)에는 시점을 빼고 보내 커서와 선택은 그대로 보이고, 시점만 바뀌면 보내지 않는다', async () => {
    const w = world({ room: { names: { min: '민', ji: '지' }, legacyPresence: true } })
    const min = await w.browser().open({ endpoint: { online: true, userId: 'min' } })
    const ji = await w.browser().open({ endpoint: { online: true, userId: 'ji' } })
    await w.run()
    min.client.presence.setLocal({ levelId: L, cursor: { x: 10, y: 20 }, viewpoint: view(500) })
    await w.run(200)
    // 예전 서버는 viewpoint가 든 메시지를 통째로 버린다. 빼고 보냈으므로 커서가 닿는다.
    expect(ji.client.presence.cursors(L).map((c) => c.point)).toEqual([{ x: 10, y: 20 }])
    expect(ji.client.presence.viewpoints()).toEqual([])
    const before = w.room.presenceReceived
    for (let i = 0; i < 20; i++) {
      min.client.presence.setLocal({ viewpoint: view(i) })
      await w.run(60)
    }
    expect(w.room.presenceReceived).toBe(before)
    min.client.presence.setLocal({ cursor: { x: 30, y: 40 } })
    await w.run(200)
    expect(ji.client.presence.cursors(L).map((c) => c.point)).toEqual([{ x: 30, y: 40 }])
  })

  it('다시 연결하면 시점을 다시 보낸다. 끊긴 동안은 synced가 false라 떠난 것과 가린다', async () => {
    const { w, min1, ji } = await people()
    min1.client.presence.setLocal({ viewpoint: view(700) })
    await w.run(200)
    expect(ji.client.presence.viewpoints()).toHaveLength(1)
    expect(ji.client.presence.synced()).toBe(true)
    ji.offline()
    await w.run(100)
    expect(ji.client.presence.viewpoints()).toEqual([])
    expect(ji.client.presence.synced()).toBe(false)
    ji.online()
    await w.run(1000)
    expect(ji.client.presence.synced()).toBe(true)
    expect(ji.client.presence.viewpoints()).toHaveLength(1)
    min1.offline()
    await w.run(100)
    expect(ji.client.presence.viewpoints()).toEqual([])
    expect(ji.client.presence.synced()).toBe(true)
    min1.online()
    await w.run(1000)
    expect(ji.client.presence.viewpoints().map((s) => s.viewpoint.position.x)).toEqual([700])
  })
})
