import type {
  CollabClient, CollabEvent, ConnectionStatus, ReplaceCause, StrandReason, StrandedExport,
} from '@home-renderer/collab'
import { findEntity, type Change, type ElementRef, type FurnitureVersion, type Scene, type Selection } from '@home-renderer/scene-core'
import type { Home } from '../homes.ts'
import type { HomeSession, SessionSnapshot } from '../session.ts'
import type { ServerRole } from './api.ts'
import { describeEvent, describePresence, type LiveNotice } from './live-text.ts'
import { mergedNoticeText, type LatestMerge } from './merge.ts'
import type { ServerImages } from './server-images.ts'
import { OUTDATED } from './outdated.ts'

/** 서버 집의 실시간 상태. 편집 화면이 연결 표시, 예고, 보내지 못한 변경 처리를 그리는 데 쓴다. */
export interface LiveSnapshot {
  status: ConnectionStatus
  /** 확정을 기다리는 내 변경 수(이어받은 것 포함) */
  pending: number
  /** 보낼 수 없게 되어 사용자의 선택을 기다리는 변경 수 */
  stranded: number
  storage: 'ok' | 'failed'
  canEdit: boolean
  /** 예고된 되돌리기·병합·브랜치 삭제. at은 처리 예정 시각(Date.now 기준), cause는 교체의 원인(옛 서버면 없다). 처리되었거나 없으면 null */
  upcoming: { action: 'reset' | 'branchGone'; at: number; cause?: ReplaceCause } | null
  /** 보낼 수 없게 된 변경의 이유(여럿이면 가장 무거운 것). 없으면 null */
  strandedReason: StrandReason | null
  /**
   * strandedReason이 epoch일 때 세대를 바꾼 교체의 원인. 그 이유의 묶음이 모두 같은 원인일 때만 있고,
   * 모르거나 원인이 섞였으면 null(되돌리기 문구)이다.
   */
  strandedCause: ReplaceCause | null
  /** 되돌리기 전 자동 커밋 브랜치. 보낼 수 없게 된 변경을 여기로 옮길 수 있다. */
  autoCommitBranch: string | null
  /** 다른 브랜치로 옮길 수 있다(권한이 회수되었으면 파일로만 저장한다). */
  canMove: boolean
  /** 끊긴 동안 확인해 보니 로그인이 풀렸다. */
  signedOut: boolean
}

/** 서버 집에만 있는 조작. HomeSession.live로 드러난다. */
export interface LiveControls {
  readonly spaceId: string
  readonly branchId: string
  readonly role: ServerRole | null
  /** 접속 상태(presence)는 client.presence로 쓴다. */
  readonly client: CollabClient
  readonly images: ServerImages
  /** 알릴 것이 생겼다. 편집 화면이 알림으로 띄운다. */
  onNotice(listener: (notice: LiveNotice) => void): () => void
  /** 기다리지 않고 다시 연결한다. force면 연결된 것으로 보여도 새로 연결한다(화면이 다시 켜졌을 때). */
  reconnect(force?: boolean): void
  /** 보낼 수 없게 된 변경을 파일로 저장할 내용(`home-renderer-unsent` v1) */
  exportStranded(): StrandedExport
  /** 보낼 수 없게 된 변경을 버린다. */
  discardStranded(): Promise<void>
  /** 보낼 수 없게 된 변경을 되돌리기 전 자동 커밋 브랜치로 옮긴다. 그 브랜치가 받지 않은 것은 남긴다. */
  moveStranded(): Promise<MoveResult>
  /** 가구를 놓기 전에 사본의 대표 사진을 이 공간에 잇는다(M3-6 attach). 잇지 못한 사진은 뺀다. */
  prepareVersion(version: FurnitureVersion): Promise<FurnitureVersion>
}

export interface MoveResult {
  branchId: string
  moved: number
  /** 그 브랜치가 거절해 남긴 수. 파일로 저장하거나 버릴 수 있다. */
  kept: number
  /** 기다리는 동안 확정되지 않아, 그 브랜치를 열면 이어서 보내는 수 */
  waiting: number
}

