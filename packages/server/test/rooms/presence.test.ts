import { PROTOCOL_VERSION, type PresenceMessage, type PresenceState, type ServerMessage } from '@home-renderer/collab'
import { afterEach, describe, expect, it } from 'vitest'
import { ROOM_LIMITS, type RoomLimits } from '../../src/rooms/limits.ts'
import type { Peer } from '../../src/rooms/peer.ts'
import { RoomPresence } from '../../src/rooms/presence.ts'
import { LEVEL, LiveClient, sleep, startRooms, thickness, type RoomHarness } from './helpers.ts'

let r: RoomHarness | undefined
afterEach(async () => {
  await r?.close()
  r = undefined
})

const state = (x: number, extra: Partial<PresenceState> = {}): PresenceState =>
  ({ levelId: LEVEL, cursor: { x, y: 0 }, selection: null, moving: [], ...extra })
const isPresence = (m: ServerMessage): m is PresenceMessage => m.type === 'presence'
const presences = (c: LiveClient, from = 0) => c.messages.slice(from).filter(isPresence)
/** 받은 접속 상태를 모아 지금 보이는 탭들을 만든다(클라이언트가 하는 일). */
function seen(c: LiveClient) {
  const peers = new Map<string, PresenceMessage['peers'][number]>()
  for (const m of presences(c)) {
    if (m.full) peers.clear()
    for (const id of m.gone) peers.delete(id)
    for (const p of m.peers) peers.set(p.clientId, p)
  }
  peers.delete(c.clientId)
  return peers
}
const until = async (check: () => boolean, ms = 2000) => {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('조건이 채워지지 않았다')
    await sleep(10)
  }
}

async function room(limits?: Partial<RoomLimits>) {
  r = await startRooms(limits ? { limits } : {})
  const owner1 = await LiveClient.open(r.f.owner, r.path())
  const owner2 = await LiveClient.open(r.f.owner, r.path())
  const writer = await LiveClient.open(r.f.writer, r.path())
  for (const c of [owner1, owner2, writer]) await c.hello()
  await until(() => seen(writer).size === 2 && seen(owner1).size === 2)
  return { r, owner1, owner2, writer }
}

