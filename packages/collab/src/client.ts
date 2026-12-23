import { applyChanges, checkBatch, createId, type Actor, type Note, type Scene, type WireChange } from '@home-renderer/scene-core'
import { systemClock, type Clock } from './clock.ts'
import { CollabStorageError, type PendingStore, type StoredBatch, type StoredScene, type StoreWrite, type StrandReason } from './pending.ts'
import {
  COLLAB_LIMITS, PROTOCOL_VERSION, replaceCause,
  type BatchKind, type ClientMessage, type Closed, type Confirm, type Conflict, type Reject, type ReplaceCause, type Reset, type ServerMessage,
  type Submit, type SubmittedBatch, type Tick, type Welcome,
} from './protocol.ts'
import { PresenceTracker } from './presence-client.ts'
import type { TabCoordinator } from './tabs.ts'
import type { Connection, Transport, TransportHandlers } from './transport.ts'
import { touchedKeys, undoStep } from './undo.ts'

/**
 * 브라우저 탭 하나의 실시간 클라이언트(M3-8). 서버가 확정한 장면 위에 아직 확정되지 않은 내 묶음을 얹어 보여준다.
 *
 * 연결(Transport), 대기 변경 저장(PendingStore), 탭 사이 조율(TabCoordinator), 시간(Clock)은 밖에서 받는다.
 * 화면 문구는 앱(M3-14)이 정하고, 여기서는 상태(state)와 사건(on)만 낸다.
 *
 * 규칙:
 * - 묶음을 만들면 바로 view()에 보이고, 저장소에 쓰고, 연결되어 있으면 보낸다. 확정되면 확정 장면에 들어가고 대기에서 빠진다.
 *   거절되면 대기에서 빠지고 이유를 rejected로 알린다. 그래서 확정이나 거절 뒤에는 view()가 서버 장면과 같다.
 * - 대기 묶음은 view()에 얹을 때도 서버와 같은 checkBatch를 쓴다(conditional은 실행 취소·다시 실행만).
 *   지금 장면에 얹을 수 없는 묶음은 보이지 않고, 서버가 거절하면 알린다.
 * - 다시 연결하면 welcome.lastOpNo 이하의 대기 묶음은 처리된 것으로 보고 보내지 않는다(확정 응답만 잃은 경우).
 *   그 밖의 대기 묶음은 opNo 순서대로 다시 보낸다. 서버는 이미 처리한 번호를 버리므로 두 번 적용되지 않는다.
 * - 확정 번호 빈틈은 gapTimeoutMs, 보낸 묶음의 응답은 ackTimeoutMs까지 기다리고, 넘으면 다시 연결해 처음부터 맞춘다.
 * - 세대가 바뀌었거나(되돌리기) 권한이 없거나 브랜치가 없어져 보낼 수 없는 묶음은 버리지 않고 stranded로 둔다.
 *   사용자가 파일로 저장(exportStranded)하거나 다른 브랜치에 옮긴(importBatches) 뒤 discardStranded로 지운다.
 * - 앱 버전이 맞지 않으면(PROTOCOL) 편집을 막고 대기 묶음을 그대로 둔다. 새로고침하면 새 탭이 이어받아 보낸다.
 * - 저장소에 쓰지 못하면 storage를 'failed'로 두고 알린다. 이 탭을 닫으면 저장하지 못한 묶음을 잃을 수 있다.
 *
 * 탭과 대기 변경:
 * - 탭마다 클라이언트 id가 다르고 다시 쓰지 않는다. 새로고침한 탭도 새 id를 받고, 이전 id의 대기 묶음을 이어받는다.
 * - 닫힌 탭의 대기 묶음은 TabCoordinator가 고른 탭 하나만 이어받는다. 이어받은 묶음은 원래 id로 따로 연결해 보내므로
 *   서버의 중복 제거가 그대로 통한다. 이어받은 묶음이 다 처리될 때까지 이 탭의 묶음은 보내지 않는다(그 위에서 만든 편집이라서).
 * - 실행 취소 기록은 탭마다 따로이며 저장하지 않는다. 이어받은 묶음은 실행 취소할 수 없다.
 *
 * 실행 취소(FP-8, 계획 2.3):
 * - 확정된 내 묶음의 앞뒤 장면으로 되돌리는 조건부 변경(undoStep)을 만든다. 남이 그사이 고친 값은 서버가 건너뛴다.
 * - 아직 한 번도 보내지 않은 묶음(끊긴 동안의 편집)은 변경을 비워 취소한다. opNo는 그대로 두고 빈 묶음을 보낸다.
 *   번호를 빼면 서버가 앞 번호를 기다리며 뒤 묶음을 처리하지 않기 때문이다.
 * - 보냈지만 아직 확정되지 않은 묶음은 확정을 기다린다(reason 'waiting').
 * - 장면 전체를 받아 확정을 하나씩 받지 못한 내 묶음은 되돌릴 변경을 만들 수 없어 실행 취소 기록에서 건너뛴다.
 */

export interface CollabTiming {
  /** 확정 번호의 빈틈을 이만큼 기다리면 다시 연결한다. */
  gapTimeoutMs: number
  /** 보낸 묶음에 이만큼 아무 응답이 없으면 다시 연결한다. 연결이 반쯤 끊긴 경우에 대비한다. */
  ackTimeoutMs: number
  /** 다시 연결을 기다리는 시간. 실패할 때마다 두 배로 늘린다(무작위로 0.5~1.5배). */
  retryMinMs: number
  retryMaxMs: number
  /** 확정 장면을 저장소에 쓰는 간격 */
  sceneSaveMs: number
  /** 저장에 실패한 뒤 다시 써 보는 간격 */
  storageRetryMs: number
  /** 실행 취소 기록의 최대 개수 */
  undoLimit: number
  /**
   * 연결된 동안 서버에서 이만큼 아무 메시지도 받지 못하면 연결이 죽은 것으로 보고 다시 연결한다(반쯤 끊긴 TCP).
   * 서버는 조용한 방에도 tickMs마다 tick을 보내므로 길어야 tickMs의 두 배 동안 조용하다. 0이나 Infinity면 보지 않는다.
   */
  liveTimeoutMs: number
}

export const DEFAULT_TIMING: CollabTiming = {
  gapTimeoutMs: COLLAB_LIMITS.gapTimeoutMs,
  ackTimeoutMs: 20_000,
  retryMinMs: 500,
  retryMaxMs: 30_000,
  sceneSaveMs: 2_000,
  storageRetryMs: 10_000,
  undoLimit: 100,
  liveTimeoutMs: COLLAB_LIMITS.tickMs * 2 + 5_000,
}

export interface CollabClientOptions {
  /** 방(공간과 브랜치)을 가리키는 앱의 문자열. 저장소와 탭 조율이 이것으로 방을 나눈다. */
  room: string
  transport: Transport
  store: PendingStore
  tabs: TabCoordinator
  /** 이 탭의 클라이언트 id. 없으면 새로 만든다. 다른 탭이나 이전 탭의 id를 다시 쓰지 않는다. */
  clientId?: string
  /** 앱이 이미 가진 확정 장면. 없으면 저장소에 둔 장면을 쓰고, 그것도 없으면 서버에 장면 전체를 받는다. */
  initial?: StoredScene
  clock?: Clock
  /** 다시 연결 시간의 흔들기. 시험에서 바꿔 끼운다. */
  random?: () => number
  timing?: Partial<CollabTiming>
}

export type ConnectionStatus =
  | 'connecting'
  | 'online'
  /** 끊겼다. 다시 연결을 기다린다. 편집할 수 있다. */
  | 'offline'
  /** 앱 버전이 맞지 않는다. 편집을 막고 새로고침을 안내한다. 대기 묶음은 남는다. */
  | 'outdated'
  /** 권한이 없다. 다시 연결하지 않는다. */
  | 'forbidden'
  /** 브랜치가 지워졌다. 다시 연결하지 않는다. */
  | 'branch-gone'
  /** close()를 불렀다. */
  | 'closed'