export interface ServerSessionOptions {
  client: CollabClient
  spaceId: string
  branchId: string
  title: string
  role: ServerRole | null
  images: ServerImages
  /** 같은 공간의 다른 브랜치에 연결하고 장면을 받으면 돌려준다. 보낼 수 없게 된 변경을 옮길 때 쓴다. */
  openBranch(branchId: string): Promise<CollabClient>
  /** 사본의 대표 사진을 공간에 잇고 이어진 id를 돌려준다. */
  attach(imageIds: readonly string[]): Promise<string[]>
  /** 로그인했는지 서버에 묻는다. 서버에 닿지 못하면 null */
  checkSignedIn(): Promise<boolean | null>
  /** 볼 권한이 없어졌을 때 이 기기에 둔 그 공간의 장면 사본을 지운다. 보내지 못한 변경은 남긴다. */
  forgetScenes?(): Promise<void>
  /** 서버 집의 이름을 바꾸고 바뀐 이름을 돌려준다(M3-15). 없으면 이름을 바꾸지 않는다. */
  renameSpace?(name: string): Promise<string>
  /**
   * 이 브랜치의 마지막 커밋이 병합 커밋이면 병합한 사람과 보낸 브랜치(M5-8). 다른 사람의 병합을 알릴 때 읽는다.
   * 없으면 확정의 이름만으로 알린다.
   */
  latestMerge?(): Promise<LatestMerge | null>
  /** 이 탭이 지금 이 브랜치로 병합을 보내는 중인지. 그러면 병합 화면이 알리므로 실시간 알림을 띄우지 않는다. */
  mergingHere?(): boolean
  now?: () => number
  /** 옮긴 변경의 확정을 기다리는 최대 시간 */
  moveWaitMs?: number
}

const STRAND_WEIGHT: Record<StrandReason, number> = { forbidden: 3, 'branch-gone': 2, epoch: 1 }
/** 예고 시각이 지나도 결과가 오지 않으면 이만큼 뒤에 예고를 내린다. */
const UPCOMING_GRACE_MS = 15_000
/** 연결된 채로 확정을 기다리는 실행 취소를 포기하고 알리기까지의 시간 */
const STEP_WAIT_MS = 5_000
const WAITING_TEXT = '아직 서버가 확인하지 않은 편집이라 되돌릴 수 없습니다. 연결되면 다시 해 주세요.'
/** 끊긴 동안 로그인이 풀렸는지 다시 묻는 최소 간격 */
const SESSION_CHECK_MS = 10_000
/** 알림에서 지워진 요소를 찾을 때 거슬러 보는 장면 수 */
const RECENT_SCENES = 8

/**
 * 서버 집의 열린 세션(M3-14). 편집 화면은 이 기기의 집과 같은 HomeSession으로 쓰고, 장면 변경은 collab 클라이언트로 보낸다.
 *
 * - 화면의 장면은 client.view()(서버가 확정한 장면 + 아직 확정되지 않은 내 변경)다. 남의 편집도 여기로 들어온다.
 * - 실행 취소는 탭마다 따로이며 자기 편집에만 쓴다(collab, FP-8). 장면 이름 바꾸기는 아직 서버에 경로가 없어 막는다.
 * - 저장은 collab이 맡는다. 보내지 못한 변경은 IndexedDB에 있으므로 탭을 닫아도 다음에 여는 탭이 이어서 보낸다.
 *   그래서 저장 공간에 쓰지 못한 경우만 저장하지 못한 것으로 본다.
 * - 선택은 이 탭의 것이다. 접속 상태로 다른 사람에게 알리는 것은 편집 화면이 한다(presence.setLocal).
 */
export class ServerHomeSession implements HomeSession {
  readonly live: LiveControls
  private snapshot: SessionSnapshot
  private liveState: LiveSnapshot
  private readonly client: CollabClient
  private readonly options: ServerSessionOptions
  private readonly listeners = new Set<() => void>()
  private readonly noticeListeners = new Set<(notice: LiveNotice) => void>()
  private readonly unsubscribe: (() => void)[] = []
  private works = 0
  private idle: Promise<unknown> = Promise.resolve()
  private isClosed = false
  private upcomingTimer: ReturnType<typeof setTimeout> | undefined
  /** 서버의 확정을 기다리는 실행 취소·다시 실행 */
  private queuedStep: { kind: 'undo' | 'redo'; timer: ReturnType<typeof setTimeout> } | null = null
  private lastSessionCheck = -Infinity
  private signedOut = false
  private readonly now: () => number
  /** 앞서 보인 장면들(최근 것부터). 지워진 요소의 이름과 자리를 알림에 쓴다. */
  private recent: Scene[] = []
  /**
   * 본 적 있는 탭의 이름. 끊겼다 다시 들어온 사람의 편집은 그 사람이 접속자 목록에 다시 보이기 전에 확정될 수 있어
   * 지금 목록에 없어도 이름으로 알리려고 남겨 둔다.
   */
  private readonly names = new Map<string, string>()

