import { PROTOCOL_VERSION, type Confirm, type Reject, type Reset, type Upcoming, type Welcome } from '@home-renderer/collab'
import { afterEach, describe, expect, it } from 'vitest'
import { RoomManager } from '../../src/rooms/manager.ts'
import { Browser } from '../helpers.ts'
import { LiveClient, putWall, sleep, startRooms, thickness, type RoomHarness } from './helpers.ts'

let r: RoomHarness
afterEach(async () => {
  await r?.close()
})

describe('실시간 방: 기본 흐름', () => {
  it('처음 연결하면 장면 전체를 받고, 확정은 모두에게 간다', async () => {
    r = await startRooms()
    const a = await LiveClient.open(r.f.owner, r.path())
    const b = await LiveClient.open(r.f.writer, r.path())
    const wa = await a.hello()
    await b.hello()
    expect(wa.snapshot?.scene.walls.w1).toBeDefined()
    expect(wa).toMatchObject({ epoch: 1, seq: 0, lastOpNo: 0, confirms: [], rejects: [] })
    a.submit([putWall('w2')])
    const mine = await a.result(1) as Confirm
    const theirs = await b.result(1, a.clientId) as Confirm
    expect(mine).toMatchObject({ type: 'confirm', seq: 1, opNo: 1, userId: r.f.ids.owner, kind: 'edit' })
    expect(theirs).toEqual(mine)
    expect(r.manager.roomCount).toBe(1)
  })

  it('보낸 사람이 적은 사용자 id 대신 연결의 사용자로 기록한다', async () => {
    r = await startRooms()
    const a = await LiveClient.open(r.f.writer, r.path())
    await a.hello()
    // 겉 형식에 userId 자리가 없다. 덧붙이면 메시지째 버린다.
    a.send({ ...a.submitMessage([putWall('w2')]), userId: r.f.ids.owner })
    a.opNo = 0
    a.submit([putWall('w3')])
    const confirm = await a.result(1) as Confirm
    expect(confirm.userId).toBe(r.f.ids.writer)
    expect(confirm.changes[0]).toMatchObject({ type: 'put', entity: { id: 'w3' } })
  })

  it('다시 연결하면 끊긴 사이의 확정, 마지막 처리 번호, 거절을 받는다', async () => {
    r = await startRooms()
    const a = await LiveClient.open(r.f.owner, r.path(), 'tab-reconnect')
    await a.hello()
    a.submit([putWall('w2')])
    a.submit([thickness('nope', 10)])
    await a.result(2)
    const seq = a.seq
    a.socket.close()
    const b = await LiveClient.open(r.f.writer, r.path())
    await b.hello()
    b.submit([putWall('w3', 5000)])
    await b.result(1)

    const again = await LiveClient.open(r.f.owner, r.path(), 'tab-reconnect')
    const welcome = await again.hello(seq, 1)
    expect(welcome.snapshot).toBeUndefined()
    expect(welcome.lastOpNo).toBe(2)
    expect(welcome.confirms.map((c) => c.seq)).toEqual([seq + 1])
    expect(welcome.rejects.map((x) => [x.opNo, x.rejection.code])).toEqual([[2, 'GONE']])
  })

  it('세대가 다르거나 기록보다 오래 끊겼으면 장면 전체를 준다', async () => {
    r = await startRooms({ limits: { logKeep: 2, trimEvery: 1 } })
    const a = await LiveClient.open(r.f.owner, r.path())
    await a.hello()
    for (let i = 0; i < 5; i++) a.submit([thickness('w1', 100 + i + 1)])
    await a.result(5)
    const b = await LiveClient.open(r.f.writer, r.path())
    expect((await b.hello(1, 1)).snapshot?.seq).toBe(5)
    const c = await LiveClient.open(r.f.writer, r.path())
    const fresh = await c.hello(4, 1)
    expect(fresh.snapshot).toBeUndefined()
    expect(fresh.confirms.map((x) => x.seq)).toEqual([5])
    const d = await LiveClient.open(r.f.writer, r.path())
    expect((await d.hello(5, 7)).snapshot?.scene.walls.w1?.thickness).toBe(105)
  })

  it('이어 줄 확정이 크기 한도를 넘으면 기록을 읽지 않고 장면 전체를 준다', async () => {
    r = await startRooms({ limits: { replayMaxBytes: 100_000 } })
    const a = await LiveClient.open(r.f.owner, r.path())
    await a.hello()
    // 같은 벽을 3,000번 고치는 묶음. 확정은 크지만 장면은 작다.
    for (let n = 1; n <= 3; n++) a.submit(Array.from({ length: 3000 }, (_, i) => thickness('w1', 100 + i + n)))
    await a.result(3)
    const b = await LiveClient.open(r.f.writer, r.path())
    const welcome = await b.hello(1, 1)
    expect(welcome.confirms).toEqual([])
    expect(welcome.snapshot?.seq).toBe(3)
    const c = await LiveClient.open(r.f.writer, r.path())
    expect((await c.hello(3, 1)).snapshot).toBeUndefined()
  })

  it('실행 취소의 조건부 변경은 받고, 일반 편집의 조건은 거절한다', async () => {
    r = await startRooms()
    const a = await LiveClient.open(r.f.owner, r.path())
    await a.hello()
    const conditional = { ...thickness('w1', 200), expect: { thickness: [100] as [unknown] } }
    a.submit([conditional])
    expect(((await a.result(1)) as Reject).rejection.code).toBe('MALFORMED')
    a.submit([conditional], { kind: 'undo' })
    expect(await a.result(2)).toMatchObject({ type: 'confirm', kind: 'undo' })
    // 지워진 요소를 고치는 일반 편집은 묶음째 거절(M3-1 5.1), 실행 취소는 건너뛰고 알린다.
    a.submit([{ type: 'remove', kind: 'walls', id: 'w1' }])
    await a.result(3)
    a.submit([thickness('w1', 300)])
    expect(((await a.result(4)) as Reject).rejection.code).toBe('GONE')
    a.submit([{ ...thickness('w1', 300), expect: { thickness: [200] } }], { kind: 'redo' })
    expect(await a.result(5)).toMatchObject({ type: 'confirm', changes: [], notes: [{ code: 'GONE' }] })
  })

  it('그사이 다른 사람이 고친 요소를 고치면 양쪽 확정에 겹침을 싣는다', async () => {
    r = await startRooms()
    const a = await LiveClient.open(r.f.owner, r.path())
    const b = await LiveClient.open(r.f.writer, r.path())
    await a.hello()
    await b.hello()
    const base = a.seq
    a.submit([thickness('w1', 150)], { baseSeq: base })
    await b.result(1, a.clientId)
    b.submit([thickness('w1', 250)], { baseSeq: base })
    const confirm = await b.result(1) as Confirm
    expect(confirm.conflicts).toEqual([{ kind: 'walls', id: 'w1', otherClientId: a.clientId, otherSeq: base + 1 }])
    expect((await a.result(1, b.clientId) as Confirm).conflicts).toHaveLength(1)
  })

  it('세대가 다른 묶음은 EPOCH로 거절한다', async () => {
    r = await startRooms()
    const a = await LiveClient.open(r.f.owner, r.path())
    await a.hello()
    a.submit([putWall('w2')], { epoch: 0 })
    expect(((await a.result(1)) as Reject).rejection.code).toBe('EPOCH')
  })
})

