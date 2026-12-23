import 'fake-indexeddb/auto'
import { homeScene } from '@home-renderer/scene-core/fixtures/home'
import { describe, expect, it } from 'vitest'
import { createIndexedDbPendingStore } from '../src/browser.ts'
import { MemoryPendingStore, type PendingStore, type StoredBatch } from '../src/index.ts'

const batch = (opNo: number, extra: Partial<StoredBatch> = {}): StoredBatch => ({
  opNo, epoch: 1, baseSeq: 0, createdAt: 1,
  batch: { id: `c:${opNo}`, label: '이름', actor: { type: 'user' }, kind: 'edit', changes: [] }, ...extra,
})

let dbNo = 0
const stores: [string, () => PendingStore][] = [
  ['메모리', () => new MemoryPendingStore()],
  ['IndexedDB', () => createIndexedDbPendingStore(`collab-test-${++dbNo}`)],
]

describe.each(stores)('대기 변경 저장소: %s', (_, make) => {
  it('클라이언트마다 묶음과 다음 번호를 두고, 방을 나눈다', async () => {
    const store = make()
    await store.write('r1', 'a', { nextOpNo: 3, put: [batch(2), batch(1)] })
    await store.write('r1', 'b', { put: [batch(1, { stranded: { reason: 'epoch', autoCommitBranch: 'x' } })] })
    await store.write('r2', 'a', { put: [batch(9)] })
    expect((await store.clients('r1')).sort()).toEqual(['a', 'b'])
    expect(await store.read('r1', 'a')).toMatchObject({ nextOpNo: 3, unreadable: 0, batches: [{ opNo: 1 }, { opNo: 2 }] })
    expect((await store.read('r1', 'b')).batches[0]!.stranded).toEqual({ reason: 'epoch', autoCommitBranch: 'x' })
    await store.write('r1', 'a', { nextOpNo: 2, remove: [1] })
    expect(await store.read('r1', 'a')).toMatchObject({ nextOpNo: 3, batches: [{ opNo: 2 }] })
    await store.remove('r1', 'a')
    expect(await store.clients('r1')).toEqual(['b'])
    expect(await store.read('r1', 'a')).toEqual({ nextOpNo: null, batches: [], unreadable: 0 })
    expect(await store.clients('r2')).toEqual(['a'])
  })

  it('보낼 수 없게 된 묶음의 교체 원인을 저장하고, 모르는 원인 값이 있어도 묶음을 읽는다', async () => {
    const store = make()
    await store.write('r1', 'a', { put: [batch(1, { stranded: { reason: 'epoch', cause: 'merge' } })] })
    await store.write('r1', 'b', { put: [batch(1, { stranded: { reason: 'epoch', cause: 'future-cause' as never } })] })
    expect((await store.read('r1', 'a')).batches[0]!.stranded).toEqual({ reason: 'epoch', cause: 'merge' })
    expect(await store.read('r1', 'b')).toMatchObject({ unreadable: 0, batches: [{ opNo: 1, stranded: { reason: 'epoch' } }] })
  })

  it('장면은 더 새로운 것만 쓴다', async () => {
    const store = make()
    await store.writeScene('r', { scene: homeScene, seq: 5, epoch: 1 })
    await store.writeScene('r', { scene: homeScene, seq: 3, epoch: 1 })
    expect(await store.readScene('r')).toMatchObject({ seq: 5, epoch: 1 })
    await store.writeScene('r', { scene: homeScene, seq: 0, epoch: 2 })
    expect(await store.readScene('r')).toMatchObject({ seq: 0, epoch: 2 })
    expect(await store.readScene('none')).toBeNull()
  })

  it('고른 방들의 장면만 지우고 묶음은 남긴다', async () => {
    const store = make()
    for (const room of ['s1/main', 's1/b', 's2/main']) await store.writeScene(room, { scene: homeScene, seq: 1, epoch: 1 })
    await store.write('s1/main', 'a', { put: [batch(1)] })
    await store.removeScenes((room) => room.startsWith('s1/'))
    expect(await store.readScene('s1/main')).toBeNull()
    expect(await store.readScene('s1/b')).toBeNull()
    expect(await store.readScene('s2/main')).not.toBeNull()
    expect((await store.read('s1/main', 'a')).batches).toHaveLength(1)
  })
})

describe('읽을 수 없는 줄', () => {
  it('형식이 다른 줄은 건너뛰고 센다', async () => {
    const store = new MemoryPendingStore()
    store.putRaw('r', 'a', 1, { format: 2, whatever: true })
    await store.write('r', 'a', { put: [batch(2)] })
    expect(await store.read('r', 'a')).toMatchObject({ unreadable: 1, batches: [{ opNo: 2 }] })
  })

  it('IndexedDB에서도 다른 형식의 줄을 지우지 않고 건너뛴다', async () => {
    const name = `collab-test-raw-${++dbNo}`
    const store = createIndexedDbPendingStore(name)
    await store.write('r', 'a', { put: [batch(1)] })
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open(name, 1)
      request.onsuccess = () => {
        const tx = request.result.transaction('batches', 'readwrite')
        tx.objectStore('batches').put({ room: 'r', clientId: 'a', opNo: 2, format: 99 })
        tx.oncomplete = () => { request.result.close(); resolve() }
        tx.onerror = () => reject(tx.error)
      }
    })
    expect(await store.read('r', 'a')).toMatchObject({ unreadable: 1, batches: [{ opNo: 1 }] })
  })
})
