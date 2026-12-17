import { PlatformError, type PlatformErrorCode } from '../index.ts'

export type Migration = (db: IDBDatabase, transaction: IDBTransaction) => void

/**
 * n번째 항목이 버전 n을 n+1로 올린다. 이미 배포한 항목은 고치지 않고 뒤에 추가한다.
 * 앞의 항목을 고치면 기존 사용자의 저장소에는 적용되지 않는다.
 */
export const migrations: readonly Migration[] = [
  (db) => {
    db.createObjectStore('assets')
    // 목록을 볼 때 큰 본문을 읽지 않도록 정보와 본문을 나눈다.
    db.createObjectStore('documentInfo', { keyPath: 'name' })
    db.createObjectStore('documentBody')
  },
  // 이미지를 쥐었다고 표시하지 않는 이전 버전의 탭이 함께 열려 있으면 그 탭이 쓰는 이미지를 지우게 된다.
  // 버전을 올리면 그런 탭은 더 저장할 수 없으므로, 아래의 자리가 필요 없어져도 이 단계는 남긴다.
  (db) => {
    // 이미지를 모두 읽지 않고 용량을 알기 위한 바이트 수. 이전 버전에서 넣은 이미지에는 없을 수 있다.
    db.createObjectStore('assetSizes')
  },
]

export type StoreName = 'assets' | 'assetSizes' | 'documentInfo' | 'documentBody'

/** 업그레이드를 막는 멈춘 탭이나 응답 없는 브라우저 때문에 끝없이 기다리지 않게 한다. */
const OPEN_TIMEOUT = 10_000

export class Database {
  private connection: Promise<IDBDatabase> | undefined
  private readonly name: string
  private readonly migrations: readonly Migration[]

  constructor(name: string, migrations: readonly Migration[]) {
    this.name = name
    this.migrations = migrations
  }

  /**
   * work를 한 트랜잭션으로 실행하고 기록이 확정된 뒤에 끝난다. work가 실패하면 아무것도 바뀌지 않는다.
   * 쓰기 요청은 기다리지 않아도 된다. 실패하면 트랜잭션이 중단되어 여기서 알린다.
   * work 안에서 IndexedDB 요청이 아닌 것을 기다리면 트랜잭션이 먼저 닫힌다.
   */
  async run<T>(
    stores: StoreName[], mode: IDBTransactionMode, work: (tx: IDBTransaction) => Promise<T>,
  ): Promise<T> {
    const tx = await this.begin(stores, mode)
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(tx.error)
    })
    // 요청을 기다리는 동안 중단되어도 처리되지 않은 거부로 잡히지 않게 한다. 오류는 아래에서 전달한다.
    done.catch(() => {})
    try {
      const value = await work(tx)
      await done
      return value
    } catch (error) {
      try {
        tx.abort()
      } catch {
        // 이미 중단된 트랜잭션이다.
      }
      await done.catch(() => {})
      if (error instanceof PlatformError) throw error
      // 용량 초과로 중단되면 개별 요청에는 AbortError만 남고 원인은 트랜잭션에 있다.
      throw toPlatformError(tx.error ?? error, 'STORAGE_FAILED')
    }
  }

  private async begin(stores: StoreName[], mode: IDBTransactionMode): Promise<IDBTransaction> {
    const db = await this.connect()
    try {
      return db.transaction(stores, mode)
    } catch {
      // 기다리는 사이 연결이 닫혔다. 아직 아무것도 하지 않았으므로 다시 열어도 안전하다.
      this.connection = undefined
    }
    const reopened = await this.connect()
    try {
      return reopened.transaction(stores, mode)
    } catch (error) {
      throw toPlatformError(error, 'STORAGE_FAILED')
    }
  }

  private connect(): Promise<IDBDatabase> {
    if (this.connection) return this.connection
    const connection = this.open(() => {
      if (this.connection === connection) this.connection = undefined
    })
    this.connection = connection
    // 실패를 기억하면 원인이 사라져도 새로 고칠 때까지 저장할 수 없다.
    connection.catch(() => {
      if (this.connection === connection) this.connection = undefined
    })
    return connection
  }

  private open(onClose: () => void): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      let request: IDBOpenDBRequest
      try {
        // 저장소가 막힌 환경에서는 indexedDB가 없거나, 읽기만 해도 예외가 난다.
        request = globalThis.indexedDB.open(this.name, this.migrations.length)
      } catch (error) {
        reject(openError(error))
        return
      }
      let expired = false
      const timer = setTimeout(() => {
        expired = true
        reject(new PlatformError('STORAGE_UNAVAILABLE', '저장소를 여는 데 너무 오래 걸립니다'))
      }, OPEN_TIMEOUT)

      request.onupgradeneeded = ({ oldVersion }) => {
        for (const migrate of this.migrations.slice(oldVersion)) {
          migrate(request.result, request.transaction!)
        }
      }
      request.onerror = () => {
        clearTimeout(timer)
        reject(openError(request.error))
      }
      request.onsuccess = () => {
        clearTimeout(timer)
        const db = request.result
        if (expired) {
          db.close()
          return
        }
        // 닫지 않으면 새 버전의 앱을 연 다른 탭이 저장소를 올리지 못한다.
        db.onversionchange = () => {
          db.close()
          onClose()
        }
        db.onclose = onClose
        resolve(db)
      }
    })
  }
}

export function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

const messages = {
  STORAGE_FULL: '저장 공간이 부족합니다',
  STORAGE_OUTDATED: '저장소가 더 새로운 버전으로 바뀌었습니다',
  STORAGE_BLOCKED: '브라우저가 저장소를 막았습니다',
  STORAGE_UNAVAILABLE: '저장소를 쓸 수 없습니다',
  STORAGE_FAILED: '저장소를 읽거나 쓰지 못했습니다',
} satisfies Partial<Record<PlatformErrorCode, string>>

/** InvalidStateError는 Firefox의 비공개 창이나 저장을 끈 설정에서 나온다. */
const blockedNames = ['SecurityError', 'InvalidStateError']

function isBlocked(cause?: unknown): boolean {
  if (blockedNames.includes((cause as { name?: string } | null | undefined)?.name ?? '')) return true
  // Chromium은 막은 것과 잠깐의 실패를 모두 UnknownError로 알린다. 설정은 localStorage도 함께 막으므로 그것으로 가린다.
  try {
    void globalThis.localStorage
    return !globalThis.indexedDB
  } catch (error) {
    return (error as Error).name === 'SecurityError'
  }
}

function openError(cause?: unknown): PlatformError {
  return isBlocked(cause)
    ? new PlatformError('STORAGE_BLOCKED', messages.STORAGE_BLOCKED, { cause })
    : toPlatformError(cause, 'STORAGE_UNAVAILABLE')
}

function toPlatformError(
  cause: unknown, fallback: 'STORAGE_UNAVAILABLE' | 'STORAGE_FAILED',
): PlatformError {
  const name = (cause as { name?: unknown } | null | undefined)?.name
  const code = name === 'QuotaExceededError' ? 'STORAGE_FULL'
    : name === 'VersionError' ? 'STORAGE_OUTDATED'
    : fallback
  return new PlatformError(code, messages[code], { cause })
}
