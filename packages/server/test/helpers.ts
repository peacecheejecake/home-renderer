import { createHash, randomBytes } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import { WebSocket } from 'ws'
import { createServerApp, LIVE_PROTOCOL, LIVE_TOKEN_PREFIX, type ServerApp, type ServerOptions } from '../src/app.ts'
import { createFakeLoginProvider, type FakeLoginProvider, type FakeUser } from '../src/auth/fake.ts'
import { loadConfig, type ServerConfig } from '../src/config.ts'
import type { LiveHandler } from '../src/live.ts'
import type { Route } from '../src/http/router.ts'
import type { AppDeps } from '../src/routes/deps.ts'
import { createMemoryImageFiles } from '../src/images/files.ts'
import { createSqliteStore, type SqliteStore } from '../src/sqlite-store.ts'
import { createStorage, type Storage } from '../src/storage.ts'
import { createMemoService, type MemoService } from '../src/memos/routes.ts'
import type { DiskGate } from '../src/ops/disk.ts'

export const ORIGIN = 'http://localhost:5331'
export const APP_ORIGIN = 'http://localhost:5304'
/** 웹뷰 앱(M5-13)의 출처와 돌아올 주소. startServer({ env: WEBVIEW_ENV })로 켠다. */
export const WEBVIEW_ORIGIN = 'capacitor://localhost'
export const WEBVIEW_REDIRECT = 'https://home.example/app/callback'
export const WEBVIEW_ENV = { HOME_RENDERER_WEBVIEW_ORIGINS: WEBVIEW_ORIGIN, HOME_RENDERER_WEBVIEW_REDIRECTS: WEBVIEW_REDIRECT }

export interface Harness {
  app: ServerApp
  store: SqliteStore
  fake: FakeLoginProvider
  config: ServerConfig
  base: string
  clock: { now: number }
  /** 이미지와 라이브러리(M3-6). 파일은 메모리에 둔다. */
  storage: Storage
  files: ReturnType<typeof createMemoryImageFiles>
  /** 메모(M3-12) */
  memos: MemoService
  close(): Promise<void>
}

/** 시험 서버. 빈 포트에 띄우고 시계를 조작할 수 있다. 주소(publicOrigin)는 고정 값이며 실제 포트와 다르다. */
export async function startServer(options: {
  env?: Record<string, string>
  live?: LiveHandler
  extra?: Partial<ServerOptions>
  /** 저장소를 만든 뒤 더할 경로(M3-10 이력처럼 같은 DB를 쓰는 것) */
  withRoutes?: (store: SqliteStore, now: () => number) => (deps: AppDeps) => Route[]
  /** 메모가 쓸 시각. 기본은 시험 시계 */
  memoNow?: () => number
  /** 업로드를 막을지(M3-17 디스크 부족) */
  disk?: DiskGate
} = {}): Promise<Harness> {
  const clock = { now: Date.UTC(2026, 11, 18) }
  const now = () => clock.now
  const config = loadConfig({
    HOME_RENDERER_ENV: 'test',
    HOME_RENDERER_LOGIN: 'fake',
    HOME_RENDERER_PUBLIC_ORIGIN: ORIGIN,
    HOME_RENDERER_APP_ORIGIN: APP_ORIGIN,
    ...options.env,
  })
  const store = createSqliteStore(':memory:', { now })
  const fake = createFakeLoginProvider({ publicOrigin: config.publicOrigin, now })
  const files = createMemoryImageFiles(now)
  const storage = createStorage({ db: store.db, files, now, ...(options.disk ? { disk: options.disk } : {}) })
  const extraRoutes = options.withRoutes?.(store, now)
  const memos = createMemoService({ db: store.db, accounts: store, now: options.memoNow ?? now })
  // 시험은 같은 주소에서 많이 로그인하므로 제한을 풀어 둔다. 제한 자체는 따로 시험한다.
  const app = createServerApp({
    config, store, provider: fake, now, loginRatePerMinute: 100_000,
    routes: (deps) => [...storage.routes(), ...(extraRoutes?.(deps) ?? []), ...memos.routes()],
    liveRoutes: [memos.live],
    ...(options.live ? { live: options.live } : {}), ...options.extra,
  })
  const address = await app.listen(0, '127.0.0.1')
  return {
    app, store, fake, config, clock, storage, files, memos,
    base: `http://127.0.0.1:${address.port}`,
    async close() {
      await app.close()
      await store.close()
    },
  }
}