describe('접속자와 이름·색 (기준 1)', () => {
  it('서버가 사용자 id로 이름과 색을 정하고, 같은 사람의 탭은 색이 같다', async () => {
    const { owner1, owner2, writer } = await room()
    const full = presences(owner1).find((m) => m.full)!
    expect(full.self).toMatchObject({ clientId: owner1.clientId, userId: r!.f.ids.owner, name: 'owner' })
    const others = seen(writer)
    expect(others.get(owner1.clientId)).toMatchObject({ userId: r!.f.ids.owner, name: 'owner', state: null })
    expect(others.get(owner1.clientId)!.color).toBe(others.get(owner2.clientId)!.color)
    const writerSelf = presences(writer).find((m) => m.full)!.self!
    expect(writerSelf.name).toBe('writer')
    expect(writerSelf.color).not.toBe(others.get(owner1.clientId)!.color)
  })

  it('상태를 다른 탭에 중계하고, 이름·색·사용자 id를 보내면 버린다', async () => {
    const { owner1, writer } = await room()
    owner1.send({ type: 'presence', clientId: owner1.clientId, state: state(100), name: '가짜' })
    owner1.send({ type: 'presence', clientId: owner1.clientId, state: { ...state(100), userId: 'x' } })
    owner1.send({ type: 'presence', clientId: 'someone-else', state: state(300) })
    await sleep(150)
    expect(seen(writer).get(owner1.clientId)!.state).toBeNull()
    owner1.send({ type: 'presence', clientId: owner1.clientId, state: state(200, { selection: { kind: 'walls', id: 'w1' } }) })
    await until(() => seen(writer).get(owner1.clientId)?.state?.cursor?.x === 200)
    expect(seen(writer).get(owner1.clientId)).toMatchObject({ name: 'owner', state: { selection: { kind: 'walls', id: 'w1' } } })
    expect(owner1.closeCode).toBeNull()
  })

  it('시점(viewpoint, M5-11)도 중계하고 welcome으로 안다고 알린다. 형식이 틀린 시점은 상태째 버린다', async () => {
    const { owner1, writer } = await room()
    expect(owner1.messages.find((m) => m.type === 'welcome')).toMatchObject({ presenceViewpoint: true })
    const viewpoint = { levelId: LEVEL, position: { x: 1200, y: 3400 }, eyeHeight: 1500, heading: 45.5, pitch: -5, mode: 'first-person' as const }
    owner1.send({ type: 'presence', clientId: owner1.clientId, state: state(1, { viewpoint: { ...viewpoint, mode: 'top' as never } }) })
    await sleep(150)
    expect(seen(writer).get(owner1.clientId)!.state).toBeNull()
    owner1.send({ type: 'presence', clientId: owner1.clientId, state: state(2, { viewpoint }) })
    await until(() => seen(writer).get(owner1.clientId)?.state?.cursor?.x === 2)
    expect(seen(writer).get(owner1.clientId)!.state!.viewpoint).toEqual(viewpoint)
    // 시점이 없는 상태(예전 탭)도 그대로 받는다.
    owner1.send({ type: 'presence', clientId: owner1.clientId, state: state(3) })
    await until(() => seen(writer).get(owner1.clientId)?.state?.cursor?.x === 3)
    expect(seen(writer).get(owner1.clientId)!.state).not.toHaveProperty('viewpoint')
  })

  it('잦은 상태는 flushMs마다 하나로 합쳐 보내고, 한도를 넘는 것은 닫지 않고 버린다', async () => {
    const { owner1, writer } = await room()
    const from = writer.messages.length
    for (let i = 1; i <= 30; i++) owner1.send({ type: 'presence', clientId: owner1.clientId, state: state(i) })
    await until(() => seen(writer).get(owner1.clientId)?.state?.cursor?.x === 30)
    await sleep(ROOM_LIMITS.presenceFlushMs * 2)
    expect(presences(writer, from).length).toBeLessThanOrEqual(3)
    // 한도(presenceBurst)를 크게 넘겨도 연결은 그대로이고 장면 변경은 된다.
    for (let i = 0; i < ROOM_LIMITS.presenceBurst * 3; i++) owner1.send({ type: 'presence', clientId: owner1.clientId, state: state(i) })
    owner1.submit([thickness('w1', 150)])
    expect((await owner1.result(1)).type).toBe('confirm')
    expect(owner1.closeCode).toBeNull()
  })

  it('크기 한도를 넘는 상태와 빈도 한도(presenceBurst)를 넘긴 몫은 상대에게 가지 않는다', async () => {
    const { owner1, writer } = await room({ presenceBurst: 3, presencePerSecond: 0.01, presenceMaxBytes: 400 })
    const big = state(999, { levelId: 'x'.repeat(100), selection: { kind: 'walls', id: 'y'.repeat(100) }, moving: [{
      kind: 'fixtures', id: 'z'.repeat(100), position: { x: 1, y: 2, elevation: 0 }, rotation: 0, size: { width: 1, depth: 1, height: 1 },
    }] })
    expect(JSON.stringify({ type: 'presence', clientId: owner1.clientId, state: big }).length).toBeGreaterThan(400)
    owner1.send({ type: 'presence', clientId: owner1.clientId, state: big })
    await sleep(150)
    expect(seen(writer).get(owner1.clientId)!.state).toBeNull()
    // 큰 것은 몫을 쓰기 전에 버리므로 남은 몫은 3이다. 여섯 번 보내면 앞의 셋만 간다.
    for (let i = 1; i <= 6; i++) {
      owner1.send({ type: 'presence', clientId: owner1.clientId, state: state(i) })
      await sleep(ROOM_LIMITS.presenceFlushMs + 30)
    }
    expect(seen(writer).get(owner1.clientId)!.state!.cursor!.x).toBe(3)
    expect(owner1.closeCode).toBeNull()
  })

  it('이어받기 연결(passive)은 접속자로 보이지 않는다', async () => {
    const { r, writer } = await room()
    const lane = await LiveClient.open(r.f.owner, r.path())
    const from = lane.messages.length
    lane.send({ type: 'hello', protocol: PROTOCOL_VERSION, clientId: lane.clientId, lastSeq: 0, epoch: 0, passive: true })
    await lane.waitFor((m) => m.type === 'welcome', from)
    lane.send({ type: 'presence', clientId: lane.clientId, state: state(1) })
    await sleep(200)
    expect(seen(writer).has(lane.clientId)).toBe(false)
    expect(presences(lane)).toEqual([])
  })
})

