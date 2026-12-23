import type { Closed } from '@home-renderer/collab'
import { applyChanges, addEntity, createId, emptyScene, type Scene } from '@home-renderer/scene-core'
import type { DatabaseSync } from 'node:sqlite'
import type { WebSocket } from 'ws'
import type { LiveContext, LiveHandler } from '../live.ts'
import type { ImageReferences } from '../images/service.ts'
import { ROOM_LIMITS, type RoomLimits } from './limits.ts'
import { Peer } from './peer.ts'
import { Room, type RoomLog } from './room.ts'
import { createRoomStores, type RoomStores } from './store.ts'

/** 브랜치 id의 최대 글자 수. 경로에서 받으므로 저장 열쇠가 끝없이 길어지지 않게 한다. */
export const BRANCH_ID_MAX = 100

/** 층 하나만 있는 장면. 앱의 새 집(blankScene)과 같은 모양이다. */
export function blankServerScene(): Scene {
  const scene = emptyScene()
  return applyChanges(scene, addEntity(scene, 'levels', { id: createId(), name: '1층', elevation: 0, ceilingHeight: 2300 }))
}

/**
 * 작업본이 없는 브랜치를 처음 열 때의 장면. null이면 열지 않고 closed(BRANCH_GONE)로 닫는다.
 * 기본은 main만 층 하나짜리 장면으로 만들고 다른 브랜치는 열지 않는다. 브랜치를 만드는 것은 M3-10이며,
 * 그때 RoomManager.createWorkingCopy로 작업본을 먼저 넣는다.
 */
export type FirstScene = (spaceId: string, branchId: string) => Scene | null | Promise<Scene | null>

const defaultFirstScene: FirstScene = (_spaceId, branchId) => (branchId === 'main' ? blankServerScene() : null)

export interface RoomManagerOptions {
  /** 서버 저장소의 DB(createSqliteStore(...).db). 방의 표(0020-rooms)가 같은 DB에 있다. */
  db: DatabaseSync
  limits?: Partial<RoomLimits>
  firstScene?: FirstScene
  now?: () => number
  log?: RoomLog
  /** Room의 yieldBetweenTasks. 가상 시계 시험만 false로 둔다. */
  yieldBetweenTasks?: boolean
  /** 접속 상태(M3-9)에 보일 사용자 이름. 서버 저장소의 displayNames로 찾는다. */
  names?: (userId: string) => Promise<string | null>
}

interface Entry {
  /** 여는 중이면 끝날 때 풀린다. 브랜치가 없으면 null */
  ready: Promise<Room | null>
  room: Room | null
  idle: NodeJS.Timeout | null
}

/**
 * 실시간 방 목록. 브랜치(공간, 브랜치 id)마다 방을 하나만 둔다(M3-7 기준 8).
 * - 같은 브랜치를 동시에 처음 열면 먼저 시작한 열기를 함께 기다린다.
 * - 닫히는 중인 방을 다시 열면 닫기가 끝난 뒤(남은 일을 모두 저장한 뒤) 새 방을 연다.
 * - 마지막 연결이 끊기고 남은 일이 없으면 idleCloseMs 뒤에 닫는다.
 * 다른 프로세스가 같은 DB의 같은 브랜치를 열면 저장소의 seq 확인이 실패해 늦게 쓴 쪽의 방이 닫힌다.
 */
export class RoomManager {
  readonly stores: RoomStores
  readonly limits: RoomLimits
  readonly #firstScene: FirstScene
  readonly #now: () => number
  readonly #log: RoomLog
  readonly #yield: boolean
  readonly #names: ((userId: string) => Promise<string | null>) | undefined
  readonly #rooms = new Map<string, Entry>()
  #stopped = false
  /** 지금까지 연 방의 수(시험용) */
  opened = 0