/** 브라우저 하나. 쿠키를 기억하고 리디렉션을 따라가지 않는다. 쓰기 요청에는 허용된 Origin을 붙인다. */
export class Browser {
  readonly cookies = new Map<string, string>()
  /** 마지막으로 받은 Set-Cookie 원문 */
  lastSetCookie: string[] = []
  readonly h: Harness
  readonly origin: string | null
  /**
   * 웹뷰 앱처럼 요청한다(M5-13). 쿠키를 보내지 않고 모든 요청에 Origin을 붙이며, 토큰이 있으면 Authorization: Bearer와
   * WebSocket 하위 프로토콜로 보낸다. null이면 보통 브라우저다.
   */
  app: { token: string | null } | null = null

  constructor(h: Harness, origin: string | null = APP_ORIGIN) {
    this.h = h
    this.origin = origin
  }

  /** 웹뷰 앱. token이 없으면 로그인하지 않은 앱이다. */
  static app(h: Harness, token: string | null = null, origin = WEBVIEW_ORIGIN): Browser {
    const b = new Browser(h, origin)
    b.app = { token }
    return b
  }

  /**
   * 이 브라우저를 시스템 브라우저로 삼아 앱 로그인을 끝까지 하고(로그인하지 않았으면 user로 로그인), 토큰을 가진 앱을 돌려준다.
   * 서버를 WEBVIEW_ENV로 띄워야 한다.
   */
  async appLogin(user = 'app-user'): Promise<Browser> {
    const verifier = randomBytes(32).toString('base64url')
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    const state = randomBytes(16).toString('base64url')
    const start = await this.get(`/auth/app/start?challenge=${challenge}&state=${state}&redirect=${encodeURIComponent(WEBVIEW_REDIRECT)}`)
    if (start.status !== 303) throw new Error(`앱 로그인 시작 실패 ${start.status}`)
    const attempt = new URL(start.location!).searchParams.get('attempt')!
    if ((await this.get(`/auth/app/confirm?attempt=${attempt}`)).status === 303) {
      await this.login(user, `/auth/app/confirm?attempt=${attempt}`)
    }
    const allowed = await this.request('POST', '/auth/app/confirm', {
      origin: this.h.config.publicOrigin, body: new URLSearchParams({ attempt, decision: 'allow' }).toString(),
    })
    if (allowed.status !== 303) throw new Error(`앱 로그인 확인 실패 ${allowed.status}`)
    const code = new URL(allowed.location!).searchParams.get('code')
    const app = Browser.app(this.h)
    const exchanged = await app.request('POST', '/auth/app/token', { json: { code, verifier } })
    if (exchanged.status !== 200) throw new Error(`앱 토큰 교환 실패 ${exchanged.status}`)
    app.app = { token: exchanged.data.token as string }
    return app
  }

  get cookieHeader(): string {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ')
  }

  async request(method: string, path: string, init: {
    json?: unknown; body?: string | Uint8Array; contentType?: string; origin?: string | null; headers?: Record<string, string>
  } = {}) {
    const headers: Record<string, string> = {}
    if (this.cookies.size && !this.app) headers.cookie = this.cookieHeader
    const origin = init.origin === undefined ? this.origin : init.origin
    if (origin !== null && (method !== 'GET' || this.app)) headers.origin = origin
    if (this.app?.token) headers.authorization = `Bearer ${this.app.token}`
    Object.assign(headers, init.headers)
    let body: string | Uint8Array | undefined
    if (init.json !== undefined) {
      headers['content-type'] = 'application/json'
      body = JSON.stringify(init.json)
    } else if (init.body !== undefined) {
      headers['content-type'] = init.contentType ?? 'application/x-www-form-urlencoded'
      body = init.body
    }
    const res = await fetch(this.h.base + path, { method, headers, redirect: 'manual', ...(body === undefined ? {} : { body: body as BodyInit }) })
    this.lastSetCookie = res.headers.getSetCookie()
    for (const line of this.lastSetCookie) {
      const [pair, ...attrs] = line.split(';')
      const index = pair!.indexOf('=')
      const name = pair!.slice(0, index).trim()
      const value = pair!.slice(index + 1).trim()
      if (attrs.some((a) => a.trim().toLowerCase() === 'max-age=0')) this.cookies.delete(name)
      else this.cookies.set(name, value)
    }
    const bytes = Buffer.from(await res.arrayBuffer())
    const text = bytes.toString('utf8')
    let data: unknown = null
    if (res.headers.get('content-type')?.startsWith('application/json')) data = JSON.parse(text)
    return { status: res.status, data: data as any, text, bytes, headers: res.headers, location: res.headers.get('location') }
  }

  get(path: string) {
    return this.request('GET', path)
  }

  /** 로그인을 시작해 가짜 제공자의 화면 주소에서 요청 값을 꺼낸다. */
  async startLogin(returnTo?: string) {
    const res = await this.get(`/auth/login${returnTo === undefined ? '' : `?returnTo=${encodeURIComponent(returnTo)}`}`)
    if (res.status !== 303 || !res.location) throw new Error(`로그인 시작 실패 ${res.status}`)
    const url = new URL(res.location)
    return {
      state: url.searchParams.get('state')!,
      nonce: url.searchParams.get('nonce')!,
      codeChallenge: url.searchParams.get('code_challenge')!,
      redirectUri: url.searchParams.get('redirect_uri')!,
    }
  }