describe('끊김 (기준 2, 3)', () => {
  it('연결이 끊기면 그 탭의 상태(끄던 자리 포함)가 사라진다', async () => {
    const { owner1, writer } = await room()
    const moving: PresenceState['moving'] = [{
      kind: 'fixtures', id: 'f1', position: { x: 1, y: 2, elevation: 0 }, rotation: 0, size: { width: 1, depth: 1, height: 1 },
    }]
    owner1.send({ type: 'presence', clientId: owner1.clientId, state: state(1, { moving }) })
    await until(() => seen(writer).get(owner1.clientId)?.state?.moving.length === 1)
    owner1.socket.close()
    await until(() => !seen(writer).has(owner1.clientId))
  })

  it('응답 없이 사라진 탭도 heartbeatMs의 두 배 안에 사라진다', async () => {
    const heartbeatMs = 100
    const { owner1, writer } = await room({ heartbeatMs })
    const paused = Date.now()
    ;(owner1.socket as unknown as { _socket: { pause(): void } })._socket.pause()
    await until(() => !seen(writer).has(owner1.clientId), heartbeatMs * 4)
    expect(Date.now() - paused).toBeLessThanOrEqual(heartbeatMs * 2 + ROOM_LIMITS.presenceFlushMs + 100)
    ;(owner1.socket as unknown as { _socket: { resume(): void } })._socket.resume()
  })

  it('같은 clientId로 다시 연결하면 새 연결이 자리를 갖고, 이전 연결이 끊겨도 사라지지 않는다', async () => {
    const { r, owner1, writer } = await room()
    const again = await LiveClient.open(r.f.owner, r.path(), owner1.clientId)
    await again.hello()
    again.send({ type: 'presence', clientId: again.clientId, state: state(7) })
    await until(() => seen(writer).get(owner1.clientId)?.state?.cursor?.x === 7)
    // 자리를 넘겨준 이전 연결이 보낸 상태는 받지 않는다.
    owner1.send({ type: 'presence', clientId: owner1.clientId, state: state(8) })
    await sleep(200)
    expect(seen(writer).get(owner1.clientId)?.state?.cursor?.x).toBe(7)
    owner1.socket.close()
    await sleep(200)
    expect(seen(writer).get(owner1.clientId)?.state?.cursor?.x).toBe(7)
  })
})

