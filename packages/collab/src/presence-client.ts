import { findEntity, type Scene } from '@home-renderer/scene-core'
import type { Clock } from './clock.ts'
import {
  EMPTY_PRESENCE, PRESENCE_LIMITS,
  type PresenceBody, type PresenceIdentity, type PresenceMessage, type PresencePeer, type PresenceSelection, type PresenceState,
  type PresenceUpdate, type PresenceViewpoint,
} from './presence.ts'
import type { Confirm } from './protocol.ts'

/** 접속자 한 사람. 같은 사용자의 탭 여러 개는 한 사람으로 묶는다(M3-9 기준 1). */
export interface PresenceUser {
  userId: string
  name: string | null
  color: string
  /** 이 탭을 연 사용자다(다른 탭에서도 접속 중일 수 있다). */
  self: boolean
  /** 그 사람의 탭들. 이 탭도 들어 있으면 clientId가 client.clientId와 같다. */
  tabs: PresencePeer[]
}

/** 다른 탭의 커서. 평면도에 그린다. */
export interface PresenceCursor {
  clientId: string
  userId: string
  name: string | null
  color: string
  point: { x: number; y: number }
}

/** 다른 탭의 선택 */
export interface PresenceMark {
  clientId: string
  userId: string
  name: string | null
  color: string
  selection: PresenceSelection
}

/** 다른 탭이 끄는 중인 물체의 자리. editor-2d·renderer-3d의 BodyGhost로 그대로 넘긴다. */
export interface PresenceGhost {
  kind: 'fixtures' | 'placements'
  id: string
  position: { x: number; y: number }
  rotation: number
  size: { width: number; depth: number }
  /** 끄는 사람의 이름 */
  label: string
  color: string
}

/** 다른 탭의 3D 시점(M5-11). 미니맵과 3D에 그리고, 따라가기에 쓴다. */
export interface PresenceSight {
  clientId: string
  userId: string
  name: string | null
  color: string
  viewpoint: PresenceViewpoint
}

/** setLocal에 주는 것. viewpoint는 null로 지운다. */
export type PresencePatch = Partial<Omit<PresenceState, 'dropOpNo' | 'viewpoint'>> & { viewpoint?: PresenceViewpoint | null }

export type PresenceEvent =
  /** 접속자나 그 상태가 바뀌었다. 자주 온다(초당 수십 번). */
  | { type: 'change' }
  /**
   * 이 탭이 선택하거나 끄고 있던 요소를 다른 사람이(다른 탭의 나일 수도 있다) 지웠다(M3-9 기준 4).
   * 이 탭의 접속 상태에서는 이미 지웠다. 앱은 선택을 풀고 알린다. 끄던 것은 editor-2d·renderer-3d가 스스로 그만둔다.
   */
  | {
    type: 'removed'; selection: PresenceSelection | null; moving: PresenceBody[]
    /** 지운 확정을 보낸 탭. 장면 전체를 받아(오래 끊김, 되돌리기) 누가 지웠는지 모르면 null */
    by: { clientId: string; userId: string; name: string | null } | null
  }

/** CollabClient가 접속 상태에 주는 것 */
export interface PresenceHost {
  clock: Clock
  clientId: string
  send(message: PresenceUpdate): void
  /** 화면에 보이는 장면(확정 장면 + 대기 묶음) */
  view(): Scene | null
  /** 이 탭이 다음에 만들 묶음의 opNo */
  nextOpNo(): number
}

/** 이름이 없을 때 보여줄 글 */
const UNKNOWN_NAME = '이름 없음'

/**
 * 탭 하나의 접속 상태(M3-9). CollabClient가 만들고 client.presence로 내보낸다.
 *
 * - 내 상태는 setLocal로 바꾼다. 바뀐 것은 PRESENCE_LIMITS.sendIntervalMs마다 마지막 것만 보낸다(합치기).
 *   연결이 없으면 보내지 않고, 다시 연결되면 지금 상태를 한 번 보낸다.
 * - 연결이 끊기면 다른 사람의 상태를 모두 지운다. 끊긴 동안의 것은 믿을 수 없고, 다시 연결하면 서버가 전체를 준다.
 * - 다른 사람이 놓은 물체는 그 묶음의 확정이 올 때까지(최대 lingerMs) 끄던 자리에 둔다(PresenceState.dropOpNo).
 * - 다른 사람의 확정이 내가 선택하거나 끄던 요소를 지우면 removed로 알리고 내 상태에서 뺀다.
 */
