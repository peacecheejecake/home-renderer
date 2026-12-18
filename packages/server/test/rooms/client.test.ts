import { createWebSocketTransport, MemoryPendingStore, MemoryTabHub, openCollabClient, type CollabClient } from '@home-renderer/collab'
import { afterEach, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import type { Browser } from '../helpers.ts'
import { putWall, sleep, startRooms, thickness, type RoomHarness } from './helpers.ts'

let r: RoomHarness
const clients: CollabClient[] = []
afterEach(async () => {
  for (const c of clients.splice(0)) await c.close()
  await r?.close()
})

/** 실제 클라이언트(openCollabClient)를 실제 WebSocket으로 실제 서버에 잇는다. Node에서는 쿠키와 Origin을 머리글로 넣는다. */
async function open(browser: Browser, path: string) {
  const transport = createWebSocketTransport(`${browser.h.base.replace('http', 'ws')}${path}`, {
    createSocket: (url) => new WebSocket(url, { headers: { cookie: browser.cookieHeader, origin: browser.origin! } }) as never,
  })
  const hub = new MemoryTabHub()
  const client = await openCollabClient({ room: path, transport, store: new MemoryPendingStore(), tabs: hub.tab() })
  clients.push(client)
  return client
}

async function until(check: () => boolean, timeoutMs = 3000) {
  const end = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > end) throw new Error('기다린 상태가 되지 않았다')
    await sleep(10)
  }
}

describe('실제 클라이언트와 실제 방', () => {
  it('한 사람의 편집이 다른 사람의 화면에 반영되고, 거절은 이유와 함께 돌아온다', async () => {
    r = await startRooms()
    const a = await open(r.f.owner, r.path())
    const b = await open(r.f.writer, r.path())
    await until(() => a.state.status === 'online' && b.state.status === 'online' && a.state.ready && b.state.ready)
    expect(a.view()?.walls.w1).toBeDefined()

    expect(a.submit({ label: '벽', changes: [putWall('w2')] }).ok).toBe(true)
    await until(() => b.view()?.walls.w2 !== undefined && a.state.pending === 0)
    expect(b.state.seq).toBe(1)

    const rejected: string[] = []
    b.on((event) => { if (event.type === 'rejected') rejected.push(event.rejection.code) })
    b.submit({ label: '없는 벽', changes: [thickness('nope', 10)] })
    await until(() => rejected.length > 0)
    expect(rejected).toEqual(['GONE'])
    expect(b.state.pending).toBe(0)
  })

  it('권한을 회수하면 클라이언트가 forbidden이 되어 다시 연결하지 않는다', async () => {
    r = await startRooms()
    const b = await open(r.f.writer, r.path())
    await until(() => b.state.status === 'online')
    await r.f.owner.request('DELETE', `/api/spaces/${r.f.spaceId}/members/${r.f.ids.writer}`)
    await until(() => b.state.status === 'forbidden')
    // 다시 열어도 업그레이드 거절이 아니라 closed(FORBIDDEN)를 받아 forbidden이 된다.
    const again = await open(r.f.writer, r.path())
    await until(() => again.state.status === 'forbidden')
  })

  it('서버의 방이 다시 열려도(RESTART) 클라이언트가 다시 연결해 이어 간다', async () => {
    r = await startRooms()
    const a = await open(r.f.owner, r.path())
    await until(() => a.state.status === 'online')
    a.submit({ label: '두께', changes: [thickness('w1', 150)] })
    await until(() => a.state.pending === 0)
    const room = (await r.manager.open(r.f.spaceId, 'main'))!
    await room.close('RESTART')
    await until(() => a.state.status === 'online' && r.manager.opened === 2, 10_000)
    a.submit({ label: '두께', changes: [thickness('w1', 160)] })
    await until(() => a.state.pending === 0 && a.state.seq === 2)
  })
})

describe('실제 클라이언트의 접속 상태(M3-9)', () => {
  it('끄는 중간 위치가 상대에게 보이고, 놓은 편집은 한 번 기록되며, 지운 요소의 선택은 removed로 알린다', async () => {
    r = await startRooms()
    const fixture = {
      id: 'f1', levelId: 'level-1', kind: 'built-in-storage', name: '장', position: { x: 1000, y: 1000, elevation: 0 }, rotation: 0,
      size: { width: 600, depth: 400, height: 2000 },
    }
    const a = await open(r.f.owner, r.path())
    const b = await open(r.f.writer, r.path())
    await until(() => a.state.status === 'online' && b.state.status === 'online')
    a.submit({ label: '장', changes: [{ type: 'put', kind: 'fixtures', entity: fixture } as never] })
    await until(() => b.view()?.fixtures.f1 !== undefined)
    await until(() => b.presence.users().length === 2)
    expect(b.presence.users().map((u) => [u.name, u.self])).toEqual([['writer', true], ['owner', false]])

    const body = { ...fixture, kind: 'fixtures' as const, position: { x: 1500, y: 1200, elevation: 0 } }
    a.presence.setLocal({ levelId: 'level-1', moving: [{ kind: 'fixtures', id: 'f1', position: body.position, rotation: 0, size: fixture.size }] })
    await until(() => b.presence.ghosts('level-1').length === 1)
    expect(b.presence.ghosts('level-1')[0]).toMatchObject({ id: 'f1', position: { x: 1500, y: 1200 }, label: 'owner' })
    const seq = b.state.seq
    a.submit({ label: '옮기기', changes: [{ type: 'patch', kind: 'fixtures', id: 'f1', set: { position: body.position }, unset: [] }] })
    a.presence.setLocal({ moving: [] })
    await until(() => b.presence.ghosts('level-1').length === 0 && b.state.seq === seq + 1)
    expect(b.view()!.fixtures.f1!.position).toEqual(body.position)
    await sleep(200)
    expect(b.state.seq).toBe(seq + 1)

    const removed: unknown[] = []
    a.presence.on((e) => { if (e.type === 'removed') removed.push(e.by) })
    a.presence.setLocal({ selection: { kind: 'fixtures', id: 'f1' } })
    await until(() => b.presence.selections('level-1').length === 1)
    b.submit({ label: '지우기', changes: [{ type: 'remove', kind: 'fixtures', id: 'f1' }] })
    await until(() => removed.length === 1)
    expect(removed[0]).toMatchObject({ userId: r.f.ids.writer, name: 'writer' })
    await until(() => b.presence.selections('level-1').length === 0)

    await a.close()
    await until(() => b.presence.users().length === 1)
  })
})