describe('M3-8과 맞춘 것', () => {
  it('빈 묶음도 번호를 처리해 빈 확정을 보내고, 이전 세대의 빈 묶음은 EPOCH로 거절한다', async () => {
    r = await startRooms()
    const a = await LiveClient.open(r.f.owner, r.path())
    await a.hello()
    a.submit([])
    expect(await a.result(1)).toMatchObject({ type: 'confirm', seq: 1, changes: [], notes: [] })
    a.submit([], { epoch: 0 })
    expect(((await a.result(2)) as Reject).rejection.code).toBe('EPOCH')
    const again = await LiveClient.open(r.f.owner, r.path(), a.clientId)
    expect((await again.hello(1, 1)).lastOpNo).toBe(2)
  })

  it('hello에 snapshot: true가 있으면 이을 수 있어도 장면 전체를 준다', async () => {
    r = await startRooms()
    const a = await LiveClient.open(r.f.owner, r.path())
    await a.hello()
    a.submit([putWall('w2')])
    await a.result(1)
    const b = await LiveClient.open(r.f.owner, r.path())
    const from = b.messages.length
    b.send({ type: 'hello', protocol: PROTOCOL_VERSION, clientId: b.clientId, lastSeq: 1, epoch: 1, snapshot: true })
    const welcome = await b.waitFor((m): m is Welcome => m.type === 'welcome', from)
    expect(welcome.snapshot?.seq).toBe(1)
    expect(welcome.snapshot?.scene.walls.w2).toBeDefined()
    expect(welcome.confirms).toEqual([])
    // 없으면 기록으로 잇는다.
    expect((await b.hello(1, 1)).snapshot).toBeUndefined()
  })

  it('조용한 방은 지금 번호(tick)를 주기적으로 보낸다', async () => {
    r = await startRooms({ limits: { tickMs: 50 } })
    const a = await LiveClient.open(r.f.owner, r.path())
    await a.hello()
    a.submit([thickness('w1', 120)])
    await a.result(1)
    expect(await a.waitFor((m) => m.type === 'tick')).toEqual({ type: 'tick', epoch: 1, seq: 1 })
  })

  it('pong이 없는 연결은 끊는다', async () => {
    // 서버와 클라이언트가 한 프로세스라 이벤트 루프가 심장 박동 간격보다 오래 멈추면(부하 때) 다음 확인이 pong을 읽기 전에 돌아
    // 멀쩡한 b도 끊긴다. 50ms였을 때 그랬다. 간격을 넉넉히 두고 a는 두 번의 확인을 넘게 멈춘다.
    r = await startRooms({ limits: { heartbeatMs: 400 } })
    const a = await LiveClient.open(r.f.owner, r.path())
    const b = await LiveClient.open(r.f.owner, r.path())
    await a.hello()
    await b.hello()
    ;(a.socket as unknown as { _socket: { pause(): void } })._socket.pause()
    await sleep(1300)
    ;(a.socket as unknown as { _socket: { resume(): void } })._socket.resume()
    expect(await a.closed()).toBe(1006)
    expect(b.closeCode).toBeNull()
  })

  it('끊긴 사이 되돌리기가 있었으면 welcome에 자동 커밋 브랜치를 준다', async () => {
    r = await startRooms()
    const room = (await r.manager.open(r.f.spaceId, 'main'))!
    await room.reset(structuredClone(room.view.scene), { autoCommitBranch: 'auto-1' })
    const old = await LiveClient.open(r.f.owner, r.path())
    expect(await old.hello(0, 1)).toMatchObject({ epoch: 2, autoCommitBranch: 'auto-1' })
    const fresh = await LiveClient.open(r.f.owner, r.path())
    expect((await fresh.hello(0, 0)).autoCommitBranch).toBeUndefined()
    const current = await LiveClient.open(r.f.owner, r.path())
    expect((await current.hello(0, 2)).autoCommitBranch).toBeUndefined()
    // 방을 다시 열어도(저장소에서 읽어도) 남는다.
    await room.close()
    const later = await LiveClient.open(r.f.owner, r.path())
    expect((await later.hello(0, 1)).autoCommitBranch).toBe('auto-1')
  })

  it('교체의 원인을 reset과, 끊긴 사이 교체가 있었던 탭의 welcome에 싣고 방을 다시 열어도 남긴다(M5-8 후속)', async () => {
    r = await startRooms()
    const room = (await r.manager.open(r.f.spaceId, 'main'))!
    const watching = await LiveClient.open(r.f.owner, r.path())
    await watching.hello()
    const from = watching.messages.length
    await room.replace('merge', (view) => ({ scene: structuredClone(view.scene), write: () => ({ result: undefined }) }))
    const reset = await watching.waitFor((m): m is Reset => m.type === 'reset', from)
    expect(reset).toMatchObject({ epoch: 2, cause: 'merge' })
    expect(reset.autoCommitBranch).toBeUndefined()
    const old = await LiveClient.open(r.f.owner, r.path())
    const welcome = await old.hello(0, 1)
    expect(welcome).toMatchObject({ epoch: 2, cause: 'merge' })
    expect(welcome.autoCommitBranch).toBeUndefined()
    // 처음 여는 탭과 같은 세대의 탭에는 주지 않는다.
    expect((await (await LiveClient.open(r.f.owner, r.path())).hello(0, 0)).cause).toBeUndefined()
    expect((await (await LiveClient.open(r.f.owner, r.path())).hello(0, 2)).cause).toBeUndefined()
    await room.close()
    expect((await (await LiveClient.open(r.f.owner, r.path())).hello(0, 1)).cause).toBe('merge')
    // 원인 없이 바꾸면(Room.reset) 앞 원인이 남지 않는다.
    const reopened = (await r.manager.open(r.f.spaceId, 'main'))!
    await reopened.reset(structuredClone(reopened.view.scene))
    expect((await (await LiveClient.open(r.f.owner, r.path())).hello(0, 2)).cause).toBeUndefined()
    await reopened.replace('revert', (view) => ({ scene: structuredClone(view.scene), write: () => ({ result: undefined, autoCommitBranch: 'auto-9' }) }))
    expect(await (await LiveClient.open(r.f.owner, r.path())).hello(0, 1)).toMatchObject({ epoch: 4, cause: 'revert', autoCommitBranch: 'auto-9' })
  })

  it('되돌리기 예고에만 원인을 싣는다(M5-8 후속)', async () => {
    r = await startRooms()
    const room = (await r.manager.open(r.f.spaceId, 'main'))!
    const a = await LiveClient.open(r.f.owner, r.path())
    await a.hello()
    const from = a.messages.length
    room.notifyUpcoming('reset', 1000, 'merge')
    room.notifyUpcoming('branchGone', 1000)
    await a.waitFor((m): m is Upcoming => m.type === 'upcoming' && m.action === 'branchGone', from)
    expect(a.messages.slice(from).filter((m) => m.type === 'upcoming')).toEqual([
      { type: 'upcoming', action: 'reset', inMs: 1000, cause: 'merge' },
      { type: 'upcoming', action: 'branchGone', inMs: 1000 },
    ])
  })
})

