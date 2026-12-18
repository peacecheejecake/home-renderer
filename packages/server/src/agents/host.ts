import type { FurnitureItem, LibraryEntryInfo, StoredItem } from '@home-renderer/furniture'
import { MAIN_BRANCH } from '@home-renderer/history/core'
import { MemoError } from '@home-renderer/memo/core'
import {
  ConnectionError, EditProblem, type EditStep, type HomeInfo, type HomeState, type MemoChange, type MemoRecord, type NewMemoRecord,
  type Outcome, type Request, type ToolReply,
} from '@home-renderer/mcp'
import { checkBatch, findEntity, sameValue, type Change, type Scene } from '@home-renderer/scene-core'
import { touchedKeys } from '@home-renderer/collab'
import type { Action } from '@home-renderer/sharing'
import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { authorize, type Principal } from '../access.ts'
import { createSqliteLibraryStore } from '../library/store.ts'
import type { MemoService } from '../memos/routes.ts'
import { MemoAccessError } from '../memos/store.ts'
import type { RoomManager } from '../rooms/manager.ts'
import { RoomClosedError, type Room } from '../rooms/room.ts'
import type { ServerStore } from '../store.ts'
import type { AgentBatches } from './batches.ts'
import type { AgentRequestLedger } from './ledger.ts'

/** 서버 MCP가 집과 메모, 라이브러리를 다루는 데 쓰는 것. 모두 주 스레드에 있다. */
export interface AgentDeps {
  db: DatabaseSync
  accounts: ServerStore
  rooms: RoomManager
  memos: MemoService
  ledger: AgentRequestLedger
  batches: AgentBatches
  now: () => number
  /** 같은 요청이 동시에 두 번 오면 하나씩 처리한다(찾기, 적용, 기록 사이에 다른 것이 끼지 않게). */
  locks: KeyedLock
}

/** 열쇠마다 하나씩 차례로 실행한다. */
export class KeyedLock {
  readonly #tails = new Map<string, Promise<unknown>>()

