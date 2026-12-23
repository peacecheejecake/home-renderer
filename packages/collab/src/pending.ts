import type { Scene } from '@home-renderer/scene-core'
import { z } from 'zod'
import type { ReplaceCause, SubmittedBatch } from './protocol.ts'

/**
 * 보내지 못한 변경을 브라우저에 두는 저장소(계획 2.6). 새로고침하거나 탭을 닫아도 남아, 다시 연 탭이나 다른 탭이 이어 보낸다.
 * 브라우저에서는 IndexedDB(createIndexedDbPendingStore), 시험에서는 메모리(MemoryPendingStore)를 쓴다.
 *
 * - 방(room)은 앱이 정하는 문자열이다(공간과 브랜치). 다른 방의 기록은 건드리지 않는다.
 * - 클라이언트(탭)마다 다음 opNo와 묶음들을 둔다. opNo를 다시 쓰면 서버가 "이미 처리함"으로 버리므로 nextOpNo도 함께 저장한다.
 * - 장면은 오프라인에서 새로고침해도 보이도록 마지막으로 받은 확정 장면을 방마다 하나 둔다.
 * - 쓰기는 한 번에 되거나 하나도 되지 않는다. 저장 공간이 모자라면 CollabStorageError로 실패한다.
 */
export interface PendingStore {
  /** 이 방에 기록(meta나 묶음)이 있는 클라이언트 id */
  clients(room: string): Promise<string[]>
  /** 읽을 수 없는 묶음(다른 버전의 앱이 쓴 것)은 건너뛰고 unreadable로 센다. 지우지는 않는다. */
  read(room: string, clientId: string): Promise<StoredClient>
  write(room: string, clientId: string, ops: StoreWrite): Promise<void>
  /** 클라이언트의 기록을 모두 지운다. */
  remove(room: string, clientId: string): Promise<void>
  readScene(room: string): Promise<StoredScene | null>
  /** 저장된 것보다 새로울 때만 쓴다(세대가 크거나, 같은 세대에서 seq가 크다). 여러 탭이 쓰기 때문이다. */
  writeScene(room: string, scene: StoredScene): Promise<void>
  /** 고른 방들의 장면 사본을 지운다. 볼 권한이 없어진 공간의 장면을 이 기기에 남기지 않으려고 쓴다(M3-14). 보내지 못한 묶음은 그대로 둔다. */
  removeScenes(match: (room: string) => boolean): Promise<void>
}

export interface StoredClient {
  /** 이 클라이언트가 다음에 쓸 opNo. 기록이 없으면 null */
  nextOpNo: number | null
  /** opNo 순서 */
  batches: StoredBatch[]
  unreadable: number
}

export interface StoreWrite {
  nextOpNo?: number
  put?: StoredBatch[]
  /** 지울 묶음의 opNo */
  remove?: number[]
}

/** 보내지 못한 실행 취소 묶음의 이유 */
export type StrandReason =
  /** 끊긴 사이 되돌리기나 다른 커밋으로 바꾸기가 있어 세대가 바뀌었다. 파일로 저장하거나 다른 브랜치에 옮길 수 있다. */
  | 'epoch'
  /** 권한이 없다. 파일로만 저장할 수 있다. */
  | 'forbidden'
  /** 브랜치가 지워졌다. 파일로 저장하거나 다른 브랜치에 옮길 수 있다. */
  | 'branch-gone'

export interface StoredBatch {
  opNo: number
  /** 이 묶음을 만들 때의 세대. 세대가 바뀌면 보내지 않는다. */
  epoch: number
  baseSeq: number
  batch: SubmittedBatch
  /** 만든 시각(epoch ms) */
  createdAt: number
  /** 보낼 수 없게 되어 사용자의 선택(파일 저장, 다른 브랜치로 옮기기, 버리기)을 기다린다. */
  stranded?: { reason: StrandReason; autoCommitBranch?: string; cause?: ReplaceCause }
  /** 사용자가 버렸다. 서버가 번호를 처리할 때까지 내용 없이 남긴다. */
  discarded?: true
}

export interface StoredScene {
  scene: Scene
  seq: number
  epoch: number
}

/** 저장 공간이 모자라거나(quota) 저장소를 열지 못했다. */
export class CollabStorageError extends Error {
  /** 원인 오류의 이름. 저장 공간이 가득 차면 'QuotaExceededError' */
  readonly causeName: string
  constructor(message: string, options: { cause?: unknown } = {}) {
    super(message, options)
    this.name = 'CollabStorageError'
    const cause = options.cause as { name?: unknown } | undefined
    this.causeName = typeof cause?.name === 'string' ? cause.name : 'Error'
  }
  get quota(): boolean {
    return this.causeName === 'QuotaExceededError'
  }
}

/** 저장 형식. 바꾸면 올리고, 이전 형식을 읽는 길을 둔다. 읽지 못하는 줄은 지우지 않고 남긴다. */
export const PENDING_FORMAT = 1