describe('기준 2: 같은 변경을 두 번 받아도 한 번만 적용한다', () => {
  it('같은 opNo를 다시 보내도, 다시 연결해 보내도 한 번만 확정한다', async () => {
    r = await startRooms()
    const a = await LiveClient.open(r.f.owner, r.path(), 'tab-dup')
    await a.hello()
    const message = a.submit([thickness('w1', 120)])
    a.send(message)
    await a.result(1)
    a.send(message)
    a.submit([thickness('w1', 130)])
    await a.result(2)
    expect(a.confirms().map((c) => c.opNo)).toEqual([1, 2])
    a.socket.close()
    const again = await LiveClient.open(r.f.owner, r.path(), 'tab-dup')
    const welcome = await again.hello(a.seq, 1)
    expect(welcome.lastOpNo).toBe(2)
    again.send(message)
    again.send({ ...message, opNo: 2 })
    again.opNo = 2
    again.submit([thickness('w1', 140)])
    await again.result(3)
    expect(again.confirms().map((c) => c.opNo)).toEqual([3])
    const room = await r.manager.open(r.f.spaceId, 'main')
    expect(room!.view.seq).toBe(3)
  })

  it('앞질러 온 번호는 앞 번호가 올 때까지 기다렸다가 순서대로 처리한다', async () => {
    r = await startRooms()
    const a = await LiveClient.open(r.f.owner, r.path())
    await a.hello()
    const second = a.submitMessage([thickness('w1', 222)], { opNo: 2 })
    const first = a.submitMessage([thickness('w1', 111)], { opNo: 1 })
    a.send(second)
    await sleep(50)
    expect(a.confirms()).toHaveLength(0)
    a.send(first)
    await a.result(2)
    expect(a.confirms().map((c) => [c.opNo, c.seq])).toEqual([[1, 1], [2, 2]])
    expect((await r.manager.open(r.f.spaceId, 'main'))!.view.scene.walls.w1!.thickness).toBe(222)
  })
})

