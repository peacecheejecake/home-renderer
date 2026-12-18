import { createWebSocketTransport, MemoryPendingStore, MemoryTabHub, openCollabClient, type CollabClient, type Confirm } from '@home-renderer/collab'
import { afterEach, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { openDatabase, transaction } from '../../src/db/sqlite.ts'
import { DiskGuard } from '../../src/ops/disk.ts'
import { partialRequest, type Browser } from '../helpers.ts'
import { png } from '../image-fixtures.ts'
import { LiveClient, putWall, sleep, startRooms, type RoomHarness } from '../rooms/helpers.ts'

let r: RoomHarness | undefined
const clients: CollabClient[] = []
afterEach(async () => {
  for (const c of clients.splice(0)) await c.close()
  await r?.close()
  r = undefined
})

const MB = 1024 * 1024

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

/** 벽 n개를 한 묶음으로. DB가 새 페이지를 써야 할 만큼 크다. */
const manyWalls = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => putWall(`${prefix}${i}`, i * 1000))

describe('디스크 남은 공간 살피기(M3-17 기준 4)', () => {
  it('남은 공간이 기준보다 적으면 업로드를 막고, 잰 값은 잠깐 다시 쓴다', () => {
    let free = 5000 * MB
    let now = 0
    let measured = 0
    const guard = new DiskGuard({ paths: ['/a', '/b'], minFreeBytes: 1024 * MB, intervalMs: 10_000, now: () => now, free: (p) => { measured++; return p === '/a' ? free : 9000 * MB } })
    expect(guard.allowsUploads()).toBe(true)
    free = 500 * MB
    expect(guard.allowsUploads()).toBe(true)
    now += 10_000
    expect(guard.allowsUploads()).toBe(false)
    expect(guard.state).toMatchObject({ freeBytes: 500 * MB, low: true })
    expect(measured).toBe(4)
    // 잴 수 없으면 막지 않는다.
    const broken = new DiskGuard({ paths: ['/x'], minFreeBytes: 1, free: () => { throw new Error('EIO') } })
    expect(broken.allowsUploads()).toBe(true)
  })
})

describe('디스크가 부족할 때(M3-17 기준 4)', () => {
  it('트랜잭션 중 디스크가 차면 원래 오류(database or disk is full)를 그대로 던지고 아무것도 남기지 않는다', () => {
    const db = openDatabase(':memory:')
    db.exec('CREATE TABLE t (x BLOB)')
    db.exec('INSERT INTO t VALUES (randomblob(5000))')
    const pages = (db.prepare('PRAGMA page_count').get() as { page_count: number }).page_count
    db.exec(`PRAGMA max_page_count = ${pages}`)
    expect(() => transaction(db, () => {
      db.exec('INSERT INTO t VALUES (1)')
      db.exec('INSERT INTO t VALUES (randomblob(100000))')
    })).toThrow(/full/)
    expect(db.isTransaction).toBe(false)
    expect(db.prepare('SELECT count(*) AS n FROM t').get()).toEqual({ n: 1 })
    db.close()
  })

  it('업로드는 본문을 읽기 전에 507로 막고, 같은 때 편집은 계속 확정된다', async () => {
    let low = true
    r = await startRooms({ disk: { allowsUploads: () => !low } })
    const { owner } = r.f
    // 본문을 다 보내지 않아도 바로 답한다(큰 본문이 디스크를 더 쓰지 않게).
    const pending = partialRequest(owner, `/api/spaces/${r.f.spaceId}/images`, 'x', 5 * MB)
    const refused = await pending.response
    expect(refused.status).toBe(507)
    expect(JSON.parse(refused.body)).toEqual({ error: 'DISK_FULL' })
    pending.abort()
    const library = await owner.request('POST', '/api/library/images', { body: png({ seed: 3 }), contentType: 'image/png' })
    expect(library.status).toBe(507)

    const a = await LiveClient.open(owner, r.path())
    await a.hello()
    a.submit([putWall('w2')])
    expect(await a.result(1)).toMatchObject({ type: 'confirm', seq: 1 })

    low = false
    const ok = await owner.request('POST', `/api/spaces/${r.f.spaceId}/images`, { body: png({ seed: 3 }), contentType: 'image/png' })
    expect(ok.status).toBe(201)
  })

  it('SQLite에 쓰지 못하면(디스크 가득) 방은 확정을 보내지 않고 다시 열며, 다른 사람에게도 그 변경이 가지 않는다', async () => {
    r = await startRooms()
    const a = await LiveClient.open(r.f.owner, r.path())
    const b = await LiveClient.open(r.f.writer, r.path())
    await a.hello()
    await b.hello()
    a.submit([putWall('w2')])
    await a.result(1)
    await b.result(1, a.clientId)

    const db = r.h.store.db
    const pages = (db.prepare('PRAGMA page_count').get() as { page_count: number }).page_count
    db.exec(`PRAGMA max_page_count = ${pages}`)
    a.submit(manyWalls('full', 200))
    // 방은 저장에 실패하면 모두에게 RESTART로 닫는다. 확정은 오지 않는다.
    expect(await a.closed()).toBeGreaterThan(0)
    await b.closed()
    for (const client of [a, b]) {
      expect(client.messages.filter((m): m is Confirm => m.type === 'confirm').map((c) => c.seq)).toEqual([1])
      expect(client.messages.at(-1)).toEqual({ type: 'closed', reason: 'RESTART' })
    }
    db.exec('PRAGMA max_page_count = 1073741823')
    // 다시 열린 방에는 확정 1까지만 있고 실패한 묶음은 없다.
    const c = await LiveClient.open(r.f.owner, r.path())
    const welcome = await c.hello()
    expect(welcome.seq).toBe(1)
    expect(welcome.snapshot?.scene.walls.full0).toBeUndefined()
    expect(welcome.snapshot?.scene.walls.w2).toBeDefined()
  })

  it('실제 클라이언트는 쓰기가 실패하는 동안 변경을 대기로 두고, 공간이 생기면 다시 보내 한 번만 확정된다', async () => {
    r = await startRooms()
    const a = await openClient(r.f.owner, r.path())
    const b = await openClient(r.f.writer, r.path())
    await until(() => a.state.status === 'online' && b.state.status === 'online' && a.state.ready && b.state.ready)
    const db = r.h.store.db
    const pages = (db.prepare('PRAGMA page_count').get() as { page_count: number }).page_count
    db.exec(`PRAGMA max_page_count = ${pages}`)
    expect(a.submit({ label: '벽 여러 개', changes: manyWalls('big', 200) }).ok).toBe(true)
    await sleep(1500)
    // 확정을 받지 못했으므로 대기로 남고, 상대 화면에도 없다.
    expect(a.state.pending).toBe(1)
    expect(a.state.seq).toBe(0)
    expect(b.view()?.walls.big0).toBeUndefined()

    db.exec('PRAGMA max_page_count = 1073741823')
    await until(() => a.state.pending === 0 && b.view()?.walls.big199 !== undefined, 20_000)
    expect(a.state.seq).toBe(1)
    expect(b.state.seq).toBe(1)
  }, 30_000)
})
