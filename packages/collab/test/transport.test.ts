import { describe, expect, it } from 'vitest'
import { createWebSocketTransport, type ServerMessage } from '../src/index.ts'

class FakeSocket {
  readyState = 0
  sent: string[] = []
  closed: number | undefined
  onopen: ((e: unknown) => void) | null = null
  onmessage: ((e: { data: unknown }) => void) | null = null
  onclose: ((e: { code: number; reason: string }) => void) | null = null
  onerror: ((e: unknown) => void) | null = null
  send(data: string) { this.sent.push(data) }
  close(code?: number) { this.closed = code ?? 1005; this.readyState = 3 }
}

describe('WebSocket 연결', () => {
  const setup = () => {
    const sockets: FakeSocket[] = []
    const events: string[] = []
    const transport = createWebSocketTransport('wss://example.invalid/room', { createSocket: () => { const s = new FakeSocket(); sockets.push(s); return s } })
    const conn = transport({
      open: () => events.push('open'),
      message: (m: ServerMessage) => events.push(`message:${m.type}`),
      close: (info) => events.push(`close:${info.code ?? ''}:${info.reason ?? ''}`),
    })
    return { socket: sockets[0]!, events, conn }
  }

  it('JSON으로 주고받고, 열리기 전의 send는 버린다', () => {
    const { socket, events, conn } = setup()
    conn.send({ type: 'hello', protocol: 1, clientId: 'a', lastSeq: 0, epoch: 1 })
    expect(socket.sent).toEqual([])
    socket.readyState = 1
    socket.onopen!({})
    conn.send({ type: 'hello', protocol: 1, clientId: 'a', lastSeq: 0, epoch: 1 })
    expect(JSON.parse(socket.sent[0]!)).toMatchObject({ type: 'hello' })
    socket.onmessage!({ data: JSON.stringify({ type: 'closed', reason: 'RESTART' }) })
    socket.onclose!({ code: 1006, reason: '' })
    socket.onclose?.({ code: 1006, reason: '' })
    expect(events).toEqual(['open', 'message:closed', 'close:1006:'])
  })

  it('형식이 틀린 메시지를 받으면 닫고 한 번만 알린다', () => {
    const { socket, events } = setup()
    socket.readyState = 1
    socket.onopen!({})
    socket.onmessage!({ data: 'not json' })
    expect(socket.closed).toBe(4000)
    expect(events).toEqual(['open', 'close:4000:bad message'])
  })

  it('클라이언트가 닫으면 더는 알리지 않는다', () => {
    const { socket, events, conn } = setup()
    conn.close()
    expect(socket.closed).toBe(1000)
    expect(socket.onclose).toBeNull()
    expect(events).toEqual([])
  })
})