describe('기준 3: 읽기 권한자와 로그인하지 않은 연결', () => {
  it('읽기 권한자와 구성원 아닌 사람은 FORBIDDEN으로 닫고, 로그인하지 않은 사람은 업그레이드를 거절한다', async () => {
    r = await startRooms()
    // 로그인한 사람은 연결을 받은 뒤 closed(FORBIDDEN)로 닫는다. 클라이언트가 다시 연결하지 않게 하기 위해서다.
    for (const browser of [r.f.reader, r.f.outsider]) {
      const c = await LiveClient.open(browser, r.path())
      expect(await c.closed()).toBe(4403)
      expect(c.messages).toEqual([{ type: 'closed', reason: 'FORBIDDEN' }])
    }
    // 로그인하지 않았으면 없는 공간과 같은 응답이다(M3-5 기준 4).
    expect(await r.f.anonymous.connect(r.path())).toEqual({ status: 404 })
  })

  it('다른 사용자의 탭 id로는 hello할 수 없다', async () => {
    r = await startRooms()
    const a = await LiveClient.open(r.f.owner, r.path(), 'tab-owned')
    await a.hello()
    const thief = await LiveClient.open(r.f.writer, r.path(), 'tab-owned')
    thief.send({ type: 'hello', protocol: 1, clientId: 'tab-owned', lastSeq: 0, epoch: 0 })
    expect(await thief.closed()).toBe(4403)
    expect(thief.messages).toEqual([{ type: 'closed', reason: 'FORBIDDEN' }])
    a.submit([thickness('w1', 120)])
    expect(await a.result(1)).toMatchObject({ type: 'confirm' })
  })

  it('hello 전의 묶음과 다른 탭 id의 묶음은 처리하지 않는다', async () => {
    r = await startRooms()
    const a = await LiveClient.open(r.f.owner, r.path())
    a.submit([thickness('w1', 120)])
    await a.hello()
    a.send({ ...a.submitMessage([thickness('w1', 130)], { opNo: 1 }), clientId: 'someone-else' })
    await sleep(50)
    expect(a.confirms()).toHaveLength(0)
  })

  it('브랜치가 없으면 BRANCH_GONE으로 닫는다', async () => {
    r = await startRooms()
    const a = await LiveClient.open(r.f.owner, r.path('nope'))
    expect(await a.closed()).toBe(4404)
    expect(a.messages).toEqual([{ type: 'closed', reason: 'BRANCH_GONE' }])
  })

  it('규약 버전이 다르면 PROTOCOL로 닫는다', async () => {
    r = await startRooms()
    const a = await LiveClient.open(r.f.owner, r.path())
    a.send({ type: 'hello', protocol: 999, clientId: a.clientId, lastSeq: 0, epoch: 0 })
    expect(await a.closed()).toBe(1002)
    expect(a.messages).toEqual([{ type: 'closed', reason: 'PROTOCOL' }])
  })
})