const actor = z.discriminatedUnion('type', [
  z.object({ type: z.literal('user') }),
  z.object({ type: z.literal('agent'), name: z.string() }),
])
const storedBatchSchema = z.object({
  opNo: z.int().positive(),
  epoch: z.int().nonnegative(),
  baseSeq: z.int().nonnegative(),
  createdAt: z.number(),
  batch: z.object({
    id: z.string(),
    label: z.string(),
    actor,
    kind: z.enum(['edit', 'undo', 'redo']),
    changes: z.array(z.unknown()),
  }),
  stranded: z.object({
    reason: z.enum(['epoch', 'forbidden', 'branch-gone']),
    autoCommitBranch: z.string().optional(),
    // 새 앱이 더한 원인 값도 묶음을 읽을 수 있게 문자열이면 받는다. 쓸 때 replaceCause로 걸러 모르는 값은 원인 모름이 된다.
    cause: z.string().optional(),
  }).optional(),
  discarded: z.literal(true).optional(),
})

/** 저장된 묶음 한 줄을 읽는다. 형식이 다르면 null */
export function parseStoredBatch(row: unknown): StoredBatch | null {
  if (!row || typeof row !== 'object' || (row as { format?: unknown }).format !== PENDING_FORMAT) return null
  const parsed = storedBatchSchema.safeParse(row)
  return parsed.success ? parsed.data as StoredBatch : null
}

export interface MemoryPendingStoreOptions {
  /** 시험용: 쓰기마다 불러 오류를 던지면 그 쓰기가 실패한다(저장 공간 부족 흉내). */
  failWrite?: () => unknown
}

/**
 * 메모리 저장소. 시험과, IndexedDB가 없는 환경의 대체로 쓴다. 쓴 값은 복사해 둬 밖에서 바꿔도 영향이 없다.
 * 여러 가상 탭이 같은 인스턴스를 나눠 쓰면 브라우저 하나의 IndexedDB처럼 동작한다.
 */
export class MemoryPendingStore implements PendingStore {
  readonly #clients = new Map<string, { nextOpNo: number | null; batches: Map<number, unknown> }>()
  readonly #scenes = new Map<string, StoredScene>()
  failWrite: (() => unknown) | undefined

  constructor(options: MemoryPendingStoreOptions = {}) {
    this.failWrite = options.failWrite
  }

  #key(room: string, clientId: string) { return JSON.stringify([room, clientId]) }

  #check() {
    const error = this.failWrite?.()
    if (error) throw error instanceof CollabStorageError ? error : new CollabStorageError('저장하지 못했습니다', { cause: error })
  }

  async clients(room: string) {
    const out: string[] = []
    for (const key of this.#clients.keys()) {
      const [r, id] = JSON.parse(key) as [string, string]
      if (r === room) out.push(id)
    }
    return out
  }

  async read(room: string, clientId: string): Promise<StoredClient> {
    const record = this.#clients.get(this.#key(room, clientId))
    if (!record) return { nextOpNo: null, batches: [], unreadable: 0 }
    const batches: StoredBatch[] = []
    let unreadable = 0
    for (const row of [...record.batches.entries()].sort(([a], [b]) => a - b).map(([, row]) => row)) {
      const batch = parseStoredBatch(structuredClone(row))
      if (batch) batches.push(batch)
      else unreadable += 1
    }
    return { nextOpNo: record.nextOpNo, batches, unreadable }
  }

  async write(room: string, clientId: string, ops: StoreWrite) {
    this.#check()
    const key = this.#key(room, clientId)
    const record = this.#clients.get(key) ?? { nextOpNo: null, batches: new Map<number, unknown>() }
    if (ops.nextOpNo !== undefined) record.nextOpNo = Math.max(record.nextOpNo ?? 0, ops.nextOpNo)
    for (const batch of ops.put ?? []) record.batches.set(batch.opNo, structuredClone({ ...batch, format: PENDING_FORMAT }))
    for (const opNo of ops.remove ?? []) record.batches.delete(opNo)
    this.#clients.set(key, record)
  }

  async remove(room: string, clientId: string) {
    this.#clients.delete(this.#key(room, clientId))
  }

  async readScene(room: string) {
    const scene = this.#scenes.get(room)
    return scene ? structuredClone(scene) : null
  }

  async writeScene(room: string, scene: StoredScene) {
    this.#check()
    const old = this.#scenes.get(room)
    if (old && !isNewer(scene, old)) return
    this.#scenes.set(room, structuredClone(scene))
  }

  async removeScenes(match: (room: string) => boolean) {
    for (const room of [...this.#scenes.keys()]) if (match(room)) this.#scenes.delete(room)
  }

  /** 시험용: 저장된 줄을 그대로 넣는다(다른 버전의 앱이 쓴 줄 흉내). */
  putRaw(room: string, clientId: string, opNo: number, row: unknown) {
    const key = this.#key(room, clientId)
    const record = this.#clients.get(key) ?? { nextOpNo: null, batches: new Map<number, unknown>() }
    record.batches.set(opNo, row)
    this.#clients.set(key, record)
  }
}

export function isNewer(next: Pick<StoredScene, 'seq' | 'epoch'>, old: Pick<StoredScene, 'seq' | 'epoch'>) {
  return next.epoch > old.epoch || (next.epoch === old.epoch && next.seq > old.seq)
}
