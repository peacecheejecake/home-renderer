import {
  findConflicts, pickEntities, PROTOCOL_VERSION, touchedKeys,
  type BatchKind, type ClientMessage, type Closed, type Confirm, type Hello, type Reject, type Reset, type RoomState,
  type ImagePurged, type ReplaceCause, type Submit, type Tick, type Upcoming, type Welcome,
} from '@home-renderer/collab'
import { checkBatch, type Actor, type BatchOutcome, type Change, type Rejection, type Scene, type WireChange } from '@home-renderer/scene-core'
import { randomUUID } from 'node:crypto'
import type { RoomLimits } from './limits.ts'
import type { Peer } from './peer.ts'
import { RoomPresence } from './presence.ts'
import type { SpaceRoomStore } from './store.ts'

export type RoomLog = (event: string, detail?: Record<string, unknown>) => void

export interface RoomOptions {
  store: SpaceRoomStore
  branchId: string
  state: RoomState
  /** 변경 기록이 빠짐없는 시작(store.logRange의 floor) */
  logFloor: number
  /** 마지막 되돌리기가 만든 자동 커밋 브랜치(store.logRange) */
  autoCommitBranch?: string | null
  /** 마지막 교체의 원인(store.logRange) */
  resetCause?: ReplaceCause | null
  limits: RoomLimits
  now: () => number
  log: RoomLog
  /** 저장소 오류 등으로 방이 스스로 닫혔다. 관리자가 목록에서 뺀다. */
  onFailed?: (room: Room) => void
  /** 연결이 하나도 남지 않았다. */
  onEmpty?: (room: Room) => void
  /**
   * 일마다 이벤트 루프에 양보할지. 기본 true. 가상 시계로 도는 시험(collab의 runClientFuzz)만 false로 둔다.
   * false면 저장소가 동기라 한 방의 줄이 마이크로태스크만으로 끝까지 돈다.
   */
  yieldBetweenTasks?: boolean
  /** 접속 상태(M3-9)에 보일 사용자 이름. 없거나 모르면 null. 클라이언트가 보낸 이름은 쓰지 않는다. */
  names?: (userId: string) => Promise<string | null>
}

/** 서버 안에서 만든 묶음(에이전트, 정리 작업, 병합). 서버가 정한 사용자로 기록한다. */
export interface ServerSubmit<W = never> {
  /** 기록할 사용자. 에이전트면 토큰 주인이다. */
  userId: string
  /** 확정 메시지의 clientId. 탭의 id와 겹치지 않게 'agent:<이름>'처럼 쓴다. opNo는 0이다. */
  clientId: string
  actor: Actor
  label: string
  /** 기본 'edit'. 에이전트 변경을 묶음째 되돌릴 때는 'undo'(조건부 변경)를 쓴다. */
  kind?: BatchKind
  batchId?: string
  /**
   * 방의 지금 장면으로 변경을 만든다. 방의 차례 안에서 부르므로 그사이 장면이 바뀌지 않는다.
   * 오래 걸리는 계산(영역 계산이 있는 runEdits)은 이 안에서 주 스레드로 돌리지 말고 작업자 스레드에 맡긴다(limits.ts).
   */
  build(scene: Scene): WireChange[] | ServerBuilt | Promise<WireChange[] | ServerBuilt>
  /**
   * 확정과 같은 트랜잭션 안에서, 확정을 모두 쓴 뒤 부른다(병합 커밋, M5-6). after는 그 확정 뒤의 장면과 번호다.
   * 바뀐 것이 없어 확정이 없으면 방의 차례 안에서 따로 한 트랜잭션으로 부르고 after는 지금 장면이다.
   * 던지면 확정도 남지 않고 serverSubmit이 그 오류로 실패한다. 방은 계속 쓴다. 거절된 묶음이면 부르지 않는다.
   */
  within?(after: RoomView): W
}

/** build가 변경과 함께 이름과 실행자를 정할 때(M3-16: 에이전트 묶음의 이름은 장면을 보고 만든 뒤에야 안다) */
export interface ServerBuilt {
  changes: WireChange[]
  label?: string
  actor?: Actor
}

export type ServerSubmitResult<W = never> =
  | { ok: true; confirm: Confirm | null; /** within이 돌려준 값. within이 없으면 없다 */ written?: W }
  | { ok: false; rejection: Rejection }

