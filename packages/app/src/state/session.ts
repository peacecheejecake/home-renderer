import {
  applyChanges, createId, findEntity, invertChanges, type Change, type Scene, type Selection,
} from '@home-renderer/scene-core'
import type { DocumentStore } from '@home-renderer/platform'
import { errorMessage, isConflict } from './errors.ts'
import { cleanTitle, copyTitle, documentName, parseHome, toDocument, type Home } from './homes.ts'

export type SaveState =
  | { type: 'saved' }
  /** 곧 저장하거나 저장하는 중 */
  | { type: 'saving' }
  | { type: 'failed'; message: string }
  /** 다른 탭이 이 집을 바꾸거나(changed) 지웠다(deleted). 사용자가 고를 때까지 저장하지 않는다. */
  | { type: 'conflict'; other: 'changed' | 'deleted' }

export interface SessionSnapshot {
  id: string
  title: string
  scene: Scene
  selection: Selection
  /** 되돌리거나 다시 실행할 동작의 이름. 없으면 null */
  undo: string | null
  redo: string | null
  save: SaveState
}

interface Step {
  label: string
  changes: readonly Change[]
  inverse: readonly Change[]
}

/** 오래 편집해도 메모리가 계속 늘지 않게 한다. */
const MAX_STEPS = 500
const SAVE_DELAY = 400

/**
 * 열려 있는 집 하나의 편집 상태: 장면, 선택, 실행 취소, 자동 저장.
 * 화면을 모르며, 바뀔 때마다 새 snapshot을 만들고 구독자에게 알린다.
 *
 * 저장은 한 번에 하나씩 한다. 저장하는 동안 생긴 편집은 끝난 뒤 새 revision을 바탕으로 저장한다.
 */
export class HomeSession {
  private snapshot: SessionSnapshot
  private done: Step[] = []
  private undone: Step[] = []
  private readonly listeners = new Set<() => void>()
  /** 저장된 내용의 revision. 아직 저장한 적이 없으면 null */
  private revision: string | null
  /** 저장할 내용이 바뀔 때마다 커진다. savedVersion과 다르면 저장할 것이 있다. */
  private version = 0
  private savedVersion: number
  private timer: ReturnType<typeof setTimeout> | undefined
  private running: Promise<void> | null = null
  private works = 0
  /** 맡은 일이 모두 끝나면 끝난다. 실패하지 않는다. */
  private idle: Promise<unknown> = Promise.resolve()
  private isClosed = false

  private readonly documents: DocumentStore

  constructor(documents: DocumentStore, id: string, home: Home, revision: string | null) {
    this.documents = documents
    this.revision = revision
    this.savedVersion = revision === null ? -1 : 0
    this.snapshot = {
      id, ...home, selection: null, undo: null, redo: null, save: { type: revision === null ? 'saving' : 'saved' },
    }
  }

  static create(documents: DocumentStore, home: Home): HomeSession {
    const session = new HomeSession(documents, createId(), home, null)
    void session.flush()
    return session
  }

  /** 저장된 집을 연다. 없으면 null, 읽을 수 없는 내용이면 예외를 던진다. */
  static async open(documents: DocumentStore, id: string): Promise<HomeSession | null> {
    const stored = await documents.load(documentName(id))
    return stored ? new HomeSession(documents, id, parseHome(stored.data), stored.revision) : null
  }

  /** 저장소의 집이 이 세션이 마지막으로 읽거나 저장한 그대로인지 */
  async isCurrent(): Promise<boolean> {
    const stored = await this.documents.load(documentName(this.snapshot.id))
    return (stored?.revision ?? null) === this.revision
  }

  getSnapshot = () => this.snapshot

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  get unsaved() { return this.savedVersion !== this.version }
  /** 끝나면 이 집을 고칠 일(사진 올리기 등)이 남아 있다. 지금 나가면 그 결과를 잃는다. */
  get busy() { return this.works > 0 }
  /** 화면을 떠난 뒤다. 늦게 끝난 일이 이 집을 고치면 다시 연 같은 집과 저장이 부딪히므로 더는 바뀌지 않는다. */
  get closed() { return this.isClosed }

  /** 시간이 걸리는 일을 이 집에 묶는다. 끝날 때까지 busy다. */
  hold = <T>(work: () => Promise<T>): Promise<T> => {
    this.works += 1
    const held = work().finally(() => { this.works -= 1 })
    this.idle = Promise.allSettled([this.idle, held])
    return held
  }

