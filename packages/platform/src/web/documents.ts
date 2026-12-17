import { PlatformError, type DocumentInfo, type DocumentStore } from '../index.ts'
import { result, type Database } from './database.ts'

type Revision = string | null

/** 같은 문서에 대해 차례를 기다리는 저장이나 삭제 하나 */
interface Job {
  /** 겹쳐서 부른 저장이 base로 쓸 수 있는 revision들. 이어서 겹친 저장끼리 함께 쓴다. */
  bases: Set<Revision>
  /** 작업이 끝난 뒤, 위 base를 대신할 revision. 실패하지 않는다. */
  head: Promise<Revision>
}

/** 문서를 실제로 두는 곳. 차례와 겹친 저장은 createDocumentStore가 맡는다. */
export interface DocumentBackend {
  read(name: string): Promise<{ info: DocumentInfo; body: string } | undefined>
  /** 저장된 revision이 expected와 다르면 아무것도 바꾸지 않고 `CONFLICT`로 실패한다. 없는 문서는 null이다. */
  write(info: DocumentInfo, body: string, expected: string | null): Promise<void>
  list(): Promise<DocumentInfo[]>
  remove(name: string): Promise<void>
}

export const conflict = (name: string) => new PlatformError('CONFLICT', `${name}: 그사이 다른 곳에서 바뀌었습니다`)

export const databaseBackend = (database: Database): DocumentBackend => ({
  read: (name) => database.run(['documentInfo', 'documentBody'], 'readonly', async (tx) => {
    const [info, body] = await Promise.all([
      result<DocumentInfo | undefined>(tx.objectStore('documentInfo').get(name)),
      result<string | undefined>(tx.objectStore('documentBody').get(name)),
    ])
    return info && body !== undefined ? { info, body } : undefined
  }),
  write: (info, body, expected) => database.run(['documentInfo', 'documentBody'], 'readwrite', async (tx) => {
    const infos = tx.objectStore('documentInfo')
    const current = await result<DocumentInfo | undefined>(infos.get(info.name))
    if ((current?.revision ?? null) !== expected) throw conflict(info.name)
    infos.put(info)
    tx.objectStore('documentBody').put(body, info.name)
  }),
  list: () => database.run(['documentInfo'], 'readonly', (tx) =>
    result<DocumentInfo[]>(tx.objectStore('documentInfo').getAll())),
  remove: (name) => database.run(['documentInfo', 'documentBody'], 'readwrite', async (tx) => {
    tx.objectStore('documentInfo').delete(name)
    tx.objectStore('documentBody').delete(name)
  }),
})

/** 저장된 본문이 깨졌으면 `STORAGE_FAILED`로 실패한다. 원인은 SyntaxError다. */
export function parseBody(body: string): unknown {
  try {
    return JSON.parse(body)
  } catch (cause) {
    throw new PlatformError('STORAGE_FAILED', '저장된 내용이 JSON이 아닙니다', { cause })
  }
}

export function createDocumentStore(backend: DocumentBackend): DocumentStore {
  /** 문서마다 마지막으로 부른 작업. 끝나면 지운다. */
  const pending = new Map<string, Job>()

  const enqueue = (name: string, job: Job) => {
    pending.set(name, job)
    void job.head.then(() => {
      if (pending.get(name) === job) pending.delete(name)
    })
  }

  return {
    async load(name) {
      await pending.get(name)?.head
      const stored = await backend.read(name)
      return stored && { ...stored.info, data: parseBody(stored.body) }
    },

    // 첫 await 전에 내용을 복사하고 차례를 잡아야 부른 순서와 부른 시점의 내용이 지켜진다.
    async save(name, data, base) {
      const body = toJson(data)
      const previous = pending.get(name)
      const overlaps = previous?.bases.has(base) ?? false
      const bases = overlaps ? previous!.bases : new Set([base])

      let expected = base
      const write = async () => {
        const head = await previous?.head
        // 앞선 저장이 끝나기 전에 불렀으면 부른 쪽은 새 revision을 알 수 없었다. 다른 탭의 변경으로 보지 않는다.
        if (overlaps) expected = head!
        const info: DocumentInfo = { name, revision: createRevision(), updatedAt: Date.now() }
        await backend.write(info, body, expected)
        bases.add(info.revision)
        return info
      }
      const saved = write()
      enqueue(name, {
        bases,
        head: saved.then(({ revision }) => revision, () => expected),
      })
      return saved
    },

    async list() {
      await Promise.all(Array.from(pending.values(), (job) => job.head))
      const infos = await backend.list()
      return infos.sort((a, b) => b.updatedAt - a.updatedAt)
    },

    async delete(name) {
      const previous = pending.get(name)
      const remove = async () => {
        await previous?.head
        await backend.remove(name)
      }
      const removed = remove()
      const settled = () => null
      enqueue(name, { bases: new Set(), head: removed.then(settled, settled) })
      return removed
    },
  }
}

function toJson(data: unknown): string {
  let json: string | undefined
  try {
    json = JSON.stringify(data, (_key, value: unknown) => {
      // JSON은 NaN과 Infinity를 알리지 않고 null로 바꾼다.
      if (typeof value === 'number' && !Number.isFinite(value)) {
        throw new TypeError(`${value}는 저장할 수 없습니다`)
      }
      return value
    })
  } catch (cause) {
    throw new PlatformError('INVALID_DOCUMENT', 'JSON으로 나타낼 수 없는 값입니다', { cause })
  }
  if (json === undefined) {
    throw new PlatformError('INVALID_DOCUMENT', 'JSON으로 나타낼 수 없는 값입니다')
  }
  return json
}

/** 번호를 쓰면 지우고 다시 만든 문서가 같은 번호를 가져 충돌을 놓친다. randomUUID는 HTTPS에서만 있다. */
function createRevision(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) =>
    byte.toString(16).padStart(2, '0')).join('')
}