/** Room.replace의 준비 결과. skip이면 바꾸지 않고 그 값을 돌려준다. */
export type ReplaceStep<T> =
  | { skip: T }
  | {
    scene: Scene
    /** 작업본 교체와 같은 트랜잭션 안에서 부른다. 던지면 아무것도 바뀌지 않는다. */
    write(): { result: T; autoCommitBranch?: string }
  }

/** 방의 지금 상태. 장면은 바꾸지 않는다(방이 다음 확정에서 새 객체로 바꾼다). */
export interface RoomView {
  readonly scene: Scene
  readonly seq: number
  readonly epoch: number
}

type Status = 'open' | 'closing' | 'closed'

interface Held { peer: Peer; submit: Submit }

/** 닫혔거나 닫히는 방에 일을 맡겼다. 관리자(RoomManager.open)에서 방을 다시 얻어 시도한다. */
export class RoomClosedError extends Error {
  override name = 'RoomClosedError'
}

/**
 * checkBatch가 지우기마다 훑는 요소 수의 합(어림, 위쪽으로). 계산 시간을 묶음 하나 안에서 묶기 위해서다(기준 7).
 * checkBatch는 지우기마다 장면의 표를 훑는다: 층은 층에 놓이는 모든 요소와 문·창·사진, 벽은 문·창, 방은 사진,
 * 가구 사본은 배치(두 번). 그 밖의 변경은 요소 하나만 본다. 묶음 안의 put으로 표가 커질 수 있으므로 그 종류의 put 수를 더해 둔다.
 * scene-core의 이 동작이 바뀌면 함께 고친다.
 */
export function scanCost(scene: Scene, changes: unknown): number {
  if (!Array.isArray(changes)) return 0
  const puts = new Map<unknown, number>()
  for (const c of changes as unknown[]) {
    if (typeof c === 'object' && c !== null && (c as { type?: unknown }).type === 'put') {
      const kind = (c as { kind?: unknown }).kind
      puts.set(kind, (puts.get(kind) ?? 0) + 1)
    }
  }
  const size = (kind: keyof Scene) => Object.keys(scene[kind] as object).length + (puts.get(kind) ?? 0)
  const per: Record<string, number> = {
    levels: (['walls', 'dividers', 'rooms', 'fixtures', 'placements', 'openings', 'photos'] as const).reduce((n, k) => n + size(k), 0),
    walls: size('openings'),
    rooms: size('photos'),
    furnitureVersions: 2 * size('placements'),
  }
  let cost = 0
  for (const c of changes as unknown[]) {
    if (typeof c !== 'object' || c === null) continue
    const { type, kind } = c as { type?: unknown; kind?: unknown }
    if (type === 'remove' && typeof kind === 'string' && Object.hasOwn(per, kind)) cost += per[kind]!
  }
  return cost
}

/** 사람의 연결로 온 묶음의 actor */
const HUMAN: Actor = Object.freeze({ type: 'user' })

const yieldToLoop = () => new Promise<void>((resolve) => setImmediate(resolve))
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/**
 * 브랜치 하나의 실시간 방(계획 2.1, M3-1 보고서 5.3, 6.4). 관리자(RoomManager)가 브랜치마다 하나만 만든다.
 *
 * 모든 일(hello, 묶음, 서버 묶음, 되돌리기)을 한 줄로 세워 하나씩 처리한다.
 * - 묶음마다 연결의 권한을 다시 확인한다. 닫힌 연결이 보낸 묶음은 처리하지 않는다(기준 4).
 * - 클라이언트마다 opNo 순서대로만 처리한다. 처리한 번호 이하는 버리고(기준 2), 앞질러 온 번호는 메모리에서 기다린다.
 * - 저장이 끝난 뒤에 확정을 보낸다(기준 1). 저장이 실패하면 방을 닫는다. 다시 열면 저장된 상태에서 이어 간다.
 */