  constructor(options: RoomManagerOptions) {
    this.#now = options.now ?? Date.now
    this.#log = options.log ?? (() => {})
    this.limits = { ...ROOM_LIMITS, ...options.limits }
    this.#firstScene = options.firstScene ?? defaultFirstScene
    this.#yield = options.yieldBetweenTasks ?? true
    this.#names = options.names
    this.stores = createRoomStores(options.db, { now: this.#now })
  }

  /** createServerApp의 live에 넘긴다. 권한을 확인한 연결만 온다. */
  readonly handler: LiveHandler = (socket: WebSocket, context: LiveContext) => {
    const peer = new Peer(socket, context, this.limits)
    const branchId = context.params.branchId ?? ''
    this.#join(peer, context.spaceId, branchId).catch((error: unknown) => {
      this.#log('room.error', { message: error instanceof Error ? error.message : String(error) })
      peer.close('RESTART')
    })
  }

  /**
   * 이미지 정리(storage.cleanup)에 넘기는 공간 참조(M3-6 기준 5). 열린 방(접속 중이거나 닫기를 기다리는 방, 여는 중인 방)이
   * 하나라도 있는 공간은 'busy'로 건너뛴다. 탭의 실행 취소나 대기 묶음이 그사이 이미지를 다시 넣을 수 있어서다.
   * 아니면 모든 브랜치 작업본과 변경 기록의 이미지를 돌려준다. 커밋의 이미지는 M3-10이 combineReferences로 더한다.
   */
  readonly imageReferences: ImageReferences = {
    space: async (spaceId) => {
      if (this.#hasRoom(spaceId)) return 'busy'
      const ids = await this.stores.forSpace(spaceId).imageIds()
      // 나눠 읽는 사이 방이 열렸으면 그 방의 실행 취소가 이미지를 다시 넣을 수 있다.
      return this.#hasRoom(spaceId) ? 'busy' : ids
    },
  }

  /**
   * 소유자가 공간의 사진을 완전히 지웠다(ImageService의 onPurged). 그 공간의 열린 방마다 접속자에게
   * imagePurged로 알린다. 장면은 바꾸지 않는다(그 사진을 가리키는 요소는 남고 앱이 '삭제된 사진'으로 그린다).
   */
  imagePurged(spaceId: string, hash: string): void {
    for (const [k, entry] of this.#rooms) {
      if (k.startsWith(`${spaceId}\n`) && entry.room?.status === 'open') entry.room.notifyImagePurged(hash)
    }
  }

  #hasRoom(spaceId: string): boolean {
    for (const k of this.#rooms.keys()) if (k.startsWith(`${spaceId}\n`)) return true
    return false
  }

  get roomCount(): number {
    return this.#rooms.size
  }

  async #join(peer: Peer, spaceId: string, branchId: string) {
    for (;;) {
      if (peer.closed) return
      const room = await this.open(spaceId, branchId)
      if (!room) return peer.close(this.#stopped ? 'RESTART' : 'BRANCH_GONE')
      if (room.attach(peer)) return this.#cancelIdle(key(spaceId, branchId))
      await room.closed
    }
  }

  /**
   * 브랜치의 방을 연다(이미 열려 있으면 그 방). 작업본이 없으면 firstScene으로 만든다. 브랜치가 없으면 null.
   * 서버 안에서 방에 일을 맡길 때(M3-10 커밋, M3-16 에이전트) 쓴다. 돌려받은 방이 닫히면 RoomClosedError가 나므로 다시 연다.
   */
  async open(spaceId: string, branchId: string): Promise<Room | null> {
    if (branchId.length === 0 || branchId.length > BRANCH_ID_MAX) return null
    const k = key(spaceId, branchId)
    for (;;) {
      if (this.#stopped) return null
      const entry = this.#rooms.get(k)
      if (!entry) break
      const room = await entry.ready
      if (!room) return null
      if (room.status === 'open') return room
      await room.closed
    }
    const entry: Entry = { ready: this.#load(spaceId, branchId), room: null, idle: null }
    this.#rooms.set(k, entry)
    let room: Room | null
    try {
      room = await entry.ready
    } catch (error) {
      if (this.#rooms.get(k) === entry) this.#rooms.delete(k)
      throw error
    }
    if (!room) {
      if (this.#rooms.get(k) === entry) this.#rooms.delete(k)
      return null
    }
    entry.room = room
    void room.closed.then(() => {
      if (this.#rooms.get(k) === entry) this.#rooms.delete(k)
      if (entry.idle) clearTimeout(entry.idle)
    })
    // 아무도 붙지 않은 채 열린 방(서버 안의 일)도 결국 닫히게 한다.
    this.#scheduleIdle(k, room)
    return room
  }

  /**
   * 작업본을 처음 넣는다(M3-13 집 옮기기, M3-10 새 브랜치). 이미 있으면 바꾸지 않고 false.
   * 공간을 만든 직후, 누구도 연결하기 전에 부른다. 이미 main이 빈 장면으로 열렸다면 방의 reset으로 바꾼다.
   */
  createWorkingCopy(spaceId: string, branchId: string, scene: Scene): Promise<boolean> {
    return this.stores.forSpace(spaceId).create(branchId, scene)
  }

  /** 브랜치의 방을 닫는다(브랜치 삭제는 BRANCH_GONE). 열려 있지 않으면 아무것도 하지 않는다. */
  async closeBranch(spaceId: string, branchId: string, reason: Closed['reason'] = 'BRANCH_GONE'): Promise<void> {
    const entry = this.#rooms.get(key(spaceId, branchId))
    const room = entry ? await entry.ready.catch(() => null) : null
    await room?.close(reason)
  }

  /** 공간의 모든 방을 닫는다(공간 삭제, M3-10). 접속자는 reason으로 닫힌다. */
  async closeSpace(spaceId: string, reason: Closed['reason'] = 'FORBIDDEN'): Promise<void> {
    const entries = [...this.#rooms].filter(([k]) => k.startsWith(`${spaceId}\n`)).map(([, e]) => e)
    const rooms = await Promise.all(entries.map((e) => e.ready.catch(() => null)))
    await Promise.all(rooms.map((room) => room?.close(reason)))
  }

  /** 열려 있는 방이 있으면 그 방(여는 중이면 열릴 때까지 기다린다). 없으면 열지 않고 null */
  async existing(spaceId: string, branchId: string): Promise<Room | null> {
    const entry = this.#rooms.get(key(spaceId, branchId))
    const room = entry ? await entry.ready.catch(() => null) : null
    return room?.status === 'open' ? room : null
  }

  /** 서버를 끌 때. 남은 일을 저장한 뒤 모든 연결을 RESTART로 닫는다. */
  async close(): Promise<void> {
    this.#stopped = true
    const rooms = await Promise.all([...this.#rooms.values()].map((e) => e.ready.catch(() => null)))
    await Promise.all(rooms.map((room) => room?.close('RESTART')))
  }

  async #load(spaceId: string, branchId: string): Promise<Room | null> {
    const store = this.stores.forSpace(spaceId)
    let state = await store.load(branchId)
    if (!state) {
      const scene = await this.#firstScene(spaceId, branchId)
      if (!scene) return null
      // 다른 프로세스가 먼저 만들었으면 그것을 쓴다.
      await store.create(branchId, scene)
      state = await store.load(branchId)
      if (!state) return null
    }
    const range = await store.logRange(branchId)
    this.opened += 1
    const k = key(spaceId, branchId)
    const room: Room = new Room({
      store, branchId, state, logFloor: range?.floor ?? state.seq, autoCommitBranch: range?.autoCommitBranch ?? null, resetCause: range?.cause ?? null, limits: this.limits, now: this.#now, log: this.#log, yieldBetweenTasks: this.#yield,
      ...(this.#names && { names: this.#names }),
      onFailed: () => {
        const entry = this.#rooms.get(k)
        if (entry?.room === room) this.#rooms.delete(k)
      },
      onEmpty: (r) => this.#scheduleIdle(k, r),
    })
    return room
  }

  #scheduleIdle(k: string, room: Room) {
    const entry = this.#rooms.get(k)
    if (!entry || entry.room !== room) return
    if (entry.idle) clearTimeout(entry.idle)
    entry.idle = setTimeout(() => {
      entry.idle = null
      if (room.status !== 'open') return
      if (room.peerCount > 0) return
      if (room.pending > 0) return this.#scheduleIdle(k, room)
      void room.close('RESTART')
    }, this.limits.idleCloseMs)
    entry.idle.unref()
  }

  #cancelIdle(k: string) {
    const entry = this.#rooms.get(k)
    if (entry?.idle) {
      clearTimeout(entry.idle)
      entry.idle = null
    }
  }
}

const key = (spaceId: string, branchId: string) => `${spaceId}\n${branchId}`
