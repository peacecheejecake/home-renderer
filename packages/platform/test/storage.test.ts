import { IDBDatabase, IDBFactory, IDBObjectStore } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PlatformError, type DocumentStore } from '../src/index.ts'
import { Database, migrations, result, type Migration } from '../src/web/database.ts'
import { createWebPlatform } from '../src/web/index.ts'
import { sha256, sha256Hex } from '../src/web/sha256.ts'

const DB = 'test'
const code = async (promise: Promise<unknown>) => {
  const error = await promise.then(() => undefined, (e: unknown) => e)
  expect(error).toBeInstanceOf(PlatformError)
  return (error as PlatformError).code
}
const open = () => createWebPlatform(DB)
const bytesOf = async (blob: Blob | undefined) => blob && new Uint8Array(await blob.arrayBuffer())
const countAssets = () =>
  new Database(DB, migrations).run(['assets'], 'readonly', (tx) => result(tx.objectStore('assets').count()))
const quota = () => new DOMException('full', 'QuotaExceededError')

beforeEach(() => vi.stubGlobal('indexedDB', new IDBFactory()))
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('SHA-256', () => {
  it('직접 계산한 값이 crypto.subtle과 같다', async () => {
    for (let length = 0; length < 260; length++) {
      const data = crypto.getRandomValues(new Uint8Array(length)).buffer
      expect(sha256(data)).toEqual(new Uint8Array(await crypto.subtle.digest('SHA-256', data)))
    }
  })

  it('crypto.subtle이 없어도 같은 id를 만든다', async () => {
    const data = new TextEncoder().encode('abc').buffer
    const expected = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    expect(await sha256Hex(data)).toBe(expected)
    vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) })
    expect(await sha256Hex(data)).toBe(expected)
    const { assets } = open()
    expect(await bytesOf(await assets.get(await assets.put(new Blob([data]))))).toEqual(new Uint8Array(data))
  })
})

describe('이미지 저장', () => {
  it('다시 열어도 바이트와 미디어 타입이 같다', async () => {
    const bytes = crypto.getRandomValues(new Uint8Array(5000))
    const id = await open().assets.put(new Blob([bytes], { type: 'image/png' }))
    const asset = await open().assets.get(id)
    expect(asset?.type).toBe('image/png')
    expect(await bytesOf(asset)).toEqual(bytes)
  })

  it('같은 내용은 동시에 넣어도 한 번만 저장한다', async () => {
    const { assets } = open()
    const ids = await Promise.all([1, 2, 3].map(() => assets.put(new Blob(['a'], { type: 'image/png' }))))
    expect(new Set(ids).size).toBe(1)
    expect(await countAssets()).toBe(1)
  })

  it('바이트가 같고 타입이 다르면 바이트는 한 번만 저장하고 각자의 타입으로 읽는다', async () => {
    const { assets } = open()
    const types = ['', 'image/png', 'text/plain;charset=utf-8', 'a:b']
    for (const type of types) {
      expect((await assets.get(await assets.put(new Blob(['a'], { type }))))?.type).toBe(type)
    }
    expect(await countAssets()).toBe(1)
  })

  it('없는 id는 undefined다', async () => {
    const { assets } = open()
    for (const id of ['', ':', 'nope', 'nope:image/png']) expect(await assets.get(id)).toBeUndefined()
  })

  it('읽을 수 없는 파일은 저장소 오류와 구분한다', async () => {
    const blob = new Blob(['a'])
    blob.arrayBuffer = () => Promise.reject(new DOMException('gone', 'NotReadableError'))
    expect(await code(open().assets.put(blob))).toBe('FILE_UNREADABLE')
  })
})

