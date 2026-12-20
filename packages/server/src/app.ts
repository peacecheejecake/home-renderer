import type { Closed } from '@home-renderer/collab'
import { allows } from '@home-renderer/sharing'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'
import { WebSocketServer } from 'ws'
import { ANONYMOUS, authorize, resolveRole, type Principal } from './access.ts'
import type { LoginProvider } from './auth/provider.ts'
import type { ServerConfig } from './config.ts'
import { clientAddress, fromThisMachine, parseCookies, RateLimiter, readForm, readJson, type TrustProxy } from './http/io.ts'
import { checkAccess, HttpError, Router, type LiveRoute, type Reply, type RequestContext, type Route } from './http/router.ts'
import { CLOSE_FORBIDDEN, LiveConnections, type LiveContext, type LiveHandler } from './live.ts'
import { APP_LOGIN_PATHS, appLoginRoutes } from './routes/app-login.ts'
import { authRoutes } from './routes/auth.ts'
import { cookieNames, type AppDeps } from './routes/deps.ts'
import { accountRoutes } from './routes/spaces.ts'
import { sessionRoutes } from './routes/session.ts'
import type { ServerStore, Session, SessionKind, User } from './store.ts'
import type { SharingHooks } from './sharing/hooks.ts'
import { hashToken } from './tokens.ts'

/** 실시간 편집 경로(M3-7이 방을 붙인다). 읽기 권한자는 열 수 없다(계획 2.5: 읽기 링크는 실시간 연결을 열지 않는다). */
export const LIVE_ROUTES: readonly LiveRoute[] = [
  { path: '/api/spaces/:spaceId/branches/:branchId/live', access: { kind: 'space', action: 'edit' } },
]

/**
 * 웹뷰 앱(M5-13)의 WebSocket 하위 프로토콜. 브라우저 WebSocket은 Authorization 머리글을 붙일 수 없어서 앱은
 * `[LIVE_PROTOCOL, LIVE_TOKEN_PREFIX + 토큰]`을 하위 프로토콜로 보낸다. 서버는 LIVE_PROTOCOL만 골라 돌려주고 토큰은 되돌려 보내지 않는다.
 * 토큰을 주소(쿼리)에 싣지 않기 위해서다(계획 2.9).
 */
export const LIVE_PROTOCOL = 'home-renderer'
export const LIVE_TOKEN_PREFIX = 'home-renderer.token.'

/** 웹뷰 앱의 요청이 보낼 수 있는 머리글과 메서드(CORS 예비 요청의 답) */
const CORS_ALLOW_HEADERS = 'authorization, content-type, x-image-sha256'
const CORS_ALLOW_METHODS = 'GET, POST, PATCH, DELETE'

export type ServerLog = (event: string, detail?: Record<string, unknown>) => void

export interface ServerOptions {
  config: ServerConfig
  store: ServerStore
  provider: LoginProvider
  /** 실시간 방(M3-7). 없으면 권한을 확인한 뒤 503으로 거절한다. */
  live?: LiveHandler
  /** 뒤 task가 더하는 WebSocket 경로와 처리기(M3-12 메모 알림). 등록할 때 권한 선언을 확인한다. */
  liveRoutes?: readonly { route: LiveRoute; handler: LiveHandler }[]
  /** 공유 링크(M3-11). 요청마다 공유 쿠키의 읽기 링크를 principal에 붙이고, 구성원 내보내기를 회수로 기록한다. */
  sharing?: SharingHooks
  /** 뒤 task가 더하는 경로. 등록할 때 권한 선언을 확인한다. */
  routes?: (deps: AppDeps) => Route[]
  /**
   * 쿠키와 Origin 검사를 거치지 않고 스스로 인증하는 경로(M3-16 서버 MCP: Bearer 토큰). 경로가 정확히 같을 때만 넘긴다.
   * 처리기는 요청마다 스스로 권한을 확인해야 한다.
   */
  raw?: readonly { path: string; handle(req: IncomingMessage, res: ServerResponse): Promise<void> }[]
  now?: () => number
  /** 기록. 토큰, 코드, 쿠키, 주소의 쿼리는 넘기지 않는다. */
  log?: ServerLog
  /** WebSocket 메시지 하나의 최대 크기(byte) */
  liveMaxPayload?: number
  /** 로그인 시작·콜백의 주소별 제한(1분에 몇 번) */
  loginRatePerMinute?: number
  /** /api/health에 덧붙일 것(M3-17: 실행 중인 release id와 운영 알림 코드). 비밀값을 넣지 않는다. */
  health?: () => Record<string, unknown>
}