describe('기준 5: 잘못된 변경과 너무 크거나 잦은 메시지', () => {
  it('잘못된 묶음과 형식이 틀린 메시지에도 연결을 유지한다', async () => {
    r = await startRooms()
    const a = await LiveClient.open(r.f.owner, r.path())
    await a.hello()
    a.send('not json')
    a.send({ type: 'what' })
    a.send(Buffer.from([1, 2, 3]))
    a.submit([{ type: 'put', kind: 'walls', entity: { id: 'bad' } } as never])
    expect(((await a.result(1)) as Reject).rejection.code).toBe('INVALID')
    a.submit(['garbage' as never])
    expect(((await a.result(2)) as Reject).rejection.code).toBe('MALFORMED')
    a.submit([{ type: 'patch', kind: 'walls', id: 'w1', set: { start: { x: 3000, y: 0 } }, unset: [] }])
    expect(((await a.result(3)) as Reject).rejection.code).toBe('INVALID')
    a.submit([thickness('w1', 120)])
    expect(await a.result(4)).toMatchObject({ type: 'confirm', seq: 1 })
  })

  it('너무 잦으면 RATE로 닫고, 다른 연결은 그대로다', async () => {
    r = await startRooms({ limits: { messagesPerSecond: 5, messageBurst: 10 } })
    const a = await LiveClient.open(r.f.owner, r.path())
    const b = await LiveClient.open(r.f.writer, r.path())
    await a.hello()
    await b.hello()
    for (let i = 0; i < 30; i++) a.submit([thickness('w1', 101 + i)])
    expect(await a.closed()).toBe(1008)
    expect(a.messages.at(-1)).toEqual({ type: 'closed', reason: 'RATE' })
    b.submit([putWall('w9')])
    expect(await b.result(1)).toMatchObject({ type: 'confirm' })
  })

  it('hello를 되풀이하면 RATE로 닫는다', async () => {
    r = await startRooms({ limits: { helloBurst: 3, hellosPerSecond: 0.1 } })
    const a = await LiveClient.open(r.f.owner, r.path())
    for (let i = 0; i < 5; i++) a.send({ type: 'hello', protocol: 1, clientId: a.clientId, lastSeq: 0, epoch: 0 })
    expect(await a.closed()).toBe(1008)
  })

  it('기다리는 묶음이 너무 많으면 RATE로 닫는다', async () => {
    r = await startRooms({ limits: { maxQueuedPerConnection: 5 } })
    const a = await LiveClient.open(r.f.owner, r.path())
    await a.hello()
    // 앞 번호(1)를 보내지 않아 모두 기다린다. 메모리가 끝없이 늘지 않아야 한다.
    for (let i = 2; i < 10; i++) a.submit([thickness('w1', 100 + i)], { opNo: i })
    expect(await a.closed()).toBe(1008)
  })

  it('메시지 크기 한도를 넘으면 연결을 끊는다', async () => {
    r = await startRooms({ limits: { maxMessageBytes: 10_000 } })
    const a = await LiveClient.open(r.f.owner, r.path())
    await a.hello()
    a.submit([{ type: 'put', kind: 'levels', entity: { id: 'big', name: 'x'.repeat(20_000), elevation: 0, ceilingHeight: 2300 } }])
    expect(await a.closed()).toBe(1009)
  })
})