export class PresenceTracker {
  readonly #host: PresenceHost
  #local: PresenceState = EMPTY_PRESENCE
  /** 끄기를 시작할 때의 다음 opNo. 끄기가 끝날 때 그 뒤에 만든 묶음이 있으면 놓은 묶음으로 알린다. */
  #movingFrom: number | null = null
  /** 끄기가 끝났고 아직 보내지 않았다. 보낼 때 놓은 묶음을 찾는다. */
  #dropFrom: number | null = null
  #online = false
  /** 이번 연결에서 서버의 전체 목록(full)을 받았다. 그 전에는 다른 사람이 없는 것이 아니라 아직 모르는 것이다. */
  #synced = false
  /** 지금 연결의 서버가 viewpoint를 중계한다(welcome.presenceViewpoint). */
  #viewpointOk = false
  /** 마지막으로 보낸 상태(JSON). 서버가 viewpoint를 모를 때 시점만 바뀌면 같은 것을 다시 보내지 않는다. */
  #lastSentState: string | null = null
  #dirty = false
  #timer: unknown = null
  #lastSent = -Infinity
  #self: PresenceIdentity | null = null
  readonly #peers = new Map<string, PresencePeer>()
  readonly #linger = new Map<string, { bodies: PresenceBody[]; opNo: number; timer: unknown }>()
  /** 탭마다 마지막으로 본 확정의 opNo. 놓은 묶음이 접속 상태보다 먼저 확정된 경우를 안다. */
  readonly #confirmedOp = new Map<string, number>()
  readonly #listeners = new Set<(event: PresenceEvent) => void>()
  #closed = false

  constructor(host: PresenceHost) {
    this.#host = host
  }

  // ---------- 내 상태 ----------