export class Room {
  readonly spaceId: string
  readonly branchId: string
  readonly #store: SpaceRoomStore
  readonly #limits: RoomLimits
  readonly #now: () => number
  readonly #log: RoomLog
  readonly #onFailed: ((room: Room) => void) | undefined
  readonly #onEmpty: ((room: Room) => void) | undefined
  #state: RoomState
  #logFloor: number
  #autoCommitBranch: string | null
  #resetCause: ReplaceCause | null
  /** 마지막으로 모두에게 보낸 시각(performance.now). 조용하면 tick을 보낸다. */
  #lastBroadcast = performance.now()
  readonly #ticker: NodeJS.Timeout
  #sinceTrim = 0
  #bytesSinceTrim = 0
  readonly #peers = new Set<Peer>()
  readonly #held = new Map<string, Map<number, Held>>()
  /** DB가 과거로 돌아간 뒤 다시 온 클라이언트. 첫 묶음의 번호부터 받는다(#submit). */
  readonly #restarted = new Set<string>()
  /** 겹침 알림에 쓰는 최근 확정. 큰 묶음이 메모리에 남지 않게 건드린 요소만 둔다. */
  #recent: Pick<Confirm, 'seq' | 'clientId' | 'changes'>[] = []
  #recentKeys = 0
  #tail: Promise<unknown> = Promise.resolve()
  #pending = 0
  #status: Status = 'open'
  readonly #closed: Promise<void>
  #resolveClosed!: () => void
  /** 계산 시간 예산(limits.ts). 쓴 시간에서 흐른 시간 × cpuShare를 뺀 값 */
  #cpuDebt = 0
  #cpuAt = performance.now()
  readonly #yield: boolean
  /** 접속 상태. 장면 변경의 줄을 거치지 않고 저장하지 않는다(presence.ts). */
  readonly #presence: RoomPresence
  readonly #names: ((userId: string) => Promise<string | null>) | undefined
  readonly #nameCache = new Map<string, Promise<string | null>>()

  constructor(options: RoomOptions) {
    this.#store = options.store
    this.spaceId = options.store.spaceId
    this.branchId = options.branchId
    this.#state = options.state
    this.#logFloor = options.logFloor
    this.#autoCommitBranch = options.autoCommitBranch ?? null
    this.#resetCause = options.resetCause ?? null
    this.#limits = options.limits
    this.#now = options.now
    this.#log = options.log
    this.#onFailed = options.onFailed
    this.#onEmpty = options.onEmpty
    this.#yield = options.yieldBetweenTasks ?? true
    this.#presence = new RoomPresence(options.limits)
    this.#names = options.names
    this.#closed = new Promise((resolve) => { this.#resolveClosed = resolve })
    // 마지막 확정 하나를 잃은 탭은 다음 확정이 올 때까지 빈틈을 모른다. 조용한 방은 지금 번호를 주기적으로 알린다.
    this.#ticker = setInterval(() => {
      if (performance.now() - this.#lastBroadcast < this.#limits.tickMs) return
      const { epoch, seq } = this.#state
      this.#broadcast({ type: 'tick', epoch, seq })
    }, this.#limits.tickMs)
    this.#ticker.unref()
  }

