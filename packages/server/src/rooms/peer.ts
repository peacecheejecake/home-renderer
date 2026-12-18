import { parseClientMessage, type ClientMessage, type Closed } from '@home-renderer/collab'
import { WebSocket, type RawData } from 'ws'
import { CLOSE_FORBIDDEN, CLOSE_RESTART, type LiveContext } from '../live.ts'
import { TokenBucket, type RoomLimits } from './limits.ts'

/** closed 이유별 WebSocket 닫기 코드 */
const CLOSE_CODES: Record<Closed['reason'], number> = {
  FORBIDDEN: CLOSE_FORBIDDEN,
  RESTART: CLOSE_RESTART,
  // RFC 6455: 1008 정책 위반, 1002 규약 오류
  RATE: 1008,
  PROTOCOL: 1002,
  BRANCH_GONE: 4404,
}

/** 느린 연결을 끊을 때. closed 메시지 없이 끊으므로 클라이언트는 연결이 끊긴 것으로 보고 다시 연결한다. */
export const CLOSE_SLOW = 4408

export type PeerSink = (peer: Peer, message: ClientMessage) => void

/**
 * 방에 붙은 연결 하나. 받은 메시지의 크기·빈도를 제한하고 형식을 본 뒤 방(sink)에 넘긴다.
 * 방이 열리기 전에 온 메시지는 들고 있다가 방이 붙으면 순서대로 넘긴다.
 */
export class Peer {
  readonly socket: WebSocket
  readonly context: LiveContext
  /** hello로 정한 클라이언트 id. 이 연결의 submit은 이 id여야 한다. */
  clientId: string | null = null
  /** welcome을 보냈다. 이때부터 확정을 받는다. */
  ready = false
  /** 차례나 앞 번호를 기다리는 이 연결의 묶음 수 */
  queued = 0
  /** 이어받은 묶음만 보내는 연결(hello.passive). 접속 상태에 넣지 않는다. */
  passive = false
  #closed = false
  #sink: PeerSink | null = null
  readonly #early: ClientMessage[] = []
  readonly #limits: RoomLimits
  readonly #messages: TokenBucket
  readonly #bytes: TokenBucket
  readonly #hellos: TokenBucket
  readonly #presence: TokenBucket
  readonly #onClose = new Set<() => void>()

  constructor(socket: WebSocket, context: LiveContext, limits: RoomLimits) {
    this.socket = socket
    this.context = context
    this.#limits = limits
    this.#messages = new TokenBucket(limits.messagesPerSecond, limits.messageBurst)
    this.#bytes = new TokenBucket(limits.bytesPerSecond, limits.byteBurst)
    this.#hellos = new TokenBucket(limits.hellosPerSecond, limits.helloBurst)
    this.#presence = new TokenBucket(limits.presencePerSecond, limits.presenceBurst)
    socket.on('message', (data, isBinary) => this.#receive(data, isBinary))
    let alive = true
    socket.on('pong', () => { alive = true })
    const heartbeat = setInterval(() => {
      if (!alive) return this.socket.terminate()
      alive = false
      try {
        socket.ping()
      } catch {
        // 닫히는 중이면 close 처리가 정리한다.
      }
    }, limits.heartbeatMs)
    heartbeat.unref()
    this.#onClose.add(() => clearInterval(heartbeat))
    socket.once('close', () => this.#markClosed())
    socket.on('error', () => this.#markClosed())
  }

  /** 끊겼거나 닫는 중이다. 이 연결이 보낸 묶음은 더 처리하지 않는다(M3-7 기준 4). */
  get closed(): boolean {
    return this.#closed || this.socket.readyState !== WebSocket.OPEN
  }

  onClose(fn: () => void): void {
    if (this.#closed) fn()
    else this.#onClose.add(fn)
  }

  /** 방에 붙인다. 들고 있던 메시지를 넘긴다. */
  attach(sink: PeerSink): void {
    this.#sink = sink
    for (const message of this.#early.splice(0)) {
      if (this.closed) return
      sink(this, message)
    }
  }

  /** 미리 문자열로 만든 메시지를 보낸다. 상대가 받지 못해 쌓인 것이 한도를 넘으면 끊는다(M3-7 기준 6). */
  sendRaw(data: string): void {
    if (this.closed) return
    // 지금 보낼 것은 세지 않는다. 장면 전체처럼 큰 메시지 하나는 늘 보낼 수 있어야 한다.
    if (this.socket.bufferedAmount > this.#limits.maxBufferedBytes) {
      this.#markClosed()
      // close()는 쌓인 것 뒤에 닫기 프레임을 넣으므로 느린 상대에게는 바로 끊는다.
      this.socket.terminate()
      return
    }
    this.socket.send(data)
  }

  send(message: object): void {
    this.sendRaw(JSON.stringify(message))
  }

  /** closed 메시지를 보내고 닫는다. 닫기 응답이 없어도 1초 뒤에 끊는다. */
  close(reason: Closed['reason']): void {
    if (this.#closed) return
    if (this.socket.readyState === WebSocket.OPEN) {
      const message: Closed = { type: 'closed', reason }
      try {
        this.socket.send(JSON.stringify(message))
      } catch {
        // 닫히는 중이면 보내지 못해도 된다.
      }
      this.socket.close(CLOSE_CODES[reason], reason)
    }
    this.#markClosed()
    setTimeout(() => this.socket.terminate(), 1000).unref()
  }

  #markClosed() {
    if (this.#closed) return
    this.#closed = true
    this.#early.length = 0
    for (const fn of this.#onClose) fn()
    this.#onClose.clear()
  }

  #receive(data: RawData, isBinary: boolean) {
    if (this.closed) return
    const size = Array.isArray(data) ? data.reduce((sum, b) => sum + b.length, 0) : (data as Buffer | ArrayBuffer).byteLength
    if (!this.#bytes.take(size)) return this.close('RATE')
    let parsed: unknown = null
    if (!isBinary) {
      try {
        parsed = JSON.parse(String(data))
      } catch {
        // 아래에서 버린다.
      }
    }
    // 접속 상태(M3-9)는 따로 센다. 넘으면 닫지 않고 버린다. 커서가 잦아도 장면 변경의 몫을 쓰지 않게 하기 위해서다.
    if ((parsed as { type?: unknown } | null)?.type === 'presence') {
      if (size > this.#limits.presenceMaxBytes || !this.#presence.take()) return
    } else if (!this.#messages.take()) {
      return this.close('RATE')
    }
    // 겉 형식이 틀린 메시지는 버린다(protocol.ts). 묶음 id를 알 수 없어 거절을 돌려줄 수도 없다.
    const message = parseClientMessage(parsed)
    if (!message) return
    if (message.type === 'presence') {
      // hello 전이거나 다른 탭의 id면 버린다. 방에 붙기 전의 것도 들고 있지 않는다(다음 것이 곧 온다).
      if (message.clientId !== this.clientId || this.passive || !this.#sink) return
      this.#sink(this, message)
      return
    }
    if (message.type === 'hello') {
      if (!this.#hellos.take()) return this.close('RATE')
      // 한 연결은 한 탭이다. 다른 id의 hello는 버린다.
      if (this.clientId !== null && this.clientId !== message.clientId) return
      this.clientId = message.clientId
    } else {
      if (message.clientId !== this.clientId) return
      if (this.queued >= this.#limits.maxQueuedPerConnection) return this.close('RATE')
      this.queued += 1
    }
    if (this.#sink) this.#sink(this, message)
    else this.#early.push(message)
  }
}