describe('저장하지 않음과 우선순위 (기준 5)', () => {
  it('접속 상태는 DB에 남지 않는다', async () => {
    const { r, owner1 } = await room()
    const db = r.h.store.db
    const dump = () => (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`).all() as { name: string }[])
      .map(({ name }) => JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all()))
      .join('\n')
    const before = dump()
    for (let i = 0; i < 20; i++) {
      owner1.send({ type: 'presence', clientId: owner1.clientId, state: state(424242 + i, { selection: { kind: 'walls', id: 'presence-mark' } }) })
      await sleep(5)
    }
    await sleep(200)
    const after = dump()
    expect(after).toBe(before)
    expect(after).not.toContain('presence-mark')
  })

  it('다섯 명이 커서를 쉬지 않고 보내도 장면 변경의 전달이 밀리지 않는다', async () => {
    r = await startRooms()
    const clients = await Promise.all(Array.from({ length: 5 }, () => LiveClient.open(r!.f.owner, r!.path())))
    for (const c of clients) await c.hello()
    let stop = false
    const spam = clients.map(async (c, n) => {
      for (let i = 0; !stop; i++) {
        c.send({ type: 'presence', clientId: c.clientId, state: state(n * 1000 + i) })
        await sleep(2)
      }
    })
    // 접속 상태는 방의 줄에 서지 않는다.
    const live = (await r.manager.open(r.f.spaceId, 'main'))!
    let queued = 0
    for (let i = 0; i < 20; i++) {
      queued = Math.max(queued, live.pending)
      await sleep(5)
    }
    expect(queued).toBe(0)
    const delays: number[] = []
    const [sender, ...others] = clients as [LiveClient, ...LiveClient[]]
    for (let i = 1; i <= 20; i++) {
      const at = Date.now()
      sender.submit([thickness('w1', 100 + i)])
      await Promise.all(others.map((c) => c.waitFor((m): m is ServerMessage => m.type === 'confirm' && m.seq === i)))
      delays.push(Date.now() - at)
      await sleep(20)
    }
    stop = true
    await Promise.all(spam)
    delays.sort((a, b) => a - b)
    // 루프백에서 확정 하나의 전달은 수 ms다. 커서 때문에 flushMs(50ms) 단위로 밀리면 잡힌다.
    expect(delays[Math.floor(delays.length * 0.95) - 1]).toBeLessThan(40)
    for (const c of clients) expect(c.closeCode).toBeNull()
  })

  it('받지 못하고 쌓인 연결에는 보내지 않고, 빠진 뒤에 전체를 다시 보낸다', async () => {
    const limits = { ...ROOM_LIMITS, presenceFlushMs: 10, presenceMaxBuffered: 1000 }
    const fake = (clientId: string, userId: string) => {
      const sent: PresenceMessage[] = []
      const peer = {
        clientId, closed: false, context: { userId }, socket: { bufferedAmount: 0 },
        send: (m: PresenceMessage) => sent.push(structuredClone(m)),
        sendRaw: (data: string) => sent.push(JSON.parse(data) as PresenceMessage),
      }
      return { peer: peer as unknown as Peer & { socket: { bufferedAmount: number } }, sent }
    }
    const presence = new RoomPresence(limits)
    const a = fake('a', 'u1')
    const b = fake('b', 'u2')
    presence.join(a.peer, '가')
    presence.join(b.peer, '나')
    expect(a.sent[0]).toMatchObject({ full: true, self: { clientId: 'a', name: '가' } })
    expect(a.sent[0]!.self!.color).not.toBe(b.sent[0]!.self!.color)
    await sleep(30)
    // b가 받지 못하고 쌓였다. 그동안 a의 상태가 여러 번 바뀐다.
    b.peer.socket.bufferedAmount = 5000
    const before = b.sent.length
    presence.update(a.peer, state(1))
    await sleep(30)
    presence.update(a.peer, state(2))
    await sleep(30)
    expect(b.sent.length).toBe(before)
    expect(a.sent.at(-1)).toMatchObject({ peers: [{ clientId: 'a', state: { cursor: { x: 2 } } }] })
    // 빠지면 바뀐 것이 없어도 전체를 보낸다.
    b.peer.socket.bufferedAmount = 0
    await sleep(40)
    expect(b.sent.slice(before)).toHaveLength(1)
    expect(b.sent.at(-1)).toMatchObject({ full: true, self: { clientId: 'b' } })
    expect(b.sent.at(-1)!.peers.find((p) => p.clientId === 'a')!.state!.cursor).toEqual({ x: 2, y: 0 })
    presence.stop()
  })

  it('이름을 찾는 동안(join 전에) 받은 상태도 잃지 않고, 같은 연결의 hello를 다시 받아도 상태를 이어 간다', async () => {
    const sent: PresenceMessage[] = []
    const peer = {
      clientId: 'a', closed: false, passive: false, context: { userId: 'u1' }, socket: { bufferedAmount: 0 },
      send: (m: PresenceMessage) => sent.push(structuredClone(m)), sendRaw: (d: string) => sent.push(JSON.parse(d) as PresenceMessage),
    } as unknown as Peer
    const other = {
      clientId: 'b', closed: false, passive: false, context: { userId: 'u2' }, socket: { bufferedAmount: 0 },
      send: (m: PresenceMessage) => sent.push(structuredClone(m)), sendRaw: () => {},
    } as unknown as Peer
    const presence = new RoomPresence({ ...ROOM_LIMITS, presenceFlushMs: 5 })
    presence.update(peer, state(9))
    presence.join(peer, '가')
    presence.join(other, '나')
    expect(sent.at(-1)!.peers.find((p) => p.clientId === 'a')!.state!.cursor).toEqual({ x: 9, y: 0 })
    presence.join(peer, '가')
    expect(sent.at(-1)!.peers.find((p) => p.clientId === 'a')!.state!.cursor).toEqual({ x: 9, y: 0 })
    presence.stop()
  })
})