  constructor(options: ServerSessionOptions) {
    this.options = options
    this.client = options.client
    this.now = options.now ?? Date.now
    const scene = this.client.view()
    if (!scene) throw new Error('장면을 받기 전에는 세션을 만들 수 없습니다')
    this.liveState = this.readLive(null)
    this.snapshot = {
      id: options.spaceId, title: options.title, scene, selection: null, save: { type: 'saved' },
      agentLog: [], agentLast: null, undo: null, redo: null, live: this.liveState,
    }
    this.snapshot = { ...this.snapshot, ...this.history() }
    this.unsubscribe.push(this.client.on((event) => this.onEvent(event)))
    this.unsubscribe.push(this.client.presence.on((event) => {
      if (event.type === 'change') {
        this.rememberNames()
        return
      }
      if (event.type !== 'removed') return
      // 지운 확정이 적용되는 중이다. 화면의 장면은 아직 지우기 전이므로 거기서 이름을 찾는다.
      for (const notice of describePresence(event, { view: this.client.view(), before: this.before() })) this.notice(notice)
      const { selection } = this.snapshot
      if (selection && event.selection && selection.kind === event.selection.kind && selection.id === event.selection.id) this.set({ selection: null })
    }))
    const self = this
    this.live = {
      spaceId: options.spaceId, branchId: options.branchId, role: options.role, client: this.client, images: options.images,
      onNotice(listener) {
        self.noticeListeners.add(listener)
        return () => { self.noticeListeners.delete(listener) }
      },
      reconnect: (force = false) => this.client.reconnectNow({ force }),
      exportStranded: () => this.client.exportStranded(),
      discardStranded: () => this.client.discardStranded(),
      moveStranded: () => this.moveStranded(),
      prepareVersion: (version) => this.prepareVersion(version),
    }
  }

  getSnapshot = () => this.snapshot

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private readLive(previous: LiveSnapshot | null): LiveSnapshot {
    const state = this.client.state
    const stranded = this.client.stranded()
    const reason = stranded.reduce<StrandReason | null>((worst, s) => (!worst || STRAND_WEIGHT[s.reason] > STRAND_WEIGHT[worst] ? s.reason : worst), null)
    const auto = stranded.find((s) => s.autoCommitBranch !== undefined)?.autoCommitBranch ?? null
    const causes = new Set(stranded.filter((s) => s.reason === 'epoch').map((s) => s.cause ?? null))
    const cause = reason === 'epoch' && causes.size === 1 ? [...causes][0]! : null
    return {
      status: state.status, pending: state.pending, stranded: state.stranded, storage: state.storage, canEdit: state.canEdit,
      upcoming: previous?.upcoming ?? null, strandedReason: reason, strandedCause: cause, autoCommitBranch: auto,
      canMove: auto !== null && stranded.some((s) => s.canMove && s.autoCommitBranch === auto), signedOut: this.signedOut,
    }
  }

  private history() {
    const state = this.client.state
    return { undo: state.canUndo ? this.client.undoLabel() ?? '편집' : null, redo: state.canRedo ? this.client.redoLabel() ?? '편집' : null }
  }

  private set(patch: Partial<SessionSnapshot>) {
    const next = { ...this.snapshot, ...patch }
    const { selection, scene } = next
    if (selection && !findEntity(scene, selection.kind, selection.id)) next.selection = null
    this.snapshot = { ...next, ...this.history() }
    for (const listener of [...this.listeners]) listener()
  }

  private refresh() {
    if (this.isClosed) return
    this.liveState = this.readLive(this.liveState)
    const scene = this.client.view() ?? this.snapshot.scene
    if (scene !== this.snapshot.scene) this.recent = [this.snapshot.scene, ...this.recent].slice(0, RECENT_SCENES)
    this.set({ scene, live: this.liveState })
  }

  private before(): Scene[] {
    return [this.snapshot.scene, ...this.recent]
  }