  run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.#tails.get(key) ?? Promise.resolve()
    const result = previous.then(fn, fn)
    const tail = result.catch(() => {})
    this.#tails.set(key, tail)
    void tail.then(() => { if (this.#tails.get(key) === tail) this.#tails.delete(key) })
    return result
  }
}

/** 콜백은 작업자 스레드에 있을 수 있어 기다린다. */
type Maybe<T> = T | Promise<T>

/** 에이전트 묶음의 실시간 방 clientId. 탭의 id와 겹치지 않는다. */
export const agentClientId = (tokenId: string) => `agent:${tokenId}`

/** 요청마다 정해진 묶음 id. 적용했지만 답을 기록하지 못한 채 다시 온 요청을 알아본다(기준 5). */
export const batchIdOf = (userId: string, request: Request) =>
  `ab-${createHash('sha256').update(JSON.stringify([userId, request.agent, request.id])).digest('base64url').slice(0, 32)}`

const MAX_HOMES = 50
/** 계산한 사이 닿는 요소가 바뀌었을 때 방의 차례 밖에서 다시 계산하는 횟수 */
const OUTSIDE_RETRIES = 2
const READ_ONLY_TOKEN = '이 토큰은 읽기 전용입니다. 고치려면 사용자가 앱에서 쓰기 토큰을 만들어야 합니다.'

export type AgentPrincipal = Extract<Principal, { kind: 'user' }>

/**
 * 에이전트 토큰 하나의 요청을 처리하는 주 스레드 쪽(M3-16). 권한은 부를 때마다 authorize로 다시 본다.
 * 장면을 읽어 계산하는 일(runEdits, 요약)은 콜백(작업자 스레드)에서 하고, 여기서는 방과 저장소만 다룬다.
 * 집을 바꾸는 편집은 실시간 방의 serverSubmit으로 넘겨 열린 앱에 바로 보이고 방의 순서를 따른다.
 */
export class AgentHost {
  readonly #deps: AgentDeps
  readonly #principal: AgentPrincipal

  constructor(deps: AgentDeps, principal: AgentPrincipal) {
    if (!principal.agent) throw new Error('에이전트 토큰의 principal이 아니다')
    this.#deps = deps
    this.#principal = principal
  }

  get #agent() { return this.#principal.agent! }
  get #userId() { return this.#principal.userId }

  /** 그 집에서 action을 할 수 있는지. 볼 수 없으면 HOME_NOT_FOUND, 볼 수는 있지만 못 하면 FORBIDDEN */
  async #need(spaceId: string, action: Action): Promise<void> {
    // 다른 경로와 같은 권한 함수로 판정한다. 토큰 principal에는 링크가 없어 구성원 역할과 토큰 범위만 본다(M3-11).
    const decision = await authorize(this.#deps.accounts, this.#principal, spaceId, action)
    if (decision.ok) return
    if (decision.status === 404) throw new ConnectionError('HOME_NOT_FOUND')
    throw new ConnectionError('FORBIDDEN', undefined, this.#principal.scope === 'reader' ? READ_ONLY_TOKEN
      : action === 'writeMemo' ? '이 집에서 메모를 쓰거나 볼 권한이 없습니다.' : '이 집에서 이 일을 할 권한이 없습니다. 집의 소유자에게 쓰기 권한을 받아야 합니다.')
  }

  async #room(spaceId: string): Promise<Room> {
    const room = await this.#deps.rooms.open(spaceId, MAIN_BRANCH)
    if (!room) throw new ConnectionError('HOME_UNREADABLE')
    return room
  }

  /** 방이 닫히는 중이면 다시 연다. 방은 일을 맡기 전에만 닫힘으로 거절하므로 다시 해도 두 번 적용되지 않는다. */
  async #inRoom<T>(spaceId: string, fn: (room: Room) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await fn(await this.#room(spaceId))
      } catch (error) {
        if (!(error instanceof RoomClosedError) || attempt >= 3) throw error
      }
    }
  }

  /**
   * 원본 사진을 허용하지 않은 토큰에게 돌려주는 답에서 사진과 평면도 배경의 흔적(개수, 있음 표시)을 뺀다(기준 8).
   * 장면 자체는 늘 전체를 계산에 쓴다. 뺀 장면으로 계산하면 사진이 있는 방을 지울 때 사용자 사진을 보호하지 못한다.
   * 이미지 id와 내용은 어느 토큰에도 주지 않는다(mcp의 result.ts가 감춘다).
   */
  shownReply(reply: ToolReply): ToolReply {
    if (this.#agent.photos) return reply
    return { ...reply, body: hidePhotos(reply.body) as ToolReply['body'] }
  }

  async #state(spaceId: string, room: Room, scene = room.view.scene): Promise<HomeState> {
    const space = await this.#deps.accounts.getSpace(spaceId)
    const view = room.view
    const last = this.#deps.batches.atSeq(spaceId, MAIN_BRANCH, view.epoch, view.seq)
    const lastBatch = last && last.userId === this.#userId && last.undoneAt === null
      ? { id: last.batchId, label: last.confirm.label, actor: last.confirm.actor } : null
    return { id: spaceId, name: space?.name ?? '', scene, lastBatch }
  }

  /** 같은 요청을 하나씩, 한 번만 처리한다. 앞서 처리했으면 그때의 답 */
  #once(request: Request, fn: () => Promise<Outcome>): Promise<Outcome> {
    return this.lockRequest(request, async () => {
      const earlier = this.#deps.ledger.find(this.#userId, request)
      if (earlier) return { reply: earlier, replayed: true }
      return fn()
    })
  }

  #record(request: Request, reply: ToolReply): Outcome {
    this.#deps.ledger.record(this.#userId, request, reply)
    return { reply, replayed: false }
  }

  /** 같은 요청(주인, 에이전트, id)을 하나씩 처리하게 한다. */
  lockRequest<T>(request: Request, fn: () => Promise<T>): Promise<T> {
    return this.#deps.locks.run(JSON.stringify([this.#userId, request.agent, request.id]), fn)
  }

  // ---- 집 ----

  async listHomes(): Promise<HomeInfo[]> {
    const { accounts, rooms, db } = this.#deps
    const homes = this.#agent.homes
    const spaces = homes === 'all'
      ? await accounts.listSpaces(this.#userId)
      : (await Promise.all(homes.map((id) => accounts.getSpace(id)))).flatMap((s) => (s ? [s] : []))
    // 방 수는 저장된 작업본에서 센다. 집마다 방을 열면 장면을 모두 메모리에 올린다.
    const branch = db.prepare('SELECT updated_at FROM room_branches WHERE space_id = ? AND branch_id = ?')
    const count = db.prepare("SELECT COUNT(*) AS n FROM room_entities WHERE space_id = ? AND branch_id = ? AND kind = 'rooms'")
    const out: HomeInfo[] = []
    for (const space of spaces) {
      if (out.length >= MAX_HOMES) break
      if (!(await authorize(accounts, this.#principal, space.id, 'view')).ok) continue
      const row = branch.get(space.id, MAIN_BRANCH) as { updated_at: number } | undefined
      let roomCount: number | null
      if (row) roomCount = (count.get(space.id, MAIN_BRANCH) as { n: number }).n
      else {
        // 아직 작업본이 없는 집(옮겨 온 뒤 연 적 없음)은 열어야 커밋에서 작업본을 만든다.
        const room = await rooms.open(space.id, MAIN_BRANCH).catch(() => null)
        roomCount = room ? Object.keys(room.view.scene.rooms).length : null
      }
      out.push({ id: space.id, name: space.name, rooms: roomCount, updatedAt: row?.updated_at ?? space.createdAt })
    }
    return out
  }

  async readHome(homeId: string): Promise<HomeState | null> {
    try {
      await this.#need(homeId, 'view')
    } catch (error) {
      if (error instanceof ConnectionError && error.code === 'HOME_NOT_FOUND') return null
      throw error
    }
    return this.#state(homeId, await this.#room(homeId))
  }

  async findRequest(request: Request): Promise<ToolReply | null> {
    return this.#deps.ledger.find(this.#userId, request)
  }

  async createHome(request: Request, home: { name: string; scene: Scene }, reply: (home: HomeState) => Maybe<ToolReply>): Promise<Outcome> {
    if (this.#principal.scope === 'reader') throw new ConnectionError('FORBIDDEN', undefined, READ_ONLY_TOKEN)
    if (this.#agent.homes !== 'all') {
      throw new ConnectionError('FORBIDDEN', undefined, '이 토큰은 고른 집에만 쓸 수 있어 새 집을 만들 수 없습니다. 사용자가 앱에서 집을 만들거나 "모든 집" 토큰을 만들어야 합니다.')
    }
    return this.#once(request, async () => {
      const { accounts, rooms, now } = this.#deps
      const used = new Set((await accounts.listSpaces(this.#userId)).map((s) => s.name))
      let name = home.name
      for (let n = 2; used.has(name); n++) name = `${home.name} ${n}`
      const space = await accounts.createSpace({ name, ownerId: this.#userId, now: now() })
      await rooms.createWorkingCopy(space.id, MAIN_BRANCH, home.scene)
      return this.#record(request, await reply(await this.#state(space.id, await this.#room(space.id))))
    })
  }

  async renameHome(request: Request, homeId: string, name: string, reply: (home: HomeState) => Maybe<ToolReply>): Promise<Outcome> {
    await this.#need(homeId, 'edit')
    return this.#once(request, async () => {
      this.#deps.db.prepare('UPDATE spaces SET name = ? WHERE id = ?').run(name, homeId)
      return this.#record(request, await reply(await this.#state(homeId, await this.#room(homeId))))
    })
  }

  /**
   * 계산은 방의 차례 밖에서 한다(계획 6장, M3-16 결정). 지금 장면과 번호를 읽고, 작업자 스레드에서 runEdits를 돌린 뒤
   * 방의 차례에서 "계산한 뒤 건드린 요소가 바뀌지 않았는지" 보고 넘긴다. 바뀌었으면 새 장면으로 다시 계산한다.
   * 그래서 같은 집의 다른 편집자는 에이전트의 계산을 기다리지 않고, 그사이 사람이 고친 값을 덮어쓰지 않는다.
   */
  async edit(request: Request, homeId: string, step: (home: HomeState) => Maybe<EditStep>): Promise<Outcome> {
    await this.#need(homeId, 'edit')
    return this.#once(request, () => this.#inRoom(homeId, async (room) => {
      const batchId = batchIdOf(this.#userId, request)
      if (this.#deps.batches.find(homeId, MAIN_BRANCH, batchId)) {
        // 적용은 됐지만(에이전트 묶음 기록에 있다) 답을 기록하기 전에 끊겼다. 다시 적용하지 않는다.
        return this.#record(request, {
          isError: false,
          body: { message: '이미 적용한 요청입니다. 그때의 결과는 남아 있지 않습니다. get_home으로 지금 상태를 봅니다.', applied: true, batch_id: batchId },
        })
      }
      // 처음 계산과 다시 계산 두 번은 방의 차례 밖에서 한다. 그래도 겹치면 마지막은 차례 안에서 계산해 늘 맞게 보호한다.
      for (let attempt = 0; attempt <= OUTSIDE_RETRIES; attempt++) {
        const { scene: base, epoch, seq } = room.view
        const done = await step(await this.#state(homeId, room, base))
        if (!done.batch) return { reply: done.reply, replayed: false }
        const batch = done.batch
        let stale = false
        const result = await room.serverSubmit({
          userId: this.#userId, clientId: agentClientId(this.#agent.tokenId), actor: batch.actor, label: batch.label, batchId,
          build: (scene) => {
            if (room.view.epoch !== epoch || (room.view.seq !== seq && !sameReach(base, scene, batch.changes))) {
              stale = true
              return []
            }
            return { changes: batch.changes, label: batch.label, actor: batch.actor }
          },
        })
        if (stale) continue
        if (!result.ok && (room.view.seq !== seq || room.view.epoch !== epoch)) continue
        return this.#finish(request, batchId, done, result)
      }
      let ran: EditStep | null = null
      const result = await room.serverSubmit({
        userId: this.#userId, clientId: agentClientId(this.#agent.tokenId), actor: { type: 'agent', name: request.agent }, label: '', batchId,
        build: async (scene) => {
          // 방의 차례 안이라 그사이 장면이 바뀌지 않는다. 계산 한도(pool.ts stepMs)가 그대로 걸린다.
          ran = await step(await this.#state(homeId, room, scene))
          const batch = ran.batch
          return batch ? { changes: batch.changes, label: batch.label, actor: batch.actor } : []
        },
      })
      const done = ran as EditStep | null
      if (!done) throw new Error('묶음을 만들지 않았다')
      return this.#finish(request, batchId, done, result)
    }))
  }

  /** 방의 결과를 답으로 바꾸고 기록한다. */
  #finish(request: Request, batchId: string, done: EditStep, result: Awaited<ReturnType<Room['serverSubmit']>>): Outcome {
    if (!result.ok) {
      // runEdits는 받았지만 공동 편집의 검사(크기 한도 등)가 거절했다. 아무것도 적용되지 않았다.
      throw new EditProblem('서버가 이 묶음을 받지 않아 아무것도 적용하지 않았습니다. edits를 나누거나 줄여서 다시 보냅니다.', {
        rejection: { code: result.rejection.code, reason: result.rejection.reason.slice(0, 300) },
      })
    }
    if (!done.batch || !result.confirm) return { reply: done.reply, replayed: false }
    // 묶음 id는 요청에서 정한 것으로 바꿔 적는다. get_home의 last_batch와 undo_edit이 이 id를 쓴다.
    const reply = done.reply.body.batch_id === done.batch.id ? { ...done.reply, body: { ...done.reply.body, batch_id: batchId } } : done.reply
    return this.#record(request, reply)
  }

  async undo(request: Request, homeId: string, batchId: string, reply: (before: HomeState, after: HomeState) => Maybe<ToolReply>): Promise<Outcome> {
    await this.#need(homeId, 'edit')
    return this.#once(request, () => this.#inRoom(homeId, async (room) => {
      const { batches } = this.#deps
      const record = batches.find(homeId, MAIN_BRANCH, batchId)
      const view = room.view
      if (!record || record.userId !== this.#userId || record.undoneAt !== null || record.epoch !== view.epoch || record.seq !== view.seq) {
        throw new ConnectionError('NOT_LAST_BATCH')
      }
      const before = await this.#state(homeId, room)
      const outcome = await batches.undo(room, record, {
        userId: this.#userId, actor: { type: 'agent', name: request.agent }, clientId: agentClientId(this.#agent.tokenId),
        label: `되돌리기: ${record.confirm.label}`.slice(0, 120),
        // 방의 차례를 기다리는 사이 다른 편집이 확정됐으면 마지막 묶음이 아니다.
        check: (seq) => { if (seq !== record.seq) throw new ConnectionError('NOT_LAST_BATCH') },
      })
      if (!outcome.ok) throw new ConnectionError('NOT_LAST_BATCH')
      return this.#record(request, await reply(before, await this.#state(homeId, room)))
    }))
  }

  // ---- 메모 ----

  #memoStore(homeId: string) {
    return this.#deps.memos.storeFor(this.#principal, { branchOf: () => MAIN_BRANCH, spaceOf: () => homeId })
  }

  async listMemos(homeId: string): Promise<MemoRecord[]> {
    await this.#need(homeId, 'writeMemo')
    return (await this.#memoStore(homeId).list({ homeId })).map(toRecord)
  }

  async createMemo(request: Request, memo: NewMemoRecord, reply: (memo: MemoRecord) => Maybe<ToolReply>): Promise<Outcome> {
    await this.#need(memo.homeId, 'writeMemo')
    return this.#once(request, async () => {
      const saved = await memoCall(() => this.#memoStore(memo.homeId).create({ ...memo, place: memo.place && trimPlace(memo.place) }))
      // 같은 id의 메모가 이미 있으면 저장소는 그것을 돌려준다. 내용이 다르면 같은 요청이 아니다.
      if (saved.text !== memo.text || JSON.stringify(saved.target) !== JSON.stringify(memo.target)) throw new ConnectionError('REQUEST_REUSED')
      return this.#record(request, await reply(toRecord(saved)))
    })
  }

  async updateMemo(request: Request, homeId: string, memoId: string, change: MemoChange, reply: (memo: MemoRecord) => Maybe<ToolReply>): Promise<Outcome> {
    await this.#need(homeId, 'writeMemo')
    return this.#once(request, async () => {
      const patch = {
        ...(change.text !== undefined && { text: change.text }),
        ...(change.target !== undefined && { target: change.target, place: change.place ? trimPlace(change.place) : null }),
      }
      const saved = await memoCall(() => this.#memoStore(homeId).update(memoId, patch, change.expectText !== undefined ? { text: change.expectText } : undefined))
      return this.#record(request, await reply(toRecord(saved)))
    })
  }

  async setMemoDone(request: Request, homeId: string, memoId: string, done: boolean, reply: (memo: MemoRecord) => Maybe<ToolReply>): Promise<Outcome> {
    await this.#need(homeId, 'writeMemo')
    return this.#once(request, async () => {
      const saved = await memoCall(() => this.#memoStore(homeId).setDone(memoId, done))
      return this.#record(request, await reply(toRecord(saved)))
    })
  }

  // ---- 라이브러리: 토큰 주인의 것. 계산은 부르는 쪽(AgentConnection)이 한다. ----

  #library(write: boolean) {
    const access = this.#agent.library
    if (access === 'none' || (write && (access !== 'write' || this.#principal.scope === 'reader'))) {
      throw new ConnectionError('FORBIDDEN', undefined, access === 'none'
        ? '이 토큰은 가구 라이브러리를 쓸 수 없습니다. 사용자가 앱에서 라이브러리를 허용한 토큰을 만들어야 합니다.'
        : '이 토큰은 가구 라이브러리를 읽기만 할 수 있습니다.')
    }
    return createSqliteLibraryStore(this.#deps.db, this.#userId, this.#deps.now)
  }

  async libraryItems(): Promise<StoredItem[]> {
    const store = this.#library(false)
    const infos = await store.list()
    const loaded = await Promise.all(infos.map(({ id }) => store.load(id).catch(() => undefined)))
    return loaded.flatMap((s) => (s ? [s] : []))
  }

  async libraryLoad(id: string): Promise<StoredItem | undefined> {
    return this.#library(false).load(id)
  }

  /** 쓰기를 허용한 토큰인지만 본다(등록 전에 막으려고). */
  async libraryWritable(): Promise<void> {
    this.#library(true)
  }

  async librarySave(item: FurnitureItem, base: string | null): Promise<LibraryEntryInfo> {
    return this.#library(true).save(item, base)
  }

  /** 라이브러리를 바꾼 요청의 결과를 남긴다. 찾기는 findRequest */
  async recordRequest(request: Request, reply: ToolReply): Promise<void> {
    this.#deps.ledger.record(this.#userId, request, reply)
  }
}

/** memo의 Memo를 mcp의 모양으로 */
function toRecord(memo: MemoRecord & Record<string, unknown>): MemoRecord {
  const { id, homeId, target, place, text, done, author, createdAt, updatedAt } = memo
  return { id, homeId, target, place, text, done, author, createdAt, updatedAt }
}

/** 메모 모듈의 형식 한도(방 20개, 이름 200자)에 맞춘다. */
function trimPlace(place: NonNullable<NewMemoRecord['place']>) {
  const { void: isVoid, ...rest } = place
  return { ...rest, rooms: place.rooms.slice(0, 20), label: place.label.slice(0, 200), ...(isVoid && { void: true }) }
}

async function memoCall<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (error) {
    if (error instanceof MemoAccessError) {
      if (error.reason === 'NOT_AUTHOR') throw new ConnectionError('MEMO_NOT_AUTHOR')
      throw new ConnectionError('FORBIDDEN', undefined, '이 집에서 메모를 쓸 권한이 없습니다.')
    }
    if (error instanceof MemoError) {
      if (error.code === 'NOT_FOUND') throw new ConnectionError('MEMO_NOT_FOUND')
      if (error.code === 'CONFLICT') throw new ConnectionError('MEMO_CONFLICT')
      if (error.code === 'DUPLICATE') throw new ConnectionError('REQUEST_REUSED')
      if (error.code === 'INVALID') throw new ConnectionError('MEMO_LIMIT', undefined, '메모 형식이 맞지 않거나 한 집의 메모 수 한도를 넘었습니다.')
    }
    throw error
  }
}