describe('기준 6: 느린 연결', () => {
  // 늦어지지 않았는지는 같은 방에서 느린 연결이 없을 때 같은 양을 보낸 시간과 견준다. 절대 시간(예전 5초)은 다른 시험과 CPU를 나눠 쓰면
  // 넘었다. 보낼 자리를 기다리는 구현이면 느린 연결을 끊을 때까지 멈추므로 기다리는 한도(60초)에 걸리거나 기준 시간의 몇 배가 된다.
  it('받지 않는 연결은 끊고, 다른 사람의 전달은 늦어지지 않는다', { timeout: 120_000 }, async () => {
    const N = 3000
    r = await startRooms({ limits: { maxBufferedBytes: 64 * 1024, messageBurst: 3 * N, messagesPerSecond: 3 * N, maxQueuedPerConnection: 3 * N } })
    const slow = await LiveClient.open(r.f.writer, r.path())
    await slow.hello()
    const a = await LiveClient.open(r.f.owner, r.path())
    const b = await LiveClient.open(r.f.owner, r.path())
    await a.hello()
    await b.hello()
    a.submit([{ type: 'put', kind: 'rooms', entity: { id: 'room1', levelId: 'level-1', name: 'a', type: 'other', anchor: { x: 1, y: 1 } } }])
    await b.result(1, a.clientId)
    /** a가 확정 N개를 보내고 b가 마지막 것까지 받는 데 걸린 시간(묶음마다 400byte쯤) */
    const sendBatch = async () => {
      const first = a.opNo + 1
      const started = performance.now()
      for (let i = first; i < first + N; i++) {
        a.submit([{ type: 'patch', kind: 'rooms', id: 'room1', set: { name: `${i}`.padEnd(190, 'x') }, unset: [] }])
        if (i % 100 === 0) await a.result(i)
      }
      await b.result(first + N - 1, a.clientId, 60_000)
      return performance.now() - started
    }
    // 기준: 느린 연결도 받고 있을 때
    const baseline = await sendBatch()
    expect(slow.closeCode).toBeNull()
    // 받는 쪽 소켓을 멈춘다. 운영체제의 소켓 버퍼가 먼저 차도록 확정을 많이 보내 서버의 보낼 자리가 쌓이게 한다.
    ;(slow.socket as unknown as { _socket: { pause(): void } })._socket.pause()
    const stalled = await sendBatch()
    ;(slow.socket as unknown as { _socket: { resume(): void } })._socket.resume()
    expect(await slow.closed()).toBe(1006)
    if (process.env.ROOM_REPORT) console.log({ baseline, stalled })
    expect(stalled).toBeLessThan(baseline * 3 + 1000)
    const room = await r.manager.open(r.f.spaceId, 'main')
    expect(room!.peerCount).toBe(2)
  })
})

