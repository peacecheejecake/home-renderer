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

export function createDocumentStore(database: Database): DocumentStore {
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
      return database.run(['documentInfo', 'documentBody'], 'readonly', async (tx) => {
        const [info, body] = await Promise.all([
          result<DocumentInfo | undefined>(tx.objectStore('documentInfo').get(name)),
          result<string | undefined>(tx.objectStore('documentBody').get(name)),
        ])
        return info && body !== undefined ? { ...info, data: JSON.parse(body) } : undefined
      })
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
        await database.run(['documentInfo', 'documentBody'], 'readwrite', async (tx) => {
          const infos = tx.objectStore('documentInfo')
          const current = await result<DocumentInfo | undefined>(infos.get(name))
          if ((current?.revision ?? null) !== expected) {
            throw new PlatformError('CONFLICT', `${name}: 그사이 다른 곳에서 바뀌었습니다`)
          }
          infos.put(info)
          tx.objectStore('documentBody').put(body, name)
        })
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
      const infos = await database.run(['documentInfo'], 'readonly', (tx) =>
        result<DocumentInfo[]>(tx.objectStore('documentInfo').getAll()))
      return infos.sort((a, b) => b.updatedAt - a.updatedAt)
    },

    async delete(name) {
      const previous = pending.get(name)
      const remove = async () => {
        await previous?.head
        await database.run(['documentInfo', 'documentBody'], 'readwrite', async (tx) => {
          tx.objectStore('documentInfo').delete(name)
          tx.objectStore('documentBody').delete(name)
        })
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