  /** 내 상태를 바꾼다. 준 필드만 바꾼다. 앱이 커서, 선택, 층, onMoving을 받을 때마다 부른다. */
  setLocal(patch: PresencePatch): void {
    if (this.#closed) return
    const next: PresenceState = { ...this.#local }
    for (const [key, value] of Object.entries(patch)) if (value !== undefined) (next as unknown as Record<string, unknown>)[key] = value
    delete next.dropOpNo
    if (patch.viewpoint === null) delete next.viewpoint
    else if (patch.viewpoint) next.viewpoint = roundViewpoint(patch.viewpoint)
    if (patch.cursor) next.cursor = { x: Math.round(patch.cursor.x), y: Math.round(patch.cursor.y) }
    if (patch.moving) {
      // 길이는 mm 정수로, 각도는 0.1도로 줄인다. 메시지가 작아져 크기 한도(messageBytes)에 걸리지 않는다.
      const mm = Math.round
      next.moving = patch.moving.slice(0, PRESENCE_LIMITS.moving).map((b) => ({
        kind: b.kind, id: b.id, rotation: Math.round(b.rotation * 10) / 10,
        position: { x: mm(b.position.x), y: mm(b.position.y), elevation: mm(b.position.elevation) },
        size: { width: mm(b.size.width), depth: mm(b.size.depth), height: mm(b.size.height) },
      }))
      const was = this.#local.moving.length > 0
      const now = next.moving.length > 0
      if (!was && now) {
        this.#movingFrom = this.#host.nextOpNo()
        this.#dropFrom = null
      } else if (was && !now) {
        this.#dropFrom = this.#movingFrom
        this.#movingFrom = null
      }
    }
    if (samePresence(next, this.#local)) return
    this.#local = next
    this.#dirty = true
    this.#schedule()
    this.#emit({ type: 'change' })
  }

  /** 내 상태 */
  local(): PresenceState {
    return this.#local
  }

  // ---------- 다른 사람 ----------

  /** 서버가 정한 이 탭의 이름과 색. 아직 연결하지 않았으면 null */
  self(): PresenceIdentity | null {
    return this.#self
  }

  /** 접속자 목록. 나를 먼저 두고, 나머지는 들어온 순서다. 끊겨 있으면 나만 있거나 비어 있다. */
  users(): PresenceUser[] {
    const users = new Map<string, PresenceUser>()
    if (this.#self) {
      users.set(this.#self.userId, {
        userId: this.#self.userId, name: this.#self.name, color: this.#self.color, self: true,
        tabs: [{ ...this.#self, state: this.#local }],
      })
    }
    for (const peer of this.#peers.values()) {
      const user = users.get(peer.userId)
      if (user) user.tabs.push(peer)
      else users.set(peer.userId, { userId: peer.userId, name: peer.name, color: peer.color, self: false, tabs: [peer] })
    }
    return [...users.values()]
  }

  /** 다른 탭(같은 사용자의 다른 탭 포함)의 커서. levelId를 주면 그 층의 것만 */
  cursors(levelId?: string): PresenceCursor[] {
    return [...this.#peers.values()].flatMap((p) => {
      const cursor = p.state?.cursor
      if (!cursor || (levelId !== undefined && p.state!.levelId !== levelId)) return []
      return [{ clientId: p.clientId, userId: p.userId, name: p.name, color: p.color, point: cursor }]
    })
  }

  /** 다른 탭의 선택. 지금 장면에 없는 요소는 뺀다. levelId를 주면 그 층을 보는 탭의 것만 */
  selections(levelId?: string): PresenceMark[] {
    const view = this.#host.view()
    return [...this.#peers.values()].flatMap((p) => {
      const selection = p.state?.selection
      if (!selection || (levelId !== undefined && p.state!.levelId !== levelId)) return []
      if (view && !findEntity(view, selection.kind, selection.id)) return []
      return [{ clientId: p.clientId, userId: p.userId, name: p.name, color: p.color, selection }]
    })
  }

  /**
   * 다른 탭이 끄는 중인(또는 놓고 확정을 기다리는) 물체의 자리. 지금 장면에 없는 물체와 이 탭이 끄고 있는 물체는 뺀다.
   * levelId를 주면 그 층의 물체만
   */
  ghosts(levelId?: string): PresenceGhost[] {
    const view = this.#host.view()
    const mine = new Set(this.#local.moving.map((b) => `${b.kind}:${b.id}`))
    const out: PresenceGhost[] = []
    const seen = new Set<string>()
    for (const p of this.#peers.values()) {
      const moving = p.state?.moving.length ? p.state.moving : this.#linger.get(p.clientId)?.bodies ?? []
      for (const b of moving) {
        const key = `${b.kind}:${b.id}`
        if (mine.has(key) || seen.has(key)) continue
        const entity = view ? findEntity(view, b.kind, b.id) : undefined
        if (view && !entity) continue
        if (levelId !== undefined && entity && entity.levelId !== levelId) continue
        seen.add(key)
        out.push({
          kind: b.kind, id: b.id, position: { x: b.position.x, y: b.position.y }, rotation: b.rotation,
          size: { width: b.size.width, depth: b.size.depth }, label: p.name ?? UNKNOWN_NAME, color: p.color,
        })
      }
    }
    return out
  }

  /**
   * 다른 탭(같은 사용자의 다른 탭 포함)의 3D 시점(M5-11). levelId를 주면 시점이 그 층에 있는 것만.
   * 서버가 viewpoint를 모르면(예전 서버) 아무도 보내지 않으므로 빈 목록이다.
   */
  viewpoints(levelId?: string): PresenceSight[] {
    return [...this.#peers.values()].flatMap((p) => {
      const viewpoint = p.state?.viewpoint
      if (!viewpoint || (levelId !== undefined && viewpoint.levelId !== levelId)) return []
      return [{ clientId: p.clientId, userId: p.userId, name: p.name, color: p.color, viewpoint }]
    })
  }

  /**
   * 연결되어 있고 이번 연결의 전체 목록을 받았다. 아니면 다른 사람의 상태가 비어 있어도 떠난 것이 아니라 모르는 것이다.
   * 따라가던 사람이 보이지 않을 때 끊긴 것인지 떠난 것인지 가릴 때 쓴다.
   */
  synced(): boolean {
    return this.#online && this.#synced
  }

  on(listener: (event: PresenceEvent) => void): () => void {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  // ---------- CollabClient가 부른다 ----------

  /** 연결이 준비됐다(welcome). 지금 상태를 보낸다. viewpoint는 서버가 안다고 알린 경우(welcome.presenceViewpoint)에만 보낸다. */
  connected(options: { viewpoint?: boolean } = {}): void {
    if (this.#closed) return
    this.#online = true
    this.#viewpointOk = options.viewpoint === true
    this.#lastSent = -Infinity
    this.#lastSentState = null
    if (!samePresence(this.#local, EMPTY_PRESENCE)) this.#dirty = true
    this.#schedule()
  }

  /** 연결이 끊겼다. 다른 사람의 상태는 믿을 수 없으므로 지운다. */
  disconnected(): void {
    this.#online = false
    this.#synced = false
    if (this.#timer !== null) this.#host.clock.clearTimeout(this.#timer)
    this.#timer = null
    const had = this.#peers.size > 0 || this.#linger.size > 0
    this.#peers.clear()
    for (const l of this.#linger.values()) this.#host.clock.clearTimeout(l.timer)
    this.#linger.clear()
    if (had) this.#emit({ type: 'change' })
  }

  receive(message: PresenceMessage): void {
    if (this.#closed || !this.#online) return
    if (message.self) this.#self = message.self
    if (message.full) {
      this.#synced = true
      const keep = new Set(message.peers.map((p) => p.clientId))
      for (const id of [...this.#peers.keys()]) if (!keep.has(id)) this.#remove(id)
    }
    for (const id of message.gone) this.#remove(id)
    for (const peer of message.peers) {
      if (peer.clientId === this.#host.clientId) {
        if (!this.#self) this.#self = { clientId: peer.clientId, userId: peer.userId, name: peer.name, color: peer.color }
        continue
      }
      this.#update(peer)
    }
    this.#emit({ type: 'change' })
  }

  /** 확정 하나를 적용했다. before와 after는 확정 장면이다. */
  confirmed(confirm: Confirm, before: Scene, after: Scene): void {
    if (this.#closed) return
    if (confirm.opNo > 0) this.#confirmedOp.set(confirm.clientId, Math.max(confirm.opNo, this.#confirmedOp.get(confirm.clientId) ?? 0))
    const linger = this.#linger.get(confirm.clientId)
    let changed = false
    if (linger && confirm.opNo >= linger.opNo) {
      this.#dropLinger(confirm.clientId)
      changed = true
    }
    if (confirm.clientId !== this.#host.clientId) {
      const by = this.#peers.get(confirm.clientId)
      const name = by?.name ?? (this.#self?.userId === confirm.userId ? this.#self.name : null)
      changed = this.#checkRemoved(before, after, { clientId: confirm.clientId, userId: confirm.userId, name }) || changed
    }
    if (changed) this.#emit({ type: 'change' })
  }

  /** 확정 장면을 통째로 바꿨다(장면 전체를 받았거나 세대가 바뀌었다). before가 없으면 처음 받은 장면이다. */
  replaced(before: Scene | null, after: Scene): void {
    if (this.#closed || !before) return
    if (this.#checkRemoved(before, after, null)) this.#emit({ type: 'change' })
  }

  close(): void {
    this.disconnected()
    this.#closed = true
    this.#listeners.clear()
  }

  // ---------- 내부 ----------

  #remove(clientId: string) {
    this.#peers.delete(clientId)
    this.#dropLinger(clientId)
  }

  #update(peer: PresencePeer) {
    const before = this.#peers.get(peer.clientId)
    this.#peers.set(peer.clientId, peer)
    const now = peer.state
    if (now && now.moving.length > 0) {
      this.#dropLinger(peer.clientId)
      return
    }
    const was = before?.state?.moving ?? []
    const drop = now?.dropOpNo
    if (was.length === 0 || drop === undefined) {
      // 놓지 않고 그만뒀거나(취소) 끊겼다. 기다릴 확정이 없다.
      if (!now || drop === undefined) this.#dropLinger(peer.clientId)
      return
    }
    if ((this.#confirmedOp.get(peer.clientId) ?? 0) >= drop) return
    this.#dropLinger(peer.clientId)
    const timer = this.#host.clock.setTimeout(() => {
      if (this.#linger.get(peer.clientId)?.timer !== timer) return
      this.#linger.delete(peer.clientId)
      this.#emit({ type: 'change' })
    }, PRESENCE_LIMITS.lingerMs)
    this.#linger.set(peer.clientId, { bodies: was, opNo: drop, timer })
  }

  #dropLinger(clientId: string) {
    const linger = this.#linger.get(clientId)
    if (!linger) return
    this.#host.clock.clearTimeout(linger.timer)
    this.#linger.delete(clientId)
  }

  #checkRemoved(before: Scene, after: Scene, by: Extract<PresenceEvent, { type: 'removed' }>['by']): boolean {
    const gone = (kind: PresenceSelection['kind'], id: string) => !!findEntity(before, kind, id) && !findEntity(after, kind, id)
    const selection = this.#local.selection && gone(this.#local.selection.kind, this.#local.selection.id) ? this.#local.selection : null
    const moving = this.#local.moving.filter((b) => gone(b.kind, b.id))
    if (!selection && moving.length === 0) return false
    this.setLocal({ ...(selection && { selection: null }), ...(moving.length > 0 && { moving: [] }) })
    // 그만둔 끄기는 놓은 것이 아니다.
    this.#dropFrom = null
    this.#emit({ type: 'removed', selection, moving, by })
    return true
  }

  #schedule() {
    if (!this.#online || !this.#dirty || this.#timer !== null) return
    const clock = this.#host.clock
    // 바로 보내지 않고 다음 차례로 미룬다. 끄기를 끝내는 쪽이 묶음을 만드는 것이 같은 차례에 뒤따라오기 때문이다(dropOpNo).
    const wait = Math.max(0, this.#lastSent + PRESENCE_LIMITS.sendIntervalMs - clock.now())
    this.#timer = clock.setTimeout(() => {
      this.#timer = null
      this.#flush()
    }, wait)
  }

  #flush() {
    if (!this.#online || !this.#dirty || this.#closed) return
    this.#dirty = false
    this.#lastSent = this.#host.clock.now()
    let state = this.#local
    if (this.#dropFrom !== null) {
      const last = this.#host.nextOpNo() - 1
      if (last >= this.#dropFrom && state.moving.length === 0) state = { ...state, dropOpNo: last }
      this.#dropFrom = null
    }
    if (!this.#viewpointOk && state.viewpoint) {
      state = { ...state }
      delete state.viewpoint
    }
    const json = JSON.stringify(state)
    // 서버가 viewpoint를 모르면 시점만 바뀐 상태는 보낸 것과 같다. 빈도 한도를 쓰지 않게 보내지 않는다.
    if (json === this.#lastSentState) return
    this.#lastSentState = json
    this.#host.send({ type: 'presence', clientId: this.#host.clientId, state })
  }

  #emit(event: PresenceEvent) {
    for (const listener of [...this.#listeners]) {
      try {
        listener(event)
      } catch (error) {
        queueMicrotask(() => { throw error })
      }
    }
  }
}

/** 위치·눈높이는 mm 정수로, 방향·기울기는 0.1도로 줄인다. 방향은 0 이상 360 미만으로 맞춘다. */
function roundViewpoint(v: PresenceViewpoint): PresenceViewpoint {
  const tenth = (n: number) => Math.round(n * 10) / 10
  const heading = tenth(((v.heading % 360) + 360) % 360)
  return {
    levelId: v.levelId,
    position: { x: Math.round(v.position.x), y: Math.round(v.position.y) },
    eyeHeight: Math.round(v.eyeHeight),
    heading: heading >= 360 ? 0 : heading,
    pitch: Math.max(-90, Math.min(90, tenth(v.pitch))),
    mode: v.mode,
  }
}

function samePresence(a: PresenceState, b: PresenceState): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}