  get status(): Status { return this.#status }
  /** 방이 완전히 닫히면(남은 일을 모두 마치고) 풀린다. */
  get closed(): Promise<void> { return this.#closed }
  get peerCount(): number { return this.#peers.size }
  /** 줄에 서 있거나 처리 중인 일의 수 */
  get pending(): number { return this.#pending }
  get view(): RoomView {
    const { scene, seq, epoch } = this.#state
    return { scene, seq, epoch }
  }

  /** 연결을 붙인다. 방이 닫히는 중이면 false */
  attach(peer: Peer): boolean {
    if (this.#status !== 'open') return false
    this.#peers.add(peer)
    peer.onClose(() => this.#detach(peer))
    if (!peer.closed) peer.attach((p, message) => this.#receive(p, message))
    return true
  }

  /** 서버 안의 묶음을 다른 묶음과 같은 순서로 검사·저장·확정한다(M3-16 에이전트, M3-6 정리 작업). */
  serverSubmit<W = never>(input: ServerSubmit<W>): Promise<ServerSubmitResult<W>> {
    return this.#enqueue(async (): Promise<ServerSubmitResult<W>> => {
      const built = await input.build(this.#state.scene)
      const { changes, label = input.label, actor = input.actor } = Array.isArray(built) ? { changes: built } : built
      const batchId = input.batchId ?? randomUUID()
      const kind = input.kind ?? 'edit'
      await this.#spendBudget()
      const outcome = this.#check(changes, kind)
      if (!outcome.ok) return { ok: false, rejection: outcome.rejection }
      const within = input.within
      if (outcome.changes.length === 0) {
        if (!within) return { ok: true, confirm: null }
        const view = this.view
        return { ok: true, confirm: null, written: await this.#store.transact(() => within.call(input, view)) }
      }
      let written: W | undefined
      const confirm = await this.#confirm({
        clientId: input.clientId, opNo: 0, batchId, userId: input.userId, actor, kind, label,
        changes: outcome.changes, notes: outcome.notes, conflicts: [],
      }, outcome.scene, within && ((after) => { written = within.call(input, after) }))
      return { ok: true, confirm, ...(within && { written: written as W }) }
    })
  }

  /**
   * 방의 차례 안에서 fn을 부른다. 그동안 다른 묶음은 처리되지 않는다.
   * 특정 번호의 장면을 그대로 커밋할 때(M3-10) 쓴다. 오래 붙잡지 않는다.
   */
  exclusive<T>(fn: (view: RoomView) => T | Promise<T>): Promise<T> {
    return this.#enqueue(async () => fn(this.view))
  }

  /**
   * 작업본을 통째로 바꾸고 세대를 올린다(접속 중 되돌리기, 다른 커밋으로 바꾸기. M3-10).
   * 모든 탭에 reset을 보내며, 이전 세대의 대기 묶음은 이후 EPOCH로 거절된다. seq는 이어 간다.
   * cause는 교체의 원인으로 reset과 이후 welcome에 실린다(없으면 원인 모름, 앱은 되돌리기 문구를 쓴다).
   */
  reset(scene: Scene, options: { autoCommitBranch?: string; cause?: ReplaceCause } = {}): Promise<RoomView> {
    return this.#enqueue(async () => {
      await this.#reset(scene, options.autoCommitBranch, options.cause)
      return this.view
    })
  }

  /**
   * 같은 차례 안에서 지금 장면을 보고 바꿀 장면을 정한 뒤 작업본을 바꾼다(M3-10 되돌리기).
   * prepare가 skip을 돌려주면 아무것도 바꾸지 않는다. write는 작업본 교체와 같은 트랜잭션 안에서 부른다.
   * 그래서 자동 커밋, 새 커밋, 작업본 교체가 함께 남거나 함께 남지 않는다. 그사이 다른 묶음은 처리되지 않는다.
   * cause는 교체의 원인이다. 앱이 예고(notifyUpcoming)와 같은 원인으로 '보낼 수 없음'의 이유를 보이므로 반드시 준다.
   */
  replace<T>(cause: ReplaceCause, prepare: (view: RoomView) => ReplaceStep<T> | Promise<ReplaceStep<T>>): Promise<T> {
    return this.#enqueue(async () => {
      const step = await prepare(this.view)
      if ('skip' in step) return step.skip
      let result!: T
      await this.#reset(step.scene, undefined, cause, () => {
        const written = step.write()
        result = written.result
        return written.autoCommitBranch !== undefined ? { autoCommitBranch: written.autoCommitBranch } : {}
      })
      return result
    })
  }

  async #reset(scene: Scene, given: string | undefined, cause: ReplaceCause | undefined, within?: () => { autoCommitBranch?: string }) {
    const epoch = this.#state.epoch + 1
    const seq = this.#state.seq
    let autoCommitBranch = given ?? null
    await this.#store.reset(this.branchId, { scene, seq, epoch, ...(autoCommitBranch !== null && { autoCommitBranch }), ...(cause !== undefined && { cause }) }, within && (() => {
      const extra = within()
      if (extra.autoCommitBranch !== undefined) autoCommitBranch = extra.autoCommitBranch
      return extra
    }))
    this.#autoCommitBranch = autoCommitBranch
    this.#resetCause = cause ?? null
    this.#state = { ...this.#state, scene, epoch }
    this.#logFloor = seq
    this.#recent = []
    this.#recentKeys = 0
    for (const held of this.#held.values()) for (const h of held.values()) h.peer.queued -= 1
    this.#held.clear()
    const message: Reset = { type: 'reset', epoch, seq, scene, ...(autoCommitBranch !== null && { autoCommitBranch }), ...(cause !== undefined && { cause }) }
    this.#broadcast(message)
  }

  /**
   * 남은 일을 마치지 않고 바로 닫는다(서버 프로세스가 죽은 것과 같다. 시험용). 저장된 것만 남는다.
   * 처리 중이던 일은 저장까지 마칠 수 있지만 더는 보내지 않는다.
   */
  abandon(): void {
    if (this.#status === 'closed') return
    this.#finish('RESTART')
  }

  /** 남은 일을 마치고 모든 연결을 reason으로 닫는다. 닫는 중에 온 연결은 관리자가 새 방에 붙인다. */
  async close(reason: Closed['reason'] = 'RESTART'): Promise<void> {
    if (this.#status !== 'open') return this.#closed
    this.#status = 'closing'
    await this.#tail.catch(() => {})
    this.#finish(reason)
    return this.#closed
  }

  #finish(reason: Closed['reason']) {
    this.#status = 'closed'
    clearInterval(this.#ticker)
    this.#presence.stop()
    for (const peer of [...this.#peers]) peer.close(reason)
    this.#peers.clear()
    this.#held.clear()
    this.#resolveClosed()
  }

  /** 저장소가 실패했다. 메모리 상태는 저장된 것과 다를 수 있으므로 방을 버린다. 탭은 다시 연결해 저장된 상태를 받는다. */
  #fail(error: unknown) {
    if (this.#status === 'closed') return
    this.#log('room.failed', { spaceId: this.spaceId, branchId: this.branchId, message: error instanceof Error ? error.message : String(error) })
    this.#finish('RESTART')
    this.#onFailed?.(this)
  }

  #detach(peer: Peer) {
    if (!this.#peers.delete(peer)) return
    this.#presence.leave(peer)
    // 끊긴 연결이 앞 번호를 기다리던 묶음은 버린다. 다시 연결하면 lastOpNo 다음부터 다시 보낸다.
    if (peer.clientId !== null) {
      const held = this.#held.get(peer.clientId)
      if (held) {
        for (const [opNo, h] of held) if (h.peer === peer) held.delete(opNo)
        if (held.size === 0) this.#held.delete(peer.clientId)
      }
    }
    if (this.#peers.size === 0) this.#onEmpty?.(this)
  }

  #enqueue<T>(task: () => Promise<T>): Promise<T> {
    if (this.#status !== 'open') return Promise.reject(new RoomClosedError('방이 닫혔다'))
    this.#pending += 1
    const run = async () => {
      try {
        // 저장소가 동기라 일 사이에 마이크로태스크만 지나가면 한 방의 줄이 이벤트 루프를 놓지 않는다.
        // 일마다 한 번 양보해 다른 방과 다른 연결의 입출력이 끼어들게 한다(기준 7).
        if (this.#yield) await yieldToLoop()
        if (this.#status === 'closed') throw new RoomClosedError('방이 닫혔다')
        return await task()
      } finally {
        this.#pending -= 1
      }
    }
    const result = this.#tail.then(run, run)
    this.#tail = result.catch(() => {})
    return result
  }

  #receive(peer: Peer, message: ClientMessage) {
    // 접속 상태는 줄에 세우지 않는다. 장면 변경이 커서에 밀리지 않게 하기 위해서다(M3-9 기준 5).
    if (message.type === 'presence') {
      if (peer.ready) this.#presence.update(peer, message.state)
      return
    }
    const task = message.type === 'hello' ? () => this.#hello(peer, message) : () => this.#submit(peer, message)
    this.#enqueue(task).catch((error: unknown) => {
      if (error instanceof RoomClosedError) return
      this.#fail(error)
    })
  }

  /** 권한을 다시 확인한다. 없어졌으면 연결을 닫고 false */
  async #allowed(peer: Peer): Promise<boolean> {
    if (peer.closed) return false
    const role = await peer.context.recheck()
    if (role === null) {
      peer.close('FORBIDDEN')
      return false
    }
    return !peer.closed
  }

  async #hello(peer: Peer, hello: Hello) {
    if (!(await this.#allowed(peer))) return
    if (hello.protocol !== PROTOCOL_VERSION) return peer.close('PROTOCOL')
    // 클라이언트 id는 다른 탭에도 보이므로, 다른 사용자가 같은 id로 opNo를 앞질러 쓰지 못하게 처음 쓴 사용자에게 묶는다.
    if (!(await this.#store.claimClient(this.branchId, hello.clientId, peer.context.userId))) return peer.close('FORBIDDEN')
    const { epoch, seq, scene } = this.#state
    // 다른 세대를 들고 왔는데 이 클라이언트의 처리 기록이 없다: 백업 복구나 DB를 되돌리는 배포 되돌리기로 클라이언트 기록이
    // 지워지고 세대가 올라간 경우다(ops/restore.ts의 sealRestoredDatabase). 보통의 되돌리기는 클라이언트 기록을 지우지 않는다.
    if (hello.epoch > 0 && hello.epoch !== epoch && (this.#state.lastOpNo[hello.clientId] ?? 0) === 0) this.#restarted.add(hello.clientId)
    // 장면이 없는 탭은 snapshot을 요청한다(M3-8). lastSeq 0의 장면은 기록에 없기 때문이다.
    const wantsSnapshot = hello.snapshot === true
    let confirms: Confirm[] | null = null
    if (!wantsSnapshot && hello.epoch === epoch && hello.lastSeq <= seq) {
      // 기록이 너무 많거나 크면 읽지 않고 장면 전체를 준다. 읽고 나서 판단하면 그동안 모든 방이 멈춘다.
      confirms = await this.#store.confirmsSince(this.branchId, epoch, hello.lastSeq, {
        count: this.#limits.replayMax, bytes: this.#limits.replayMaxBytes,
      })
    }
    const welcome: Welcome = {
      type: 'welcome',
      protocol: PROTOCOL_VERSION,
      epoch,
      seq,
      lastOpNo: this.#state.lastOpNo[hello.clientId] ?? 0,
      confirms: confirms ?? [],
      ...(confirms === null && { snapshot: { seq, scene } }),
      rejects: await this.#store.rejects(this.branchId, hello.clientId),
      // 끊긴 사이 되돌리기가 있었던 탭(이전 세대로 hello)에만 알린다. 세대 0은 처음 여는 탭이다.
      // 마지막 되돌리기의 브랜치만 둔다. 되돌리기가 두 번 있었고 두 번째가 자동 커밋을 만들지 않았으면(바뀐 것이 없었으면)
      // 첫 세대의 탭은 첫 브랜치를 받지 못한다. 그 탭의 대기 묶음은 어차피 이전 세대라 적용되지 않고, M3-8이 파일로 보존한다.
      ...(hello.epoch > 0 && hello.epoch < epoch && this.#autoCommitBranch !== null && { autoCommitBranch: this.#autoCommitBranch }),
      // 원인도 같은 탭에만, 마지막 교체의 것만 준다. 끊긴 사이 교체가 여럿이면 이전 것의 원인은 알리지 못한다.
      ...(hello.epoch > 0 && hello.epoch < epoch && this.#resetCause !== null && { cause: this.#resetCause }),
      // 접속 상태의 viewpoint(M5-11)를 받아 중계한다. 이 표시가 없는 예전 서버에는 탭이 viewpoint를 보내지 않는다.
      presenceViewpoint: true,
    }
    peer.send(welcome)
    peer.ready = true
    if (hello.passive) peer.passive = true
    if (!peer.passive) void this.#joinPresence(peer)
  }

  /** 이름을 찾아 접속 상태에 넣는다. 줄 밖에서 기다린다. 이름을 찾지 못해도 접속자로는 보인다. */
  async #joinPresence(peer: Peer) {
    const userId = peer.context.userId
    let name = this.#nameCache.get(userId)
    if (!name) {
      name = (this.#names?.(userId) ?? Promise.resolve(null)).catch(() => null)
      this.#nameCache.set(userId, name)
    }
    const found = await name
    if (this.#status === 'closed' || peer.closed || !this.#peers.has(peer)) return
    this.#presence.join(peer, found)
  }

  async #submit(peer: Peer, submit: Submit) {
    const last = this.#state.lastOpNo[submit.clientId] ?? 0
    if (submit.opNo <= last || peer.closed) {
      peer.queued -= 1
      return
    }
    // 서버 DB가 과거로 돌아간 뒤 다시 온 탭(#hello의 #restarted)은 앞 번호들을 처리된 것으로 알고 다시 보내지 않는다.
    // 기다리면 영원히 멈추므로, 탭이 보낸 첫 번호(늘 처리되지 않은 가장 앞 번호다)부터 받는다(M3-17).
    const restarted = last === 0 && this.#restarted.has(submit.clientId) && !this.#held.has(submit.clientId)
    this.#restarted.delete(submit.clientId)
    if (submit.opNo > last + 1 && !restarted) {
      // 앞 번호를 기다린다. 버리면 다시 보낸 앞 번호가 "이미 처리함"이 되어 편집이 알림 없이 사라진다(M3-1 5.3).
      let held = this.#held.get(submit.clientId)
      if (!held) this.#held.set(submit.clientId, held = new Map())
      const previous = held.get(submit.opNo)
      if (previous) previous.peer.queued -= 1
      held.set(submit.opNo, { peer, submit })
      return
    }
    await this.#process(peer, submit)
    const held = this.#held.get(submit.clientId)
    while (held && held.size > 0 && this.#status !== 'closed') {
      const next = held.get((this.#state.lastOpNo[submit.clientId] ?? 0) + 1)
      if (!next) break
      held.delete(next.submit.opNo)
      await this.#process(next.peer, next.submit)
    }
    if (held?.size === 0) this.#held.delete(submit.clientId)
  }

  async #process(peer: Peer, submit: Submit) {
    try {
      if (!(await this.#allowed(peer))) return
      const { batch } = submit
      if (submit.epoch !== this.#state.epoch) {
        return await this.#reject(submit, { code: 'EPOCH', index: null, reason: '이전 세대의 변경입니다(되돌리기 뒤에 도착)' })
      }
      await this.#spendBudget()
      // 차례를 기다리는 사이 연결이 닫혔으면(권한 회수) 적용하지 않는다.
      if (peer.closed) return
      const outcome = this.#check(batch.changes as WireChange[], batch.kind)
      if (!outcome.ok) return await this.#reject(submit, outcome.rejection)
      const others = this.#recent.filter((c) => c.seq > submit.baseSeq)
      // 사람의 연결로 온 묶음은 적힌 actor와 상관없이 사람의 편집이다. 에이전트 actor는 서버 MCP 경로(serverSubmit)만
      // 정한다. 그러지 않으면 사람이 편집을 에이전트가 한 것처럼 꾸며 이력과 커밋 공동 작성자에 남길 수 있다.
      await this.#confirm({
        clientId: submit.clientId, opNo: submit.opNo, batchId: batch.id, userId: peer.context.userId, actor: HUMAN,
        kind: batch.kind, label: batch.label, changes: outcome.changes, notes: outcome.notes,
        conflicts: findConflicts(outcome.changes, submit.clientId, others),
      }, outcome.scene)
    } finally {
      peer.queued -= 1
    }
  }

  #check(changes: WireChange[], kind: BatchKind): BatchOutcome {
    const cost = scanCost(this.#state.scene, changes)
    if (cost > this.#limits.maxScanCost) {
      return { ok: false, rejection: { code: 'TOO_MANY', index: null, reason: `한 묶음에서 지우는 것이 너무 많습니다(계산량 ${cost}, 한도 ${this.#limits.maxScanCost}). 나눠서 지워 주세요` } }
    }
    const started = performance.now()
    // 실행 취소·다시 실행만 조건부 변경을 받는다. 일반 편집이 조건을 붙여 5.1(삭제가 이긴다)을 비켜 가지 못하게 한다.
    const outcome = checkBatch(this.#state.scene, changes, { conditional: kind !== 'edit' })
    const spent = performance.now() - started
    this.#cpuDebt += spent
    if (spent > 50) this.#log('room.slow', { spaceId: this.spaceId, branchId: this.branchId, ms: Math.round(spent), changes: changes.length })
    return outcome
  }

  /** 이 방이 계산 시간을 너무 많이 썼으면 그만큼 이 방의 차례를 늦춘다. 다른 방은 그사이 처리된다. */
  async #spendBudget() {
    const t = performance.now()
    this.#cpuDebt = Math.max(0, this.#cpuDebt - (t - this.#cpuAt) * this.#limits.cpuShare)
    this.#cpuAt = t
    const over = this.#cpuDebt - this.#limits.cpuBurstMs
    if (over > 0) {
      await sleep(over / this.#limits.cpuShare)
      const after = performance.now()
      this.#cpuDebt = Math.max(0, this.#cpuDebt - (after - this.#cpuAt) * this.#limits.cpuShare)
      this.#cpuAt = after
    }
  }

  async #reject(submit: Submit, rejection: Reject['rejection']) {
    const reject: Reject = { type: 'reject', clientId: submit.clientId, opNo: submit.opNo, batchId: submit.batch.id, rejection }
    await this.#store.reject(this.branchId, this.#state.epoch, reject)
    this.#state.lastOpNo[submit.clientId] = submit.opNo
    const data = JSON.stringify(reject)
    for (const peer of this.#peers) if (peer.ready && peer.clientId === submit.clientId) peer.sendRaw(data)
  }

  /** within은 확정과 같은 트랜잭션 안에서 확정 뒤의 장면으로 부른다(ServerSubmit.within). */
  async #confirm(fields: Omit<Confirm, 'type' | 'seq'>, scene: Scene, within?: (after: RoomView) => void): Promise<Confirm> {
    const before = this.#state.scene
    const confirm: Confirm = { type: 'confirm', seq: this.#state.seq + 1, ...fields }
    const keys = touchedKeys(confirm.changes)
    const epoch = this.#state.epoch
    await this.#store.confirm(this.branchId, {
      scene,
      entry: { epoch, confirm, before: pickEntities(before, keys), at: this.#now() },
    }, within && (() => within({ scene, seq: confirm.seq, epoch })))
    this.#state.scene = scene
    this.#state.seq = confirm.seq
    if (confirm.opNo > 0) this.#state.lastOpNo[confirm.clientId] = confirm.opNo
    // findConflicts는 변경에서 종류와 id만 본다(touchedKeys). 요소 내용 없이 id만 담은 remove로 줄여 둔다.
    const touched: Change[] = keys.map(({ kind, id }) => ({ type: 'remove', kind, id }))
    this.#recent.push({ seq: confirm.seq, clientId: confirm.clientId, changes: touched })
    this.#recentKeys += touched.length
    while (this.#recent.length > 1 && (this.#recent.length > this.#limits.conflictWindow || this.#recentKeys > this.#limits.conflictKeys)) {
      this.#recentKeys -= this.#recent.shift()!.changes.length
    }
    this.#broadcast(confirm)
    // 크기는 어림이다(확정만). 정확한 크기는 저장소가 trimToBytes에서 센다.
    await this.#maybeTrim(JSON.stringify(confirm.changes).length)
    return confirm
  }

  /** 오래된 변경 기록을 지운다. 개수(logKeep)와 크기(logMaxBytes) 중 먼저 걸리는 쪽으로 남긴다. */
  async #maybeTrim(bytes: number) {
    this.#sinceTrim += 1
    this.#bytesSinceTrim += bytes
    if (this.#sinceTrim < this.#limits.trimEvery && this.#bytesSinceTrim < this.#limits.logMaxBytes / 4) return
    this.#sinceTrim = 0
    this.#bytesSinceTrim = 0
    const before = this.#state.seq - this.#limits.logKeep
    if (before > this.#logFloor) await this.#store.trim(this.branchId, before)
    await this.#store.trimToBytes(this.branchId, this.#limits.logMaxBytes)
    const range = await this.#store.logRange(this.branchId)
    if (range) this.#logFloor = range.floor
  }

  /** 사진 삭제를 접속자에게 알린다(RoomManager.imagePurged). 번호와 관계없어 줄을 거치지 않고 바로 보낸다. */
  notifyImagePurged(hash: string): void {
    if (this.#status !== 'open') return
    const data = JSON.stringify({ type: 'imagePurged', hash } satisfies ImagePurged)
    for (const peer of this.#peers) if (peer.ready) peer.sendRaw(data)
  }

  /**
   * 곧 작업본을 바꾸거나(되돌리기) 브랜치를 지운다고 접속자에게 미리 알린다(VC-4, 계획 1장 8번). 줄을 거치지 않고 바로 보낸다.
   * 실제 처리는 부르는 쪽이 inMs쯤 기다린 뒤에 한다. 그사이 보낸 편집은 자동 커밋(병합이면 병합 결과)에 들어간다.
   * reset 예고는 cause(교체의 원인)를 함께 보낸다. 뒤따르는 replace와 같은 값을 준다.
   */
  notifyUpcoming(action: 'branchGone', inMs: number): void
  notifyUpcoming(action: 'reset', inMs: number, cause: ReplaceCause): void
  notifyUpcoming(action: Upcoming['action'], inMs: number, cause?: ReplaceCause): void {
    if (this.#status !== 'open') return
    const data = JSON.stringify({ type: 'upcoming', action, inMs, ...(action === 'reset' && cause !== undefined && { cause }) } satisfies Upcoming)
    for (const peer of this.#peers) if (peer.ready) peer.sendRaw(data)
  }

  /** 모든 준비된 연결에 보낸다. 한 번만 문자열로 만들고, 느린 연결은 기다리지 않는다(기준 6). */
  #broadcast(message: Confirm | Reset | Tick) {
    this.#lastBroadcast = performance.now()
    const data = JSON.stringify(message)
    for (const peer of this.#peers) if (peer.ready) peer.sendRaw(data)
  }
}
