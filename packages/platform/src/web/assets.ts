import { PlatformError, type AssetHold, type AssetStore } from '../index.ts'
import { result, type Database } from './database.ts'
import { parseBody } from './documents.ts'
import { sha256Hex } from './sha256.ts'

/**
 * id는 `<SHA-256>` 또는 `<SHA-256>:<미디어 타입>`이다. 바이트는 해시로만 저장해서
 * 같은 바이트를 다른 미디어 타입으로 넣어도 한 번만 저장하고, 각자 넣은 타입으로 돌려준다.
 */
export function splitId(id: string): { hash: string; type: string } {
  const separator = id.indexOf(':')
  return separator < 0 ? { hash: id, type: '' } : { hash: id.slice(0, separator), type: id.slice(separator + 1) }
}

export async function identify(data: Blob): Promise<{ bytes: ArrayBuffer; hash: string; id: string }> {
  let bytes: ArrayBuffer
  try {
    bytes = await data.arrayBuffer()
  } catch (cause) {
    throw new PlatformError('FILE_UNREADABLE', '파일을 읽지 못했습니다', { cause })
  }
  const hash = await sha256Hex(bytes)
  return { bytes, hash, id: data.type ? `${hash}:${data.type}` : hash }
}

/** 잠금 목록이 이보다 늦으면 정리를 그만둔다. 기다리는 동안 다른 저장이 모두 밀린다. */
const QUERY_TIMEOUT = 2000

/** https나 localhost가 아닌 주소로 열었거나 오래된 브라우저에는 없다. 같은 주소의 탭은 모두 같은 처지다. */
const getLocks = () => (globalThis.navigator as { locks?: LockManager } | undefined)?.locks

