import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import { DEFAULT_PORT } from '../src/link/protocol.ts'
import { AppLink, LINK_LIMITS, type LinkLimits } from './app-link.ts'
import { AGENT_LIMITS, createAgentHandler, type AgentLimits } from './mcp.ts'
import type { Store } from './store.ts'

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export const APP_ORIGINS = ['http://localhost:5304', 'http://127.0.0.1:5304']

export interface HttpLimits {
  /** 토큰을 보이지 않은 연결의 수와, 보일 때까지의 시간 */
  strangers: number
  strangerTime: number
  /** 함께 처리하는 에이전트의 요청 수 */
  answering: number
}
export const HTTP_LIMITS: HttpLimits = { strangers: 200, strangerTime: 5_000, answering: 64 }

export interface ProgramOptions {
  store: Store
  /** 터미널에 보여준다. 토큰과 앱의 자격은 넘기지 않는다. */
  log(text: string): void
  port?: number
  /** 붙을 수 있는 앱의 주소 */
  origins?: readonly string[]
  limits?: Partial<LinkLimits & AgentLimits & HttpLimits>
}

export interface Program {
  port: number
  /** 짝지은 앱이 없으면 짝짓기 코드를 보여준다. 안내 뒤에 나오도록 따로 부른다. */
  showCode(): void
  close(): Promise<void>
}

/** 주소를 연 뒤에 돌려준다. 이미 쓰는 포트면 EADDRINUSE로 실패한다. */
export async function startProgram({ store, log, port = DEFAULT_PORT, origins = APP_ORIGINS, limits = {} }: ProgramOptions): Promise<Program> {
  const link = new AppLink(store, { ...LINK_LIMITS, ...limits }, log)
  const agents = createAgentHandler((call, signal) => link.call(call, signal), { ...AGENT_LIMITS, ...limits }, (names) => { link.agents = names })

  const { strangers: maxStrangers, strangerTime, answering: maxAnswering } = { ...HTTP_LIMITS, ...limits }
  const sockets = new Set<Socket>()
  /** 아직 토큰을 보이지 않은 연결과 그 시한. 자리가 모자라면 이들끼리만 밀어내고, 확인된 에이전트와 앱의 연결은 건드리지 않는다. */
  const strangers = new Map<Socket, NodeJS.Timeout>()
  const trust = (socket: Socket) => {
    clearTimeout(strangers.get(socket))
    strangers.delete(socket)
  }
  const answering = new Set<Promise<void>>()

  let hosts: string[] = []
  /** 다른 이름으로 온 요청은 웹페이지가 제 도메인을 이 컴퓨터로 돌린 것(DNS rebinding)일 수 있다. */
  const isHost = ({ headers }: IncomingMessage) => hosts.includes(headers.host?.toLowerCase() ?? '')
  const pathOf = ({ url }: IncomingMessage) => url?.split('?', 1)[0]

  const server = createServer({ requestTimeout: 30_000, keepAliveTimeout: 60_000 }, (request, response) => {
    const refuse = (status: number, headers = {}) => response.writeHead(status, { 'Content-Length': 0, Connection: 'close', ...headers }).end()
    // 에이전트는 Origin을 보내지 않는다. 있으면 웹페이지가 보낸 것이다.
    if (!isHost(request) || request.headers.origin !== undefined) return refuse(403)
    if (pathOf(request) !== '/mcp') return refuse(404)
    if (!store.isToken(request.headers.authorization)) return refuse(401, { 'WWW-Authenticate': 'Bearer' })
    trust(request.socket)
    if (answering.size >= maxAnswering) return refuse(503)
    const answer = agents.handle(request as IncomingMessage & { method: string; url: string }, response).finally(() => answering.delete(answer))
    answering.add(answer)
  })
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.once('close', () => {
      sockets.delete(socket)
      trust(socket)
    })
    const [oldest] = strangers.keys()
    if (oldest && strangers.size >= maxStrangers) oldest.destroy()
    strangers.set(socket, setTimeout(() => socket.destroy(), strangerTime))
  })
  server.on('upgrade', (request, _, head) => {
    // 이 서버는 TCP만 듣는다.
    const stream = request.socket
    stream.on('error', () => stream.destroy())
    const isAllowed = isHost(request) && origins.includes(request.headers.origin ?? '')
    if (isAllowed && pathOf(request) === '/app') {
      // 여기서부터는 짝짓지 않은 앱의 수와 시한을 AppLink가 따로 센다.
      trust(stream)
      return link.accept(request, stream, head)
    }
    // 상대가 닫기를 기다리지 않는다.
    stream.once('finish', () => stream.destroy())
    stream.end(`HTTP/1.1 ${isAllowed ? '404 Not Found' : '403 Forbidden'}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
  })

  const close = async () => {
    const closed = server.listening ? new Promise<void>((resolve) => server.close(() => resolve())) : null
    link.close()
    // 기다리던 에이전트에게 결과를 알 수 없다는 답이 나간 뒤에 닫는다. 읽지 않는 상대를 끝없이 기다리지는 않는다.
    await Promise.race([Promise.allSettled([...answering]), wait(500)])
    await agents.close()
    await Promise.race([closed, wait(200)])
    // closeAllConnections는 WebSocket이 되려던 연결을 닫지 않는다.
    for (const socket of sockets) socket.destroy()
    await closed
  }
  try {
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve))
  } catch (error) {
    await close()
    throw error
  }
  const actual = (server.address() as AddressInfo).port
  hosts = [`127.0.0.1:${actual}`, `localhost:${actual}`]
  return { port: actual, showCode: () => link.start(), close }
}
