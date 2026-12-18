import type { Memo } from './model.ts'
import { byCreated, createResult, doneResult, parseMemo, placeResult, restoreResult, updateResult } from './ops.ts'
import type { MemoStoreOptions } from './memory.ts'
import { MemoError, type MemoStore } from './store.ts'

/**
 * 이 기기의 브라우저에 두는 메모 저장소(IndexedDB).
 * 집 문서와 다른 데이터베이스에 둔다. 집 문서는 통째로 저장하므로 메모를 거기에 넣으면 두 탭이 쓴 메모 중 하나가 사라진다.
 * 메모마다 한 줄이고 읽기와 쓰기를 한 트랜잭션에서 하므로 여러 탭이 동시에 써도 서로 지우지 않는다.
 * 다른 탭에는 BroadcastChannel로 알린다.
 */
export function createBrowserMemoStore(name = 'home-renderer-memos', options: MemoStoreOptions = {}): MemoStore {
  const now = options.now ?? Date.now
  const listeners = new Set<(ids: string[]) => void>()
  let connection: Promise<IDBDatabase> | undefined
  let channel: BroadcastChannel | undefined

  const emit = (ids: string[]) => listeners.forEach((l) => l(ids))
  /** 다른 탭에 알리는 통로. 이 탭이 듣지 않아도 다른 탭은 들어야 하므로 처음 쓸 때 열고 닫지 않는다. */
  const open = () => {
    if (!channel && typeof BroadcastChannel !== 'undefined') {
      channel = new BroadcastChannel(`memo:${name}`)
      channel.onmessage = (event: MessageEvent<unknown>) =>
        emit(Array.isArray(event.data) ? event.data.filter((v): v is string => typeof v === 'string') : [])
    }
    return channel
  }
  const announce = (ids: string[]) => {
    emit(ids)
    open()?.postMessage(ids)
  }

  function connect(): Promise<IDBDatabase> {
    connection ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name, 1)
      request.onupgradeneeded = () => {
        const store = request.result.createObjectStore(STORE, { keyPath: 'id' })
        store.createIndex('homeId', 'homeId')
      }
      request.onsuccess = () => {
        const db = request.result
        // 다른 탭이 새 버전으로 올리려 하면 닫아 막지 않는다. 다음 요청에서 다시 연다.
        db.onversionchange = () => {
          db.close()
          connection = undefined
        }
        db.onclose = () => { connection = undefined }
        resolve(db)
      }
      request.onerror = () => reject(request.error)
      request.onblocked = () => reject(new Error('다른 탭이 저장소를 쓰고 있어 열지 못했습니다'))
    })
    connection.catch(() => { connection = undefined })
    return connection
  }

  async function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => Promise<T>): Promise<T> {
    let tx: IDBTransaction
    try {
      tx = (await connect()).transaction(STORE, mode)
    } catch (error) {
      throw storageError(error)
    }
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(tx.error ?? new Error('저장이 중단되었습니다'))
    })
    done.catch(() => {})
    try {
      const value = await work(tx.objectStore(STORE))
      await done
      return value
    } catch (error) {
      try {
        tx.abort()
      } catch {
        // 이미 끝났거나 중단된 트랜잭션이다.
      }
      throw error instanceof MemoError ? error : storageError(error)
    }
  }

  const read = async (store: IDBObjectStore, id: string): Promise<Memo | undefined> => {
    const value = await result(store.get(id))
    return value === undefined ? undefined : parseMemo(value)
  }

  /** 하나를 읽어 바꾸고 쓴다. 바뀐 것이 있을 때만 쓰고 알린다. */
  async function change(id: string, next: (stored: Memo | undefined) => Memo): Promise<Memo> {
    let changed = false
    const memo = await run('readwrite', async (store) => {
      const stored = await read(store, id)
      const memo = next(stored)
      if (memo !== stored) {
        changed = true
        store.put(memo)
      }
      return memo
    })
    if (changed) announce([id])
    return memo
  }

  return {
    list: (query) =>
      run('readonly', async (store) => {
        const homeId = query?.homeId
        const rows = await result(homeId === undefined ? store.getAll() : store.index('homeId').getAll(homeId))
        // 다른 버전의 앱이 쓴 줄 하나 때문에 목록 전체를 잃지 않도록 읽을 수 없는 줄은 건너뛴다.
        return rows.flatMap((row) => { try { return [parseMemo(row)] } catch { return [] } }).sort(byCreated)
      }),
    get: (id) => run('readonly', (store) => read(store, id)),
    async create(input) {
      let created: Memo | undefined
      const memo = await run('readwrite', async (store) => {
        const { memo, write } = createResult(await read(store, input.id), input, now())
        if (write) {
          store.put(memo)
          created = memo
        }
        return memo
      })
      if (created) announce([memo.id])
      return memo
    },
    update: (id, patch, expect) => change(id, (stored) => updateResult(stored, id, patch, expect, now())),
    setDone: (id, done) => change(id, (stored) => doneResult(stored, id, done, now())),
    setPlace: (id, place) => change(id, (stored) => placeResult(stored, id, place)),
    async remove(id) {
      const removed = await run('readwrite', async (store) => {
        if ((await result(store.getKey(id))) === undefined) return false
        store.delete(id)
        return true
      })
      if (removed) announce([id])
    },
    async restore(input) {
      const ids = await run('readwrite', async (store) => {
        const seen = new Map<string, Memo>()
        for (const item of input) {
          const memo = restoreResult(seen.get(item.id) ?? (await read(store, item.id)), item)
          if (!memo) continue
          seen.set(memo.id, memo)
          store.put(memo)
        }
        return [...seen.keys()]
      })
      if (ids.length) announce(ids)
      return { skipped: [] }
    },
    subscribe(listener) {
      open()
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}

const STORE = 'memos'

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

function storageError(error: unknown): MemoError {
  return new MemoError('STORAGE', '메모를 저장소에서 읽거나 쓰지 못했습니다', { cause: error })
}
