import type { ClientMessage, ServerMessage } from './protocol.ts'

/**
 * 연결 하나를 여는 함수. 실시간 클라이언트는 이것만 알고, WebSocket인지 시험용 가상 연결인지 모른다.
 *
 * 지킬 것:
 * - handlers는 함수가 돌아온 뒤에 부른다(같은 호출 안에서 부르지 않는다).
 * - 한 연결 안의 메시지는 보낸 순서대로 전한다. 잃으면 연결을 닫는다.
 * - close()를 부른 뒤에는 handlers를 부르지 않는다.
 */
export type Transport = (handlers: TransportHandlers) => Connection

export interface TransportHandlers {
  /** 연결되었다. 이제 send할 수 있다. */
  open(): void
  message(message: ServerMessage): void
  /** 연결이 끊겼거나 열지 못했다. 한 번만 부른다. */
  close(info: { code?: number; reason?: string }): void
}

export interface Connection {
  send(message: ClientMessage): void
  close(): void
}

interface SocketLike {
  readyState: number
  onopen: ((event: unknown) => void) | null
  onmessage: ((event: { data: unknown }) => void) | null
  onclose: ((event: { code: number; reason: string }) => void) | null
  onerror: ((event: unknown) => void) | null
  send(data: string): void
  close(code?: number, reason?: string): void
}

export interface WebSocketTransportOptions {
  /** 시험에서 바꿔 끼운다. 기본은 전역 WebSocket */
  createSocket?: (url: string) => SocketLike
}

const OPEN = 1

/**
 * 브라우저의 WebSocket으로 서버에 잇는다. 메시지는 JSON 한 개씩이다.
 * 서버가 보낸 것이 JSON이 아니거나 type이 없으면 연결을 닫는다. 클라이언트가 다시 연결해 처음부터 맞춘다.
 * 로그인 정보는 쿠키로 간다(계획 2.5). 주소에 토큰을 넣지 않는다.
 */
export function createWebSocketTransport(url: string, options: WebSocketTransportOptions = {}): Transport {
  const create = options.createSocket ?? ((u: string) => new WebSocket(u) as unknown as SocketLike)
  return (handlers) => {
    let closed = false
    const finish = (info: { code?: number; reason?: string }) => {
      if (closed) return
      closed = true
      socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null
      handlers.close(info)
    }
    const socket = create(url)
    socket.onopen = () => { if (!closed) handlers.open() }
    socket.onmessage = (event) => {
      if (closed) return
      let message: unknown
      try {
        message = typeof event.data === 'string' ? JSON.parse(event.data) : null
      } catch {
        message = null
      }
      if (!message || typeof message !== 'object' || typeof (message as { type?: unknown }).type !== 'string') {
        socket.close(4000, 'bad message')
        finish({ code: 4000, reason: 'bad message' })
        return
      }
      handlers.message(message as ServerMessage)
    }
    socket.onclose = (event) => finish({ code: event.code, reason: event.reason })
    // error 뒤에는 close가 따라온다. close가 오지 않는 구현에 대비해 여기서도 끝낸다.
    socket.onerror = () => {
      try { socket.close() } catch { /* 이미 닫혔다 */ }
      finish({ reason: 'error' })
    }
    return {
      send(message) {
        if (!closed && socket.readyState === OPEN) socket.send(JSON.stringify(message))
      },
      close() {
        if (closed) return
        closed = true
        socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null
        try { socket.close(1000) } catch { /* 이미 닫혔다 */ }
      },
    }
  }
}