describe('기준 8: 같은 브랜치의 방은 하나', () => {
  it('여러 탭이 동시에 처음 열어도 방과 작업본이 하나다', async () => {
    r = await startRooms()
    const browsers = [r.f.owner, r.f.writer, r.f.owner, r.f.writer, r.f.owner]
    const clients = await Promise.all(browsers.map((b) => LiveClient.open(b, r.path())))
    await Promise.all(clients.map((c) => c.hello()))
    expect(r.manager.opened).toBe(1)
    clients.forEach((c, i) => c.submit([putWall(`par${i}`, i * 2000)]))
    await Promise.all(clients.map((c) => c.result(1)))
    const seqs = clients.map((c) => (c.messages.find((m) => m.type === 'confirm' && m.clientId === c.clientId) as Confirm).seq)
    expect(seqs.sort()).toEqual([1, 2, 3, 4, 5])
    // 모든 탭이 같은 순서로 다섯 확정을 받았다.
    await Promise.all(clients.map((c) => c.waitFor((m): m is Confirm => m.type === 'confirm' && m.seq === 5)))
    const orders = clients.map((c) => c.confirms().map((m) => m.batchId).join())
    expect(new Set(orders).size).toBe(1)
  })

  it('닫히는 중에 다시 열면 닫기가 끝난 뒤 저장된 상태로 새 방을 연다', async () => {
    r = await startRooms({ limits: { idleCloseMs: 0 } })
    const a = await LiveClient.open(r.f.owner, r.path())
    await a.hello()
    for (let i = 1; i <= 20; i++) a.submit([thickness('w1', 100 + i)])
    await a.result(20)
    a.socket.close()
    await a.closed()
    // 닫히는 방과 다시 여는 연결이 겹치게 여러 번 붙었다 끊는다.
    for (let round = 0; round < 5; round++) {
      const b = await LiveClient.open(r.f.writer, r.path())
      const welcome = await b.hello()
      expect(welcome.seq).toBe(20 + round)
      b.submit([thickness('w1', 500 + round)])
      expect(await b.result(1)).toMatchObject({ type: 'confirm', seq: 21 + round })
      b.socket.close()
      await b.closed()
      await sleep(round % 2 === 0 ? 0 : 5)
    }
    expect(r.manager.roomCount).toBeLessThanOrEqual(1)
    const room = await r.manager.open(r.f.spaceId, 'main')
    expect(room!.view).toMatchObject({ seq: 25 })
    expect(room!.view.scene.walls.w1!.thickness).toBe(504)
  })

  it('다른 프로세스가 같은 브랜치를 먼저 썼으면 늦은 방을 닫고, 다시 열면 저장된 상태에서 잇는다', async () => {
    r = await startRooms()
    const a = await LiveClient.open(r.f.owner, r.path())
    await a.hello()
    const elsewhere = new RoomManager({ db: r.h.store.db })
    const room2 = (await elsewhere.open(r.f.spaceId, 'main'))!
    expect(await room2.serverSubmit({
      userId: r.f.ids.owner, clientId: 'agent:x', actor: { type: 'agent', name: 'x' }, label: '', build: () => [thickness('w1', 333)],
    })).toMatchObject({ ok: true })
    a.submit([thickness('w1', 444)])
    expect(await a.closed()).toBe(1012)
    expect(a.confirms()).toHaveLength(0)
    const again = await LiveClient.open(r.f.owner, r.path(), a.clientId)
    const welcome = await again.hello()
    expect(welcome).toMatchObject({ seq: 1, lastOpNo: 0 })
    expect(welcome.snapshot!.scene.walls.w1!.thickness).toBe(333)
    await elsewhere.close()
  })

  it('닫히는 중인 방에는 붙지 않고, 남은 일을 마친 뒤 새 방 하나에 붙는다', async () => {
    r = await startRooms()
    const a = await LiveClient.open(r.f.owner, r.path())
    await a.hello()
    const old = (await r.manager.open(r.f.spaceId, 'main'))!
    let release!: () => void
    const held = old.exclusive(() => new Promise<void>((resolve) => { release = resolve }))
    a.submit([thickness('w1', 150)])
    await sleep(20)
    const closing = old.close('RESTART')
    expect(old.status).toBe('closing')
    const b = await LiveClient.open(r.f.writer, r.path())
    const welcome = b.hello()
    const opens = [1, 2, 3].map(() => r.manager.open(r.f.spaceId, 'main'))
    await sleep(20)
    expect(r.manager.opened).toBe(1)
    release()
    await held
    await closing
    expect((await a.result(1)) as Confirm).toMatchObject({ seq: 1 })
    expect(await a.closed()).toBe(1012)
    expect((await welcome).seq).toBe(1)
    const rooms = await Promise.all(opens)
    expect(new Set(rooms).size).toBe(1)
    expect(rooms[0]).not.toBe(old)
    expect(rooms[0]!.status).toBe('open')
    expect(r.manager.opened).toBe(2)
    b.submit([thickness('w1', 160)])
    expect(await b.result(1)).toMatchObject({ type: 'confirm', seq: 2 })
  })

  it('동시에 open을 불러도 같은 방이다', async () => {
    r = await startRooms()
    const rooms = await Promise.all(Array.from({ length: 10 }, () => r.manager.open(r.f.spaceId, 'main')))
    expect(new Set(rooms).size).toBe(1)
    expect(r.manager.opened).toBe(1)
  })

  it('다른 공간의 main은 다른 방이다', async () => {
    r = await startRooms()
    const other = await r.f.owner.request('POST', '/api/spaces', { json: { name: '다른 집' } })
    const a = await LiveClient.open(r.f.owner, r.path())
    const b = await LiveClient.open(r.f.owner, r.path('main', other.data.id))
    await a.hello()
    await b.hello()
    a.submit([thickness('w1', 777)])
    await a.result(1)
    await sleep(30)
    expect(b.confirms()).toHaveLength(0)
    const roomB = await r.manager.open(other.data.id, 'main')
    expect(roomB!.view.scene.walls.w1!.thickness).toBe(100)
    expect(r.manager.opened).toBe(2)
  })
})

