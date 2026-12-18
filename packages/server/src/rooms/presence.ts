import {
  pickPresenceColor, type PresenceIdentity, type PresenceMessage, type PresencePeer, type PresenceState,
} from '@home-renderer/collab'
import type { RoomLimits } from './limits.ts'
import type { Peer } from './peer.ts'

/**
 * 방 하나의 접속 상태(M3-9, collab의 presence.ts). 저장하지 않고 메모리에서 중계만 한다(기준 5).
 *
 * - 장면 변경의 줄(Room의 #enqueue)을 거치지 않는다. 받은 상태는 연결마다 마지막 것만 두고, presenceFlushMs마다
 *   바뀐 것을 한 메시지로 만들어 한 번에 보낸다. 그래서 탭이 아무리 자주 보내도 방의 전달 빈도와 계산은 같다.
 * - 보내지 못하고 쌓인 것이 presenceMaxBuffered를 넘은 연결은 건너뛴다. 확정과 tick은 그대로 가므로 장면 변경이
 *   커서에 밀리지 않는다. 건너뛴 연결에는 쌓인 것이 빠진 뒤에 전체를 다시 보낸다.
 * - 이름과 색은 연결의 사용자 id로 정한다. 같은 사용자의 탭은 색이 같고, 다른 사용자와는 될 수 있으면 다르다.
 * - 같은 clientId로 다시 연결하면(이전 연결의 끊김을 아직 모른다) 새 연결이 그 자리를 갖고, 이전 연결이 끊겨도 알리지 않는다.
 */
export class RoomPresence {
  readonly #limits: RoomLimits
  readonly #entries = new Map<string, { peer: Peer; info: PresencePeer }>()
  readonly #dirty = new Set<string>()
  readonly #gone = new Set<string>()
  /** 건너뛰어 전체를 다시 받아야 하는 연결 */
  readonly #stale = new Set<Peer>()
  /** 이름을 찾는 동안(join 전에) 받은 상태. join할 때 쓴다. 탭은 welcome 직후에 한 번만 보낼 수 있어서다. */
  readonly #early = new WeakMap<Peer, PresenceState | null>()
  #timer: NodeJS.Timeout | null = null
  #stopped = false

  constructor(limits: RoomLimits) {
    this.#limits = limits
  }

  /** 접속 상태가 있는 연결 수(시험용) */
  get size(): number {
    return this.#entries.size
  }

  /** welcome을 보낸 연결을 넣는다. 그 연결에는 전체를, 다른 연결에는 새 접속자를 알린다. */
  join(peer: Peer, name: string | null): void {
    if (this.#stopped || peer.closed || peer.clientId === null) return
    const clientId = peer.clientId
    const userId = peer.context.userId
    let color: string | null = null
    const used = new Set<string>()
    for (const { info } of this.#entries.values()) {
      if (info.clientId === clientId) continue
      if (info.userId === userId) color = info.color
      used.add(info.color)
    }
    const previous = this.#entries.get(clientId)
    // 같은 연결이 hello를 다시 보냈으면 상태를 이어 간다.
    const state = previous?.peer === peer ? previous.info.state : this.#early.get(peer) ?? null
    this.#early.delete(peer)
    const info: PresencePeer = { clientId, userId, name, color: color ?? pickPresenceColor(userId, used), state }
    this.#entries.set(clientId, { peer, info })
    this.#gone.delete(clientId)
    this.#sendFull(peer)
    this.#mark(clientId)
  }

  /** 연결이 보낸 상태. 그 연결이 지금 그 clientId의 자리를 가진 경우만 받는다. */
  update(peer: Peer, state: PresenceState | null): void {
    const entry = peer.clientId === null ? undefined : this.#entries.get(peer.clientId)
    if (this.#stopped) return
    if (!entry) {
      if (!peer.passive) this.#early.set(peer, state)
      return
    }
    if (entry.peer !== peer) return
    entry.info = { ...entry.info, state }
    this.#mark(entry.info.clientId)
  }

  /** 연결이 끊겼다. */
  leave(peer: Peer): void {
    this.#stale.delete(peer)
    const clientId = peer.clientId
    if (clientId === null) return
    const entry = this.#entries.get(clientId)
    if (!entry || entry.peer !== peer) return
    this.#entries.delete(clientId)
    this.#dirty.delete(clientId)
    this.#gone.add(clientId)
    this.#schedule()
  }

  stop(): void {
    this.#stopped = true
    if (this.#timer) clearTimeout(this.#timer)
    this.#timer = null
    this.#entries.clear()
  }

  #mark(clientId: string) {
    this.#dirty.add(clientId)
    this.#schedule()
  }

  #schedule() {
    if (this.#timer || this.#stopped) return
    this.#timer = setTimeout(() => {
      this.#timer = null
      this.#flush()
    }, this.#limits.presenceFlushMs)
    this.#timer.unref()
  }

  #flush() {
    if (this.#stopped) return
    const peers: PresencePeer[] = []
    for (const clientId of this.#dirty) {
      const entry = this.#entries.get(clientId)
      if (entry) peers.push(entry.info)
    }
    const gone = [...this.#gone]
    this.#dirty.clear()
    this.#gone.clear()
    const changed = peers.length > 0 || gone.length > 0
    const data = changed ? JSON.stringify({ type: 'presence', peers, gone } satisfies PresenceMessage) : null
    for (const { peer } of this.#entries.values()) {
      if (peer.closed) continue
      if (peer.socket.bufferedAmount > this.#limits.presenceMaxBuffered) {
        // 장면 변경이 먼저 빠지게 건너뛴다. 이번 것을 잃으므로 나중에 전체를 보낸다.
        if (changed) this.#stale.add(peer)
        continue
      }
      if (this.#stale.has(peer)) {
        this.#stale.delete(peer)
        this.#sendFull(peer)
      } else if (data) {
        peer.sendRaw(data)
      }
    }
    // 건너뛴 연결이 남았으면 쌓인 것이 빠졌는지 다음 차례에 다시 본다.
    if (this.#stale.size > 0) this.#schedule()
  }

  #sendFull(peer: Peer) {
    const self = this.#entries.get(peer.clientId ?? '')
    if (!self || self.peer !== peer) return
    const { state: _, ...identity } = self.info
    const message: PresenceMessage = {
      type: 'presence', full: true, self: identity satisfies PresenceIdentity, peers: [...this.#entries.values()].map((e) => e.info), gone: [],
    }
    peer.send(message)
  }
}
