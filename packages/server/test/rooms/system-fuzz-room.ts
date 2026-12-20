import type { ServerMessage } from '@home-renderer/collab'
import type { FuzzPeople, FuzzRecord, FuzzRoom, RoomLink, Rng } from '@home-renderer/collab/testing'
import { HistoryError, chooseAll, readStoredScene, sameScene, type Author, type Commit } from '@home-renderer/history/core'
import { runEdits, type Change, type Edit, type Scene } from '@home-renderer/scene-core'
import { allows } from '@home-renderer/sharing'
import { WebSocket } from 'ws'
import { HistoryService, historyFirstScene, type CommitResult, type MergeResult, type RevertResult } from '../../src/history/service.ts'
import { createHistoryStores } from '../../src/history/store.ts'
import { LiveConnections, type LiveContext } from '../../src/live.ts'
import { RoomManager } from '../../src/rooms/manager.ts'
import { RoomClosedError, type Room, type RoomView } from '../../src/rooms/room.ts'
import { createSqliteStore, type SqliteStore } from '../../src/sqlite-store.ts'
import { MemorySocket } from './fuzz-room.ts'

const SPACE = 'fuzz-space'
const MAIN = 'main'

interface CommitRecord {
  requestId: string
  by: string
  result: CommitResult
}

interface MergeRecord {
  requestId: string
  result: Extract<MergeResult, { status: 'done' }>
}

interface RevertRecord {
  expectedHead: string | null
  target: string
  result: Extract<RevertResult, { status: 'done' }>
}

/**
 * 여러 사람이 쓰는 실제 서버 조각(M3-18 기준 2). RealFuzzRoom과 같이 실제 방(RoomManager, Room, SQLite)을 쓰고,
 * 그 위에 이력(HistoryService의 커밋·되돌리기), 구성원 권한(회수와 다시 들이기, 연결 목록 LiveConnections),
 * 사람마다 다른 사용자 id를 더한다. 재시작은 같은 DB로 방 관리자와 이력 서비스를 새로 만든다(프로세스를 새로 띄운 것과 같다).
 *
 * 연결할 때와 묶음마다 권한을 다시 본다(앱의 업그레이드와 LiveContext.recheck와 같다).
 * 권한이 없는 사람의 연결은 받은 뒤 closed(FORBIDDEN)로 닫는다(앱이 로그인한 사람에게 하는 것과 같다).
 */
export class SystemFuzzRoom implements FuzzRoom {
  readonly store: SqliteStore
  readonly users: string[]
  readonly #names: string[]
  readonly #connections = new LiveConnections()
  #manager: RoomManager
  #history: HistoryService
  #room: Room | null = null
  #opening: Promise<Room> | null = null
  #lastView: RoomView
  readonly #sockets = new Set<MemorySocket>()
  readonly #revoked = new Set<number>()
  readonly #work = new Set<Promise<unknown>>()
  readonly #commits: CommitRecord[] = []
  readonly #reverts: RevertRecord[] = []
  readonly #merges: MergeRecord[] = []
  /** 병합할 곁 브랜치(처음 병합할 때 main의 마지막 커밋에서 만든다) */
  #side: string | null = null
  readonly #logLimit: number
  #requestNo = 0
  /** 실제 시계 대신 쓰는 시각. 커밋·브랜치의 시각과 순서가 실행마다 같아야 시드로 다시 돌릴 수 있다. */
  #time = 1_700_000_000_000
  readonly #now = () => (this.#time += 7)
  readonly rejectedBatches = new Map<string, string>()
  /** 맡긴 일에서 난 예상하지 못한 오류. 끝에서 비어 있어야 한다. */
  readonly errors: unknown[] = []
  readonly stats: Record<string, number> = {}

