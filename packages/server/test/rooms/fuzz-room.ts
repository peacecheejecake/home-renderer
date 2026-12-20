import type { ServerMessage } from '@home-renderer/collab'
import type { FuzzRoom, RoomLink } from '@home-renderer/collab/testing'
import { runEdits, type Change, type Edit, type Scene } from '@home-renderer/scene-core'
import { EventEmitter } from 'node:events'
import { WebSocket } from 'ws'
import type { LiveContext } from '../../src/live.ts'
import { RoomManager } from '../../src/rooms/manager.ts'
import type { Room, RoomView } from '../../src/rooms/room.ts'
import { createSqliteStore, type SqliteStore } from '../../src/sqlite-store.ts'

/**
 * 실제 WebSocket 대신 쓰는 소켓. Peer가 쓰는 것(message·close 이벤트, send, close, terminate, readyState)만 흉내 낸다.
 * 서버가 보낸 것은 deliver로 바로 넘기고, 지연과 순서는 collab의 VirtualNet이 맡는다.
 */
export class MemorySocket extends EventEmitter {
  readyState: number = WebSocket.OPEN
  bufferedAmount = 0
  readonly #deliver: (message: ServerMessage) => void

  constructor(deliver: (message: ServerMessage) => void) {
    super()
    this.#deliver = deliver
  }

  send(data: string) {
    if (this.readyState === WebSocket.OPEN) this.#deliver(JSON.parse(data) as ServerMessage)
  }

  close(code = 1000) {
    if (this.readyState === WebSocket.CLOSED) return
    this.readyState = WebSocket.CLOSED
    this.emit('close', code)
  }

  terminate() { this.close(1006) }
  ping() {}
}

/**
 * 실제 방(RoomManager, Room, SQLite 저장소)을 collab의 FuzzRoom 모양으로 감싼다. runClientFuzz({ makeRoom })에 넘긴다.
 * 가상 시계로 돌기 위해 방이 일 사이에 이벤트 루프에 양보하지 않게 하고(yieldBetweenTasks: false), 한도는 시험을 막지 않게 넓힌다.
 * 방의 실제 시계 타이머(tick, 심장 박동, 빈 방 닫기, 접속 상태 묶어 보내기)는 가상 시간 동안 울리지 않게 아주 길게 둔다.
 * 울리면 그 메시지가 가상 네트워크의 난수를 한 번 더 써서, 같은 시드라도 기계가 얼마나 바쁜지에 따라 다른 경로를 돈다.
 * 특히 접속 상태는 실제 50ms마다 묶어 보내므로 부하 때 시드의 경로가 바뀌어, 드문 경로(ENDPOINT_CHANGED 등)를 못 지나거나 다른 경로에서 실패했다.
 * 서버 안의 일(runAgent, runServer, reset, trim)은 방의 줄에 넣고 바로 돌아온다. 결과는 확정 메시지로 드러난다.
 */
export class RealFuzzRoom implements FuzzRoom {
  readonly store: SqliteStore
  readonly #manager: RoomManager
  readonly #spaceId: string
  readonly #userId: string
  #room: Room | null = null
  #opening: Promise<Room> | null = null
  #lastView: RoomView
  readonly #sockets = new Set<MemorySocket>()
  readonly rejectedBatches = new Map<string, string>()
  /** 방의 줄에 넣은 서버 일. 끝에서 모두 끝났는지 본다. */
  readonly errors: unknown[] = []

  /**
   * runClientFuzz의 makeRoom은 동기라 저장소를 직접 채운다. 작업본 만들기는 기다리는 곳이 없어 바로 끝난다.
   * 방은 비동기로 열리며, 열리기 전에 붙은 연결은 관리자가 방이 열린 뒤에 붙인다.
   */
  static create(scene: Scene, options: { logLimit: number }): RealFuzzRoom {
    const store = createSqliteStore(':memory:')
    store.db.prepare("INSERT INTO users (id, provider, subject, email, name, created_at) VALUES ('fuzz-user', 'fake', 'fuzz', NULL, 'fuzz', 0)").run()
    store.db.prepare("INSERT INTO spaces (id, name, created_by, created_at) VALUES ('fuzz-space', 'fuzz', 'fuzz-user', 0)").run()
    store.db.prepare("INSERT INTO members (space_id, user_id, role, joined_at) VALUES ('fuzz-space', 'fuzz-user', 'owner', 0)").run()
    const manager = new RoomManager({
      db: store.db,
      yieldBetweenTasks: false,
      firstScene: () => null,
      limits: {
        logKeep: options.logLimit, trimEvery: 1, messagesPerSecond: 1e9, messageBurst: 1e9, bytesPerSecond: 1e12, byteBurst: 1e12,
        hellosPerSecond: 1e9, helloBurst: 1e9, maxQueuedPerConnection: 1e9, cpuShare: 1, cpuBurstMs: 1e12,
        tickMs: 1e9, heartbeatMs: 1e9, idleCloseMs: 1e9, presenceFlushMs: 1e9,
      },
    })
    void manager.createWorkingCopy('fuzz-space', 'main', scene)
    const room = new RealFuzzRoom(store, manager, 'fuzz-space', 'fuzz-user', { scene, seq: 0, epoch: 1 })
    void room.#open()
    return room
  }

