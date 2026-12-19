// 상품 주소 가져오기 시험의 도구. 실제 인터넷에 나가지 않는다.
// - 소켓 연결은 이 기기(루프백)로만 허용하고, 다른 곳으로 가려 하면 막고 기록해 그 시험을 실패시킨다.
// - 시스템 이름 풀기도 막는다. 시험은 가짜 해석기(fakeDns)만 쓴다.
// - 가짜 쇼핑몰은 이 기기의 http(s) 서버이고, 페처의 dial로 '검사를 통과한 바깥 주소'를 이 서버로 돌린다.
import dns from 'node:dns'
import { syncBuiltinESMExports } from 'node:module'
import net from 'node:net'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { afterEach, beforeEach, expect } from 'vitest'
import { createSafeFetcher, type Resolver, type SafeFetcher, type SafeFetcherOptions } from '../../src/fetch/fetcher.ts'

export const outsideAttempts: string[] = []
const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost', '::ffff:127.0.0.1'])

const originalConnect = net.Socket.prototype.connect
net.Socket.prototype.connect = function guardedConnect(this: net.Socket, ...args: unknown[]) {
  const first = (Array.isArray(args[0]) ? args[0][0] : args[0]) as { host?: string; port?: number; path?: string } | number | string
  let host: string | undefined
  if (typeof first === 'object' && first !== null) host = first.path ? 'unix' : first.host ?? 'localhost'
  else if (typeof first === 'number') host = typeof args[1] === 'string' ? args[1] : 'localhost'
  else host = 'unix'
  if (host !== 'unix' && !LOOPBACK.has(host)) {
    outsideAttempts.push(`socket ${host}`)
    throw new Error(`시험 중 바깥 연결이 막혔다: ${host}`)
  }
  return (originalConnect as (...a: unknown[]) => net.Socket).apply(this, args)
} as typeof originalConnect

const blockedLookup = ((hostname: string) => {
  outsideAttempts.push(`dns ${hostname}`)
  throw new Error(`시험 중 이름 풀기가 막혔다: ${hostname}`)
}) as never
dns.promises.lookup = blockedLookup
syncBuiltinESMExports()

beforeEach(() => {
  outsideAttempts.length = 0
})
afterEach(() => {
  expect(outsideAttempts, '시험 중 바깥 요청이 있었다').toEqual([])
})

/** 바깥 주소처럼 쓸 수 있는 주소(문서용 대역은 막히므로 실제 공인 대역의 주소를 쓴다. 연결은 dial이 이 기기로 돌린다). */
export const PUBLIC_V4 = '93.184.215.14'
export const PUBLIC_V4_B = '151.101.1.1'
export const PUBLIC_V6 = '2606:4700::6810:84e5'

/** 이름 → 답. 함수면 부를 때마다 계산한다(재바인딩 흉내). 부른 이름을 기록한다. */
export function fakeDns(table: Record<string, string[] | (() => string[])>): Resolver & { calls: string[] } {
  const calls: string[] = []
  const resolve: Resolver = async (hostname: string) => {
    calls.push(hostname)
    const entry = table[hostname.toLowerCase()]
    if (entry === undefined) throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' })
    const list = typeof entry === 'function' ? entry() : entry
    return list.map((address) => ({ address, family: net.isIPv6(address) ? 6 : 4 }))
  }
  return Object.assign(resolve, { calls })
}

export interface SeenRequest {
  host: string
  path: string
  headers: IncomingMessage['headers']
}

export type Handler = (req: IncomingMessage, res: ServerResponse) => void

/** 가짜 쇼핑몰. Host 머리글과 경로로 처리기를 고른다. 없으면 404 */
export interface FakeShop {
  server: Server
  port: number
  requests: SeenRequest[]
  routes: Map<string, Handler>
  /** `host path` → 처리기 */
  on(host: string, path: string, handler: Handler): void
  close(): Promise<void>
}

export async function startShop(): Promise<FakeShop> {
  const requests: SeenRequest[] = []
  const routes = new Map<string, Handler>()
  const server = createServer((req, res) => {
    const host = String(req.headers.host ?? '')
    const path = req.url ?? '/'
    requests.push({ host, path, headers: req.headers })
    const handler = routes.get(`${host} ${path}`) ?? routes.get(`${host} *`)
    if (handler) return handler(req, res)
    res.writeHead(404, { 'content-type': 'text/plain' })
    res.end('없음')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as net.AddressInfo).port
  return {
    server, port, requests, routes,
    on(host, path, handler) {
      routes.set(`${host} ${path}`, handler)
    },
    async close() {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

export const html = (body: string, status = 200, headers: Record<string, string> = {}): Handler => (_req, res) => {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', ...headers })
  res.end(body)
}
export const text = (body: string | Buffer, type = 'text/plain', status = 200): Handler => (_req, res) => {
  res.writeHead(status, { 'content-type': type })
  res.end(body)
}
export const redirect = (location: string, status = 302): Handler => (_req, res) => {
  res.writeHead(status, { location })
  res.end()
}

export interface Dialed {
  address: string
  port: number
  hostname: string
}

/** 검사를 통과한 주소를 가짜 쇼핑몰로 돌리는 페처. dials에 검사를 통과한 주소가 남는다. */
export function shopFetcher(shop: { port: number }, resolve: Resolver, extra: Partial<SafeFetcherOptions> = {}): SafeFetcher & { dials: Dialed[] } {
  const dials: Dialed[] = []
  const fetcher = createSafeFetcher({
    resolve,
    dial: (target) => {
      dials.push(target)
      return { host: '127.0.0.1', port: shop.port }
    },
    ...extra,
  }) as SafeFetcher & { dials: Dialed[] }
  fetcher.dials = dials
  return fetcher
}

/** 로봇 규칙이 없는 쇼핑몰(robots.txt 404) */
export const SHOP_HOST = 'shop.example'
