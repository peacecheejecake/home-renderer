import {
  applyChanges, createId, findEntity, invertChanges, pruneFurnitureVersions, type Change, type ElementRef, type Scene, type Selection,
} from '@home-renderer/scene-core'
import type { LedgerEntry } from '@home-renderer/mcp'
import type { DocumentStore } from '@home-renderer/platform'
import { trimRecord, usableSteps, type AgentChange, type AgentRecord, type AgentStep } from './agent-record.ts'
import { errorMessage, isConflict } from './errors.ts'
import { cleanTitle, copyTitle, documentName, parseHome, toDocument, type Home } from './homes.ts'
import type { LiveControls, LiveSnapshot } from './server/live-session.ts'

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
  /** 에이전트가 바꾼 내용. 오래된 것부터 */
  agentLog: readonly AgentChange[]
  /** 지금 한 번 되돌리면 취소되는 에이전트의 묶음. 그 뒤에 사용자가 고쳤으면 null */
  agentLast: AgentStep | null
  /** 서버 집의 실시간 상태(M3-14). 이 기기의 집에는 없다. */
  live?: LiveSnapshot
}

interface Step {
  label: string
  changes: readonly Change[]
  inverse: readonly Change[]
  /** 에이전트의 묶음이면 그 묶음 */
  agent?: AgentStep
}
const stepOf = (agent: AgentStep): Step => ({ label: `${agent.label} (${agent.agent})`, changes: agent.changes, inverse: agent.inverse, agent })

/** 오래 편집해도 메모리가 계속 늘지 않게 한다. */
const MAX_STEPS = 500
const SAVE_DELAY = 400

/**
 * 편집 화면이 쓰는 열린 집. 구독, 편집, 실행 취소, 저장 상태만 드러낸다.
 * 이 기기의 저장소에 두는 구현은 LocalHomeSession이고, M3의 서버 구현은 새 파일에서 같은 인터페이스를 따른다.
 * 에이전트 연결(agent/)은 이 기기의 집만 다루므로 LocalHomeSession을 직접 쓴다.
 */
export interface HomeSession {
  getSnapshot(): SessionSnapshot
  subscribe(listener: () => void): () => void
  select(selection: Selection): void
  /** 변경 목록 하나가 실행 취소 한 단계다. */
  edit(changes: readonly Change[], label: string): void
  undo(): void
  redo(): void
  rename(title: string): void
  /** 저장하지 못한 편집이 있다. */
  readonly unsaved: boolean
  /** 끝나면 이 집을 고칠 일(사진 올리기 등)이 남아 있다. */
  readonly busy: boolean
  /** 화면을 떠난 뒤다. 더는 바뀌지 않는다. */
  readonly closed: boolean
  /** 시간이 걸리는 일을 이 집에 묶는다. 끝날 때까지 busy다. */
  hold<T>(work: () => Promise<T>): Promise<T>
  /** 사용자가 이 요소로 무언가 하는 중임을 알린다. 돌려받은 함수로 끝낸다. 그동안 에이전트가 지우지 못한다. */
  use(ref: ElementRef): () => void
  /** 에이전트의 변경 가운데 아직 저장되지 않은 것 */
  readonly unstoredAgentChanges: readonly AgentChange[]
  /** 남은 내용을 지금 저장한다. 모두 저장했으면 true */
  flush(): Promise<boolean>
  /** 다른 곳의 내용 대신 지금 화면의 내용을 남긴다. */
  overwrite(): Promise<boolean>
  /** 지금 화면의 내용을 새 집으로 남긴다. */
  keepAsCopy(): Promise<boolean>
  /** 저장하지 못한 편집을 버린다. */
  discard(): void
  /** 저장할 내용(백업에 쓴다) */
  toHome(): Home
  /** 화면을 떠난다. 하던 저장이 끝나면 끝난다. */
  dispose(): Promise<void>
  /** 서버 집에만 있는 실시간 편집의 조작(M3-14). 이 기기의 집에는 없다. */
  readonly live?: LiveControls
}