  private set(patch: Partial<SessionSnapshot>) {
    const next = { ...this.snapshot, ...patch }
    const { selection, scene } = next
    // 지우거나 되돌려 없어진 요소를 계속 가리키면, 다시 실행했을 때 고르지 않은 요소가 선택된다.
    if (selection && !findEntity(scene, selection.kind, selection.id)) next.selection = null
    this.snapshot = { ...next, undo: this.done.at(-1)?.label ?? null, redo: this.undone.at(-1)?.label ?? null }
    for (const listener of [...this.listeners]) listener()
  }

  select = (selection: Selection) => {
    const old = this.snapshot.selection
    if (old?.kind === selection?.kind && old?.id === selection?.id) return
    this.set({ selection })
  }

  /** 변경 목록 하나가 실행 취소 한 단계다. */
  edit = (changes: readonly Change[], label: string) => {
    if (changes.length === 0 || this.isClosed) return
    const { scene } = this.snapshot
    this.done = [...this.done, { label, changes, inverse: invertChanges(scene, changes) }].slice(-MAX_STEPS)
    this.undone = []
    this.change({ scene: applyChanges(scene, changes) })
  }

  undo = () => {
    const step = this.done.at(-1)
    if (!step || this.isClosed) return
    this.done = this.done.slice(0, -1)
    this.undone = [...this.undone, step]
    this.change({ scene: applyChanges(this.snapshot.scene, step.inverse) })
  }

  redo = () => {
    const step = this.undone.at(-1)
    if (!step || this.isClosed) return
    this.undone = this.undone.slice(0, -1)
    this.done = [...this.done, step]
    this.change({ scene: applyChanges(this.snapshot.scene, step.changes) })
  }

  /** 집의 이름은 장면의 편집이 아니므로 실행 취소에 넣지 않는다. */
  rename = (title: string) => {
    const next = cleanTitle(title)
    if (next !== this.snapshot.title && !this.isClosed) this.change({ title: next })
  }

  private change(patch: Partial<SessionSnapshot>) {
    this.version += 1
    const { save } = this.snapshot
    if (save.type === 'conflict') return this.set(patch)
    this.set({ ...patch, save: { type: 'saving' } })
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.flush(), SAVE_DELAY)
  }

  /** 남은 내용을 지금 저장한다. 모두 저장했으면 true */
  flush = async (): Promise<boolean> => {
    clearTimeout(this.timer)
    // 먼저 시작한 저장이 끝난 뒤에도 남은 것이 있으면 그 저장이 이어서 처리한다.
    this.running ??= this.saveAll().finally(() => { this.running = null })
    await this.running
    return !this.unsaved
  }

  private async saveAll() {
    while (this.unsaved && !this.isClosed && this.snapshot.save.type !== 'conflict') {
      const { version } = this
      const { id } = this.snapshot
      if (this.snapshot.save.type !== 'saving') this.set({ save: { type: 'saving' } })
      try {
        const { revision } = await this.documents.save(documentName(id), toDocument(this.snapshot), this.revision)
        this.revision = revision
        this.savedVersion = version
        if (!this.unsaved) this.set({ save: { type: 'saved' } })
      } catch (error) {
        if (isConflict(error)) await this.reportConflict()
        else this.set({ save: { type: 'failed', message: errorMessage(error) } })
        return
      }
    }
  }

  private async reportConflict() {
    const other = await this.documents.load(documentName(this.snapshot.id)).then((d) => d ? 'changed' as const : 'deleted' as const, () => 'changed' as const)
    this.set({ save: { type: 'conflict', other } })
  }

  /** 다른 탭의 내용 대신 지금 화면의 내용을 남긴다. 지워진 집이면 다시 만든다. */
  async overwrite(): Promise<boolean> {
    const stored = await this.documents.load(documentName(this.snapshot.id))
    this.revision = stored?.revision ?? null
    this.set({ save: { type: 'saving' } })
    return this.flush()
  }

  /** 지금 화면의 내용을 새 집으로 남긴다. 다른 탭의 집은 그대로 둔다. */
  async keepAsCopy(): Promise<boolean> {
    this.revision = null
    this.set({ id: createId(), title: copyTitle(this.snapshot.title), save: { type: 'saving' } })
    return this.flush()
  }

  /** 저장하지 못한 편집을 버린다. */
  discard() {
    this.savedVersion = this.version
  }

  /**
   * 화면을 떠난다. 더는 고치지도 저장하지도 않는다.
   * 이미 시작한 저장과 올리던 일이 끝나면 끝난다. 그 전에 이미지를 놓으면 곧 저장될 집의 이미지가 지워질 수 있다.
   */
  async dispose(): Promise<void> {
    this.isClosed = true
    clearTimeout(this.timer)
    await Promise.allSettled([this.running, this.idle])
  }
}