/**
 * 계산한 장면(base)과 지금 장면에서 묶음이 닿는 범위가 같은지. 범위는 묶음이 건드리는 요소와, 방의 검사가 연쇄로
 * 함께 지우거나 바꾸는 딸린 요소(방의 사진, 벽의 문·창, 층의 설비·경계선 등)다. 범위가 달라졌거나(사람이 딸린 요소를 더함)
 * 범위 안의 요소 값이 하나라도 달라졌으면(사람이 고침) 다시 계산한다. 계산 때 보지 못한 사용자 값을 지우지 않기 위해서다.
 */
function sameReach(base: Scene, scene: Scene, changes: Change[]): boolean {
  const reach = (on: Scene) => {
    const checked = checkBatch(on, changes)
    if (!checked.ok) return null
    const keys = touchedKeys([...changes, ...checked.changes])
    return new Map(keys.map((k) => [`${k.kind}/${k.id}`, k]))
  }
  const [before, now] = [reach(base), reach(scene)]
  if (!before || !now || before.size !== now.size) return false
  for (const [key, { kind, id }] of before) {
    if (!now.has(key)) return false
    if (!sameValue(findEntity(base, kind, id) ?? null, findEntity(scene, kind, id) ?? null)) return false
  }
  return true
}

/**
 * 사진과 평면도 배경의 흔적: 요약의 사진 수, 층의 평면도 그림 표시. 사진이 없는 집과 같은 모양이 되게 한다
 * (요약의 totals.photos는 늘 있으므로 0, 방의 photos와 has_floorplan_image는 없을 때 빠지므로 뺀다).
 */
function hidePhotos(value: unknown, parent = ''): unknown {
  if (Array.isArray(value)) return value.map((v) => hidePhotos(v, parent))
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).flatMap(([key, v]) => {
    if (key === 'has_floorplan_image') return []
    if (key === 'photos' && typeof v === 'number') return parent === 'totals' ? [[key, 0]] : []
    return [[key, hidePhotos(v, key)]]
  }))
}