describe('문서 저장', () => {
  it('저장, 읽기, 목록, 삭제', async () => {
    const { documents } = open()
    vi.spyOn(Date, 'now').mockReturnValueOnce(100).mockReturnValueOnce(200)
    const a = await documents.save('a', { x: [1, null, '가'] }, null)
    const b = await documents.save('b', 'text', null)
    expect(a).toEqual({ name: 'a', revision: expect.any(String), updatedAt: 100 })
    expect(await open().documents.load('a')).toEqual({ ...a, data: { x: [1, null, '가'] } })
    expect(await documents.list()).toEqual([b, a])
    await documents.delete('a')
    await documents.delete('a')
    expect(await documents.load('a')).toBeUndefined()
    expect(await documents.list()).toEqual([b])
  })

  it('부른 시점의 내용을 저장한다', async () => {
    const { documents } = open()
    const data = { n: 1 }
    const saving = documents.save('a', data, null)
    data.n = 2
    await saving
    expect((await documents.load('a'))?.data).toEqual({ n: 1 })
  })

  it('겹쳐서 부른 저장은 부른 순서대로 남고, 읽기는 앞선 저장을 기다린다', async () => {
    const { documents } = open()
    const { revision } = await documents.save('a', 0, null)
    const saves = [1, 2, 3, 4].map((n) => documents.save('a', n, revision))
    const loaded = await documents.load('a')
    const last = (await Promise.all(saves)).at(-1)!
    expect(loaded).toEqual({ ...last, data: 4 })
    expect(await documents.save('a', 5, last.revision)).toBeTruthy()
  })

  it('앞선 저장의 새 revision을 받은 저장과 받기 전의 저장이 섞여도 이어진다', async () => {
    const { documents } = open()
    const first = documents.save('a', 1, null)
    const second = documents.save('a', 2, null)
    const third = documents.save('a', 3, (await first).revision)
    await Promise.all([second, third])
    expect((await documents.load('a'))?.data).toBe(3)
  })

  it('끝난 저장의 이전 base로 저장하면 충돌이다', async () => {
    const { documents } = open()
    await documents.save('a', 1, null)
    expect(await code(documents.save('a', 2, null))).toBe('CONFLICT')
    expect((await documents.load('a'))?.data).toBe(1)
  })

  describe('다른 탭이 그사이', () => {
    let mine: DocumentStore
    let other: DocumentStore
    let base: string
    beforeEach(async () => {
      mine = open().documents
      other = open().documents
      base = (await mine.save('a', 'base', null)).revision
    })

    it('저장했으면 겹쳐 부른 저장까지 모두 알리고 덮어쓰지 않는다', async () => {
      await other.save('a', 'other', base)
      const codes = await Promise.all([1, 2].map((n) => code(mine.save('a', n, base))))
      expect(codes).toEqual(['CONFLICT', 'CONFLICT'])
      const latest = (await mine.load('a'))!
      expect(latest.data).toBe('other')
      await mine.save('a', 'resolved', latest.revision)
      expect((await other.load('a'))?.data).toBe('resolved')
    })

    it('지웠거나 지우고 다시 만들었으면 알린다', async () => {
      await other.delete('a')
      expect(await code(mine.save('a', 1, base))).toBe('CONFLICT')
      await other.save('a', 'new', null)
      expect(await code(mine.save('a', 1, base))).toBe('CONFLICT')
      expect((await mine.load('a'))?.data).toBe('new')
    })

    it('동시에 저장하면 한쪽만 성공한다', async () => {
      const results = await Promise.allSettled([mine.save('a', 1, base), other.save('a', 2, base)])
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    })
  })

  it('저장 중에 지우면 지워진 채로 남고, 그 뒤 새로 만들 수 있다', async () => {
    const { documents } = open()
    const saving = documents.save('a', 1, null)
    const deleting = documents.delete('a')
    const creating = documents.save('a', 2, null)
    await Promise.all([saving, deleting, creating])
    expect((await documents.load('a'))?.data).toBe(2)
    void documents.save('a', 3, (await creating).revision)
    await documents.delete('a')
    expect(await documents.load('a')).toBeUndefined()
  })

  it('JSON으로 나타낼 수 없는 값은 거부하고 이전 내용을 남긴다', async () => {
    const { documents } = open()
    const { revision } = await documents.save('a', 1, null)
    const cycle: Record<string, unknown> = {}
    cycle.self = cycle
    for (const bad of [undefined, cycle, { x: NaN }, [Infinity], 1n]) {
      expect(await code(documents.save('a', bad, revision))).toBe('INVALID_DOCUMENT')
    }
    expect((await documents.load('a'))?.data).toBe(1)
  })
})