/** 탭이 쥔 이미지는 해시를 이름에 넣은 Web Locks의 공유 잠금으로 나타낸다. 탭이 사라지면 브라우저가 풀어 준다. */
export function createAssetStore(database: Database, scope: string): AssetStore {
  const lockName = (hash: string) => `${scope}/image/${hash}`

  return {
    async put(data, hold) {
      const { bytes, hash, id } = await identify(data)
      // 먼저 쥐고 저장한다. 반대로 하면 그 사이에 다른 탭의 정리가 지울 수 있다.
      await hold?.add([hash])
      await database.run(['assets', 'assetSizes'], 'readwrite', async (tx) => {
        const assets = tx.objectStore('assets')
        if (await result(assets.getKey(hash)) === undefined) {
          // Blob을 그대로 넣으면 저장하지 못하는 WebKit 환경이 있어 바이트로 넣는다.
          assets.put(bytes, hash)
          tx.objectStore('assetSizes').put(bytes.byteLength, hash)
        }
      })
      return id
    },

    async get(id) {
      const { hash, type } = splitId(id)
      const bytes: ArrayBuffer | undefined = await database.run(['assets'], 'readonly', (tx) =>
        result(tx.objectStore('assets').get(hash)))
      return bytes && new Blob([bytes], { type })
    },

    hold(): AssetHold {
      let release = () => {}
      const released = new Promise<void>((resolve) => { release = resolve })
      const granted = new Map<string, Promise<void>>()
      const ended: Promise<unknown>[] = []
      const take = (hash: string, locks: LockManager) => new Promise<void>((resolve, reject) => {
        // 아무도 배타 잠금을 걸지 않으므로 기다리는 일 없이 잡힌다.
        const end = locks.request(lockName(hash), { mode: 'shared' }, () => {
          resolve()
          return released
        })
        end.catch((cause: unknown) => reject(new PlatformError('STORAGE_FAILED', '이미지를 쓰는 중이라고 표시하지 못했습니다', { cause })))
        ended.push(end)
      })
      return {
        async add(ids) {
          const locks = getLocks()
          // 잠금이 없는 환경에서는 removeUnused도 지우지 않는다.
          if (!locks) return
          await Promise.all(Array.from(ids, (id) => {
            const { hash } = splitId(id)
            const taking = granted.get(hash) ?? take(hash, locks)
            granted.set(hash, taking)
            return taking
          }))
        },
        async release() {
          release()
          await Promise.allSettled(ended)
        },
      }
    },

    async list() {
      const [keys, sizes] = await database.run(['assets', 'assetSizes'], 'readonly', async (tx) => {
        const store = tx.objectStore('assetSizes')
        const [all, names, values] = await Promise.all([
          result(tx.objectStore('assets').getAllKeys()), result(store.getAllKeys()), result<number[]>(store.getAll())])
        return [all as string[], new Map(names.map((name, i) => [name as string, values[i]!]))] as const
      })
      const missing = keys.filter((hash) => !sizes.has(hash))
      // 메모리에 한꺼번에 올리지 않도록 하나씩 읽는다.
      for (const hash of missing) {
        const bytes: ArrayBuffer | undefined = await database.run(['assets'], 'readonly', (tx) =>
          result(tx.objectStore('assets').get(hash)))
        if (bytes) sizes.set(hash, bytes.byteLength)
      }
      if (missing.length > 0) {
        // 적어 두지 못하면 다음에 다시 읽으면 된다.
        await database.run(['assetSizes'], 'readwrite', async (tx) => {
          for (const hash of missing) if (sizes.has(hash)) tx.objectStore('assetSizes').put(sizes.get(hash), hash)
        }).catch(() => {})
      }
      return keys.flatMap((id) => sizes.has(id) ? { id, size: sizes.get(id)! } : [])
    },

    /**
     * 문서 확인, 쥔 이미지 확인, 삭제를 쓰기 트랜잭션 하나에서 한다. 이 동안 다른 탭은 문서도 이미지도 쓰지 못하므로
     * 확인한 뒤 지우기 전에 쓰기 시작하는 틈이 없다. 쓰는 쪽은 언제나 쥔 뒤에 저장하거나 문서를 다시 확인하고,
     * 문서를 저장한 뒤에 놓는다. 그래서 이 트랜잭션보다 앞선 일은 문서나 잠금 중 하나에 보이고, 뒤의 일은 지워진 것을 본다.
     */
    async removeUnused(idsIn) {
      const locks = getLocks()
      if (!locks) return 'unsupported'
      return database.run(['assets', 'assetSizes', 'documentInfo', 'documentBody'], 'readwrite', async (tx) => {
        const assets = tx.objectStore('assets')
        const unused = new Set(await result(assets.getAllKeys()) as string[])
        if (unused.size === 0) return 'done'

        const bodies = tx.objectStore('documentBody')
        const names = new Set([
          ...await result(tx.objectStore('documentInfo').getAllKeys()), ...await result(bodies.getAllKeys())] as string[])
        for (const name of names) {
          const body = await result<string | undefined>(bodies.get(name))
          // 본문이 없는 문서도 무엇을 쓰는지 알 수 없으므로 깨진 문서로 본다.
          for (const id of idsIn({ name, data: parseBody(body ?? '') })) unused.delete(splitId(id).hash)
        }
        if (unused.size === 0) return 'done'

        const held = await during(tx, locks.query())
        const inUse = new Set([...held.held ?? [], ...held.pending ?? []].map((lock) => lock.name))
        let kept = false
        for (const hash of unused) {
          if (inUse.has(lockName(hash))) kept = true
          else {
            assets.delete(hash)
            tx.objectStore('assetSizes').delete(hash)
          }
        }
        return kept ? 'held' : 'done'
      })
    },
  }
}

/** IndexedDB 요청이 아닌 것을 기다리면 트랜잭션이 닫히므로, 끝날 때까지 작은 읽기를 이어서 열어 둔다. */
async function during<T>(tx: IDBTransaction, work: Promise<T>): Promise<T> {
  let outcome: { value: T } | { error: unknown } | undefined
  work.then((value) => { outcome = { value } }, (error: unknown) => { outcome = { error } })
  const end = performance.now() + QUERY_TIMEOUT
  while (!outcome) {
    if (performance.now() > end) throw new PlatformError('STORAGE_FAILED', '다른 탭이 쓰는 이미지를 확인하지 못했습니다')
    await result(tx.objectStore('assetSizes').getKey(''))
  }
  if ('error' in outcome) throw outcome.error
  return outcome.value
}
