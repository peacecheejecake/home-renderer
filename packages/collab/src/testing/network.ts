import type { Clock } from '../clock.ts'
import type { ClientMessage, ServerMessage } from '../protocol.ts'
import type { Transport } from '../transport.ts'
import type { RoomLink } from './fake-room.ts'

/** 시험에서 방 자리에 끼우는 것. FakeRoom이나 실제 방(M3-7)을 이 모양으로 감싼다. */
export interface RoomEndpoint {
  connect(send: (message: ServerMessage) => void, options?: { userId?: string }): RoomLink
}

/** 가상 시간. 같은 시각의 일은 예약한 순서대로 한다. */
export class VirtualClock implements Clock {
  #now = 0
  #order = 0
  #nextId = 1
  readonly #queue: { at: number; order: number; id: number; run: () => void }[] = []

  now() { return this.#now }

  setTimeout(run: () => void, ms: number): unknown {
    const id = this.#nextId++
    this.#queue.push({ at: this.#now + Math.max(0, ms), order: this.#order++, id, run })
    return id
  }

  clearTimeout(handle: unknown) {
    const i = this.#queue.findIndex((t) => t.id === handle)
    if (i >= 0) this.#queue.splice(i, 1)
  }

  get pending() { return this.#queue.length }

  /**
   * ms만큼 시간을 보내며 그사이 예약된 일을 한다. 일 하나마다 마이크로태스크를 비워,
   * 클라이언트가 Promise로 미룬 일이 다음 일보다 먼저 끝나게 한다.
   */
  async advance(ms: number) {
    const until = this.#now + ms
    for (;;) {
      let best = -1
      for (let i = 0; i < this.#queue.length; i++) {
        const t = this.#queue[i]!
        if (t.at > until) continue
        if (best < 0 || t.at < this.#queue[best]!.at || (t.at === this.#queue[best]!.at && t.order < this.#queue[best]!.order)) best = i
      }
      if (best < 0) break
      const [task] = this.#queue.splice(best, 1)
      this.#now = Math.max(this.#now, task!.at)
      task!.run()
      await null
      await null
    }
    this.#now = until
  }
}

export interface Endpoint {
  /** false면 이 탭은 연결하지 못하고, 열린 연결은 끊긴다. */
  online: boolean
  /** 로그인한 사용자(방이 연결에서 아는 값). 없으면 방의 기본값 */
  userId?: string
}

export interface VirtualNetOptions {
  /** 메시지 하나의 지연(ms). 한 연결 안에서는 순서가 바뀌지 않는다. */
  delay?: () => number
  /** 서버가 끊김을 알기까지의 지연. 그동안 이미 보낸 메시지는 서버에 닿는다. */
  serverNoticeDelay?: () => number
  /** true를 돌려준 서버 메시지는 연결을 끊지 않고 잃는다(규약 위반 흉내, gapTimeout 시험). */
  dropServerMessage?: (message: ServerMessage) => boolean
}

interface Link {
  endpoint: Endpoint
  alive: boolean
  /** 클라이언트 쪽 close를 이미 알렸다 */
  clientClosed: boolean
  toServerAt: number
  toClientAt: number
  room: RoomLink | null
  closeClient: () => void
}

/**
 * 가상 네트워크. 연결마다 양방향 순서를 지키는 지연 통로를 두고, 끊김과 서버 재시작을 흉내 낸다.
 * 클라이언트에는 transport(endpoint)를 준다.
 */
export class VirtualNet {
  readonly #clock: VirtualClock
  readonly #room: () => RoomEndpoint
  readonly #delay: () => number
  readonly #notice: () => number
  readonly #drop: ((message: ServerMessage) => boolean) | undefined
  readonly #links = new Set<Link>()

  constructor(clock: VirtualClock, room: () => RoomEndpoint, options: VirtualNetOptions = {}) {
    this.#clock = clock
    this.#room = room
    this.#delay = options.delay ?? (() => 5)
    this.#notice = options.serverNoticeDelay ?? (() => 0)
    this.#drop = options.dropServerMessage
  }

  transport(endpoint: Endpoint): Transport {
    return (handlers) => {
      const link: Link = {
        endpoint, alive: true, clientClosed: false, toServerAt: 0, toClientAt: 0, room: null,
        closeClient: () => {
          if (link.clientClosed) return
          link.clientClosed = true
          link.alive = false
          handlers.close({ reason: 'network' })
        },
      }
      this.#links.add(link)
      const at = (last: number) => Math.max(last, this.#clock.now() + this.#delay())
      if (!endpoint.online) {
        this.#clock.setTimeout(() => { this.#links.delete(link); link.closeClient() }, this.#delay())
      } else {
        link.toClientAt = at(0)
        this.#clock.setTimeout(() => {
          if (!link.alive) return
          link.room = this.#room().connect((message) => {
            if (!link.alive || this.#drop?.(message)) return
            link.toClientAt = at(link.toClientAt)
            this.#clock.setTimeout(() => { if (link.alive) handlers.message(structuredClone(message)) }, link.toClientAt - this.#clock.now())
          }, endpoint.userId !== undefined ? { userId: endpoint.userId } : {})
          handlers.open()
        }, link.toClientAt - this.#clock.now())
      }
      return {
        send: (message: ClientMessage) => {
          if (!link.alive) return
          const copy = structuredClone(message)
          link.toServerAt = at(link.toServerAt)
          // 연결이 끊긴 뒤에도 이미 보낸 것은 서버에 닿을 수 있다(서버가 끊김을 늦게 안다).
          this.#clock.setTimeout(() => link.room?.receive(copy), link.toServerAt - this.#clock.now())
        },
        close: () => {
          if (link.clientClosed) return
          link.clientClosed = true
          link.alive = false
          this.#serverForget(link)
        },
      }
    }
  }

  #serverForget(link: Link) {
    this.#links.delete(link)
    const wait = Math.max(link.toServerAt - this.#clock.now(), 0) + this.#notice()
    this.#clock.setTimeout(() => { link.room?.close(); link.room = null }, wait)
  }

  /** 이 끝점의 연결을 모두 끊는다(네트워크가 끊긴 탭). */
  cut(endpoint: Endpoint) {
    for (const link of [...this.#links]) {
      if (link.endpoint !== endpoint) continue
      link.alive = false
      this.#serverForget(link)
      this.#clock.setTimeout(() => link.closeClient(), this.#delay())
    }
  }

  /** 서버가 재시작했다. 모든 연결이 끊긴다. room 쪽 상태는 부르는 쪽이 바꾼다. */
  dropAll() {
    for (const link of [...this.#links]) {
      link.alive = false
      link.room = null
      this.#links.delete(link)
      this.#clock.setTimeout(() => link.closeClient(), this.#delay())
    }
  }
}
