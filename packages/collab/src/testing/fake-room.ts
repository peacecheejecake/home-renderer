import { checkBatch, runEdits, type Change, type Edit, type Scene } from '@home-renderer/scene-core'
import { findConflicts } from '../conflicts.ts'
import {
  COLLAB_LIMITS, PROTOCOL_VERSION, parseClientMessage,
  type ClientMessage, type Closed, type Confirm, type Hello, type Reject, type ServerMessage, type Submit, type Welcome,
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
 */
export interface FakeRoomOptions {
  logLimit?: number
  recentRejects?: number
  epoch?: number
  seq?: number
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
}

interface ClientRecord {
  lastOpNo: number
  rejects: Reject[]
}

export class FakeRoom {
  #scene: Scene
  #seq: number
  #epoch: number
  #log: Confirm[] = []
  readonly #clients = new Map<string, ClientRecord>()
  readonly #held = new Map<string, Map<number, Submit>>()
  readonly #conns = new Set<Conn>()
  readonly #logLimit: number
  readonly #recentRejects: number
  #protocol = PROTOCOL_VERSION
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
  }

  get scene() { return this.#scene }
  get seq() { return this.#seq }
  get epoch() { return this.#epoch }
  get connectionCount() { return [...this.#conns].filter((c) => c.open).length }
  lastOpNo(clientId: string) { return this.#clients.get(clientId)?.lastOpNo ?? 0 }

  connect(send: (message: ServerMessage) => void): RoomLink {
    const conn: Conn = { clientId: null, send, open: true }
    this.#conns.add(conn)
    return {
      receive: (raw) => {
        if (!conn.open) return
        const message = parseClientMessage(JSON.parse(JSON.stringify(raw)))
        if (!message) return
        if (message.type === 'hello') this.#hello(conn, message)
        else if (conn.clientId === message.clientId) this.#submit(message)
      },
      close: () => {
        conn.open = false
        this.#conns.delete(conn)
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
  }

  #record(clientId: string) {
    let record = this.#clients.get(clientId)
    if (!record) this.#clients.set(clientId, (record = { lastOpNo: 0, rejects: [] }))
    return record
  }

  #hello(conn: Conn, hello: Hello) {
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
    }
    this.#send(conn, welcome)
  }

  #submit(submit: Submit) {
    const record = this.#record(submit.clientId)
    if (submit.opNo <= record.lastOpNo) return
    if (submit.opNo > record.lastOpNo + 1) {
      let held = this.#held.get(submit.clientId)
      if (!held) this.#held.set(submit.clientId, (held = new Map()))
      held.set(submit.opNo, submit)
      return
    }
    this.#process(submit, record)
    const held = this.#held.get(submit.clientId)
    let next: Submit | undefined
    while (held && (next = held.get(record.lastOpNo + 1))) {
      held.delete(next.opNo)
      this.#process(next, record)
    }
  }

  #process(submit: Submit, record: ClientRecord) {
    record.lastOpNo = submit.opNo
    const { batch } = submit
    if (submit.epoch !== this.#epoch) {
      return this.#reject(submit, record, { code: 'EPOCH', index: null, reason: '다른 세대의 변경입니다' })
    }
    const outcome = checkBatch(this.#scene, batch.changes, { conditional: batch.kind !== 'edit' })
    if (!outcome.ok) return this.#reject(submit, record, outcome.rejection)
    const others = this.#log.filter((c) => c.seq > submit.baseSeq)
    this.#commit({
      clientId: submit.clientId, opNo: submit.opNo, batchId: batch.id, userId: 'user', actor: batch.actor, kind: batch.kind,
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
  }

  // ---------- 시험에서 부르는 서버 쪽 동작 ----------

  /** 서버를 다시 시작한다. 저장한 것만 남고 연결과 기다리던 묶음은 사라진다. 연결은 알림 없이 끊긴다. */
  restart() {
    for (const conn of this.#conns) conn.open = false
    this.#conns.clear()
    this.#held.clear()
  }

  /** 모든 연결을 이 이유로 닫는다(RESTART, RATE 등). */
  closeAll(reason: Closed['reason']) {
    for (const conn of [...this.#conns]) this.#close(conn, reason)
  }

  /** 접속 중 되돌리기: 작업본을 바꾸고 세대를 올린다. 기록과 최근 거절을 비우고 lastOpNo는 남긴다. */
  reset(scene: Scene, autoCommitBranch?: string) {
    this.#epoch += 1
    this.#scene = scene
    this.#log = []
    for (const record of this.#clients.values()) record.rejects = []
    this.#held.clear()
    for (const conn of this.#conns) {
      if (conn.clientId) {
        this.#send(conn, {
          type: 'reset', epoch: this.#epoch, seq: this.#seq, scene,
          ...(autoCommitBranch !== undefined && { autoCommitBranch }),
        })
      }
    }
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

  #serverCommit(clientId: string, batchId: string, actor: Confirm['actor'], label: string, changes: Change[]) {
    const outcome = checkBatch(this.#scene, changes)
    if (!outcome.ok || outcome.changes.length === 0) return false
    this.#commit({
      clientId, opNo: 0, batchId, userId: 'user', actor, kind: 'edit', label,
      changes: outcome.changes, notes: outcome.notes, conflicts: [],
    }, outcome.scene)
    return true
  }
}