describe('저장 실패', () => {
  it('공간이 부족하면 알리고 이전 내용을 남기며, 다음 저장은 이어진다', async () => {
    const { documents, assets } = open()
    const { revision } = await documents.save('a', 'old', null)
    const put = IDBObjectStore.prototype.put
    // 정보를 쓴 뒤 본문에서 실패해야 함께 되돌리는지 확인할 수 있다.
    const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...args) {
      if (this.name !== 'documentInfo') throw quota()
      return put.apply(this, args)
    })
    const failed = documents.save('a', 'new', revision)
    const overlapping = documents.save('a', 'newer', revision)
    expect(await code(failed)).toBe('STORAGE_FULL')
    expect(await code(overlapping)).toBe('STORAGE_FULL')
    expect(await code(assets.put(new Blob(['x'])))).toBe('STORAGE_FULL')
    spy.mockRestore()
    expect(await documents.load('a')).toMatchObject({ revision, data: 'old' })
    await documents.save('a', 'retry', revision)
    expect((await documents.load('a'))?.data).toBe('retry')
  })

  it('확정 단계에서 공간이 부족해도 성공으로 끝나지 않는다', async () => {
    const { documents } = open()
    const { revision } = await documents.save('a', 'old', null)
    const put = IDBObjectStore.prototype.put
    const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...args) {
      const request = put.apply(this, args)
      if (this.name === 'documentBody') {
        Object.defineProperty(this.transaction, 'error', { get: quota })
        request.addEventListener('success', () => this.transaction.abort())
      }
      return request
    })
    expect(await code(documents.save('a', 'new', revision))).toBe('STORAGE_FULL')
    spy.mockRestore()
    expect((await documents.load('a'))?.data).toBe('old')
  })

  it('저장소가 없거나 접근이 막히면 알리고, 풀리면 다시 쓸 수 있다', async () => {
    const { documents, assets } = open()
    const factory = indexedDB
    vi.stubGlobal('indexedDB', undefined)
    expect(await code(documents.list())).toBe('STORAGE_UNAVAILABLE')
    vi.stubGlobal('indexedDB', { open: () => { throw new DOMException('', 'SecurityError') } })
    expect(await code(assets.put(new Blob(['x'])))).toBe('STORAGE_UNAVAILABLE')
    expect(await code(documents.save('a', 1, null))).toBe('STORAGE_UNAVAILABLE')
    vi.stubGlobal('indexedDB', factory)
    await documents.save('a', 1, null)
  })

  it('저장소가 응답하지 않으면 기다림을 끝낸다', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('indexedDB', { open: () => ({}) })
    const failed = code(open().documents.list())
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await failed).toBe('STORAGE_UNAVAILABLE')
  })
})

describe('스키마 버전', () => {
  const next: Migration[] = [...migrations, (db, tx) => {
    db.createObjectStore('extra')
    tx.objectStore('documentBody').put('"added"', 'b')
  }]
  const upgrade = () => new Database(DB, next).run(['documentBody'], 'readonly', async (tx) => {
    expect(Array.from(tx.db.objectStoreNames)).toContain('extra')
    return Promise.all(['a', 'b'].map((key) => result(tx.objectStore('documentBody').get(key))))
  })

  it('열려 있는 탭이 있어도 데이터를 잃지 않고 올리고, 이전 버전 탭에는 새로 고침이 필요하다고 알린다', async () => {
    const { documents } = open()
    const { revision } = await documents.save('a', { n: 1 }, null)
    expect(await upgrade()).toEqual(['{"n":1}', '"added"'])
    expect(await code(documents.save('a', 2, revision))).toBe('STORAGE_OUTDATED')
    expect(await upgrade()).toEqual(['{"n":1}', '"added"'])
  })

  it('올리다 실패하면 이전 데이터가 남는다', async () => {
    await open().documents.save('a', 1, null)
    const broken = new Database(DB, [...migrations, (db) => {
      db.deleteObjectStore('documentBody')
      throw new Error('실패')
    }])
    expect(await code(broken.run(['assets'], 'readonly', async () => {}))).toBe('STORAGE_UNAVAILABLE')
    expect((await open().documents.load('a'))?.data).toBe(1)
  })

  it('연결이 닫혀도 다시 연다', async () => {
    const { documents } = open()
    await documents.save('a', 1, null)
    const { transaction } = IDBDatabase.prototype
    const spy = vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementationOnce(function (this: IDBDatabase, ...args) {
      this.close()
      return transaction.apply(this, args)
    })
    expect((await documents.load('a'))?.data).toBe(1)
    expect(spy).toHaveBeenCalledTimes(2)
  })
})