  private rememberNames() {
    if (this.names.size > 1000) this.names.clear()
    for (const user of this.client.presence.users()) if (user.name !== null) for (const tab of user.tabs) this.names.set(tab.clientId, user.name)
  }

  private notice(notice: LiveNotice) {
    for (const listener of [...this.noticeListeners]) listener(notice)
  }

  private onEvent(event: CollabEvent) {
    if (this.isClosed) return
    if (event.type !== 'change') this.retryQueuedStep()
    switch (event.type) {
      case 'change':
        this.refresh()
        return
      case 'imagePurged':
        this.options.images.purged(event.hash)
        break
      case 'upcoming':
        // 처리 예정 시각은 collab의 시계(브라우저에서는 Date.now)로 온다. 시험에서는 같은 시계를 둘 다에 준다.
        this.setUpcoming({ action: event.action, at: event.at, ...(event.cause !== undefined && { cause: event.cause }) })
        return
      case 'reset':
        this.setUpcoming(null)
        // 큰 병합은 작업본을 통째로 바꾸는 길로 온다(M5-6 교체 경로). 원인(cause)이 병합이면 병합 커밋을 읽어 누가 병합했는지 알린다.
        // 원인을 보내지 않는 옛 서버면 되돌리기와 구분되지 않아 마지막 커밋을 보고 문구를 고른다.
        if (event.cause === 'merge' && this.options.mergingHere?.()) return
        if (this.options.latestMerge && !event.autoCommitBranch && (event.cause === undefined || event.cause === 'merge')) {
          void this.mergeOrReset(event)
          return
        }
        break
      case 'serverBatch':
        if (event.clientId === 'server:merge') void this.mergedHere(event.label)
        return
      case 'status':
        if (event.status === 'branch-gone' || event.status === 'forbidden') this.setUpcoming(null)
        if (event.status === 'forbidden') void this.options.forgetScenes?.()
        if (event.status === 'offline') void this.checkSession()
        if (event.status === 'online' && this.signedOut) {
          this.signedOut = false
          this.refresh()
        }
        return
    }
    const ctx = {
      view: this.client.view(), before: this.before(),
      who: (clientId: string) => {
        this.rememberNames()
        return this.names.get(clientId) ?? null
      },
    }
    for (const notice of describeEvent(event, ctx)) this.notice(notice)
  }

  /** 다른 사람의 병합이 확정으로 들어왔다(기준 2). 병합 커밋을 읽어 누가 어느 브랜치를 병합했는지 알린다. */
  private async mergedHere(label: string) {
    if (this.options.mergingHere?.()) return
    const merge = await this.options.latestMerge?.().catch(() => null) ?? null
    if (this.isClosed || this.options.mergingHere?.()) return
    this.notice({ text: mergedNoticeText(merge, label) })
  }

  /** 세대가 바뀌었다. 마지막 커밋이 병합이면 병합 알림, 아니면 되돌리기 알림이다. */
  private async mergeOrReset(event: Extract<CollabEvent, { type: 'reset' }>) {
    const merge = await this.options.latestMerge!().catch(() => null)
    if (this.isClosed) return
    if (merge) {
      if (!this.options.mergingHere?.()) {
        this.notice({ text: `${mergedNoticeText(merge, null)} 바뀐 것이 많아 실행 취소 기록을 비웠습니다.`, error: true })
      }
      return
    }
    const ctx = { view: this.client.view(), before: this.before(), who: () => null }
    for (const notice of describeEvent(event, ctx)) this.notice(notice)
  }

  private setUpcoming(upcoming: LiveSnapshot['upcoming']) {
    clearTimeout(this.upcomingTimer)
    this.liveState = { ...this.liveState, upcoming }
    if (upcoming) {
      this.upcomingTimer = setTimeout(() => this.setUpcoming(null), Math.max(0, upcoming.at - this.now()) + UPCOMING_GRACE_MS)
    }
    this.set({ live: this.liveState })
  }

  /** 끊겼을 때 로그인이 풀렸는지 본다. 풀렸으면 서버가 업그레이드를 거절해 끝없이 다시 연결하므로 알린다. */
  private async checkSession() {
    if (this.now() - this.lastSessionCheck < SESSION_CHECK_MS) return
    this.lastSessionCheck = this.now()
    const signedIn = await this.options.checkSignedIn().catch(() => null)
    if (signedIn === false && !this.signedOut && !this.isClosed) {
      this.signedOut = true
      this.refresh()
    }
  }