export interface CollabState {
  status: ConnectionStatus
  /** 장면이 있다(view()가 null이 아니다). */
  ready: boolean
  /** 편집할 수 있다. 끊겨 있어도 장면이 있으면 편집할 수 있다. */
  canEdit: boolean
  seq: number
  epoch: number
  /** 확정이나 거절을 기다리는 묶음 수(이어받은 것 포함, stranded 제외) */
  pending: number
  /** 보낼 수 없게 되어 사용자의 선택을 기다리는 묶음 수 */
  stranded: number
  /** 'failed'면 저장하지 못한 묶음이 있을 수 있다. 이 탭을 닫으면 잃을 수 있다. */
  storage: 'ok' | 'failed'
  canUndo: boolean
  canRedo: boolean
  /** 이 탭이 이어받아 보내는 다른 탭의 클라이언트 id */
  adopted: string[]
}

export interface BatchInfo {
  id: string
  label: string
  kind: BatchKind
  actor: Actor
  /** 그 묶음을 만든 클라이언트. 이어받은 묶음이면 이 탭의 id와 다르다. */
  clientId: string
  opNo: number
}

export type CollabEvent =
  /** view()나 state가 바뀌었다. */
  | { type: 'change' }
  | { type: 'status'; status: ConnectionStatus }
  /** 이 탭이 보낸(또는 이어받은) 묶음이 확정되었다. notes는 건너뛴 항목, conflicts는 그사이 다른 사람이 고친 같은 요소 */
  | { type: 'confirmed'; batch: BatchInfo; seq: number; notes: Note[]; conflicts: Conflict[] }
  /** 묶음이 거절되었다. 화면에서 사라지며 이유를 알린다. */
  | { type: 'rejected'; batch: BatchInfo; rejection: Reject['rejection'] }
  /**
   * 같은 세대에서 서버가 처리했지만 응답을 받지 못한 묶음. 확정이었다면 결과는 받은 장면에 들어 있다.
   * 거절이 최근 거절 목록(recentRejects)에서 밀려났다면 거절이었어도 여기로 온다(이유는 알 수 없다).
   * 이전 세대의 묶음은 여기로 오지 않고 stranded가 된다.
   */
  | { type: 'settled'; batches: BatchInfo[] }
  /**
   * 서버가 스스로 만든 묶음(clientId가 'server:'로 시작하고 opNo가 0, 예: 병합 'server:merge')이 확정되었다.
   * 다른 사람의 편집처럼 장면에 이미 들어갔다. 앱은 label과 userId로 무슨 일인지 알린다(M5-8).
   */
  | { type: 'serverBatch'; seq: number; clientId: string; userId: string; label: string }
  /** 다른 사람의 확정이 이 탭이 그사이 고친 요소와 겹쳤다. */
  | { type: 'conflict'; seq: number; by: string; conflicts: Conflict[] }
  /** 소유자가 공간의 사진을 완전히 지웠다(protocol의 ImagePurged). */
  | { type: 'imagePurged'; hash: string }
  /**
   * 곧 작업본을 바꾸거나(reset) 브랜치를 지운다(branchGone)는 예고(protocol의 Upcoming). at은 처리 예정 시각(clock.now 기준)이다.
   * 대기 묶음은 연결되어 있으면 이미 보냈다. 앱은 사용자에게 알린다. 결과는 reset 사건이나 status 'branch-gone'으로 온다.
   */
  | { type: 'upcoming'; action: 'reset' | 'branchGone'; at: number; cause?: ReplaceCause }
  /** 장면 전체를 받았다(오래 끊겨 기록이 지워졌거나 세대가 바뀌었다). */
  | { type: 'snapshot'; seq: number }
  /** 세대가 바뀌었다. 실행 취소 기록을 비웠다. cause는 서버가 알린 교체의 원인이다(모르면 없다). */
  | { type: 'reset'; epoch: number; autoCommitBranch?: string; cause?: ReplaceCause }
  /** 보낼 수 없게 된 묶음이 생겼다. */
  | { type: 'stranded'; reason: StrandReason; batches: BatchInfo[] }
  | { type: 'storage'; ok: boolean; quota: boolean; message?: string }
  /** 닫힌 탭의 대기 묶음을 이어받았다. */
  | { type: 'adopted'; clientId: string; count: number }
  /** 저장소에 이 앱이 읽을 수 없는 묶음이 있다(다른 버전의 앱). 지우지 않고 남긴다. */
  | { type: 'unreadable'; clientId: string; count: number }

export type SubmitResult =
  | { ok: true; batchId: string }
  | { ok: false; reason: 'empty' | 'loading' | 'outdated' | 'forbidden' | 'branch-gone' | 'closed' }

export type StepResult =
  | { ok: true; batchId: string; cancelled: boolean }
  | { ok: false; reason: 'nothing' | 'waiting' | 'loading' | 'outdated' | 'forbidden' | 'branch-gone' | 'closed' }

export interface StrandedBatch {
  clientId: string
  opNo: number
  epoch: number
  baseSeq: number
  createdAt: number
  batch: SubmittedBatch
  reason: StrandReason
  autoCommitBranch?: string
  /** reason이 epoch일 때 세대를 바꾼 교체의 원인. 모르면 없다. */
  cause?: ReplaceCause
  /** 다른 브랜치로 옮길 수 있다. 권한이 없으면 파일로만 저장한다. */
  canMove: boolean
}

/** exportStranded의 결과. JSON으로 파일에 저장한다. */
export interface StrandedExport {
  format: 'home-renderer-unsent'
  version: 1
  room: string
  exportedAt: number
  batches: StrandedBatch[]
}

interface Entry extends StoredBatch {
  clientId: string
  /**
   * pending: 보낼 묶음. settled: 서버가 처리했고 확정 장면이 settleSeq에 닿기를 기다린다.
   * stranded: 보낼 수 없어 사용자의 선택을 기다린다. void: 사용자가 버렸지만 번호를 아직 서버가 처리하지 않았다.
   */
  state: 'pending' | 'settled' | 'stranded' | 'void'
  /**
   * stranded·void 묶음의 번호를 서버가 처리했다(EPOCH 거절 등). 처리하지 않은 번호가 남으면 서버가 그 뒤 번호를 기다리며
   * 다음 묶음을 처리하지 않으므로, 빈 변경과 원래 세대로 보내 번호만 쓰게 한다(서버는 세대가 달라 거절한다).
   */
  burned?: boolean
  /** settled: 확정 장면이 이 번호에 닿으면 대기에서 뺀다. */
  settleSeq?: number
  /** 마지막으로 보낸 연결의 번호 */
  sentOn: number | null
  /** 한 번이라도 보냈다. 보내지 않은 묶음만 비워 취소할 수 있다. */
  everSent: boolean
}

interface Lane {
  clientId: string
  entries: Entry[]
  /** 이어받은 묶음의 연결. 이 탭의 묶음은 기본 연결을 쓴다. */
  conn: Connection | null
  connNo: number
  ready: boolean
  stopped: boolean
  retry?: unknown
}

interface StackEntry {
  batchId: string
  label: string
  /** 확정된 뒤의 되돌리는 변경. 확정 전이면 null */
  step: WireChange[] | null
  /** 이 묶음이 실행 취소·다시 실행이면, 그때 꺼낸 상대 기록. 보내기 전에 취소하면 되돌려 놓는다. */
  prior?: StackEntry
  /** 보내기 전에 취소한 묶음의 원래 변경. 다시 실행하면 되살린다. */
  cancelled?: WireChange[]
}

const USER: Actor = { type: 'user' }
const TERMINAL: ReadonlySet<ConnectionStatus> = new Set(['outdated', 'forbidden', 'branch-gone', 'closed'])

/** 클라이언트를 만들고 시작한다. 탭의 id를 잡고, 저장된 장면을 읽고, 연결을 연다. */
export async function openCollabClient(options: CollabClientOptions): Promise<CollabClient> {
  const client = new CollabClient(options)
  await client.start()
  return client
}

export class CollabClient {
  readonly clientId: string
  readonly room: string
  readonly #transport: Transport
  readonly #store: PendingStore
  readonly #tabs: TabCoordinator
  readonly #clock: Clock
  readonly #random: () => number
  readonly #t: CollabTiming

  #scene: Scene | null = null
  #seq = 0
  #epoch = 0
  /** 지금 세대로 바꾼 교체의 원인(reset·welcome에서 받음). 이전 세대 묶음의 EPOCH 거절에 붙인다. 모르면 undefined */
  #epochCause: ReplaceCause | undefined
  readonly #early = new Map<number, Confirm>()
  readonly #own: Lane
  #nextOpNo = 1
  readonly #lanes = new Map<string, Lane>()
  #undo: StackEntry[] = []
  #redo: StackEntry[] = []

