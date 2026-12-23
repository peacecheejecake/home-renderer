import { checkBatch, runEdits, type Change, type Edit, type Scene } from '@home-renderer/scene-core'
import type { Clock } from '../clock.ts'
import { findConflicts } from '../conflicts.ts'
import { pickPresenceColor, type PresenceMessage, type PresencePeer } from '../presence.ts'
import {
  COLLAB_LIMITS, PROTOCOL_VERSION, parseClientMessage,
  type ClientMessage, type Closed, type Confirm, type Hello, type Reject, type ReplaceCause, type ServerMessage, type Submit, type Welcome,
} from '../protocol.ts'

/**
 * 시험용 메모리 방. 실제 방(M3-7)이 지킬 collab 규약대로 동작한다:
 * - 클라이언트마다 opNo 순서대로만 처리한다. lastOpNo 이하는 버리고, 앞질러 온 번호는 앞 번호가 올 때까지 메모리에 둔다.
 * - 세대가 다른 묶음은 EPOCH로 거절한다. 묶음은 checkBatch(conditional: kind !== 'edit')로 검사한다.
 * - 확정은 모두에게, 거절은 보낸 클라이언트의 연결에만 보낸다. 최근 거절은 recentRejects개까지 기억해 welcome에 준다.
 * - 변경 기록은 logLimit개만 남긴다. 그보다 오래 끊긴 클라이언트, 세대가 다른 클라이언트, 장면이 없는 클라이언트에는 장면 전체를 준다.
 * - 저장은 메모리에서 바로 끝난 것으로 본다. restart()는 저장한 것(장면, seq, 기록, lastOpNo, 최근 거절)만 남기고
 *   연결과 기다리던 묶음을 버린다.
 *
 * 비어 있는 묶음(보내기 전에 취소한 것)도 번호를 처리하고 빈 확정을 보낸다.
 * 접속 상태(M3-9)는 합치지 않고 받는 즉시 다른 연결에 보낸다. 이름과 색은 연결의 사용자 id로 정한다.
 * clock을 주면 tickMs 동안 보낸 것이 없을 때 tick을 보낸다.
 */
export interface FakeRoomOptions {
  logLimit?: number
  recentRejects?: number
  epoch?: number
  seq?: number
  clock?: Clock
  tickMs?: number
  /** 사용자 id별 이름. 없으면 사용자 id를 이름으로 쓴다. */
  names?: Readonly<Record<string, string>>
  /**
   * 접속 상태의 viewpoint(M5-11)를 모르는 예전 서버처럼 군다. welcome에 presenceViewpoint가 없고,
   * viewpoint가 든 접속 상태는 형식이 틀린 것으로 보고 통째로 버린다.
   */
  legacyPresence?: boolean
}

export interface FakeConnectOptions {
  /** 연결의 사용자(서버가 로그인으로 아는 값). 기본 'user' */
  userId?: string
}

export interface RoomLink {
  /** 클라이언트가 보낸 메시지가 방에 닿았다. */
  receive(message: ClientMessage): void
  /** 연결이 끊겼다(방이 알게 됐다). */
  close(): void
}

interface Conn {
  clientId: string | null
  send: (message: ServerMessage) => void
  open: boolean
  userId: string
  passive: boolean
  /** 접속 상태. hello 전이거나 이어받기 연결이면 null */
  presence: PresencePeer | null
}

interface ClientRecord {
  lastOpNo: number
  rejects: Reject[]
}

export class FakeRoom {
  #scene: Scene
  #seq: number
  #epoch: number
  /** 마지막 되돌리기의 자동 커밋 브랜치 */
  #autoCommitBranch: string | null = null
  #cause: ReplaceCause | null = null
  #log: Confirm[] = []
  readonly #clients = new Map<string, ClientRecord>()
  readonly #held = new Map<string, Map<number, Submit>>()
  readonly #conns = new Set<Conn>()
  readonly #logLimit: number
  readonly #recentRejects: number
  readonly #clock: Clock | undefined
  readonly #tickMs: number
  readonly #names: Readonly<Record<string, string>>
  #tickTimer: unknown = null
  #protocol = PROTOCOL_VERSION
  readonly #legacyPresence: boolean
  #forbidden = false
  #branchGone = false
  /** 묶음마다 확정 수. 같은 묶음이 두 번 확정되면 시험이 잡는다. */
  readonly confirmedBatches = new Map<string, number>()
  /** 묶음마다 마지막 거절 이유. 받을 연결이 없어 클라이언트가 모르는 거절도 남는다. */
  readonly rejectedBatches = new Map<string, string>()