  select = (selection: Selection) => {
    const old = this.snapshot.selection
    if (old?.kind === selection?.kind && old?.id === selection?.id) return
    this.set({ selection })
  }

  edit = (changes: readonly Change[], label: string) => {
    if (changes.length === 0 || this.isClosed) return
    // 기다리던 실행 취소는 이 편집 앞의 것을 되돌리려던 것이다. 새 편집 뒤에 하면 엉뚱한 것을 되돌린다.
    this.cancelQueuedStep()
    const result = this.client.submit({ label, changes })
    if (!result.ok && result.reason !== 'empty') this.notice({ text: `‘${label}’을(를) 하지 못했습니다. ${blockedReason(result.reason)}`, error: true })
  }

  undo = () => this.step('undo')
  redo = () => this.step('redo')
  private step(kind: 'undo' | 'redo') {
    if (this.isClosed) return
    this.cancelQueuedStep()
    const result = kind === 'undo' ? this.client.undo() : this.client.redo()
    if (result.ok || result.reason === 'nothing') return
    if (result.reason === 'waiting' && this.client.state.status === 'online') {
      // 방금 보낸 편집은 곧 확정된다. 바로 거절하지 않고 확정을 기다렸다가 한 번 더 해 본다(M3-8: 보냈지만 확정되지 않은 묶음은 기다린다).
      this.queuedStep = { kind, timer: setTimeout(() => {
        this.queuedStep = null
        this.notice({ text: WAITING_TEXT })
      }, STEP_WAIT_MS) }
      return
    }
    this.stepFailed(kind, result.reason)
  }

  /** 확정이나 거절 같은 사건이 오면 기다리던 실행 취소·다시 실행을 다시 해 본다. */
  private retryQueuedStep() {
    const queued = this.queuedStep
    if (!queued) return
    const result = queued.kind === 'undo' ? this.client.undo() : this.client.redo()
    if (!result.ok && result.reason === 'waiting' && this.client.state.status === 'online') return
    this.cancelQueuedStep()
    if (!result.ok && result.reason !== 'nothing') this.stepFailed(queued.kind, result.reason)
  }

  private cancelQueuedStep() {
    if (this.queuedStep) clearTimeout(this.queuedStep.timer)
    this.queuedStep = null
  }

  private stepFailed(kind: 'undo' | 'redo', reason: Parameters<typeof blockedReason>[0]) {
    if (reason === 'waiting') this.notice({ text: WAITING_TEXT })
    else this.notice({ text: `${kind === 'undo' ? '실행 취소' : '다시 실행'}를 하지 못했습니다. ${blockedReason(reason)}`, error: true })
  }

  /**
   * 서버 집의 이름을 바꾼다(M3-15). 이름은 장면이 아니라 공간의 자료라 실행 취소와 커밋에 들지 않는다.
   * 다른 사람의 화면에는 집을 다시 열 때 보인다. 실패하면 알리고 이름을 그대로 둔다.
   */
  rename = (title: string) => {
    const name = title.trim()
    const rename = this.options.renameSpace
    if (!rename || !name || name === this.snapshot.title || this.isClosed) return
    const before = this.snapshot.title
    this.set({ title: name })
    void this.hold(() => rename(name)).then(
      (saved) => { if (!this.isClosed) this.set({ title: saved }) },
      (error: unknown) => {
        if (this.isClosed) return
        if (this.snapshot.title === name) this.set({ title: before })
        this.notice({ text: `집 이름을 바꾸지 못했습니다. ${renameProblem(error)}`, error: true })
      },
    )
  }

  get unsaved() { return this.client.state.storage === 'failed' && (this.client.state.pending > 0 || this.client.state.stranded > 0) }
  get busy() { return this.works > 0 }
  get closed() { return this.isClosed }

  hold = <T>(work: () => Promise<T>): Promise<T> => {
    this.works += 1
    const held = work().finally(() => { this.works -= 1 })
    this.idle = Promise.allSettled([this.idle, held])
    return held
  }

  /** 에이전트 연결(agent/)은 이 기기의 집만 다룬다. 서버 집의 에이전트는 서버 MCP(M3-16)가 맡는다. */
  use(_ref: ElementRef): () => void {
    return () => {}
  }
  get unstoredAgentChanges() { return [] }

