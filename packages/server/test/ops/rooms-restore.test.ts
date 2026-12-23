import { createWebSocketTransport, MemoryPendingStore, MemoryTabHub, openCollabClient, type CollabClient } from '@home-renderer/collab'
import { afterEach, describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { WebSocket } from 'ws'
import { resetRooms, RESTORE_EPOCH_JUMP } from '../../src/ops/restore.ts'
import type { Browser } from '../helpers.ts'
import { LiveClient, putWall, sleep, startRooms, thickness, type RoomHarness } from '../rooms/helpers.ts'

let r: RoomHarness | undefined
const clients: CollabClient[] = []
afterEach(async () => {
  for (const c of clients.splice(0)) await c.close()
  await r?.close()
  r = undefined
})

async function until(check: () => boolean, timeoutMs = 5000) {
  const end = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > end) throw new Error('기다린 상태가 되지 않았다')
    await sleep(20)
  }
}

async function openClient(browser: Browser, path: string) {
  const transport = createWebSocketTransport(`${browser.h.base.replace('http', 'ws')}${path}`, {
    createSocket: (url) => new WebSocket(url, { headers: { cookie: browser.cookieHeader, origin: browser.origin! } }) as never,
  })
  const client = await openCollabClient({ room: path, transport, store: new MemoryPendingStore(), tabs: new MemoryTabHub().tab() })
  clients.push(client)
  return client
}

/** DB를 과거로 돌린 것처럼 방의 처리 기록을 지우고 세대를 올린 뒤, 열린 방을 닫아 탭이 다시 연결하게 한다. */
async function rewind(r: RoomHarness) {
  r.h.store.db.exec('BEGIN IMMEDIATE')
  resetRooms(r.h.store.db, Date.now())
  r.h.store.db.exec('COMMIT')
  const room = await r.manager.open(r.f.spaceId, 'main')
  await room!.close('RESTART')
}

describe('DB가 과거로 돌아간 뒤의 실시간 방(M3-17 기준 1·3)', () => {
  it('앞서 있던 탭은 새 세대의 장면을 받고, 다음 편집이 멈추지 않고 확정된다', async () => {
    r = await startRooms()
    const a = await openClient(r.f.owner, r.path())
    const b = await openClient(r.f.writer, r.path())
    await until(() => a.state.status === 'online' && b.state.status === 'online' && a.state.ready)
    for (let i = 0; i < 3; i++) a.submit({ label: '벽', changes: [putWall(`w-before-${i}`, i * 1000)] })
    await until(() => a.state.pending === 0 && a.state.seq === 3)
    const epoch = a.state.epoch

    await rewind(r)
    await until(() => a.state.status === 'online' && a.state.epoch === epoch + RESTORE_EPOCH_JUMP, 10_000)
    // 처리 기록이 지워져 서버는 이 탭의 번호를 모른다. 기다리지 않고 받아야 한다.
    expect(a.submit({ label: '두께', changes: [thickness('w1', 222)] }).ok).toBe(true)
    await until(() => a.state.pending === 0, 10_000)
    await until(() => b.view()?.walls.w1?.thickness === 222, 10_000)
    a.submit({ label: '두께', changes: [thickness('w1', 223)] })
    await until(() => a.state.pending === 0 && b.view()?.walls.w1?.thickness === 223, 10_000)
  }, 30_000)

  it('복구하면 마지막 교체의 원인을 비워 다시 연결한 탭이 원인 모름으로 받는다(M5-8 후속)', async () => {
    r = await startRooms()
    const room = (await r.manager.open(r.f.spaceId, 'main'))!
    await room.replace('merge', (view) => ({ scene: structuredClone(view.scene), write: () => ({ result: undefined }) }))
    expect((await (await LiveClient.open(r.f.owner, r.path())).hello(0, 1)).cause).toBe('merge')
    await rewind(r)
    const welcome = await (await LiveClient.open(r.f.owner, r.path())).hello(0, 1)
    expect(welcome.epoch).toBe(2 + RESTORE_EPOCH_JUMP)
    expect(welcome.cause).toBeUndefined()
  })

  it('원인 열이 생기기 전의 DB도 복구할 수 있다', () => {
    const db = new DatabaseSync(':memory:')
    db.exec("CREATE TABLE room_branches (space_id TEXT, branch_id TEXT, epoch INTEGER, auto_commit_branch TEXT, updated_at INTEGER); INSERT INTO room_branches VALUES ('s', 'main', 3, 'a', 0)")
    expect(resetRooms(db, 1)).toBe(1)
    expect(db.prepare('SELECT epoch, auto_commit_branch FROM room_branches').get()).toEqual({ epoch: 3 + RESTORE_EPOCH_JUMP, auto_commit_branch: null })
    db.close()
  })

  it('보통의 연결은 그대로 앞 번호를 기다린다(세대가 같거나 처음 온 탭)', async () => {
    r = await startRooms()
    const a = await LiveClient.open(r.f.owner, r.path())
    await a.hello()
    a.send(a.submitMessage([thickness('w1', 222)], { opNo: 2 }))
    await sleep(100)
    expect(a.confirms()).toHaveLength(0)
    // 세대를 들고 왔어도 서버에 그 클라이언트의 처리 기록이 있으면 기다린다.
    a.send(a.submitMessage([thickness('w1', 111)], { opNo: 1 }))
    await a.result(2)
    a.socket.close()
    const again = await LiveClient.open(r.f.owner, r.path(), a.clientId)
    await again.hello(2, 999)
    again.send(again.submitMessage([thickness('w1', 333)], { opNo: 4, epoch: 1 }))
    await sleep(100)
    expect(again.confirms()).toHaveLength(0)
  })
})