/**
 * 이 기기의 저장소에 두는 열린 집 하나의 편집 상태: 장면, 선택, 실행 취소, 자동 저장.
 * 화면을 모르며, 바뀔 때마다 새 snapshot을 만들고 구독자에게 알린다.
 *
 * 저장은 한 번에 하나씩 한다. 저장하는 동안 생긴 편집은 끝난 뒤 새 revision을 바탕으로 저장한다.
 */
export class LocalHomeSession implements HomeSession {
  private snapshot: SessionSnapshot
  private done: Step[] = []
  private undone: Step[] = []
  private readonly listeners = new Set<() => void>()
  /** 저장된 내용의 revision. 아직 저장한 적이 없으면 null */
  private revision: string | null
  /** 저장할 내용이 바뀔 때마다 커진다. savedVersion과 다르면 저장할 것이 있다. */
  private version = 0
  private savedVersion: number
  /** 저장소에 실제로 들어간 마지막 version. savedVersion과 달리 편집을 버려도 커지지 않는다. */
  private storedVersion = -1
  private requests: readonly LedgerEntry[]
  /** 에이전트의 변경(되돌린 것 포함)마다 그것이 들어간 version. 저장됐는지 알려 줄 때 쓴다. */
  private readonly agentVersions = new Map<string, number>()
  private readonly inUse = new Set<ElementRef>()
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
    const { title, scene, agent } = home
    if (revision !== null) this.storedVersion = 0
    this.requests = agent?.requests ?? []
    this.done = usableSteps(scene, agent?.steps ?? []).map(stepOf)
    this.snapshot = {
      id, title, scene, selection: null, save: { type: revision === null ? 'saving' : 'saved' },
      agentLog: agent?.log ?? [], ...this.history(),
    }
  }

  static create(documents: DocumentStore, home: Home): LocalHomeSession {
    const session = new LocalHomeSession(documents, createId(), home, null)
    void session.flush()
    return session
  }

  /**
   * 저장된 집을 연다. 없으면 null, 읽을 수 없는 내용이면 예외를 던진다.
   * 어느 배치도 쓰지 않는 가구 사본은 여기서 뺀다. 이 기기에만 있는 집이라 열기 전의 실행 취소를 쓸 사람이 없다.
   * 저장된 에이전트의 묶음을 되돌려도 배치를 되살리는 역변경에 사본의 put이 함께 있어 깨지지 않는다.
   * 뺀 것은 다음 저장 때 함께 저장된다.
   */
  static async open(documents: DocumentStore, id: string): Promise<LocalHomeSession | null> {
    const stored = await documents.load(documentName(id))
    if (!stored) return null
    const home = parseHome(stored.data)
    const unused = pruneFurnitureVersions(home.scene)
    return new LocalHomeSession(documents, id, unused.length > 0 ? { ...home, scene: applyChanges(home.scene, unused) } : home, stored.revision)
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

  private history() {
    const last = this.done.at(-1)
    return { undo: last?.label ?? null, redo: this.undone.at(-1)?.label ?? null, agentLast: last?.agent ?? null }
  }

  private set(patch: Partial<SessionSnapshot>) {
    const next = { ...this.snapshot, ...patch }
    const { selection, scene } = next
    // 지우거나 되돌려 없어진 요소를 계속 가리키면, 다시 실행했을 때 고르지 않은 요소가 선택된다.
    if (selection && !findEntity(scene, selection.kind, selection.id)) next.selection = null
    this.snapshot = { ...next, ...this.history() }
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

  undo = () => this.undoBy()
  private undoBy(agent?: string) {
    const step = this.done.at(-1)
    if (!step || this.isClosed) return
    this.done = this.done.slice(0, -1)
    this.undone = [...this.undone, step]
    this.change({ scene: applyChanges(this.snapshot.scene, step.inverse), agentLog: this.markUndone(step, true, agent) })
  }

  redo = () => {
    const step = this.undone.at(-1)
    if (!step || this.isClosed) return
    this.undone = this.undone.slice(0, -1)
    this.done = [...this.done, step]
    this.change({ scene: applyChanges(this.snapshot.scene, step.changes), agentLog: this.markUndone(step, false) })
  }

  private markUndone({ agent }: Step, undone: boolean, by?: string): readonly AgentChange[] {
    const { agentLog } = this.snapshot
    if (!agent) return agentLog
    return agentLog.map((change) => {
      if (change.id !== agent.id) return change
      const { undone: _, undoneBy: __, ...rest } = change
      return undone ? { ...rest, undone, ...(by !== undefined && { undoneBy: by }) } : rest
    })
  }

  // ── 에이전트 ──
  // 아래 메서드는 바꾼 것과 그 요청의 기록을 한 번에 남긴다. 둘은 같은 문서로 함께 저장된다.

  /** 묶음 하나를 적용한다. 사용자의 편집처럼 실행 취소 한 단계다. changes는 지금 장면에 대한 것이어야 한다. */
  editByAgent(entry: LedgerEntry, change: AgentChange, changes: readonly Change[]) {
    const { scene } = this.snapshot
    const step: AgentStep = { id: change.id, agent: change.agent, label: change.label, changes, inverse: invertChanges(scene, changes) }
    this.done = [...this.done, stepOf(step)].slice(-MAX_STEPS)
    this.undone = []
    this.recordAgent(entry, change, { scene: applyChanges(scene, changes) })
  }

  /** 마지막 묶음(agentLast)을 되돌린다. 사용자가 다시 실행할 수 있다. */
  undoByAgent(entry: LedgerEntry) {
    const { id } = this.snapshot.agentLast!
    this.requests = [...this.requests, entry]
    this.agentVersions.set(id, this.version + 1)
    this.undoBy(entry.request.agent)
  }

  /** 실행 취소와 관계없는 일(집 만들기, 이름 바꾸기)을 기록한다. */
  recordAgent(entry: LedgerEntry, change: AgentChange | null, patch: Partial<Pick<SessionSnapshot, 'scene' | 'title'>> = {}) {
    this.requests = [...this.requests, entry]
    if (change) this.agentVersions.set(change.id, this.version + 1)
    this.change({ ...patch, ...(change && { agentLog: [...this.snapshot.agentLog, change] }) })
  }

  /** 마지막 묶음을 되돌렸을 때의 장면과 그때의 마지막 묶음 */
  peekUndo(): { scene: Scene; agentLast: AgentStep | null } {
    return { scene: applyChanges(this.snapshot.scene, this.done.at(-1)!.inverse), agentLast: this.done.at(-2)?.agent ?? null }
  }

  get agentRequests() { return this.requests }
  get currentVersion() { return this.version }
  /** version까지의 내용이 저장소에 들어갔는지 */
  isStored(version: number) { return this.storedVersion >= version }
  /** 에이전트의 변경 가운데 아직 저장소에 들어가지 않은 것 */
  get unstoredAgentChanges(): readonly AgentChange[] {
    return this.snapshot.agentLog.filter(({ id }) => !this.isStored(this.agentVersions.get(id) ?? -1))
  }

  /** 사용자가 이 요소로 무언가 하는 중임을 알린다. 돌려받은 함수로 끝낸다. 에이전트가 그동안 지우지 못한다. */
  use(ref: ElementRef): () => void {
    const mine = { ...ref }
    this.inUse.add(mine)
    return () => { this.inUse.delete(mine) }
  }
  get using(): readonly ElementRef[] { return [...this.inUse] }

  /** 저장할 내용 */
  toHome(): Home {
    const { title, scene, agentLog } = this.snapshot
    const own = this.done.findLastIndex((step) => !step.agent) + 1
    const steps = this.done.slice(own).map((step) => step.agent!)
    return { title, scene, agent: trimRecord({ requests: [...this.requests], log: [...agentLog], steps }) }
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
        const { revision } = await this.documents.save(documentName(id), toDocument(this.toHome()), this.revision)
        this.revision = revision
        this.savedVersion = version
        this.storedVersion = version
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
    // 앞서 처리한 요청은 원래 집에 대한 것이다.
    this.requests = []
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