export interface ServerApp {
  readonly server: Server
  readonly routes: readonly Route[]
  readonly liveRoutes: readonly LiveRoute[]
  readonly connections: LiveConnections
  readonly deps: AppDeps
  listen(port?: number, host?: string): Promise<AddressInfo>
  close(): Promise<void>
}

const BASE_SECURITY_HEADERS: Record<string, string> = {
  // 응답에는 개인 정보와 공간 내용이 있어 어떤 캐시에도 남기지 않는다.
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  // 링크 토큰(M3-11)이 다른 사이트로 새지 않게 한다.
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
}

/** 앞단 프록시가 붙인 원래 요청의 scheme. 여러 값이면 마지막(가장 가까운 프록시가 붙인 것)을 쓴다. */
function forwardedProto(req: IncomingMessage): string | null {
  const value = req.headers['x-forwarded-proto']
  const last = (Array.isArray(value) ? value.join(',') : value ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean).at(-1)
  return last ?? null
}

/** Cloudflare가 붙이는 CF-Visitor({"scheme":"https"})의 scheme. Cloudflare는 바깥에서 온 CF- 머리글을 덮어쓴다. */
function cloudflareScheme(req: IncomingMessage): string | null {
  const value = req.headers['cf-visitor']
  if (typeof value !== 'string') return null
  try {
    const scheme = (JSON.parse(value) as { scheme?: unknown }).scheme
    return typeof scheme === 'string' ? scheme.toLowerCase() : null
  } catch {
    return null
  }
}

/**
 * 운영에서 HTTPS로 온 요청인지(M3-17 기준 5). 서버는 HTTP로 듣고 앞단(Caddy, cloudflared)이 TLS를 끝내므로
 * 앞단이 알려 준 scheme으로 판단한다. 그 머리글은 요청한 쪽이 직접 적을 수도 있어 HOME_RENDERER_TRUST_PROXY로
 * 앞단을 믿는다고 했을 때만 본다(1~10이면 X-Forwarded-Proto, cloudflare면 CF-Visitor).
 * 믿을 머리글이 없으면 이 기기 안에서 연결한 요청(배포의 건강 확인, 같은 기기의 앞단)만 받는다.
 */
export function viaHttps(req: IncomingMessage, trustProxy: TrustProxy): boolean {
  const scheme = trustProxy === 'cloudflare' ? cloudflareScheme(req)
    : trustProxy !== false ? forwardedProto(req)
    : null
  if (scheme !== null) return scheme === 'https'
  return fromThisMachine(req)
}

/**
 * 서버를 조립한다. 모든 HTTP 경로와 WebSocket 경로는 권한 선언을 거쳐야 등록되고,
 * 요청마다 Origin(쓰기·WebSocket), 세션, 권한 함수(authorize)를 차례로 확인한다.
 */
