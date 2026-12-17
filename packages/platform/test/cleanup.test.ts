import { IDBFactory, IDBObjectStore } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PlatformError, type AssetHold, type Platform } from '../src/index.ts'
import { Database, migrations, result } from '../src/web/database.ts'
import { createMemoryPlatform, createWebPlatform } from '../src/web/index.ts'

// 잠금은 저장소와 달리 시험마다 새로 만들 수 없으므로 이름을 바꾼다.
let number = 0
let name: string
const holds: AssetHold[] = []
const holdIn = (platform: Platform) => {
  const hold = platform.assets.hold()
  holds.push(hold)
  return hold
}
beforeEach(() => {
  name = `cleanup-${number++}`
  vi.stubGlobal('indexedDB', new IDBFactory())
})
afterEach(async () => {
  await Promise.all(holds.splice(0).map((hold) => hold.release()))
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const open = () => createWebPlatform(name)
const image = (text: string, type = 'image/png') => new Blob([text], { type })
const tick = () => new Promise<void>((resolve) => { (globalThis as unknown as { setImmediate(run: () => void): void }).setImmediate(resolve) })
/** 문서의 내용을 그대로 이미지 id 목록으로 본다. */
const listed = ({ data }: { data: unknown }) => data as string[]
const has = async (platform: Platform, id: string) => await platform.assets.get(id) !== undefined

describe.each([['브라우저 저장소', open], ['메모리', createMemoryPlatform]] as const)('쓰지 않는 이미지 정리: %s', (_, create) => {
  it('어느 문서에도 없는 것만 지우고, 미디어 타입이 달라도 바이트가 같으면 쓰는 것으로 본다', async () => {
    const platform = create()
    const [used, unused, typed] = await Promise.all(['a', 'b', 'c'].map((t) => platform.assets.put(image(t)))) as [string, string, string]
    await platform.documents.save('1', [used], null)
    await platform.documents.save('2', [typed.replace('image/png', 'image/jpeg')], null)
    expect((await platform.assets.list()).map(({ size }) => size)).toEqual([1, 1, 1])
    expect(await platform.assets.removeUnused(listed)).toBe('done')
    expect([await has(platform, used), await has(platform, unused), await has(platform, typed)]).toEqual([true, false, true])
    expect(await platform.assets.list()).toHaveLength(2)
  })

  it('쥔 이미지는 놓을 때까지 남고, 하나라도 쥐고 있으면 남는다', async () => {
    const platform = create()
    const [first, second] = [holdIn(platform), holdIn(platform)]
    const id = await platform.assets.put(image('a'), first)
    await second.add([id])
    expect(await platform.assets.removeUnused(listed)).toBe('held')
    await first.release()
    expect(await platform.assets.removeUnused(listed)).toBe('held')
    expect(await has(platform, id)).toBe(true)
    await second.release()
    expect(await platform.assets.removeUnused(listed)).toBe('done')
    expect(await has(platform, id)).toBe(false)
  })

  it('무엇을 쓰는지 알 수 없는 문서가 있으면 아무것도 지우지 않고, 같은 이미지를 다시 넣을 수 있다', async () => {
    const platform = create()
    const id = await platform.assets.put(image('a'))
    await platform.documents.save('1', [], null)
    await expect(platform.assets.removeUnused(() => { throw new Error('모름') })).rejects.toThrow()
    expect(await has(platform, id)).toBe(true)
    await platform.assets.removeUnused(listed)
    expect(await has(platform, id)).toBe(false)
    expect(await platform.assets.put(image('a'))).toBe(id)
    expect(await has(platform, id)).toBe(true)
  })
})

describe('여러 탭', () => {
  it('다른 탭이 쥔 이미지는 지우지 않는다', async () => {
    const [mine, other] = [open(), open()]
    const hold = holdIn(other)
    const id = await other.assets.put(image('a'), hold)
    expect(await mine.assets.removeUnused(listed)).toBe('held')
    expect(await has(mine, id)).toBe(true)
  })

  it('정리하는 동안 다른 탭이 같은 이미지를 올려도 올린 쪽에는 항상 남는다', async () => {
    const [mine, other] = [open(), open()]
    for (let i = 0; i < 60; i++) {
      await mine.assets.put(image(`${i}`))
      const hold = holdIn(other)
      const cleaning = mine.assets.removeUnused(listed)
      for (let wait = 0; wait < i % 20; wait++) await tick()
      const id = await other.assets.put(image(`${i}`), hold)
      await cleaning
      expect(await has(other, id)).toBe(true)
      await mine.assets.removeUnused(listed)
      expect(await has(other, id)).toBe(true)
      await hold.release()
    }
  })

  it('쥐고 올려 문서에 저장한 뒤 놓으면, 정리가 어느 때 끼어들어도 남는다', async () => {
    const [mine, other] = [open(), open()]
    let running = true
    const cleaner = (async () => { while (running) await mine.assets.removeUnused(listed) })()
    try {
      for (let i = 0; i < 40; i++) {
        const hold = holdIn(other)
        const id = await other.assets.put(image(`x${i}`), hold)
        await other.documents.save(`${i}`, [id], null)
        await hold.release()
        expect(await has(other, id)).toBe(true)
      }
    } finally {
      running = false
      await cleaner
    }
    expect(await mine.assets.list()).toHaveLength(40)
  })

  it('확인을 시작한 뒤 지우기 전에 다른 탭이 저장할 수 없다', async () => {
    const [mine, other] = [open(), open()]
    const id = await mine.assets.put(image('a'))
    await mine.documents.save('1', [], null)
    let saving: Promise<unknown> | undefined
    const order: string[] = []
    await mine.assets.removeUnused((document) => {
      saving ??= other.documents.save('2', [id], null).then(() => order.push('저장'))
      return listed(document)
    }).then(() => order.push('정리'))
    await saving
    expect(order).toEqual(['정리', '저장'])
  })
})

describe('지우지 않는 경우', () => {
  it('잠금이 없거나 잠금을 확인하지 못하면 지우지 않고, 저장과 읽기는 된다', async () => {
    const platform = open()
    vi.stubGlobal('navigator', {})
    const id = await platform.assets.put(image('a'), holdIn(platform))
    expect(await platform.assets.removeUnused(listed)).toBe('unsupported')
    vi.stubGlobal('navigator', { locks: { query: () => Promise.reject(new Error('x')) } })
    await expect(platform.assets.removeUnused(listed)).rejects.toBeInstanceOf(PlatformError)
    vi.stubGlobal('navigator', { locks: { query: () => new Promise(() => {}) } })
    await expect(platform.assets.removeUnused(listed)).rejects.toBeInstanceOf(PlatformError)
    expect(await has(platform, id)).toBe(true)
    await platform.documents.save('뒤에', [], null)
  })

  it.each([['JSON이 아닌', '{bad'], ['없는', undefined]])('본문이 %s 문서가 있으면 지우지 않는다', async (_, body) => {
    const platform = open()
    const id = await platform.assets.put(image('a'))
    await platform.documents.save('1', [], null)
    await new Database(name, migrations).run(['documentBody'], 'readwrite', async (tx) => {
      const store = tx.objectStore('documentBody')
      if (body === undefined) store.delete('1')
      else store.put(body, '1')
    })
    await expect(platform.assets.removeUnused(listed)).rejects.toMatchObject({ code: 'STORAGE_FAILED' })
    expect(await has(platform, id)).toBe(true)
  })

  it('지우다 실패하면 하나도 지우지 않고 문서도 그대로이며, 다음에는 지운다', async () => {
    const platform = open()
    await Promise.all(['a', 'b', 'c'].map((t) => platform.assets.put(image(t))))
    const document = await platform.documents.save('1', [], null)
    const remove = IDBObjectStore.prototype.delete
    let calls = 0
    const spy = vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementation(function (this: IDBObjectStore, key) {
      if (++calls === 4) throw new DOMException('x', 'UnknownError')
      return remove.call(this, key)
    })
    await expect(platform.assets.removeUnused(listed)).rejects.toMatchObject({ code: 'STORAGE_FAILED' })
    spy.mockRestore()
    expect(await platform.assets.list()).toHaveLength(3)
    expect(await platform.documents.load('1')).toEqual({ ...document, data: [] })
    expect(await platform.assets.removeUnused(listed)).toBe('done')
    expect(await platform.assets.list()).toEqual([])
  })
})

describe('이전 버전의 저장소', () => {
  const old = () => new Database(name, migrations.slice(0, 1))

  it('크기를 적지 않은 이미지도 용량에 넣고 정리한다', async () => {
    await old().run(['assets', 'documentInfo', 'documentBody'], 'readwrite', async (tx) => {
      tx.objectStore('assets').put(new ArrayBuffer(10), 'used')
      tx.objectStore('assets').put(new ArrayBuffer(20), 'unused')
      tx.objectStore('documentInfo').put({ name: '1', revision: 'r', updatedAt: 1 })
      tx.objectStore('documentBody').put('["used:image/png"]', '1')
    })
    const platform = open()
    const sizes = async () => (await platform.assets.list()).map(({ size }) => size).sort()
    expect(await sizes()).toEqual([10, 20])
    expect(await sizes()).toEqual([10, 20])
    expect(await platform.assets.removeUnused(listed)).toBe('done')
    expect(await platform.assets.list()).toEqual([{ id: 'used', size: 10 }])
  })

  it('쥐었다고 알리지 못하는 이전 버전의 탭은 새 버전이 열린 뒤 저장할 수 없다', async () => {
    const tab = old()
    await tab.run(['assets'], 'readonly', (tx) => result(tx.objectStore('assets').count()))
    await open().documents.list()
    await expect(tab.run(['documentBody'], 'readwrite', async () => {})).rejects.toMatchObject({ code: 'STORAGE_OUTDATED' })
  })
})

describe('막힌 저장소와 잠깐의 실패', () => {
  const failing = (error: DOMException) => vi.stubGlobal('indexedDB', {
    open: () => {
      const request = { error } as unknown as IDBOpenDBRequest
      setTimeout(() => request.onerror!(new Event('error')))
      return request
    },
  })
  it('설정으로 막힌 것만 STORAGE_BLOCKED로 알린다', async () => {
    const list = () => open().documents.list()
    failing(new DOMException('', 'UnknownError'))
    await expect(list()).rejects.toMatchObject({ code: 'STORAGE_UNAVAILABLE' })
    failing(new DOMException('', 'InvalidStateError'))
    await expect(list()).rejects.toMatchObject({ code: 'STORAGE_BLOCKED' })
    // Chromium은 이름만으로 가릴 수 없고 localStorage도 함께 막힌다.
    failing(new DOMException('', 'UnknownError'))
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: () => { throw new DOMException('', 'SecurityError') } })
    try {
      await expect(list()).rejects.toMatchObject({ code: 'STORAGE_BLOCKED' })
    } finally {
      delete (globalThis as { localStorage?: unknown }).localStorage
    }
  })
})

describe('메모리 저장소', () => {
  it('겹친 저장과 충돌을 브라우저 저장소와 똑같이 다루고, 다른 저장소와 섞이지 않는다', async () => {
    const { documents } = createMemoryPlatform()
    const saves = [1, 2, 3].map((n) => documents.save('a', n, null))
    await Promise.all(saves)
    expect((await documents.load('a'))!.data).toBe(3)
    await expect(documents.save('a', 4, null)).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(await createMemoryPlatform().documents.list()).toEqual([])
    expect(await open().documents.list()).toEqual([])
    await documents.delete('a')
    expect(await documents.load('a')).toBeUndefined()
  })
})