  constructor(scene: Scene, options: FakeRoomOptions = {}) {
    this.#scene = scene
    this.#seq = options.seq ?? 0
    this.#epoch = options.epoch ?? 1
    this.#logLimit = options.logLimit ?? 1000
    this.#recentRejects = options.recentRejects ?? COLLAB_LIMITS.recentRejects
    this.#clock = options.clock
    this.#tickMs = options.tickMs ?? COLLAB_LIMITS.tickMs
    this.#names = options.names ?? {}
    this.#legacyPresence = options.legacyPresence ?? false
    this.#armTick()
  }

  /** 마지막으로 모두에게 보낸 뒤 tickMs가 지나면 지금 번호를 보낸다(실제 방과 같다). */
  #armTick() {
    const clock = this.#clock
    if (!clock) return
    if (this.#tickTimer !== null) clock.clearTimeout(this.#tickTimer)
    this.#tickTimer = clock.setTimeout(() => {
      this.#tickTimer = null
      this.ticks += 1
      for (const conn of this.#conns) if (conn.clientId) this.#send(conn, { type: 'tick', epoch: this.#epoch, seq: this.#seq })
      this.#armTick()
    }, this.#tickMs)
  }

  /** 보낸 tick 수(시험용) */
  ticks = 0
  /** 받은 접속 상태 메시지 수(시험용) */
  presenceReceived = 0