  /** 보내지 못한 변경은 브라우저 저장소에 있다. 그 쓰기가 끝나기를 기다린다. */
  flush = async (): Promise<boolean> => {
    await this.client.whenSaved()
    return !this.unsaved
  }

  async overwrite(): Promise<boolean> { return this.flush() }
  async keepAsCopy(): Promise<boolean> { return false }
  discard() {}

  toHome(): Home {
    const { title, scene } = this.snapshot
    return { title, scene }
  }

  async dispose(): Promise<void> {
    if (this.isClosed) return
    this.isClosed = true
    clearTimeout(this.upcomingTimer)
    this.cancelQueuedStep()
    for (const stop of this.unsubscribe) stop()
    await Promise.allSettled([this.idle])
    await this.client.close()
  }

  private async prepareVersion(version: FurnitureVersion): Promise<FurnitureVersion> {
    if (!version.image) return version
    const attached = await this.options.attach([version.image.imageId])
    if (attached.includes(version.image.imageId)) return version
    const { image: _, ...rest } = version
    return rest as FurnitureVersion
  }

  private async moveStranded(): Promise<MoveResult> {
    const stranded = this.client.stranded().filter((s) => s.canMove && s.autoCommitBranch !== undefined)
    const branchId = stranded[0]?.autoCommitBranch
    if (!branchId) throw new Error('옮길 브랜치가 없습니다')
    const batches = stranded.filter((s) => s.autoCommitBranch === branchId)
    const other = await this.options.openBranch(branchId)
    const rejected = new Set<string>()
    const confirmed = new Set<string>()
    let resolveDone = () => {}
    const done = new Promise<void>((resolve) => { resolveDone = resolve })
    const ids: (string | null)[] = []
    const stop = other.on((event) => {
      if (event.type === 'rejected') rejected.add(event.batch.id)
      else if (event.type === 'confirmed' || event.type === 'settled') {
        for (const b of event.type === 'confirmed' ? [event.batch] : event.batches) confirmed.add(b.id)
      } else if (event.type === 'stranded') {
        for (const b of event.batches) rejected.add(b.id)
      } else return
      if (ids.every((id) => id === null || rejected.has(id) || confirmed.has(id))) resolveDone()
    })
    try {
      const results = other.importBatches(batches.map((s) => s.batch))
      for (const result of results) ids.push(result.ok ? result.batchId : null)
      if (results.every((r) => !r.ok)) throw new Error('그 브랜치에 변경을 보내지 못했습니다')
      await other.whenSaved()
      if (ids.every((id) => id === null || rejected.has(id) || confirmed.has(id))) resolveDone()
      await Promise.race([done, new Promise((resolve) => { setTimeout(resolve, this.options.moveWaitMs ?? 10_000) })])
    } finally {
      stop()
      await other.close()
    }
    // 그 브랜치가 받지 않은 것(거절, 만들지 못함)은 원래 자리에 남겨 파일로 저장하거나 버리게 한다.
    const keep = new Set(batches.filter((_, i) => ids[i] === null || rejected.has(ids[i]!)).map((s) => s.batch.id))
    await this.client.discardStranded(batches.filter((s) => !keep.has(s.batch.id)).map((s) => s.batch.id))
    const waiting = ids.filter((id) => id !== null && !rejected.has(id) && !confirmed.has(id)).length
    return { branchId, moved: batches.length - keep.size, kept: keep.size, waiting }
  }
}

function renameProblem(error: unknown): string {
  const status = (error as { status?: unknown } | null)?.status
  if (status === 403) return '이 집을 고칠 권한이 없습니다.'
  if (status === 400) return '이름이 너무 길거나 쓸 수 없는 글자가 있습니다.'
  return '서버에 닿지 않았거나 집이 없어졌습니다. 다시 해 주세요.'
}

function blockedReason(reason: 'loading' | 'outdated' | 'forbidden' | 'branch-gone' | 'closed' | 'waiting' | 'nothing'): string {
  switch (reason) {
    case 'loading': return '아직 집을 받는 중입니다.'
    case 'outdated': return OUTDATED.reason
    case 'forbidden': return '이 집을 고칠 권한이 없습니다.'
    case 'branch-gone': return '이 브랜치가 지워졌습니다.'
    case 'closed': return '이미 나온 집입니다.'
    case 'waiting': return '서버의 확인을 기다리는 중입니다.'
    case 'nothing': return ''
  }
}