describe('서버 안의 묶음과 되돌리기', () => {
  it('serverSubmit은 다른 묶음과 같은 순서로 확정하고 모두에게 보낸다', async () => {
    r = await startRooms()
    const a = await LiveClient.open(r.f.owner, r.path())
    await a.hello()
    const room = (await r.manager.open(r.f.spaceId, 'main'))!
    const result = await room.serverSubmit({
      userId: r.f.ids.owner, clientId: 'agent:claude', actor: { type: 'agent', name: 'claude' }, label: '에이전트',
      build: (scene) => [thickness('w1', scene.walls.w1!.thickness + 1)],
    })
    expect(result).toMatchObject({ ok: true, confirm: { seq: 1, opNo: 0, clientId: 'agent:claude' } })
    expect(await a.result(0, 'agent:claude')).toMatchObject({ actor: { type: 'agent', name: 'claude' } })
    const rejected = await room.serverSubmit({
      userId: r.f.ids.owner, clientId: 'agent:claude', actor: { type: 'agent', name: 'claude' }, label: 'x',
      build: () => [thickness('missing', 1)],
    })
    expect(rejected).toMatchObject({ ok: false, rejection: { code: 'GONE' } })
  })

  it('사람의 연결로 온 묶음은 actor를 에이전트로 적어도 사람의 편집으로 확정한다(M3-18 보안)', async () => {
    r = await startRooms()
    const a = await LiveClient.open(r.f.owner, r.path())
    await a.hello()
    const b = await LiveClient.open(r.f.writer, r.path())
    await b.hello()
    const message = a.submitMessage([thickness('w1', 321)])
    a.send({ ...message, batch: { ...message.batch, actor: { type: 'agent', name: 'Claude Code' } } })
    const confirm = await a.result(message.opNo)
    expect(confirm).toMatchObject({ type: 'confirm', actor: { type: 'user' }, userId: r.f.ids.owner })
    expect(await b.result(message.opNo, a.clientId)).toMatchObject({ actor: { type: 'user' } })
    // 저장된 변경 기록에도 사람으로 남는다.
    const room = (await r.manager.open(r.f.spaceId, 'main'))!
    const result = await room.serverSubmit({
      userId: r.f.ids.owner, clientId: 'agent:claude', actor: { type: 'agent', name: 'claude' }, label: '에이전트',
      build: (scene) => [thickness('w1', scene.walls.w1!.thickness + 1)],
    })
    expect(result).toMatchObject({ ok: true, confirm: { actor: { type: 'agent', name: 'claude' } } })
  })

  it('reset은 세대를 올려 모두에게 알리고, 이전 세대의 묶음은 거절한다', async () => {
    r = await startRooms()
    const a = await LiveClient.open(r.f.owner, r.path())
    await a.hello()
    a.submit([thickness('w1', 150)])
    await a.result(1)
    const room = (await r.manager.open(r.f.spaceId, 'main'))!
    const scene = structuredClone(room.view.scene)
    scene.walls.w1!.thickness = 999
    const view = await room.reset(scene)
    expect(view).toMatchObject({ epoch: 2, seq: 1 })
    expect(await a.waitFor((m) => m.type === 'reset')).toMatchObject({ epoch: 2, seq: 1 })
    a.submit([thickness('w1', 160)], { epoch: 1 })
    expect(((await a.result(2)) as Reject).rejection.code).toBe('EPOCH')
    const b = await LiveClient.open(r.f.writer, r.path())
    expect((await b.hello(1, 1)).snapshot?.scene.walls.w1!.thickness).toBe(999)
  })
})

describe('여러 브라우저', () => {
  it('같은 사용자의 두 탭은 각자 opNo를 쓴다', async () => {
    r = await startRooms()
    const other = new Browser(r.h)
    await other.login('owner')
    const a = await LiveClient.open(r.f.owner, r.path())
    const b = await LiveClient.open(other, r.path())
    await a.hello()
    await b.hello()
    a.submit([thickness('w1', 120)])
    b.submit([putWall('w5')])
    expect(await a.result(1)).toMatchObject({ type: 'confirm' })
    expect(await b.result(1)).toMatchObject({ type: 'confirm' })
  })
})
