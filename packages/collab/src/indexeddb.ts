import {
  CollabStorageError, PENDING_FORMAT, isNewer, parseStoredBatch,
  type PendingStore, type StoredBatch, type StoredClient, type StoredScene, type StoreWrite,
} from './pending.ts'

/**
 * 브라우저 IndexedDB에 두는 대기 변경 저장소. 집 문서·메모와 다른 데이터베이스다.
 * 묶음마다 한 줄([방, 클라이언트, opNo])이라 여러 탭이 동시에 써도 서로의 줄을 덮지 않는다.
 * 쓰기 하나(write)는 트랜잭션 하나다. 저장 공간이 모자라면 트랜잭션이 QuotaExceededError로 중단되고 CollabStorageError로 알린다.
 */
export function createIndexedDbPendingStore(name = 'home-renderer-collab'): PendingStore {
  let connection: Promise<IDBDatabase> | undefined

  const connect = () => {
    connection ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name, 1)
      request.onupgradeneeded = () => {
        const db = request.result
        db.createObjectStore(BATCHES, { keyPath: ['room', 'clientId', 'opNo'] }).createIndex('client', ['room', 'clientId'])
        db.createObjectStore(CLIENTS, { keyPath: ['room', 'clientId'] }).createIndex('room', 'room')
        db.createObjectStore(SCENES, { keyPath: 'room' })
      }
      request.onsuccess = () => {
        const db = request.result
        // 다른 탭이 새 버전으로 올리려 하면 막지 않고 닫는다. 다음 요청에서 다시 연다.
        db.onversionchange = () => { db.close(); connection = undefined }
        db.onclose = () => { connection = undefined }
        resolve(db)
      }
      request.onerror = () => reject(request.error)
      request.onblocked = () => reject(new Error('다른 탭이 저장소를 쓰고 있어 열지 못했습니다'))
    })
    connection.catch(() => { connection = undefined })
    return connection
  }

  async function run<T>(stores: string[], mode: IDBTransactionMode, work: (tx: IDBTransaction) => Promise<T>): Promise<T> {
    let tx: IDBTransaction
    try {
      tx = (await connect()).transaction(stores, mode)
    } catch (error) {
      throw new CollabStorageError('보내지 못한 변경의 저장소를 열지 못했습니다', { cause: error })
    }
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve()
      // 요청 하나의 오류(할당량 초과 등)는 막지 않아 트랜잭션 전체가 중단되게 한다. 일부만 저장된 채 성공으로 끝나지 않게 하기 위해서다.
      tx.onabort = () => reject(tx.error ?? new Error('저장이 중단되었습니다'))
    })
    done.catch(() => {})
    try {
      const value = await work(tx)
      await done
      return value
    } catch (error) {
      try { tx.abort() } catch { /* 이미 끝났다 */ }
      throw error instanceof CollabStorageError ? error : new CollabStorageError('보내지 못한 변경을 저장하지 못했습니다', { cause: error })
    }
  }

  const range = (room: string, clientId: string) => IDBKeyRange.only([room, clientId])

  return {
    clients: (room) => run([CLIENTS, BATCHES], 'readonly', async (tx) => {
      const ids = new Set<string>()
      for (const row of await result(tx.objectStore(CLIENTS).index('room').getAll(room)) as { clientId: string }[]) ids.add(row.clientId)
      const keys = await result(tx.objectStore(BATCHES).getAllKeys(IDBKeyRange.bound([room], [room, []]))) as [string, string, number][]
      for (const key of keys) ids.add(key[1])
      return [...ids]
    }),
    read: (room, clientId) => run([CLIENTS, BATCHES], 'readonly', async (tx): Promise<StoredClient> => {
      const meta = await result(tx.objectStore(CLIENTS).get([room, clientId])) as { nextOpNo?: number } | undefined
      const rows = await result(tx.objectStore(BATCHES).index('client').getAll(range(room, clientId)))
      const batches: StoredBatch[] = []
      let unreadable = 0
      for (const row of rows) {
        const batch = parseStoredBatch(row)
        if (batch) batches.push(batch)
        else unreadable += 1
      }
      batches.sort((a, b) => a.opNo - b.opNo)
      return { nextOpNo: meta?.nextOpNo ?? null, batches, unreadable }
    }),
    write: (room, clientId, ops: StoreWrite) => run([CLIENTS, BATCHES], 'readwrite', async (tx) => {
      const clients = tx.objectStore(CLIENTS)
      const batches = tx.objectStore(BATCHES)
      if (ops.nextOpNo !== undefined) {
        const meta = await result(clients.get([room, clientId])) as { nextOpNo?: number } | undefined
        clients.put({ room, clientId, nextOpNo: Math.max(meta?.nextOpNo ?? 0, ops.nextOpNo) })
      }
      for (const batch of ops.put ?? []) batches.put({ ...batch, room, clientId, format: PENDING_FORMAT })
      for (const opNo of ops.remove ?? []) batches.delete([room, clientId, opNo])
    }),
    remove: (room, clientId) => run([CLIENTS, BATCHES], 'readwrite', async (tx) => {
      tx.objectStore(CLIENTS).delete([room, clientId])
      const store = tx.objectStore(BATCHES)
      for (const key of await result(store.index('client').getAllKeys(range(room, clientId)))) store.delete(key)
    }),
    readScene: (room) => run([SCENES], 'readonly', async (tx) => {
      const row = await result(tx.objectStore(SCENES).get(room)) as (StoredScene & { room: string }) | undefined
      return row ? { scene: row.scene, seq: row.seq, epoch: row.epoch } : null
    }),
    writeScene: (room, scene) => run([SCENES], 'readwrite', async (tx) => {
      const store = tx.objectStore(SCENES)
      const old = await result(store.get(room)) as StoredScene | undefined
      if (old && !isNewer(scene, old)) return
      store.put({ room, ...scene })
    }),
    removeScenes: (match) => run([SCENES], 'readwrite', async (tx) => {
      const store = tx.objectStore(SCENES)
      for (const key of await result(store.getAllKeys())) if (typeof key === 'string' && match(key)) store.delete(key)
    }),
  }
}

const BATCHES = 'batches'
const CLIENTS = 'clients'
const SCENES = 'scenes'

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}