  static create(scene: Scene, options: { logLimit: number }, people = 5): SystemFuzzRoom {
    const store = createSqliteStore(':memory:')
    const users = Array.from({ length: people }, (_, i) => `user-${i}`)
    const names = users.map((_, i) => (i === 0 ? '집주인' : `지인 ${i}`))
    const insertUser = store.db.prepare("INSERT INTO users (id, provider, subject, email, name, created_at) VALUES (?, 'fake', ?, NULL, ?, 0)")
    users.forEach((id, i) => insertUser.run(id, id, names[i]!))
    store.db.prepare('INSERT INTO spaces (id, name, created_by, created_at) VALUES (?, ?, ?, 0)').run(SPACE, '시험 집', users[0]!)
    const insertMember = store.db.prepare('INSERT INTO members (space_id, user_id, role, joined_at) VALUES (?, ?, ?, 0)')
    users.forEach((id, i) => insertMember.run(SPACE, id, i === 0 ? 'owner' : 'writer'))
    return new SystemFuzzRoom(store, users, names, scene, options.logLimit)
  }

  private constructor(store: SqliteStore, users: string[], names: string[], scene: Scene, logLimit: number) {
    this.store = store
    this.users = users
    this.#names = names
    this.#logLimit = logLimit
    this.#lastView = { scene, seq: 0, epoch: 1 }
    ;[this.#manager, this.#history] = this.#boot()
    // makeRoom은 동기다. 메모리 DB라 작업본 넣기는 기다리는 곳 없이 바로 끝난다.
    void this.#manager.createWorkingCopy(SPACE, MAIN, scene)
    void this.#open()
  }

  /** 같은 DB로 서버를 띄운다. */
  #boot(): [RoomManager, HistoryService] {
    const stores = createHistoryStores(this.store.db, { now: this.#now })
    const manager = new RoomManager({
      db: this.store.db,
      now: this.#now,
      yieldBetweenTasks: false,
      firstScene: historyFirstScene(stores),
      limits: {
        logKeep: this.#logLimit, trimEvery: 1, messagesPerSecond: 1e9, messageBurst: 1e9, bytesPerSecond: 1e12, byteBurst: 1e12,
        hellosPerSecond: 1e9, helloBurst: 1e9, maxQueuedPerConnection: 1e9, cpuShare: 1, cpuBurstMs: 1e12,
        tickMs: 1e9, heartbeatMs: 1e9, idleCloseMs: 1e9,
        // 접속 상태는 실제 시계로 모아 보내므로, 가상 시간에 끼어들면 같은 시드가 다른 결과를 낸다. 접속 상태는 presence.test.ts가 본다.
        presenceFlushMs: 1e9,
      },
    })
    // 예고 뒤 기다리기는 실제 시계라 가상 시간 시험에서는 끈다. 예고 자체는 history.test.ts가 본다.
    return [manager, new HistoryService({ db: this.store.db, rooms: manager, stores, now: this.#now, noticeMs: 0 })]
  }

  #open(): Promise<Room> {
    const manager = this.#manager
    this.#opening ??= manager.open(SPACE, MAIN).then((room) => {
      if (!room) throw new Error('방을 열지 못했다')
      // 그사이 재시작했으면 죽은 서버의 방이다.
      if (manager === this.#manager) {
        this.#room = room
        this.#opening = null
      }
      return room
    })
    return this.#opening
  }

  get #view(): RoomView {
    if (this.#room?.status === 'open') this.#lastView = this.#room.view
    return this.#lastView
  }

  get scene() { return this.#view.scene }
  get seq() { return this.#view.seq }
  get epoch() { return this.#view.epoch }

  async #role(userId: string) {
    const role = await this.store.memberRole(SPACE, userId)
    return role !== null && allows(role, 'edit') ? role : null
  }

  connect(send: (message: ServerMessage) => void, options: { userId?: string } = {}): RoomLink {
    const userId = options.userId ?? this.users[0]!
    const socket = new MemorySocket((message) => {
      if (message.type === 'reject') this.rejectedBatches.set(message.batchId, message.rejection.code)
      send(message)
    })
    this.#sockets.add(socket)
    socket.once('close', () => this.#sockets.delete(socket))
    // 권한을 확인하는 동안 온 메시지는 붙인 뒤 차례대로 넘긴다.
    const early: Buffer[] = []
    let attached = false
    const manager = this.#manager
    void this.#role(userId).then((role) => {
      if (socket.readyState !== WebSocket.OPEN) return
      if (role === null || manager !== this.#manager) {
        socket.send(JSON.stringify({ type: 'closed', reason: role === null ? 'FORBIDDEN' : 'RESTART' }))
        socket.close(role === null ? 4403 : 1012)
        return
      }
      const context: LiveContext = {
        spaceId: SPACE, params: { branchId: MAIN }, userId, sessionId: `session-${userId}`, role,
        recheck: () => this.#role(userId),
      }
      this.#connections.add({ socket: socket as unknown as WebSocket, spaceId: SPACE, userId, sessionId: context.sessionId })
      manager.handler(socket as unknown as WebSocket, context)
      attached = true
      for (const data of early.splice(0)) socket.emit('message', data, false)
    })
    return {
      receive: (message) => {
        const data = Buffer.from(JSON.stringify(message))
        if (attached) socket.emit('message', data, false)
        else early.push(data)
      },
      close: () => socket.close(),
    }
  }

  /** 프로세스가 죽은 것처럼 연결과 기다리던 일을 버리고, 같은 DB로 서버를 새로 띄운다. */
  restart() {
    for (const socket of [...this.#sockets]) socket.close(1006)
    void this.#view
    this.#room?.abandon()
    this.#room = null
    this.#opening = null
    const old = this.#manager
    ;[this.#manager, this.#history] = this.#boot()
    this.#track(old.close())
    void this.#open()
  }

  reset(scene: Scene, autoCommitBranch?: string) {
    this.#track(this.#open().then((room) => room.reset(scene, autoCommitBranch === undefined ? {} : { autoCommitBranch })))
  }

  trim(keep = 0) {
    this.#track(this.#open().then((room) => room.exclusive(({ seq }) => this.#manager.stores.forSpace(SPACE).trim(MAIN, seq - keep))))
  }

  runAgent(name: string, label: string, edits: readonly Edit[]) {
    const owner = this.users[0]!
    this.#track(this.#open().then((room) => room.serverSubmit({
      userId: owner, clientId: `agent:${name}`, actor: { type: 'agent', name }, label,
      build: (scene) => {
        const result = runEdits(scene, { actor: { type: 'agent', name }, label }, edits)
        return result.ok ? result.batch.changes : []
      },
    })))
    return true
  }

  runServer(label: string, changes: Change[]) {
    this.#track(this.#open().then((room) => room.serverSubmit({
      userId: this.users[0]!, clientId: 'server', actor: { type: 'agent', name: label }, label, build: () => changes,
    })))
    return true
  }

  #count(key: string) {
    this.stats[key] = (this.stats[key] ?? 0) + 1
  }

  #author(browser: number): Author {
    return { userId: this.users[browser]!, name: this.#names[browser]! }
  }

  /** 서버의 일을 맡긴다. 재시작으로 버려진 일(닫힌 방, 멈춘 관리자)과 이력의 정상 거절은 통계로만 남긴다. */
  #track(work: Promise<unknown>) {
    const done = work.catch((error: unknown) => {
      if (error instanceof RoomClosedError) return this.#count('dropped:closed')
      if (error instanceof HistoryError) return this.#count(`history:${error.code}`)
      this.errors.push(error)
    })
    this.#work.add(done)
    void done.finally(() => this.#work.delete(done))
  }

  readonly people: FuzzPeople = {
    userOf: (browser) => this.users[browser]!,
    revoked: (browser) => this.#revoked.has(browser),
    stats: this.stats,

    commit: (browser) => {
      if (this.#revoked.has(browser)) return this.#count('commit:forbidden')
      // 가끔은 응답을 잃은 요청을 같은 requestId로 다시 보낸다.
      const n = ++this.#requestNo
      const requestId = this.#commits.length > 0 && n % 7 === 0 ? this.#commits.at(-1)!.requestId : `commit-${n}`
      const by = this.users[browser]!
      const history = this.#history
      this.#track(history.commit(SPACE, MAIN, { message: `커밋 ${requestId}`, requestId, author: this.#author(browser) }).then((result) => {
        this.#commits.push({ requestId, by, result })
        this.#count(`commit:${'recalled' in result ? 'recalled' : result.status}`)
      }))
    },

    revert: (browser, rng: Rng) => {
      // 사람 일 중 일부를 병합으로 바꾼다(M5-6 기준 8). collab의 무작위 시험 틀을 고치지 않으려고 되돌리기 자리를 나눠 쓴다.
      if (rng.chance(0.4)) return this.#merge(browser, rng)
      if (this.#revoked.has(browser)) return this.#count('revert:forbidden')
      // 난수는 여기서 모두 뽑는다(일이 끝나는 순서와 관계없이 같은 시드는 같은 순서로 난수를 쓴다).
      const pickCommit = rng.next()
      const stale = rng.chance(0.15)
      const requestId = `revert-${++this.#requestNo}`
      const history = this.#history
      const author = this.#author(browser)
      this.#track((async () => {
        const store = history.stores.forSpace(SPACE)
        const branches = await history.listBranches(SPACE)
        const commits: { commit: Commit; branchId: string }[] = []
        for (const branch of branches) {
          if (branch.head === null) continue
          const page = await history.listCommits(SPACE, branch.head, 200)
          for (const commit of page.commits) commits.push({ commit, branchId: branch.id })
        }
        if (commits.length === 0) return this.#count('revert:nothing')
        const target = commits[Math.floor(pickCommit * commits.length)]!
        const head = store.branchNow(MAIN)?.head ?? null
        // 확인한 뒤 다른 사람이 커밋한 것처럼 옛 마지막 커밋을 보낸다. CONFLICT여야 한다.
        const expectedHead = stale ? (commits.find((c) => c.branchId === MAIN && c.commit.id !== head)?.commit.id ?? head) : head
        const result = await history.revert(SPACE, MAIN, {
          target: { commitId: target.commit.id, branchId: target.branchId }, expectedHead, author, requestId,
        })
        if (result.status === 'done') {
          this.#reverts.push({ expectedHead, target: target.commit.id, result })
          this.#count(`revert:${result.type}`)
          if (result.autoCommitBranch !== undefined) this.#count('revert:autoCommit')
        } else this.#count('revert:unchanged')
      })())
    },

    revoke: (browser) => {
      if (browser === 0 || this.#revoked.has(browser)) return false
      this.#revoked.add(browser)
      const userId = this.users[browser]!
      // 구성원 내보내기 경로와 같은 순서: 저장소에서 빼고, 열린 연결을 닫는다.
      this.#track(this.store.removeMember(SPACE, userId).then((result) => {
        if (result !== 'OK') throw new Error(`내보내기 실패 ${result}`)
        this.#connections.closeMember(SPACE, userId)
      }))
      return true
    },

    restore: (browser) => {
      if (!this.#revoked.delete(browser)) return false
      this.#track(this.store.addMember({ spaceId: SPACE, userId: this.users[browser]!, role: 'writer', now: 0 }))
      return true
    },

    idle: async () => {
      while (this.#work.size > 0) await Promise.all([...this.#work])
    },

    verify: (record) => this.#verify(record),
  }

  /**
   * 곁 브랜치에서 벽 하나의 두께를 바꿔 커밋하고 main에 병합한다. 충돌은 모두 한쪽으로 고른다.
   * 미리보기와 병합 사이에 다른 사람의 편집·커밋·되돌리기가 끼면 conflict(다시 확인)나 CONFLICT가 정상 결과다.
   */
  #merge(browser: number, rng: Rng) {
    if (this.#revoked.has(browser)) return this.#count('merge:forbidden')
    const [pick, value, side, again] = [rng.next(), rng.next(), rng.chance(0.5) ? 'ours' as const : 'theirs' as const, rng.chance(0.15)]
    // 절반은 병합하는 사람이 main에서 같은 벽을 다른 두께로 바꿔 둔다(필드 충돌을 만든다).
    const clash = rng.chance(0.5)
    const n = ++this.#requestNo
    const requestId = again && this.#merges.length > 0 ? this.#merges.at(-1)!.requestId : `merge-${n}`
    const history = this.#history
    const manager = this.#manager
    const author = this.#author(browser)
    this.#track((async () => {
      const store = history.stores.forSpace(SPACE)
      const head = store.branchNow(MAIN)?.head ?? null
      if (head === null) return this.#count('merge:nothing')
      if (this.#side === null || !store.branchNow(this.#side)) {
        this.#side = (await history.createBranch(SPACE, { name: `곁 ${n}`, from: head, requestId: `side-${n}` }, author)).id
      }
      const sideId = this.#side
      const thicken = (branchId: string, thickness: number) => manager.open(SPACE, branchId).then((room) => room?.serverSubmit({
        userId: author.userId, clientId: 'fuzz:merge', actor: { type: 'user' }, label: '병합 전 편집',
        build: (scene) => {
          const walls = Object.keys(scene.walls).sort()
          if (walls.length === 0) return []
          return [{ type: 'patch', kind: 'walls', id: walls[Math.floor(pick * walls.length)]!, set: { thickness }, unset: [] }]
        },
      }))
      await thicken(sideId, 50 + Math.floor(value * 300))
      await history.commit(SPACE, sideId, { message: '곁 커밋', requestId: `side-commit-${n}`, author })
      if (clash) await thicken(MAIN, 400 + Math.floor(value * 300))
      const preview = await history.previewMerge(SPACE, MAIN, { source: { branchId: sideId } })
      if (preview.status !== 'ready') return this.#count(`merge:${preview.status}`)
      const result = await history.merge(SPACE, MAIN, {
        source: { branchId: sideId }, sourceHead: preview.sourceHead, expectedHead: preview.branch.head,
        choices: chooseAll(preview, side), requestId, author,
      })
      if (result.status === 'done') {
        this.#merges.push({ requestId, result })
        this.#count(result.recalled ? 'merge:recalled' : result.replaced ? 'merge:replaced' : 'merge:done')
        if (preview.conflicts.length > 0) this.#count('merge:withConflicts')
      } else this.#count(`merge:${result.status === 'conflict' ? `conflict:${result.reason}` : result.status}`)
    })())
  }

  #sceneOf(commitId: string): Scene | undefined {
    const reading = readStoredScene(this.#history.stores.forSpace(SPACE).sceneNow(commitId))
    return reading.status === 'ok' ? reading.scene : undefined
  }

  /**
   * 커밋과 되돌리기가 확정된 변경을 잃지 않았는지 감시 기록과 맞춰 본다.
   * - 커밋의 장면은 그 번호까지 확정된 장면과 같다. 같은 requestId로 다시 보낸 요청은 처음 커밋을 돌려준다.
   * - 되돌리기는 대상 커밋의 장면으로 바꾸며, 직전까지 확정된 장면은 자동 커밋이나 마지막 커밋에 남아 있다.
   * - 만든 커밋은 재시작 뒤에도 모두 남아 있다.
   */
  #verify(record: FuzzRecord): string[] {
    const problems: string[] = []
    const firstCommit = new Map<string, string>()
    for (const { requestId, result } of this.#commits) {
      if (result.status === 'created') {
        const known = firstCommit.get(requestId)
        if (known !== undefined && known !== result.commit.id) problems.push(`같은 요청 ${requestId}로 커밋이 둘 생김(${known}, ${result.commit.id})`)
        firstCommit.set(requestId, result.commit.id)
      }
      if ('recalled' in result) continue
      const seen = record.at(result.epoch, result.seq)
      if (!seen) { this.#count('verify:commit:unseen'); continue }
      const stored = result.status === 'created' ? this.#sceneOf(result.commit.id) : (result.branch.head === null ? undefined : this.#sceneOf(result.branch.head))
      if (!stored || !sameScene(stored, seen)) {
        problems.push(`커밋 ${requestId}(${result.status})의 장면이 세대 ${result.epoch} 번호 ${result.seq}의 확정 장면과 다름`)
      } else this.#count('verify:commit')
    }
    for (const { expectedHead, target, result } of this.#reverts) {
      if (result.epoch === undefined) continue
      const targetScene = this.#sceneOf(target)
      const reset = record.first(result.epoch)
      const last = result.commits.at(-1)!
      if (!targetScene || !sameScene(this.#sceneOf(last.id) ?? targetScene, targetScene)) problems.push(`되돌리기 커밋 ${last.id}의 장면이 대상 ${target}과 다름`)
      if (!reset) { this.#count('verify:revert:unseen'); continue }
      if (!targetScene || !sameScene(reset, targetScene)) problems.push(`세대 ${result.epoch}의 장면이 되돌린 대상 ${target}과 다름`)
      // reset을 직접 받았으면 그 앞 세대의 확정은 빠짐없이 봤다.
      const before = record.last(result.epoch - 1)
      const kept = result.commits.length > 1 ? this.#sceneOf(result.commits[0]!.id) : (expectedHead === null ? undefined : this.#sceneOf(expectedHead))
      if (!before) { this.#count('verify:revert:unseen'); continue }
      if (!kept || !sameScene(kept, before)) problems.push(`되돌리기(세대 ${result.epoch}) 직전에 확정된 장면이 어느 커밋에도 남지 않음`)
      else this.#count('verify:revert')
    }
    // 병합 커밋의 장면은 그 번호까지 확정된 장면이다(교체 경로면 그 세대를 연 reset의 장면). 같은 requestId는 커밋 하나다.
    const firstMerge = new Map<string, string>()
    for (const { requestId, result } of this.#merges) {
      const known = firstMerge.get(requestId)
      if (known !== undefined && known !== result.commit.id) problems.push(`같은 병합 요청 ${requestId}로 커밋이 둘 생김`)
      firstMerge.set(requestId, result.commit.id)
      if (result.recalled || result.seq === undefined || result.epoch === undefined) continue
      const seen = result.replaced ? record.first(result.epoch) : record.at(result.epoch, result.seq)
      if (!seen) { this.#count('verify:merge:unseen'); continue }
      const stored = this.#sceneOf(result.commit.id)
      if (!stored || !sameScene(stored, seen)) problems.push(`병합 커밋 ${result.commit.id}의 장면이 세대 ${result.epoch} 번호 ${result.seq}의 확정 장면과 다름`)
      else this.#count('verify:merge')
      if (result.commit.kind !== 'merge' || result.commit.parents.length !== 2) problems.push(`병합 커밋 ${result.commit.id}의 종류나 부모가 틀림`)
    }
    const store = this.#history.stores.forSpace(SPACE)
    for (const id of new Set(firstMerge.values())) if (store.sceneNow(id) === undefined) problems.push(`병합 커밋 ${id}가 사라짐`)
    for (const id of new Set(firstCommit.values())) if (store.sceneNow(id) === undefined) problems.push(`커밋 ${id}가 사라짐`)
    for (const r of this.#reverts) for (const c of r.result.commits) if (store.sceneNow(c.id) === undefined) problems.push(`되돌리기 커밋 ${c.id}가 사라짐`)
    return problems
  }

  async close() {
    await this.#manager.close()
    await this.store.close()
  }
}