export function createServerApp(options: ServerOptions): ServerApp {
  const { config, store, provider } = options
  const httpsOnly = config.env === 'production'
  // 브라우저가 이 주소를 앞으로 HTTPS로만 열게 한다. 하위 도메인은 사용자의 다른 서비스일 수 있어 넣지 않는다.
  const SECURITY_HEADERS: Record<string, string> = httpsOnly
    ? { ...BASE_SECURITY_HEADERS, 'strict-transport-security': 'max-age=31536000' }
    : BASE_SECURITY_HEADERS
  if (provider.kind === 'fake' && (config.env === 'production' || config.login.provider !== 'fake')) {
    throw new Error('운영 설정에서는 가짜 로그인을 켤 수 없다')
  }
  if (config.env === 'production' && !config.secureCookies) throw new Error('운영에서는 Secure 쿠키만 쓴다')
  const now = options.now ?? Date.now
  const log: ServerLog = options.log ?? (() => {})
  const connections = new LiveConnections()
  const deps: AppDeps = {
    config, store, provider, connections, now, cookies: cookieNames(config.secureCookies),
    ...(options.sharing ? { sharing: options.sharing } : {}),
    ...(options.health ? { health: options.health } : {}),
  }
  const allowedOrigins = new Set(config.allowedOrigins)
  const webviewOrigins = new Set(config.webviewOrigins)
  const loginLimiter = new RateLimiter(options.loginRatePerMinute ?? 30, 60_000, now)

  const router = new Router<Route>((r) => `${r.method} ${r.path}`)
  for (const route of [...authRoutes(deps, log), ...appLoginRoutes(deps, log), ...accountRoutes(deps), ...sessionRoutes(), ...(options.routes?.(deps) ?? [])]) {
    checkAccess(route.path, route.access)
    router.add(route)
  }
  const liveRouter = new Router<LiveRoute>((r) => r.path)
  const liveHandlers = new Map<LiveRoute, LiveHandler | undefined>()
  for (const { route, handler } of [
    ...LIVE_ROUTES.map((route) => ({ route, handler: options.live })), ...(options.liveRoutes ?? []),
  ]) {
    checkAccess(route.path, route.access)
    liveRouter.add(route)
    liveHandlers.set(route, handler)
  }

  const originAllowed = (req: IncomingMessage) => {
    const value = req.headers.origin
    return typeof value === 'string' && allowedOrigins.has(value)
  }

  /**
   * 웹뷰 앱의 출처에서 온 요청이면 그 출처. 이 요청은 쿠키(세션, 공유 링크)를 보지 않고 앱 세션 토큰으로만 인증한다.
   * capacitor://localhost, https://localhost 같은 출처는 이 앱만의 것이 아니라 같은 껍데기를 쓰는 모든 앱이 같은 값을 낸다.
   * 그래서 출처만으로는 아무것도 열어 주지 않고, 그 출처에 쿠키를 쓰게 하지도 않는다(CORS에 자격 증명을 허용하지 않음).
   */
  const webviewOf = (req: IncomingMessage): string | null => {
    const value = req.headers.origin
    return typeof value === 'string' && webviewOrigins.has(value) ? value : null
  }

  type Authenticated = {
    principal: Principal; session: Session | null; user: User | null; tokenHash: string | null; kind: SessionKind | null
  }
  const NOBODY: Authenticated = { principal: ANONYMOUS, session: null, user: null, tokenHash: null, kind: null }

  /** 세션 쿠키로 사람을, 공유 쿠키로 읽기 링크를 정한다. */
  async function authenticate(req: IncomingMessage): Promise<Authenticated> {
    const auth = await authenticateSession(parseCookies(req.headers.cookie).get(deps.cookies.session), 'web')
    if (!options.sharing) return auth
    const links = await options.sharing.passes(parseCookies(req.headers.cookie).get(deps.cookies.share), clientAddress(req, config.trustProxy))
    return links.length === 0 ? auth : { ...auth, principal: { ...auth.principal, links } }
  }

  /**
   * 세션 값 하나로 사람을 정한다. web은 쿠키 값, app은 앱 세션 토큰이며 서로의 값으로는 찾지 못한다.
   * 두 경우 모두 같은 principal을 만들므로 그 뒤의 권한 함수(authorize), 다시 확인, 연결 닫기가 똑같이 걸린다.
   */
  async function authenticateSession(token: string | undefined, kind: SessionKind): Promise<Authenticated> {
    if (!token || token.length > 200) return NOBODY
    const tokenHash = hashToken(token)
    const session = await store.findSession(tokenHash, now(), kind)
    const user = session ? await store.getUser(session.userId) : null
    if (!session || !user || user.deletedAt !== null) return NOBODY
    return { principal: { kind: 'user', userId: user.id, sessionId: session.id }, session, user, tokenHash, kind }
  }

  /** Authorization: Bearer <앱 세션 토큰>. 머리글이 없거나 형식이 틀리면 undefined */
  const bearerOf = (req: IncomingMessage): string | undefined =>
    /^Bearer ([A-Za-z0-9_-]{1,200})$/.exec(req.headers.authorization ?? '')?.[1]

  /** 웹뷰 앱 WebSocket의 하위 프로토콜에 실린 토큰 */
  const protocolTokenOf = (req: IncomingMessage): string | undefined => {
    const offered = String(req.headers['sec-websocket-protocol'] ?? '').split(',').map((s) => s.trim())
    const found = offered.filter((p) => p.startsWith(LIVE_TOKEN_PREFIX))
    return found.length === 1 ? found[0]!.slice(LIVE_TOKEN_PREFIX.length) : undefined
  }

  /** 웹뷰 앱 출처에 주는 CORS 머리글. 자격 증명(쿠키)은 허용하지 않는다. */
  const corsHeaders = (webview: string | null): Record<string, string> =>
    webview === null ? {} : { 'access-control-allow-origin': webview, vary: 'Origin' }

  function send(res: ServerResponse, reply: Reply, cors: Record<string, string> = {}) {
    const headers: Record<string, string | string[]> = { ...SECURITY_HEADERS, ...cors, ...reply.headers }
    if (reply.cookies?.length) headers['set-cookie'] = reply.cookies
    let body: string | Uint8Array | undefined
    if (reply.redirect !== undefined) {
      headers.location = reply.redirect
    } else if (reply.html !== undefined) {
      headers['content-type'] = 'text/html; charset=utf-8'
      headers['content-security-policy'] ??= "default-src 'none'; frame-ancestors 'none'"
      body = reply.html
    } else if (reply.body !== undefined) {
      body = reply.body
    } else if (reply.json !== undefined) {
      headers['content-type'] = 'application/json; charset=utf-8'
      body = JSON.stringify(reply.json)
    }
    res.writeHead(reply.status, headers)
    res.end(body)
  }

  const error = (status: number, code: string): Reply => ({ status, json: { error: code } })

  async function dispatch(req: IncomingMessage): Promise<Reply> {
    // Host 머리글은 믿지 않는다. 경로와 쿼리만 쓴다.
    const url = new URL(req.url ?? '/', 'http://server.invalid')
    const method = req.method ?? 'GET'
    const found = router.match(url.pathname, (r) => r.method === method)
    if (!found) return error(404, 'NOT_FOUND')
    const route = found.value
    const webview = webviewOf(req)
    // 앱 세션 토큰은 웹뷰 앱 출처에서만 받는다. 웹 페이지나 출처 없는 요청이 토큰을 들고 와도 쓰지 않고 거절한다.
    if (req.headers.authorization !== undefined && webview === null) return error(403, 'BAD_ORIGIN')
    // 쿠키로 인증하는 서버라 다른 사이트에서 보낸 쓰기 요청을 Origin으로 막는다. GET은 상태를 바꾸지 않는다.
    // 웹뷰 앱 출처의 요청은 쿠키를 보지 않으므로 다른 사이트의 요청 위조가 될 수 없다.
    if (method !== 'GET' && !originAllowed(req) && webview === null) return error(403, 'BAD_ORIGIN')
    if (route.path === '/auth/login' || route.path === '/auth/callback' || (APP_LOGIN_PATHS as readonly string[]).includes(route.path)) {
      if (!loginLimiter.hit(clientAddress(req, config.trustProxy))) return error(429, 'RATE')
    }
    const auth = webview !== null ? await authenticateSession(bearerOf(req), 'app') : await authenticate(req)
    let role = null
    let link = null
    if (route.access.kind === 'signedIn' && auth.principal.kind !== 'user') return error(401, 'SIGNED_OUT')
    if (route.access.kind === 'space') {
      const decision = await authorize(store, auth.principal, found.params.spaceId!, route.access.action)
      if (!decision.ok) return error(decision.status, decision.error)
      role = decision.role
      link = decision.link
    }
    const ctx: RequestContext = {
      req, url, params: found.params, principal: auth.principal, session: auth.session, user: auth.user, role, link,
      json: () => readJson(req),
      form: () => readForm(req),
    }
    return route.handler(ctx)
  }

  const server = createServer((req, res) => {
    if (httpsOnly && !viaHttps(req, config.trustProxy)) {
      // HTTP로 온 요청은 같은 경로의 HTTPS 주소로 보낸다. Host 머리글은 믿지 않고 설정의 주소를 쓴다.
      // 본문이 있는 요청은 넘기면 본문이 HTTP로 이미 나갔으므로 거절한다.
      const method = req.method ?? 'GET'
      if (method === 'GET' || method === 'HEAD') {
        const url = new URL(req.url ?? '/', 'http://server.invalid')
        return send(res, { status: 308, redirect: `${config.publicOrigin}${url.pathname}${url.search}` })
      }
      return send(res, error(403, 'HTTPS_REQUIRED'))
    }
    const rawPath = new URL(req.url ?? '/', 'http://server.invalid').pathname
    const raw = options.raw?.find((r) => r.path === rawPath)
    if (raw) {
      for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value)
      raw.handle(req, res).catch((err: unknown) => {
        log('http.error', { message: err instanceof Error ? err.message : String(err) })
        if (!res.headersSent) send(res, error(500, 'INTERNAL'))
        else res.destroy()
      })
      return
    }
    const cors = corsHeaders(webviewOf(req))
    if (req.method === 'OPTIONS' && cors['access-control-allow-origin']) {
      // 웹뷰 앱 출처의 CORS 예비 요청. 경로와 상관없이 같은 답이다(실제 요청에서 권한을 본다).
      return send(res, {
        status: 204,
        headers: { 'access-control-allow-methods': CORS_ALLOW_METHODS, 'access-control-allow-headers': CORS_ALLOW_HEADERS, 'access-control-max-age': '600' },
      }, cors)
    }
    dispatch(req).then(
      (reply) => send(res, reply, cors),
      (err: unknown) => {
        if (err instanceof HttpError) return send(res, error(err.status, err.code), cors)
        log('http.error', { message: err instanceof Error ? err.message : String(err) })
        if (!res.headersSent) send(res, error(500, 'INTERNAL'), cors)
        else res.destroy()
      },
    )
  })

  const wss = new WebSocketServer({
    noServer: true, maxPayload: options.liveMaxPayload ?? 4 * 1024 * 1024,
    // 하위 프로토콜을 보낸 연결(웹뷰 앱)에는 LIVE_PROTOCOL만 돌려준다. 토큰이 든 값을 응답 머리글로 되돌려 보내지 않는다.
    handleProtocols: (protocols) => (protocols.has(LIVE_PROTOCOL) ? LIVE_PROTOCOL : false),
  })

  function refuse(socket: Duplex, status: number) {
    const text = { 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 503: 'Service Unavailable' }[status] ?? 'Error'
    socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\nCache-Control: no-store\r\n\r\n`)
    socket.destroy()
  }

  async function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    const url = new URL(req.url ?? '/', 'http://server.invalid')
    if (httpsOnly && !viaHttps(req, config.trustProxy)) return refuse(socket, 403)
    const found = liveRouter.match(url.pathname)
    if (!found) return refuse(socket, 404)
    // 다른 사이트의 페이지가 사용자의 쿠키로 연결하는 것(교차 사이트 WebSocket 탈취)을 막는다.
    // 웹뷰 앱 출처는 쿠키를 보지 않고 하위 프로토콜의 앱 세션 토큰으로만 인증한다.
    const webview = webviewOf(req)
    if (!originAllowed(req) && webview === null) return refuse(socket, 403)
    const auth = webview !== null ? await authenticateSession(protocolTokenOf(req), 'app') : await authenticate(req)
    const spaceId = found.params.spaceId!
    const action = found.value.access.action
    const decision = await authorize(store, auth.principal, spaceId, action)
    if (!decision.ok) {
      // 로그인하지 않았으면(그리고 Origin이 틀리면, 위) 업그레이드를 거절한다. 세션 없는 요청에는 아무것도 열어 주지 않는다.
      if (auth.principal.kind !== 'user') return refuse(socket, decision.status)
      // 로그인한 사람의 권한 없음(회수, 읽기 역할, 없는 공간)은 연결을 받은 뒤 closed(FORBIDDEN)로 닫는다.
      // 브라우저는 업그레이드 거절의 상태 코드를 볼 수 없어 단순 끊김으로 알고 계속 다시 연결하기 때문이다(M3-8).
      // 없는 공간과 권한 없는 공간의 응답은 여전히 같다(M3-5 기준 4).
      return wss.handleUpgrade(req, socket, head, (ws) => {
        const message: Closed = { type: 'closed', reason: 'FORBIDDEN' }
        ws.send(JSON.stringify(message))
        ws.close(CLOSE_FORBIDDEN, 'FORBIDDEN')
        setTimeout(() => ws.terminate(), 1000).unref()
      })
    }
    const handler = liveHandlers.get(found.value)
    if (!handler || auth.principal.kind !== 'user' || !auth.tokenHash || !auth.kind) return refuse(socket, 503)
    const principal = auth.principal
    const tokenHash = auth.tokenHash
    const kind = auth.kind
    const recheck = async () => {
      const session = await store.findSession(tokenHash, now(), kind)
      if (!session || session.id !== principal.sessionId) return null
      const role = await resolveRole(store, principal, spaceId)
      return role !== null && allows(role, action) ? role : null
    }
    const { spaceId: _, ...params } = found.params
    const context: LiveContext = {
      spaceId, params, userId: principal.userId, sessionId: principal.sessionId, role: decision.role, recheck,
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      connections.add({ socket: ws, spaceId, userId: principal.userId, sessionId: principal.sessionId })
      handler(ws, context)
      // 확인과 연결 사이에 로그아웃이나 회수가 끝났으면 그 닫기를 놓쳤으므로 한 번 더 본다.
      recheck().then((role) => {
        if (role === null) connections.closeSocket(ws)
      }, () => connections.closeSocket(ws))
    })
  }

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on('error', () => socket.destroy())
    upgrade(req, socket, head).catch((err: unknown) => {
      log('live.error', { message: err instanceof Error ? err.message : String(err) })
      if (!socket.destroyed) refuse(socket, 503)
    })
  })

  return {
    server,
    routes: router.all,
    liveRoutes: liveRouter.all,
    connections,
    deps,
    listen(port = config.port, host = config.host) {
      return new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, host, () => {
          server.off('error', reject)
          resolve(server.address() as AddressInfo)
        })
      })
    },
    async close() {
      connections.closeAll()
      for (const client of wss.clients) client.terminate()
      await new Promise<void>((resolve) => wss.close(() => resolve()))
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      })
    },
  }
}