  callback(code: string, state: string) {
    return this.get(`/auth/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`)
  }

  /** 끝까지 로그인한다. */
  async login(user: FakeUser | string, returnTo?: string) {
    const u = typeof user === 'string' ? { sub: user, name: user, email: `${user}@example.com` } : user
    const request = await this.startLogin(returnTo)
    const res = await this.callback(this.h.fake.approve(request, u), request.state)
    if (res.status !== 303) throw new Error(`로그인 실패 ${res.status} ${res.text}`)
    return res
  }

  async me(): Promise<{ id: string; name: string | null; email: string | null } | null> {
    const res = await this.get('/api/me')
    return res.status === 200 ? res.data : null
  }

  /** 실시간 경로에 연결한다. 열리면 socket, 거절되면 HTTP 상태 */
  connect(path: string, origin: string | null = this.origin): Promise<{ socket: WebSocket } | { status: number }> {
    const headers: Record<string, string> = {}
    if (this.cookies.size && !this.app) headers.cookie = this.cookieHeader
    if (origin !== null) headers.origin = origin
    const protocols = this.app?.token ? [LIVE_PROTOCOL, LIVE_TOKEN_PREFIX + this.app.token] : []
    const socket = new WebSocket(`${this.h.base.replace('http', 'ws')}${path}`, protocols, { headers })
    return new Promise((resolve, reject) => {
      socket.once('open', () => resolve({ socket }))
      socket.once('unexpected-response', (_req, res) => {
        resolve({ status: res.statusCode ?? 0 })
        res.resume()
        socket.terminate()
      })
      socket.once('error', (error) => {
        if (socket.readyState !== WebSocket.CLOSED) reject(error)
      })
    })
  }
}

/** 소켓이 닫힐 때까지 기다린다. 닫기 코드와 받은 메시지 */
export function closed(socket: WebSocket, timeoutMs = 2000): Promise<{ code: number; messages: string[] }> {
  const messages: string[] = []
  socket.on('message', (data) => messages.push(String(data)))
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('닫히지 않았다')), timeoutMs)
    socket.once('close', (code) => {
      clearTimeout(timer)
      resolve({ code, messages })
    })
  })
}

/**
 * 본문을 다 보내지 않고 멈춘 요청. 큰 본문 경로가 본문을 읽기 전에 답하는지, 읽는 동안 자리를 잡는지 볼 때 쓴다.
 * declared만큼 보낸다고 밝히고 first만 보낸다. finish는 나머지를 채워 보내고, abort는 연결을 끊는다.
 */
export function partialRequest(b: Browser, path: string, first: string, declared: number) {
  const req = httpRequest(b.h.base + path, {
    method: 'POST',
    headers: {
      cookie: b.cookieHeader, ...(b.origin === null ? {} : { origin: b.origin }),
      'content-type': 'application/json', 'content-length': String(declared),
    },
  })
  const response = new Promise<{ status: number; body: string }>((resolve, reject) => {
    req.on('response', (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (c: string) => { body += c })
      res.on('end', () => resolve({ status: res.statusCode!, body }))
    })
    req.on('error', reject)
  })
  req.write(first)
  return {
    response,
    finish: (rest: string) => req.end(rest),
    write: (more: string) => { if (!req.destroyed) req.write(more) },
    abort: () => { req.destroy(); response.catch(() => {}) },
  }
}

/** 공간 하나와 소유자, 쓰기, 읽기, 구성원 아닌 사람 */
export async function fixture(h: Harness) {
  const owner = new Browser(h)
  const writer = new Browser(h)
  const reader = new Browser(h)
  const outsider = new Browser(h)
  const anonymous = new Browser(h)
  await owner.login('owner')
  await writer.login('writer')
  await reader.login('reader')
  await outsider.login('outsider')
  const space = await owner.request('POST', '/api/spaces', { json: { name: '우리 집' } })
  const spaceId = space.data.id as string
  const ids = {
    owner: (await owner.me())!.id,
    writer: (await writer.me())!.id,
    reader: (await reader.me())!.id,
    outsider: (await outsider.me())!.id,
  }
  // 링크로 들어오는 길(M3-11)이 아직 없어 저장소로 직접 넣는다.
  await h.store.addMember({ spaceId, userId: ids.writer, role: 'writer', now: h.clock.now })
  await h.store.addMember({ spaceId, userId: ids.reader, role: 'reader', now: h.clock.now })
  return { owner, writer, reader, outsider, anonymous, spaceId, ids }
}
