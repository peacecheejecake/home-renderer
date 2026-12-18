import { IDBFactory } from 'fake-indexeddb'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createBrowserMemoStore, createMemoryMemoStore, MemoError } from '../src/index.ts'
import { describeMemoStore } from '../src/testing.ts'

afterEach(() => vi.unstubAllGlobals())

describeMemoStore('메모리', async (now) => {
  const store = createMemoryMemoStore({ now })
  return { a: store, b: store }
})

let db = 0
describeMemoStore('브라우저(IndexedDB)', async (now) => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  const name = `memo-test-${++db}`
  // 두 탭처럼 서로 다른 연결과 알림 통로를 쓴다.
  return { a: createBrowserMemoStore(name, { now }), b: createBrowserMemoStore(name, { now }) }
})

describe('브라우저 저장소의 실패', () => {
  it('저장소를 열 수 없으면 STORAGE로 실패하고, 원인이 사라지면 다시 연다', async () => {
    const factory = new IDBFactory()
    const open = vi.fn(() => { throw new DOMException('막힘', 'SecurityError') })
    vi.stubGlobal('indexedDB', { open })
    const store = createBrowserMemoStore('memo-fail')
    const error = await store.list().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(MemoError)
    expect((error as MemoError).code).toBe('STORAGE')
    vi.stubGlobal('indexedDB', factory)
    expect(await store.list()).toEqual([])
  })

  it('읽을 수 없는 줄이 있어도 나머지 목록은 읽는다', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory())
    const store = createBrowserMemoStore('memo-broken')
    await store.create({ id: 'm1', homeId: 'h', target: { kind: 'home' }, place: null, text: '정상' })
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open('memo-broken', 1)
      request.onsuccess = () => {
        const tx = request.result.transaction('memos', 'readwrite')
        tx.objectStore('memos').put({ id: 'bad', homeId: 'h', text: 1 })
        tx.oncomplete = () => { request.result.close(); resolve() }
        tx.onerror = () => reject(tx.error)
      }
    })
    expect((await store.list()).map((m) => m.id)).toEqual(['m1'])
    expect((await store.list({ homeId: 'h' })).map((m) => m.id)).toEqual(['m1'])
  })
})