  get scene() { return this.#scene }
  get seq() { return this.#seq }
  get epoch() { return this.#epoch }
  get connectionCount() { return [...this.#conns].filter((c) => c.open).length }
  lastOpNo(clientId: string) { return this.#clients.get(clientId)?.lastOpNo ?? 0 }

  connect(send: (message: ServerMessage) => void, options: FakeConnectOptions = {}): RoomLink {
    const conn: Conn = { clientId: null, send, open: true, userId: options.userId ?? 'user', passive: false, presence: null }
    this.#conns.add(conn)
    return {
      receive: (raw) => {
        if (!conn.open) return
        const message = parseClientMessage(JSON.parse(JSON.stringify(raw)))
        if (!message) return
        if (message.type === 'hello') this.#hello(conn, message)
        else if (conn.clientId !== message.clientId) return
        else if (message.type === 'presence') {
          if (this.#legacyPresence && message.state?.viewpoint !== undefined) return
          this.presenceReceived += 1
          if (!conn.presence) return
          conn.presence = { ...conn.presence, state: message.state }
          this.#presenceOthers(conn, { type: 'presence', peers: [conn.presence], gone: [] })
        } else this.#submit(message, conn.userId)
      },
      close: () => {
        conn.open = false
        this.#conns.delete(conn)
        this.#leave(conn)
      },
    }
  }

  #send(conn: Conn, message: ServerMessage) {
    if (conn.open) conn.send(structuredClone(message))
  }

  #close(conn: Conn, reason: Closed['reason']) {
    this.#send(conn, { type: 'closed', reason })
    conn.open = false
    this.#conns.delete(conn)
    this.#leave(conn)
  }

  #presenceOthers(from: Conn, message: PresenceMessage) {
    for (const conn of this.#conns) if (conn !== from && conn.presence) this.#send(conn, message)
  }

  #leave(conn: Conn) {
    if (!conn.presence) return
    const { clientId } = conn.presence
    conn.presence = null
    this.#presenceOthers(conn, { type: 'presence', peers: [], gone: [clientId] })
  }

  /** 지금 접속 상태가 있는 연결(시험용) */
  get presence(): PresencePeer[] {
    return [...this.#conns].flatMap((c) => (c.presence ? [c.presence] : []))
  }

  #record(clientId: string) {
    let record = this.#clients.get(clientId)
    if (!record) this.#clients.set(clientId, (record = { lastOpNo: 0, rejects: [] }))
    return record
  }

  /** 받은 hello(시험용) */
  readonly hellos: Hello[] = []

  #hello(conn: Conn, hello: Hello) {
    this.hellos.push(hello)
    if (hello.protocol !== this.#protocol) return this.#close(conn, 'PROTOCOL')
    if (this.#forbidden) return this.#close(conn, 'FORBIDDEN')
    if (this.#branchGone) return this.#close(conn, 'BRANCH_GONE')
    conn.clientId = hello.clientId
    const record = this.#record(hello.clientId)
    const oldest = this.#log[0]?.seq ?? this.#seq + 1
    const canReplay = !hello.snapshot && hello.epoch === this.#epoch && hello.lastSeq + 1 >= oldest && hello.lastSeq <= this.#seq
    const welcome: Welcome = {
      type: 'welcome', protocol: this.#protocol, epoch: this.#epoch, seq: this.#seq, lastOpNo: record.lastOpNo,
      confirms: canReplay ? this.#log.filter((c) => c.seq > hello.lastSeq) : [],
      ...(!canReplay && { snapshot: { seq: this.#seq, scene: this.#scene } }),
      rejects: record.rejects,
      ...(!this.#legacyPresence && { presenceViewpoint: true as const }),
      // 실제 방(server/src/rooms/room.ts)처럼 이전 세대에서 온 클라이언트에게만 마지막 자동 커밋 브랜치를 알린다.
      ...(hello.epoch > 0 && hello.epoch < this.#epoch && this.#autoCommitBranch !== null && { autoCommitBranch: this.#autoCommitBranch }),
      ...(hello.epoch > 0 && hello.epoch < this.#epoch && this.#cause !== null && { cause: this.#cause }),
    }
    this.#send(conn, welcome)
    conn.passive = hello.passive === true
    if (conn.passive || conn.presence) return
    const used = new Set<string>()
    let color: string | null = null
    for (const c of this.#conns) {
      if (!c.presence) continue
      if (c.userId === conn.userId) color = c.presence.color
      used.add(c.presence.color)
    }
    conn.presence = {
      clientId: hello.clientId, userId: conn.userId, name: this.#names[conn.userId] ?? conn.userId,
      color: color ?? pickPresenceColor(conn.userId, used), state: null,
    }
    const { state: _, ...self } = conn.presence
    this.#send(conn, { type: 'presence', full: true, self, peers: this.presence, gone: [] })
    this.#presenceOthers(conn, { type: 'presence', peers: [conn.presence], gone: [] })
  }

  #submit(submit: Submit, userId: string) {
    const record = this.#record(submit.clientId)
    if (submit.opNo <= record.lastOpNo) return
    if (submit.opNo > record.lastOpNo + 1) {
      let held = this.#held.get(submit.clientId)
      if (!held) this.#held.set(submit.clientId, (held = new Map()))
      held.set(submit.opNo, submit)
      return
    }
    this.#process(submit, record, userId)
    const held = this.#held.get(submit.clientId)
    let next: Submit | undefined
    while (held && (next = held.get(record.lastOpNo + 1))) {
      held.delete(next.opNo)
      this.#process(next, record, userId)
    }
  }

  #process(submit: Submit, record: ClientRecord, userId: string) {
    record.lastOpNo = submit.opNo
    const { batch } = submit
    if (submit.epoch !== this.#epoch) {
      return this.#reject(submit, record, { code: 'EPOCH', index: null, reason: '다른 세대의 변경입니다' })
    }
    const outcome = checkBatch(this.#scene, batch.changes, { conditional: batch.kind !== 'edit' })
    if (!outcome.ok) return this.#reject(submit, record, outcome.rejection)
    const others = this.#log.filter((c) => c.seq > submit.baseSeq)
    this.#commit({
      clientId: submit.clientId, opNo: submit.opNo, batchId: batch.id, userId, actor: batch.actor, kind: batch.kind,
      label: batch.label, changes: outcome.changes, notes: outcome.notes,
      conflicts: findConflicts(outcome.changes, submit.clientId, others),
    }, outcome.scene)
  }

  #reject(submit: Submit, record: ClientRecord, rejection: Reject['rejection']) {
    const reject: Reject = { type: 'reject', clientId: submit.clientId, opNo: submit.opNo, batchId: submit.batch.id, rejection }
    record.rejects = [...record.rejects, reject].slice(-this.#recentRejects)
    this.rejectedBatches.set(reject.batchId, rejection.code)
    for (const conn of this.#conns) if (conn.clientId === submit.clientId) this.#send(conn, reject)
  }

  #commit(fields: Omit<Confirm, 'type' | 'seq'>, scene: Scene) {
    this.#seq += 1
    const confirm: Confirm = { type: 'confirm', seq: this.#seq, ...fields }
    this.#scene = scene
    this.#log.push(confirm)
    if (this.#log.length > this.#logLimit) this.#log.splice(0, this.#log.length - this.#logLimit)
    this.confirmedBatches.set(confirm.batchId, (this.confirmedBatches.get(confirm.batchId) ?? 0) + 1)
    for (const conn of this.#conns) if (conn.clientId) this.#send(conn, confirm)
    this.#armTick()
  }

  // ---------- 시험에서 부르는 서버 쪽 동작 ----------

  /** 서버를 다시 시작한다. 저장한 것만 남고 연결과 기다리던 묶음은 사라진다. 연결은 알림 없이 끊긴다. */
  restart() {
    for (const conn of this.#conns) { conn.open = false; conn.presence = null }
    this.#conns.clear()
    this.#held.clear()
  }

  /** 모든 연결을 이 이유로 닫는다(RESTART, RATE 등). */
  closeAll(reason: Closed['reason']) {
    for (const conn of [...this.#conns]) this.#close(conn, reason)
  }

  /** 접속 중 되돌리기: 작업본을 바꾸고 세대를 올린다. 기록과 최근 거절을 비우고 lastOpNo는 남긴다. */
  reset(scene: Scene, autoCommitBranch?: string, cause?: ReplaceCause) {
    this.#epoch += 1
    this.#autoCommitBranch = autoCommitBranch ?? null
    this.#cause = cause ?? null
    this.#scene = scene
    this.#log = []
    for (const record of this.#clients.values()) record.rejects = []
    this.#held.clear()
    for (const conn of this.#conns) {
      if (conn.clientId) {
        this.#send(conn, {
          type: 'reset', epoch: this.#epoch, seq: this.#seq, scene,
          ...(autoCommitBranch !== undefined && { autoCommitBranch }),
          ...(cause !== undefined && { cause }),
        })
      }
    }
    this.#armTick()
  }

  /** 되돌리기나 브랜치 삭제를 예고한다(M3-10의 Upcoming). 처리는 reset이나 removeBranch로 따로 한다. */
  upcoming(action: 'reset' | 'branchGone', inMs: number, cause?: ReplaceCause) {
    for (const conn of this.#conns) if (conn.clientId) this.#send(conn, { type: 'upcoming', action, inMs, ...(cause !== undefined && { cause }) })
  }

  /** 소유자가 사진을 완전히 지웠다고 알린다(protocol의 ImagePurged). */
  purgeImage(hash: string) {
    for (const conn of this.#conns) if (conn.clientId) this.#send(conn, { type: 'imagePurged', hash })
  }

  /** 권한을 회수한다. 모든 연결을 닫고 앞으로의 연결도 거절한다. */
  revoke() {
    this.#forbidden = true
    this.closeAll('FORBIDDEN')
  }

  /** 브랜치를 지운다. */
  removeBranch() {
    this.#branchGone = true
    this.closeAll('BRANCH_GONE')
  }

  /** 새 버전의 서버로 바꾼다. 맞지 않는 클라이언트는 PROTOCOL로 닫힌다. */
  setProtocol(version: number) {
    this.#protocol = version
    this.closeAll('PROTOCOL')
  }

  /** 변경 기록을 지운다(오래 끊긴 클라이언트가 장면 전체를 받는 경로). */
  trim(keep = 0) {
    this.#log.splice(0, Math.max(0, this.#log.length - keep))
  }

  /** 서버 안 에이전트(MCP): 방의 지금 장면에서 명령을 만들고 바로 적용한다. */
  runAgent(name: string, label: string, edits: readonly Edit[]) {
    const result = runEdits(this.#scene, { actor: { type: 'agent', name }, label, id: `agent-${this.#seq + 1}` }, edits)
    if (!result.ok) return false
    return this.#serverCommit(`agent:${name}`, result.batch.id, { type: 'agent', name }, label, result.batch.changes)
  }

  /** 서버가 직접 하는 정리(쓰지 않는 가구 사본 지우기 등) */
  runServer(label: string, changes: Change[]) {
    return this.#serverCommit('server', `server-${this.#seq + 1}`, { type: 'agent', name: label }, label, changes)
  }

  /** 사람이 서버 경로로 한 병합(M5-6): clientId 'server:merge', 사람의 묶음 하나로 확정한다. */
  runMerge(userId: string, label: string, changes: Change[]) {
    return this.#serverCommit('server:merge', `merge-${this.#seq + 1}`, { type: 'user' }, label, changes, userId)
  }

  #serverCommit(clientId: string, batchId: string, actor: Confirm['actor'], label: string, changes: Change[], userId = 'user') {
    const outcome = checkBatch(this.#scene, changes)
    if (!outcome.ok || outcome.changes.length === 0) return false
    this.#commit({
      clientId, opNo: 0, batchId, userId, actor, kind: 'edit', label,
      changes: outcome.changes, notes: outcome.notes, conflicts: [],
    }, outcome.scene)
    return true
  }
}