  #status: ConnectionStatus = 'offline'
  #conn: Connection | null = null
  #connNo = 0
  #ready = false
  #retryDelay: number
  #retryTimer: unknown = null
  #gapTimer: unknown = null
  #ackTimer: unknown = null
  #liveTimer: unknown = null
  #sceneTimer: unknown = null
  #storageTimer: unknown = null

  #storageFailed = false
  #writes: Promise<void> = Promise.resolve()
  readonly #watching = new Map<string, () => void>()
  /** 기다리기 시작한 적이 있는 다른 탭의 id. 이어받아 다 보낸 id는 다시 쓰이지 않으므로 다시 기다리지 않는다. */
  readonly #seen = new Set<string>()
  #unsubscribeAnnounce: (() => void) | null = null
  readonly #listeners = new Set<(event: CollabEvent) => void>()
  #view: Scene | null = null
  #started = false
  /** 접속 상태(M3-9): 접속자, 커서, 선택, 끄는 중인 물체. 장면 변경과 따로 오가며 저장하지 않는다. */
  readonly presence: PresenceTracker

  constructor(options: CollabClientOptions) {
    this.clientId = options.clientId ?? createId()
    if (this.clientId.length > COLLAB_LIMITS.id - 12) throw new Error('클라이언트 id가 너무 깁니다')
    this.room = options.room
    this.#transport = options.transport
    this.#store = options.store
    this.#tabs = options.tabs
    this.#clock = options.clock ?? systemClock
    this.#random = options.random ?? Math.random
    this.#t = { ...DEFAULT_TIMING, ...options.timing }
    this.#retryDelay = this.#t.retryMinMs
    this.#own = { clientId: this.clientId, entries: [], conn: null, connNo: 0, ready: false, stopped: false }
    this.presence = new PresenceTracker({
      clock: this.#clock,
      clientId: this.clientId,
      send: (message) => { if (this.#ready) this.#conn?.send(message) },
      view: () => this.view(),
      nextOpNo: () => this.#nextOpNo,
    })
    if (options.initial) {
      this.#scene = options.initial.scene
      this.#seq = options.initial.seq
      this.#epoch = options.initial.epoch
    }
  }

  async start() {
    if (this.#started) return
    this.#started = true
    await this.#tabs.claim(this.clientId)
    if (this.#isClosed()) return
    if (!this.#scene) {
      const cached = await this.#store.readScene(this.room).catch(() => null)
      if (cached && !this.#scene) {
        this.#scene = cached.scene
        this.#seq = cached.seq
        this.#epoch = cached.epoch
      }
    }
    if (this.#isClosed()) return
    // 새 탭이 알리면 그 탭을 기다리고, 새 탭도 이 탭을 알도록 한 번 답한다(처음 본 id에만 답하므로 끝난다).
    this.#unsubscribeAnnounce = this.#tabs.onAnnounce((room, clientId) => {
      if (room !== this.room || clientId === this.clientId) return
      if (this.#watch(clientId)) this.#tabs.announce(this.room, this.clientId)
    })
    this.#tabs.announce(this.room, this.clientId)
    void this.#scan()
    this.#connect()
    this.#changed()
  }

  // ---------- 읽기 ----------

  /** 화면에 보일 장면: 확정 장면 + 이어받은 대기 묶음 + 내 대기 묶음. 장면을 아직 받지 못했으면 null */
  view(): Scene | null {
    if (!this.#scene) return null
    if (this.#view) return this.#view
    let scene = this.#scene
    for (const entry of this.#overlay()) {
      if (entry.batch.changes.length === 0) continue
      const outcome = checkBatch(scene, entry.batch.changes, { conditional: entry.batch.kind !== 'edit' })
      if (outcome.ok) scene = outcome.scene
    }
    this.#view = scene
    return scene
  }

  /** 서버가 확정한 장면 */
  confirmed(): Scene | null {
    return this.#scene
  }

  get state(): CollabState {
    const all = this.#allEntries()
    const blocked = this.#blocked()
    return {
      status: this.#status,
      ready: this.#scene !== null,
      canEdit: blocked === null,
      seq: this.#seq,
      epoch: this.#epoch,
      pending: all.filter((e) => e.state === 'pending' || e.state === 'settled').length,
      stranded: all.filter((e) => e.state === 'stranded').length,
      storage: this.#storageFailed ? 'failed' : 'ok',
      canUndo: blocked === null && this.#undo.length > 0,
      canRedo: blocked === null && this.#redo.length > 0,
      adopted: [...this.#lanes.keys()],
    }
  }

  /** 실행 취소·다시 실행하면 되돌릴 묶음의 이름. 없으면 null. 확정을 기다리거나 되돌릴 것이 없어 건너뛸 묶음일 수도 있다. */
  undoLabel(): string | null {
    return this.#undo.at(-1)?.label ?? null
  }

  redoLabel(): string | null {
    return this.#redo.at(-1)?.label ?? null
  }

  /** 확정이나 거절을 기다리는 묶음(이어받은 것 먼저, 만든 순서) */
  pendingBatches(): BatchInfo[] {
    return this.#overlay().map(info)
  }

  on(listener: (event: CollabEvent) => void): () => void {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  /** 저장소 쓰기가 끝날 때까지 기다린다. */
  whenSaved(): Promise<void> {
    return this.#writes
  }

  // ---------- 편집 ----------

  /**
   * 묶음 하나를 보낸다. changes는 view()에서 scene-core 명령으로 만든 것이다.
   * 사람의 편집(actor user)만 이 탭의 실행 취소 기록에 들어간다.
   */
  submit(input: { label: string; changes: readonly WireChange[]; actor?: Actor }): SubmitResult {
    const result = this.#create(input.label, input.changes, input.actor ?? USER, 'edit')
    return result.ok ? { ok: true, batchId: result.batchId } : result
  }

  undo(): StepResult {
    return this.#step(this.#undo, this.#redo, 'undo')
  }

  redo(): StepResult {
    return this.#step(this.#redo, this.#undo, 'redo')
  }

  // ---------- 보낼 수 없게 된 묶음 ----------

  stranded(): StrandedBatch[] {
    return this.#allEntries().filter((e) => e.state === 'stranded').map((e) => ({
      clientId: e.clientId, opNo: e.opNo, epoch: e.epoch, baseSeq: e.baseSeq, createdAt: e.createdAt, batch: e.batch,
      reason: e.stranded!.reason,
      ...(e.stranded!.autoCommitBranch !== undefined && { autoCommitBranch: e.stranded!.autoCommitBranch }),
      ...withCause(replaceCause(e.stranded!.cause)),
      canMove: e.stranded!.reason !== 'forbidden',
    }))
  }

  /** 보낼 수 없게 된 묶음을 파일로 저장할 내용. 지우지는 않는다. */
  exportStranded(): StrandedExport {
    return { format: 'home-renderer-unsent', version: 1, room: this.room, exportedAt: this.#clock.now(), batches: this.stranded() }
  }

  /**
   * 보낼 수 없게 된 묶음을 지운다. 파일로 저장했거나 다른 브랜치에 옮긴 뒤 부른다.
   * batchIds가 없으면 모두 지운다.
   */
  discardStranded(batchIds?: readonly string[]): Promise<void> {
    const pick = (e: Entry) => e.state === 'stranded' && (!batchIds || batchIds.includes(e.batch.id))
    for (const lane of [this.#own, ...this.#lanes.values()]) {
      const picked = lane.entries.filter(pick)
      if (picked.length === 0) continue
      // 서버가 아직 번호를 처리하지 않은 묶음은 내용 없이 남겨 번호만 보낸다(burned 참고).
      const removed = picked.filter((e) => e.burned)
      const voided = picked.filter((e) => !e.burned)
      for (const e of voided) {
        e.state = 'void'
        e.discarded = true
        e.batch = { ...e.batch, changes: [] }
      }
      lane.entries = lane.entries.filter((e) => !removed.includes(e))
      this.#saveFor(lane, { remove: removed.map((e) => e.opNo), put: voided.map(stored) })
      if (lane !== this.#own) this.#laneMaybeDone(lane)
    }
    this.#trySubmit()
    this.#changed()
    return this.#writes
  }

  /**
   * 다른 방(예: 되돌리기 전 자동 커밋으로 만든 브랜치)의 클라이언트에서 보낼 수 없게 된 묶음을 이 방에 새 묶음으로 보낸다.
   * 원래 방에서 처리되지 않은 묶음(번호가 lastOpNo보다 뒤)이라 두 번 적용되지 않는다. 실행 취소 기록에는 넣지 않는다.
   */
  importBatches(batches: readonly Pick<SubmittedBatch, 'label' | 'actor' | 'kind' | 'changes'>[]): SubmitResult[] {
    return batches.map((b) => {
      const result = this.#create(b.label, b.changes, b.actor, b.kind, { record: false })
      return result.ok ? { ok: true as const, batchId: result.batchId } : result
    })
  }

  // ---------- 연결 ----------

  /**
   * 끊겨 있으면 기다리지 않고 바로 다시 연결한다(앱이 온라인 전환이나 화면 켜짐을 알 때).
   * force면 연결된 것으로 보여도 다시 연결한다. 휴대폰 화면이 꺼진 동안 소켓이 알림 없이 죽어 있을 수 있어서다.
   */
  reconnectNow(options: { force?: boolean } = {}) {
    if (options.force && (this.#status === 'online' || this.#status === 'connecting')) {
      this.#retryDelay = this.#t.retryMinMs
      this.#reconnect()
      return
    }
    if (this.#status !== 'offline') return
    this.#retryDelay = this.#t.retryMinMs
    this.#connect()
  }

  /**
   * 이 탭을 닫는다. 대기 묶음은 저장소에 남아 다른 탭이나 다음에 여는 탭이 이어받는다.
   * 저장이 끝나면 끝나는 Promise를 돌려준다.
   */
  close(): Promise<void> {
    if (this.#status === 'closed') return this.#writes
    this.#dropConnection()
    this.presence.close()
    for (const lane of this.#lanes.values()) this.#closeLane(lane)
    this.#setStatus('closed')
    for (const timer of [this.#retryTimer, this.#sceneTimer, this.#storageTimer]) if (timer !== null) this.#clock.clearTimeout(timer)
    this.#retryTimer = this.#sceneTimer = this.#storageTimer = null
    for (const stop of this.#watching.values()) stop()
    this.#watching.clear()
    this.#unsubscribeAnnounce?.()
    const lanes = [...this.#lanes.keys()]
    const done = this.#writes.then(() => {
      for (const id of lanes) this.#tabs.release(id)
      this.#tabs.release(this.clientId)
    })
    this.#writes = done
    this.#changed()
    return done
  }

  // ---------- 내부: 묶음 만들기와 실행 취소 ----------

  #isClosed() { return this.#status === 'closed' }

  #blocked(): Exclude<SubmitResult, { ok: true }>['reason'] | null {
    if (this.#status === 'closed' || this.#status === 'outdated' || this.#status === 'forbidden' || this.#status === 'branch-gone') {
      return this.#status
    }
    if (!this.#scene) return 'loading'
    return null
  }

  #create(
    label: string, changes: readonly WireChange[], actor: Actor, kind: BatchKind,
    { prior, record = true, keepRedo = false }: { prior?: StackEntry; record?: boolean; keepRedo?: boolean } = {},
  ): SubmitResult {
    const blocked = this.#blocked()
    if (blocked) return { ok: false, reason: blocked }
    if (changes.length === 0) return { ok: false, reason: 'empty' }
    const opNo = this.#nextOpNo++
    const id = `${this.clientId}:${opNo}`
    const entry: Entry = {
      clientId: this.clientId, opNo, epoch: this.#epoch, baseSeq: this.#seq, createdAt: this.#clock.now(),
      batch: { id, label: label.slice(0, COLLAB_LIMITS.label), actor, kind, changes: [...changes] },
      state: 'pending', sentOn: null, everSent: false,
    }
    this.#own.entries.push(entry)
    if (record && actor.type === 'user') {
      const stack: StackEntry = { batchId: id, label: entry.batch.label, step: null, ...(prior && { prior }) }
      if (kind === 'undo') this.#push(this.#redo, stack)
      else this.#push(this.#undo, stack)
      if (kind === 'edit' && !keepRedo) this.#redo = []
    }
    this.#save({ nextOpNo: this.#nextOpNo, put: [stored(entry)] })
    this.#trySubmit()
    this.#changed()
    return { ok: true, batchId: id }
  }

  #push(stack: StackEntry[], entry: StackEntry) {
    stack.push(entry)
    if (stack.length > this.#t.undoLimit) stack.splice(0, stack.length - this.#t.undoLimit)
  }

  #step(from: StackEntry[], to: StackEntry[], kind: 'undo' | 'redo'): StepResult {
    const blocked = this.#blocked()
    if (blocked) return { ok: false, reason: blocked === 'empty' ? 'nothing' : blocked }
    while (from.length > 0) {
      const top = from.at(-1)!
      const entry = this.#own.entries.find((e) => e.batch.id === top.batchId && e.state === 'pending')
      if (top.cancelled) {
        from.pop()
        // 취소한 묶음을 아직 보내지 않았으면 되살린다. 이미 빈 묶음으로 보냈으면 원래 변경으로 새 묶음을 만든다.
        if (entry && !entry.everSent) {
          entry.batch = { ...entry.batch, changes: top.cancelled }
          this.#push(to, { batchId: top.batchId, label: top.label, step: null, ...(top.prior && { prior: top.prior }) })
          this.#save({ put: [stored(entry)] })
          this.#changed()
          return { ok: true, batchId: entry.batch.id, cancelled: false }
        }
        // 원래 편집을 다시 보내는 것이므로 조건 없는 일반 편집이다. 다시 실행 기록은 그대로 둔다.
        const result = this.#create(top.label, top.cancelled, USER, 'edit', { prior: top, keepRedo: true })
        return result.ok ? { ok: true, batchId: result.batchId, cancelled: false } : { ok: false, reason: result.reason === 'empty' ? 'nothing' : result.reason }
      }
      if (entry && !entry.everSent) {
        // 한 번도 보내지 않은 묶음: 변경을 비워 취소한다. 번호는 남겨 빈 묶음으로 보낸다.
        from.pop()
        const original = entry.batch.changes
        entry.batch = { ...entry.batch, changes: [] }
        if (top.prior) this.#push(to, top.prior)
        else this.#push(to, { batchId: top.batchId, label: top.label, step: null, cancelled: original })
        this.#save({ put: [stored(entry)] })
        this.#changed()
        return { ok: true, batchId: entry.batch.id, cancelled: true }
      }
      if (entry) return { ok: false, reason: 'waiting' }
      if (!top.step || top.step.length === 0) {
        // 되돌릴 것이 없거나(장면 전체를 받아 확정을 하나씩 받지 못했다) 아무것도 바꾸지 않은 묶음
        from.pop()
        continue
      }
      from.pop()
      const result = this.#create(top.label, top.step, USER, kind, { prior: top })
      return result.ok ? { ok: true, batchId: result.batchId, cancelled: false } : { ok: false, reason: result.reason === 'empty' ? 'nothing' : result.reason }
    }
    return { ok: false, reason: 'nothing' }
  }

  #forgetStack(batchId: string) {
    const keep = (s: StackEntry) => s.batchId !== batchId || s.cancelled !== undefined
    this.#undo = this.#undo.filter(keep)
    this.#redo = this.#redo.filter(keep)
  }

  #findStack(batchId: string) {
    return this.#undo.find((s) => s.batchId === batchId) ?? this.#redo.find((s) => s.batchId === batchId)
  }

  // ---------- 내부: 보내기 ----------

  #lanesBusy() {
    for (const lane of this.#lanes.values()) if (lane.entries.some((e) => e.state === 'pending')) return true
    return false
  }

  #trySubmit() {
    if (!this.#ready || !this.#conn || this.#lanesBusy()) return
    this.#sendEntries(this.#own, this.#conn, this.#connNo)
    this.#armAck()
  }

  /** 대기 묶음과, 번호를 아직 서버가 처리하지 않은 버린 묶음을 opNo 순서로 보낸다. */
  #sendEntries(lane: Lane, conn: Connection, connNo: number) {
    for (const entry of lane.entries) {
      if (entry.sentOn === connNo) continue
      if (entry.state === 'pending') {
        entry.sentOn = connNo
        entry.everSent = true
        conn.send(submitOf(entry))
      } else if ((entry.state === 'stranded' || entry.state === 'void') && !entry.burned) {
        entry.sentOn = connNo
        conn.send({ ...submitOf(entry), batch: { ...entry.batch, changes: [] } })
      }
    }
  }

  /** lastOpNo 이하의 stranded·void 묶음은 서버가 번호를 처리했다. */
  #burnUpTo(lane: Lane, lastOpNo: number) {
    for (const entry of lane.entries) if ((entry.state === 'stranded' || entry.state === 'void') && entry.opNo <= lastOpNo) entry.burned = true
    this.#dropBurnedVoid(lane)
  }

  #dropBurnedVoid(lane: Lane) {
    const gone = lane.entries.filter((e) => e.state === 'void' && e.burned)
    if (gone.length === 0) return
    lane.entries = lane.entries.filter((e) => !gone.includes(e))
    this.#saveFor(lane, { remove: gone.map((e) => e.opNo) })
  }

  /**
   * 세대가 달라 거절된 묶음은 버리지 않고 stranded로 옮긴다. 끊긴 사이 되돌리기가 있었는데 그 전에 보낸 묶음의 거절이
   * 재연결 응답(rejects)으로 먼저 오는 경우다. 번호는 서버가 처리했다.
   */
  #epochRejected(lane: Lane, reject: Reject, cause: ReplaceCause | undefined) {
    if (reject.rejection.code !== 'EPOCH') return false
    const entry = lane.entries.find((e) => e.opNo === reject.opNo && e.state === 'pending')
    if (!entry) return false
    entry.burned = true
    // 자동 커밋 브랜치는 원래부터 붙이지 않는다(그 묶음이 어느 교체 전의 것인지 알 수 없다). 원인은 지금 세대의 것을 붙여
    // 같은 교체로 보낼 수 없게 된 다른 묶음과 원인이 섞여 보이지 않게 한다.
    this.#strand(lane, (e) => e === entry, { reason: 'epoch', ...withCause(cause) })
    return true
  }

  /** 거절이 stranded·void 묶음의 것이면 번호를 처리한 것으로 표시한다(알리지 않는다). true면 처리했다. */
  #burnRejected(lane: Lane, reject: Reject) {
    const entry = lane.entries.find((e) => e.opNo === reject.opNo && (e.state === 'stranded' || e.state === 'void'))
    if (!entry) return false
    entry.burned = true
    this.#dropBurnedVoid(lane)
    return true
  }

  #armAck() {
    const waiting = this.#ready && this.#own.entries.some((e) => e.state === 'pending' && e.sentOn === this.#connNo)
    if (this.#ackTimer !== null) this.#clock.clearTimeout(this.#ackTimer)
    this.#ackTimer = null
    if (waiting) this.#ackTimer = this.#clock.setTimeout(() => { this.#ackTimer = null; this.#reconnect() }, this.#t.ackTimeoutMs)
  }

  // ---------- 내부: 연결 ----------

  #open(handlers: TransportHandlers): Connection {
    // handlers를 같은 호출 안에서 부르는 구현이 있어도 연결을 받은 뒤에 처리한다.
    let sync = true
    const deferred: (() => void)[] = []
    const wrap = <A extends unknown[]>(fn: (...args: A) => void) => (...args: A) => {
      if (sync) deferred.push(() => fn(...args))
      else fn(...args)
    }
    const conn = this.#transport({ open: wrap(handlers.open), message: wrap(handlers.message), close: wrap(handlers.close) })
    queueMicrotask(() => {
      sync = false
      for (const run of deferred) run()
    })
    return conn
  }

  #connect() {
    if (TERMINAL.has(this.#status) || !this.#started) return
    if (this.#retryTimer !== null) this.#clock.clearTimeout(this.#retryTimer)
    this.#retryTimer = null
    this.#dropConnection()
    const no = ++this.#connNo
    const live = () => no === this.#connNo && !TERMINAL.has(this.#status)
    this.#setStatus('connecting')
    this.#conn = this.#open({
      open: () => {
        if (!live()) return
        // welcome이 오지 않는 연결도 기다리지 않게 열린 때부터 잰다.
        this.#armLive()
        this.#hello()
      },
      message: (message) => {
        if (!live()) return
        this.#receive(message)
        // welcome 전에는 다시 재지 않는다. welcome을 잃고 tick만 받는 연결이 끝없이 기다리지 않게 하기 위해서다.
        if (live() && this.#ready) this.#armLive()
      },
      close: () => { if (live()) this.#lost() },
    })
  }

  #hello() {
    this.#conn?.send({
      type: 'hello', protocol: PROTOCOL_VERSION, clientId: this.clientId, lastSeq: this.#seq, epoch: this.#epoch,
      ...(!this.#scene && { snapshot: true as const }),
    })
  }

  /** 지금 연결을 버린다(다시 연결하기 전이나 끝낼 때). */
  #dropConnection() {
    this.#connNo += 1
    const conn = this.#conn
    this.#conn = null
    this.#ready = false
    this.#early.clear()
    for (const timer of [this.#gapTimer, this.#ackTimer, this.#liveTimer]) if (timer !== null) this.#clock.clearTimeout(timer)
    this.#gapTimer = this.#ackTimer = this.#liveTimer = null
    for (const entry of this.#own.entries) entry.sentOn = null
    this.presence.disconnected()
    for (const lane of this.#lanes.values()) this.#closeLane(lane)
    conn?.close()
  }

  #lost() {
    this.#dropConnection()
    if (TERMINAL.has(this.#status)) return
    this.#setStatus('offline')
    this.#scheduleRetry()
    this.#changed()
  }

  #reconnect() {
    if (TERMINAL.has(this.#status)) return
    this.#connect()
  }

  #scheduleRetry(delay?: number) {
    if (this.#retryTimer !== null) return
    const wait = delay ?? Math.round(this.#retryDelay * (0.5 + this.#random()))
    this.#retryDelay = Math.min(this.#retryDelay * 2, this.#t.retryMaxMs)
    this.#retryTimer = this.#clock.setTimeout(() => {
      this.#retryTimer = null
      this.#connect()
    }, wait)
  }

  #terminal(status: 'outdated' | 'forbidden' | 'branch-gone') {
    this.#dropConnection()
    if (this.#retryTimer !== null) this.#clock.clearTimeout(this.#retryTimer)
    this.#retryTimer = null
    if (status === 'forbidden') {
      // 볼 권한이 없어졌으니 이 기기에 둔 장면 사본도 지운다. 앞서 걸어 둔 저장이 끝난 뒤에 지워야 다시 살아나지 않는다.
      if (this.#sceneTimer !== null) this.#clock.clearTimeout(this.#sceneTimer)
      this.#sceneTimer = null
      this.#writes = this.#writes.then(() => this.#store.removeScenes((room) => room === this.room).catch(() => {}))
    }
    this.#setStatus(status)
    this.#changed()
  }

  #setStatus(status: ConnectionStatus) {
    if (this.#status === status) return
    this.#status = status
    this.#emit({ type: 'status', status })
  }

  #receive(message: ServerMessage) {
    switch (message.type) {
      case 'welcome': return this.#welcome(message)
      case 'confirm': return this.#confirmArrived(message)
      case 'reject': if (message.clientId === this.clientId) this.#rejectedOwn(message, this.#epochCause); return
      case 'reset': return this.#reset(message)
      case 'closed': return this.#closedBy(message)
      case 'imagePurged': this.#emit({ type: 'imagePurged', hash: message.hash }); return
      case 'upcoming':
        // 예고 뒤 확정된 편집은 되돌리기 전 자동 커밋에 들어가므로, 보내지 못한 것이 있으면 지금 보낸다.
        this.#trySubmit()
        this.#emit({
          type: 'upcoming', action: message.action, at: this.#clock.now() + message.inMs,
          ...(message.action === 'reset' && withCause(replaceCause(message.cause))),
        })
        return
      case 'tick': return this.#tick(message)
      case 'presence': this.presence.receive(message); return
    }
  }

  /**
   * 조용한 방에서 서버가 보내는 지금 번호. 한 연결 안의 메시지는 순서대로 오므로, tick보다 앞의 확정은 이미 받았어야 한다.
   * 번호가 앞서 있거나 세대가 다르면 무언가를 잃은 것이므로 다시 연결해 처음부터 맞춘다(protocol.ts의 Tick).
   */
  #tick(tick: Tick) {
    if (!this.#ready || !this.#scene) return
    if (tick.epoch !== this.#epoch || tick.seq > this.#seq) this.#reconnect()
  }

  /** 받은 것이 있을 때마다 다시 잰다. liveTimeoutMs 동안 아무것도 오지 않으면 다시 연결한다. */
  #armLive() {
    if (this.#liveTimer !== null) this.#clock.clearTimeout(this.#liveTimer)
    this.#liveTimer = null
    const ms = this.#t.liveTimeoutMs
    if (!(ms > 0 && Number.isFinite(ms))) return
    this.#liveTimer = this.#clock.setTimeout(() => { this.#liveTimer = null; this.#reconnect() }, ms)
  }

  #closedBy({ reason }: Closed) {
    switch (reason) {
      case 'PROTOCOL':
        this.#terminal('outdated')
        return
      case 'FORBIDDEN':
      case 'BRANCH_GONE': {
        const why: StrandReason = reason === 'FORBIDDEN' ? 'forbidden' : 'branch-gone'
        this.#strandAll(why)
        // 서버가 이미 처리한 묶음(settled)은 확정을 받을 길이 없어졌다. 남겨 두면 대기로 셈하고 저장소에도 계속 남는다.
        for (const lane of [this.#own, ...this.#lanes.values()]) this.#dropSettled(lane, Infinity)
        this.#terminal(why)
        return
      }
      case 'RESTART':
        this.#dropConnection()
        this.#setStatus('offline')
        this.#retryDelay = this.#t.retryMinMs
        this.#scheduleRetry(this.#t.retryMinMs)
        this.#changed()
        return
      case 'RATE':
        this.#lost()
        return
    }
  }

  #welcome(welcome: Welcome) {
    if (welcome.protocol !== PROTOCOL_VERSION) {
      this.#terminal('outdated')
      return
    }
    const hadScene = this.#scene !== null
    const epochChanged = hadScene && welcome.epoch !== this.#epoch
    if (welcome.snapshot) {
      const before = this.#scene
      this.#scene = welcome.snapshot.scene
      this.#view = null
      this.presence.replaced(before, this.#scene)
      this.#seq = welcome.snapshot.seq
      // 같은 연결로 welcome보다 먼저 온 뒤 번호의 확정은 남겨 둔다. 지우면 그 번호를 다시 받을 길이 없다.
      for (const seq of this.#early.keys()) if (seq <= this.#seq) this.#early.delete(seq)
      this.#emit({ type: 'snapshot', seq: this.#seq })
    } else if (!hadScene || epochChanged) {
      // 장면 없이 이을 수 없다. 규약 위반이지만 장면 전체를 다시 청한다.
      this.#scene = null
      this.#reconnect()
      return
    }
    this.#epoch = welcome.epoch
    // 끊긴 사이 되돌리기가 있었으면 서버가 그 자동 커밋 브랜치를 알려 준다. 보낼 수 없게 된 묶음을 거기로 옮기게 한다.
    const autoCommitBranch = welcome.autoCommitBranch
    const cause = replaceCause(welcome.cause)
    // welcome.cause는 이전 세대로 온 탭에만 오고 늘 지금 세대를 만든 교체의 것이다. 세대가 바뀌었는데 원인이 없으면 원인 모름이다.
    if (epochChanged || cause !== undefined) this.#epochCause = cause
    if (epochChanged) {
      this.#undo = []
      this.#redo = []
      for (const lane of this.#lanes.values()) this.#dropSettled(lane, Infinity)
      this.#emit({ type: 'reset', epoch: welcome.epoch, ...(autoCommitBranch !== undefined && { autoCommitBranch }), ...withCause(cause) })
    }
    for (const confirm of welcome.confirms) this.#confirmArrived(confirm)
    this.#drain()
    for (const reject of welcome.rejects) if (reject.clientId === this.clientId) this.#rejectedOwn(reject, this.#epochCause)
    this.#settle(this.#own, welcome.lastOpNo, welcome.seq, welcome.epoch, epochWhy(autoCommitBranch, cause))
    this.#burnUpTo(this.#own, welcome.lastOpNo)
    this.#strand(this.#own, (e) => e.epoch !== welcome.epoch, epochWhy(autoCommitBranch, cause))
    this.#ready = true
    this.#retryDelay = this.#t.retryMinMs
    this.#setStatus('online')
    this.presence.connected({ viewpoint: welcome.presenceViewpoint === true })
    this.#scheduleSceneSave()
    for (const lane of this.#lanes.values()) this.#connectLane(lane)
    void this.#scan()
    this.#trySubmit()
    this.#changed()
  }

  /** lastOpNo 이하인데 확정도 거절도 받지 못한 묶음은 서버가 처리한 것이다. 장면에 결과가 들어 있다. */
  #settle(lane: Lane, lastOpNo: number, seq: number, epoch: number, why: NonNullable<StoredBatch['stranded']>) {
    const unknown = lane.entries.filter((e) => e.state === 'pending' && e.opNo <= lastOpNo)
    // 이전 세대에 보낸 묶음은 그 세대에 적용됐는지, 세대가 바뀐 뒤 EPOCH로 거절됐는지 알 수 없다
    // (되돌리기가 최근 거절을 비우거나 거절이 recentRejects를 넘었을 수 있다). 처리됨으로 두면 조용히 사라질 수 있으므로
    // 보낼 수 없는 묶음으로 남겨 사용자가 파일 저장이나 옮기기를 고르게 한다. 적용됐었다면 자동 커밋에 들어 있다.
    const older = unknown.filter((e) => e.epoch !== epoch)
    if (older.length > 0) {
      for (const entry of older) entry.burned = true
      this.#strand(lane, (e) => older.includes(e), why)
    }
    const processed = unknown.filter((e) => e.epoch === epoch)
    if (processed.length === 0) return
    for (const entry of processed) {
      entry.state = 'settled'
      entry.settleSeq = seq
      this.#forgetStack(entry.batch.id)
    }
    this.#emit({ type: 'settled', batches: processed.map(info) })
    this.#dropSettled(lane, this.#seq)
  }

  #dropSettled(lane: Lane, seq: number) {
    const done = lane.entries.filter((e) => e.state === 'settled' && e.settleSeq! <= seq)
    if (done.length === 0) return
    lane.entries = lane.entries.filter((e) => !done.includes(e))
    this.#saveFor(lane, { remove: done.map((e) => e.opNo) })
    if (lane !== this.#own) this.#laneMaybeDone(lane)
  }

  #confirmArrived(confirm: Confirm) {
    if (this.#scene && confirm.seq <= this.#seq) return
    this.#early.set(confirm.seq, confirm)
    if (this.#ready || this.#scene) this.#drain()
  }

  #drain() {
    if (!this.#scene) return
    let next: Confirm | undefined
    let applied = false
    while ((next = this.#early.get(this.#seq + 1))) {
      this.#early.delete(next.seq)
      this.#apply(next)
      applied = true
    }
    for (const seq of this.#early.keys()) if (seq <= this.#seq) this.#early.delete(seq)
    if (this.#early.size > 0) {
      if (this.#gapTimer === null && this.#ready) {
        this.#gapTimer = this.#clock.setTimeout(() => { this.#gapTimer = null; this.#reconnect() }, this.#t.gapTimeoutMs)
      }
    } else if (this.#gapTimer !== null) {
      this.#clock.clearTimeout(this.#gapTimer)
      this.#gapTimer = null
    }
    if (applied) {
      this.#scheduleSceneSave()
      this.#changed()
    }
  }

  #apply(confirm: Confirm) {
    const before = this.#scene!
    this.#scene = applyChanges(before, confirm.changes)
    this.#seq = confirm.seq
    // 접속 상태가 지운 요소를 보려고 view()를 부를 수 있으므로 화면 장면을 먼저 버린다.
    this.#view = null
    this.presence.confirmed(confirm, before, this.#scene)
    if (confirm.clientId === this.clientId) {
      // 되돌릴 내용을 먼저 적는다. 'confirmed'를 받은 쪽이 곧바로 undo()를 부르면 이 묶음을 되돌려야 한다.
      if (confirm.actor.type === 'user') {
        const stack = this.#findStack(confirm.batchId)
        if (stack && !stack.cancelled) stack.step = undoStep(before, this.#scene, touchedKeys(confirm.changes))
      }
      const entry = this.#own.entries.find((e) => e.opNo === confirm.opNo)
      if (entry) {
        this.#own.entries = this.#own.entries.filter((e) => e !== entry)
        this.#save({ remove: [entry.opNo] })
        this.#emit({ type: 'confirmed', batch: info(entry), seq: confirm.seq, notes: confirm.notes, conflicts: confirm.conflicts })
      }
      this.#armAck()
    } else {
      const lane = this.#lanes.get(confirm.clientId)
      const entry = lane?.entries.find((e) => e.opNo === confirm.opNo && (e.state === 'pending' || e.state === 'settled'))
      if (lane && entry) {
        lane.entries = lane.entries.filter((e) => e !== entry)
        this.#saveLane(lane.clientId, { remove: [entry.opNo] })
        this.#emit({ type: 'confirmed', batch: info(entry), seq: confirm.seq, notes: confirm.notes, conflicts: confirm.conflicts })
        this.#laneMaybeDone(lane)
      }
      const mine = confirm.conflicts.filter((c) => c.otherClientId === this.clientId)
      if (mine.length > 0) this.#emit({ type: 'conflict', seq: confirm.seq, by: confirm.clientId, conflicts: mine })
      if (isServerBatch(confirm)) {
        this.#emit({ type: 'serverBatch', seq: confirm.seq, clientId: confirm.clientId, userId: confirm.userId, label: confirm.label })
      }
    }
    this.#dropSettled(this.#own, this.#seq)
    for (const lane of [...this.#lanes.values()]) this.#dropSettled(lane, this.#seq)
  }

  #rejectedOwn(reject: Reject, cause: ReplaceCause | undefined) {
    if (this.#burnRejected(this.#own, reject) || this.#epochRejected(this.#own, reject, cause)) { this.#changed(); return }
    const entry = this.#own.entries.find((e) => e.opNo === reject.opNo && e.state === 'pending')
    if (!entry) return
    this.#own.entries = this.#own.entries.filter((e) => e !== entry)
    this.#save({ remove: [entry.opNo] })
    this.#forgetStack(entry.batch.id)
    this.#emit({ type: 'rejected', batch: info(entry), rejection: reject.rejection })
    this.#armAck()
    this.#changed()
  }

  #reset(reset: Reset) {
    const autoCommitBranch = reset.autoCommitBranch
    const cause = replaceCause(reset.cause)
    this.#epochCause = cause
    const why = epochWhy(autoCommitBranch, cause)
    this.#strand(this.#own, () => true, why)
    for (const lane of this.#lanes.values()) {
      this.#dropSettled(lane, Infinity)
      this.#strand(lane, () => true, why)
    }
    const before = this.#scene
    this.#scene = reset.scene
    this.#seq = reset.seq
    this.#epoch = reset.epoch
    this.#view = null
    this.presence.replaced(before, this.#scene)
    this.#early.clear()
    this.#undo = []
    this.#redo = []
    this.#emit({ type: 'reset', epoch: reset.epoch, ...(autoCommitBranch !== undefined && { autoCommitBranch }), ...withCause(cause) })
    this.#scheduleSceneSave()
    this.#armAck()
    this.#trySubmit()
    this.#changed()
  }

  #strandAll(reason: StrandReason) {
    this.#strand(this.#own, () => true, { reason })
    for (const lane of this.#lanes.values()) this.#strand(lane, () => true, { reason })
  }

  #strand(lane: Lane, pick: (e: Entry) => boolean, why: NonNullable<StoredBatch['stranded']>) {
    const hit = lane.entries.filter((e) => e.state === 'pending' && pick(e))
    if (hit.length === 0) return
    for (const entry of hit) {
      entry.state = 'stranded'
      entry.stranded = why
      this.#forgetStack(entry.batch.id)
    }
    this.#saveFor(lane, { put: hit.map(stored) })
    this.#emit({ type: 'stranded', reason: why.reason, batches: hit.map(info) })
    if (lane !== this.#own) this.#laneMaybeDone(lane)
  }

  // ---------- 내부: 이어받기 ----------

  async #scan() {
    let ids: string[]
    try {
      ids = await this.#store.clients(this.room)
    } catch {
      return
    }
    for (const id of ids) this.#watch(id)
  }

  /** 처음 보는 id면 기다리기 시작하고 true */
  #watch(clientId: string): boolean {
    if (clientId === this.clientId || this.#seen.has(clientId) || TERMINAL.has(this.#status)) return false
    this.#seen.add(clientId)
    const stop = this.#tabs.watch(clientId, () => {
      this.#watching.delete(clientId)
      void this.#adopt(clientId)
    })
    this.#watching.set(clientId, stop)
    return true
  }

  async #adopt(clientId: string) {
    if (this.#status === 'closed') { this.#tabs.release(clientId); return }
    let record
    try {
      record = await this.#store.read(this.room, clientId)
    } catch {
      this.#tabs.release(clientId)
      return
    }
    if (this.#isClosed()) { this.#tabs.release(clientId); return }
    if (record.unreadable > 0) this.#emit({ type: 'unreadable', clientId, count: record.unreadable })
    if (record.batches.length === 0) {
      // 읽을 수 없는 줄은 지우지 않는다. 그 기록은 다음에 여는 탭이 다시 살펴본다.
      if (record.unreadable === 0) await this.#store.remove(this.room, clientId).catch(() => {})
      this.#tabs.release(clientId)
      return
    }
    const lane: Lane = {
      clientId, conn: null, connNo: 0, ready: false, stopped: false,
      entries: record.batches.map((b) => ({
        ...b, clientId, state: b.discarded ? 'void' : b.stranded ? 'stranded' : 'pending', sentOn: null, everSent: true,
      })),
    }
    this.#lanes.set(clientId, lane)
    this.#emit({ type: 'adopted', clientId, count: lane.entries.length })
    // 기록을 읽는 사이 권한이 없어졌거나 브랜치가 지워졌으면 이 묶음도 보낼 수 없다. 대기로 두면 파일로 꺼낼 수도 없이 남는다.
    if (this.#status === 'forbidden' || this.#status === 'branch-gone') this.#strand(lane, () => true, { reason: this.#status })
    if (this.#ready) this.#connectLane(lane)
    this.#laneMaybeDone(lane)
    this.#changed()
  }

  #connectLane(lane: Lane) {
    if (lane.conn || lane.stopped || !this.#ready || !lane.entries.some((e) => e.state === 'pending')) return
    if (lane.retry !== undefined) { this.#clock.clearTimeout(lane.retry); delete lane.retry }
    const no = ++lane.connNo
    const live = () => no === lane.connNo && this.#lanes.get(lane.clientId) === lane && !lane.stopped
    lane.conn = this.#open({
      open: () => {
        if (!live()) return
        lane.conn?.send({
          type: 'hello', protocol: PROTOCOL_VERSION, clientId: lane.clientId, lastSeq: this.#seq, epoch: this.#epoch, passive: true,
        })
      },
      message: (message) => { if (live()) this.#laneReceive(lane, message) },
      close: () => {
        if (!live()) return
        this.#closeLane(lane)
        if (this.#ready) lane.retry = this.#clock.setTimeout(() => { delete lane.retry; this.#connectLane(lane) }, this.#t.retryMinMs)
      },
    })
  }

  #closeLane(lane: Lane) {
    lane.connNo += 1
    const conn = lane.conn
    lane.conn = null
    lane.ready = false
    if (lane.retry !== undefined) { this.#clock.clearTimeout(lane.retry); delete lane.retry }
    for (const entry of lane.entries) entry.sentOn = null
    conn?.close()
  }

  #laneReceive(lane: Lane, message: ServerMessage) {
    switch (message.type) {
      case 'welcome': {
        if (message.protocol !== PROTOCOL_VERSION) {
          lane.stopped = true
          this.#closeLane(lane)
          break
        }
        const laneCause = replaceCause(message.cause) ?? (message.epoch === this.#epoch ? this.#epochCause : undefined)
        for (const reject of message.rejects) {
          if (reject.clientId === lane.clientId && !this.#burnRejected(lane, reject)) this.#laneRejected(lane, reject, laneCause)
        }
        const why = epochWhy(message.autoCommitBranch, replaceCause(message.cause))
        this.#settle(lane, message.lastOpNo, message.epoch === this.#epoch ? message.seq : Infinity, message.epoch, why)
        this.#strand(lane, (e) => e.epoch !== message.epoch, why)
        this.#burnUpTo(lane, message.lastOpNo)
        lane.ready = true
        if (lane.conn) this.#sendEntries(lane, lane.conn, lane.connNo)
        break
      }
      case 'reject':
        if (message.clientId === lane.clientId && !this.#burnRejected(lane, message)) this.#laneRejected(lane, message, this.#epochCause)
        break
      case 'reset': {
        const why = epochWhy(message.autoCommitBranch, replaceCause(message.cause))
        this.#strand(lane, () => true, why)
        break
      }
      case 'closed':
        if (message.reason === 'FORBIDDEN' || message.reason === 'BRANCH_GONE') {
          this.#strand(lane, () => true, { reason: message.reason === 'FORBIDDEN' ? 'forbidden' : 'branch-gone' })
        }
        if (message.reason === 'PROTOCOL') lane.stopped = true
        this.#closeLane(lane)
        if (!lane.stopped && message.reason !== 'FORBIDDEN' && message.reason !== 'BRANCH_GONE' && this.#ready) {
          lane.retry = this.#clock.setTimeout(() => { delete lane.retry; this.#connectLane(lane) }, this.#t.retryMinMs)
        }
        break
      case 'confirm':
        // 확정은 기본 연결이 순서대로 적용하며 대기에서 뺀다.
        break
    }
    this.#laneMaybeDone(lane)
    this.#trySubmit()
    this.#changed()
  }

  #laneRejected(lane: Lane, reject: Reject, cause: ReplaceCause | undefined) {
    if (this.#epochRejected(lane, reject, cause)) return
    const entry = lane.entries.find((e) => e.opNo === reject.opNo && e.state === 'pending')
    if (!entry) return
    lane.entries = lane.entries.filter((e) => e !== entry)
    this.#saveLane(lane.clientId, { remove: [entry.opNo] })
    this.#emit({ type: 'rejected', batch: info(entry), rejection: reject.rejection })
  }

  /** 이어받은 묶음을 다 처리했으면 연결을 닫고 기록을 지운 뒤 놓는다. 보낼 수 없는 묶음이 남으면 사용자가 정할 때까지 쥔다. */
  #laneMaybeDone(lane: Lane) {
    if (this.#lanes.get(lane.clientId) !== lane) return
    if (lane.entries.some((e) => e.state === 'pending' || e.state === 'settled')) return
    // 이 id로는 더 보낼 묶음이 없으므로 처리되지 않은 번호(void)가 남아도 괜찮다.
    lane.entries = lane.entries.filter((e) => e.state === 'stranded')
    this.#closeLane(lane)
    if (lane.entries.length > 0) return
    this.#lanes.delete(lane.clientId)
    const { clientId } = lane
    this.#writes = this.#writes.then(async () => {
      await this.#store.remove(this.room, clientId).catch(() => {})
      this.#tabs.release(clientId)
    })
    this.#trySubmit()
  }

  // ---------- 내부: 저장 ----------

  #saveFor(lane: Lane, ops: StoreWrite) {
    if (lane === this.#own) this.#save(ops)
    else this.#saveLane(lane.clientId, ops)
  }

  #save(ops: StoreWrite) {
    this.#writes = this.#writes.then(async () => {
      if (this.#storageFailed) return this.#resync()
      try {
        await this.#store.write(this.room, this.clientId, ops)
      } catch (error) {
        this.#storageError(error)
      }
    })
  }

  /** 이어받은 기록은 실패해도 괜찮다. 남은 묶음은 다음에 이어받는 탭이 다시 보내고, 서버가 이미 처리한 번호는 버린다. */
  #saveLane(clientId: string, ops: StoreWrite) {
    this.#writes = this.#writes.then(() => this.#store.write(this.room, clientId, ops).catch(() => {}))
  }

  /** 실패한 뒤에는 메모리의 대기 묶음을 통째로 다시 쓴다. 어떤 쓰기가 빠졌는지 모르기 때문이다. */
  async #resync() {
    try {
      const saved = await this.#store.read(this.room, this.clientId)
      const keep = new Set(this.#own.entries.map((e) => e.opNo))
      await this.#store.write(this.room, this.clientId, {
        nextOpNo: this.#nextOpNo,
        put: this.#own.entries.map(stored),
        remove: saved.batches.map((b) => b.opNo).filter((opNo) => !keep.has(opNo)),
      })
      this.#storageFailed = false
      if (this.#storageTimer !== null) this.#clock.clearTimeout(this.#storageTimer)
      this.#storageTimer = null
      this.#emit({ type: 'storage', ok: true, quota: false })
      this.#changed()
    } catch (error) {
      this.#storageError(error)
    }
  }

  #storageError(error: unknown) {
    const quota = error instanceof CollabStorageError ? error.quota : (error as { name?: unknown } | null)?.name === 'QuotaExceededError'
    const first = !this.#storageFailed
    this.#storageFailed = true
    if (this.#storageTimer === null && this.#status !== 'closed') {
      this.#storageTimer = this.#clock.setTimeout(() => {
        this.#storageTimer = null
        this.#save({})
      }, this.#t.storageRetryMs)
    }
    if (first) {
      this.#emit({ type: 'storage', ok: false, quota, message: error instanceof Error ? error.message : String(error) })
      this.#changed()
    }
  }

  #scheduleSceneSave() {
    if (this.#sceneTimer !== null || this.#status === 'closed' || this.#status === 'forbidden') return
    this.#sceneTimer = this.#clock.setTimeout(() => {
      this.#sceneTimer = null
      const scene = this.#scene
      if (!scene) return
      const snapshot = { scene, seq: this.#seq, epoch: this.#epoch }
      this.#writes = this.#writes.then(() => this.#store.writeScene(this.room, snapshot).catch(() => {}))
    }, this.#t.sceneSaveMs)
  }

  // ---------- 내부: 그 밖 ----------

  #overlay(): Entry[] {
    const out: Entry[] = []
    for (const lane of [...this.#lanes.values(), this.#own]) {
      for (const e of lane.entries) if (e.state === 'pending' || e.state === 'settled') out.push(e)
    }
    return out
  }

  #allEntries(): Entry[] {
    return [...[...this.#lanes.values()].flatMap((l) => l.entries), ...this.#own.entries]
  }

  #changed() {
    this.#view = null
    this.#emit({ type: 'change' })
  }

  #emit(event: CollabEvent) {
    for (const listener of [...this.#listeners]) {
      try {
        listener(event)
      } catch (error) {
        // 듣는 쪽의 오류가 동기화 상태를 깨지 않게 한다.
        queueMicrotask(() => { throw error })
      }
    }
  }
}

/** 세대가 달라 보낼 수 없게 된 이유. 서버가 되돌리기 전 자동 커밋 브랜치를 알려 주었으면 함께 둔다. */
function epochWhy(autoCommitBranch: string | undefined, cause: ReplaceCause | undefined): NonNullable<StoredBatch['stranded']> {
  return { reason: 'epoch', ...(autoCommitBranch !== undefined && { autoCommitBranch }), ...withCause(cause) }
}

function withCause(cause: ReplaceCause | undefined): { cause?: ReplaceCause } {
  return cause !== undefined ? { cause } : {}
}

function info(entry: Entry): BatchInfo {
  return { id: entry.batch.id, label: entry.batch.label, kind: entry.batch.kind, actor: entry.batch.actor, clientId: entry.clientId, opNo: entry.opNo }
}

function stored(entry: Entry): StoredBatch {
  return {
    opNo: entry.opNo, epoch: entry.epoch, baseSeq: entry.baseSeq, batch: entry.batch, createdAt: entry.createdAt,
    ...(entry.stranded && { stranded: entry.stranded }),
    ...(entry.discarded && { discarded: true as const }),
  }
}

function submitOf(entry: Entry): Submit {
  return { type: 'submit', clientId: entry.clientId, opNo: entry.opNo, baseSeq: entry.baseSeq, epoch: entry.epoch, batch: entry.batch }
}

/**
 * 서버가 스스로 만든 묶음인지. 탭은 clientId를 마음대로 정할 수 있으므로 서버가 붙이는 opNo 0도 함께 본다.
 * 그래도 이름만으로 믿지 않고, 앱은 알리기 전에 서버 기록(병합 커밋 등)을 확인한다.
 */
export const isServerBatch = (confirm: Pick<Confirm, 'clientId' | 'opNo'>) => confirm.opNo === 0 && confirm.clientId.startsWith('server:')