  constructor(store: SqliteStore, manager: RoomManager, spaceId: string, userId: string, view: RoomView) {
    this.store = store
    this.#manager = manager
    this.#spaceId = spaceId
    this.#userId = userId
    this.#lastView = view
  }

  #open(): Promise<Room> {
    this.#opening ??= this.#manager.open(this.#spaceId, 'main').then((room) => {
      if (!room) throw new Error('방을 열지 못했다')
      this.#room = room
      this.#opening = null
      return room
    })
    return this.#opening
  }

  /** 방의 지금 상태. 다시 여는 중이면 저장된 마지막 상태(닫기 직전의 상태와 같다) */
  get #view(): RoomView {
    if (this.#room?.status === 'open') this.#lastView = this.#room.view
    return this.#lastView
  }

  get scene() { return this.#view.scene }
  get seq() { return this.#view.seq }
  get epoch() { return this.#view.epoch }

  connect(send: (message: ServerMessage) => void): RoomLink {
    const socket = new MemorySocket((message) => {
      if (message.type === 'reject') this.rejectedBatches.set(message.batchId, message.rejection.code)
      send(message)
    })
    this.#sockets.add(socket)
    socket.once('close', () => this.#sockets.delete(socket))
    const context: LiveContext = {
      spaceId: this.#spaceId, params: { branchId: 'main' }, userId: this.#userId, sessionId: 'fuzz', role: 'writer',
      recheck: async () => 'writer',
    }
    this.#manager.handler(socket as unknown as WebSocket, context)
    return {
      receive: (message) => socket.emit('message', Buffer.from(JSON.stringify(message)), false),
      close: () => socket.close(),
    }
  }

  /** 프로세스가 죽은 것처럼 연결과 기다리던 묶음을 버리고, 저장된 것으로 방을 다시 연다. */
  restart() {
    for (const socket of [...this.#sockets]) socket.close(1006)
    void this.#view
    this.#room?.abandon()
    this.#room = null
    void this.#open()
  }

  reset(scene: Scene, autoCommitBranch?: string) {
    this.#track(this.#open().then((room) => room.reset(scene, autoCommitBranch === undefined ? {} : { autoCommitBranch })))
  }

  trim(keep = 0) {
    this.#track(this.#open().then((room) => room.exclusive(({ seq }) => this.#manager.stores.forSpace(this.#spaceId).trim('main', seq - keep))))
  }

  runAgent(name: string, label: string, edits: readonly Edit[]) {
    this.#track(this.#open().then((room) => room.serverSubmit({
      userId: this.#userId, clientId: `agent:${name}`, actor: { type: 'agent', name }, label,
      build: (scene) => {
        const result = runEdits(scene, { actor: { type: 'agent', name }, label }, edits)
        return result.ok ? result.batch.changes : []
      },
    })))
    return true
  }

  runServer(label: string, changes: Change[]) {
    this.#track(this.#open().then((room) => room.serverSubmit({
      userId: this.#userId, clientId: 'server', actor: { type: 'agent', name: label }, label, build: () => changes,
    })))
    return true
  }

  #track(work: Promise<unknown>) {
    work.catch((error: unknown) => {
      // 재시작으로 닫힌 방에 맡긴 일은 버려진다(실제 서버가 죽은 것과 같다).
      if ((error as Error).name !== 'RoomClosedError') this.errors.push(error)
    })
  }

  async close() {
    await this.#manager.close()
    await this.store.close()
  }
}
