import { createHash, randomBytes } from 'node:crypto'
import { WebSocket } from 'ws'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LIVE_PROTOCOL, LIVE_TOKEN_PREFIX } from '../src/app.ts'
import { loadConfig, webviewWarning } from '../src/config.ts'
import { sealRestoredDatabase } from '../src/ops/restore.ts'
import { hashToken } from '../src/tokens.ts'
import { APP_ORIGIN, Browser, closed, fixture, ORIGIN, startServer, type Harness } from './helpers.ts'

const IOS = 'capacitor://localhost'
const ANDROID = 'https://localhost'
const LINK = 'https://home.example/app/callback'
const SCHEME = 'homerenderer://auth/callback'
const WEBVIEW_ENV = { HOME_RENDERER_WEBVIEW_ORIGINS: `${IOS},${ANDROID}`, HOME_RENDERER_WEBVIEW_REDIRECTS: `${LINK},${SCHEME}` }

let h: Harness
beforeEach(async () => {
  h = await startServer({ env: WEBVIEW_ENV, live: () => {} })
})
afterEach(async () => {
  await h.close()
})

const verifierPair = () => {
  const verifier = randomBytes(32).toString('base64url')
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
}

/** 웹뷰 앱. 쿠키가 없고 Origin은 앱 출처이며 토큰을 Authorization으로 붙인다. */
class App {
  token: string | null = null
  readonly h: Harness
  readonly origin: string
  constructor(h: Harness, origin: string = IOS) {
    this.h = h
    this.origin = origin
  }

  async request(method: string, path: string, init: { json?: unknown; token?: string | null; origin?: string | null; cookie?: string } = {}) {
    const headers: Record<string, string> = {}
    const origin = init.origin === undefined ? this.origin : init.origin
    if (origin !== null) headers.origin = origin
    const token = init.token === undefined ? this.token : init.token
    if (token) headers.authorization = `Bearer ${token}`
    if (init.cookie) headers.cookie = init.cookie
    let body: string | undefined
    if (init.json !== undefined) {
      headers['content-type'] = 'application/json'
      body = JSON.stringify(init.json)
    }
    const res = await fetch(this.h.base + path, { method, headers, redirect: 'manual', ...(body === undefined ? {} : { body }) })
    const text = await res.text()
    const data = res.headers.get('content-type')?.startsWith('application/json') ? JSON.parse(text) : null
    return { status: res.status, data, text, headers: res.headers }
  }

  connect(path: string, init: { token?: string | null; origin?: string | null; cookie?: string; protocols?: string[] } = {}) {
    const headers: Record<string, string> = {}
    const origin = init.origin === undefined ? this.origin : init.origin
    if (origin !== null) headers.origin = origin
    if (init.cookie) headers.cookie = init.cookie
    const token = init.token === undefined ? this.token : init.token
    const protocols = init.protocols ?? (token ? [LIVE_PROTOCOL, LIVE_TOKEN_PREFIX + token] : [])
    const socket = new WebSocket(`${this.h.base.replace('http', 'ws')}${path}`, protocols, { headers })
    return new Promise<{ socket: WebSocket } | { status: number }>((resolve, reject) => {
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

/** 시스템 브라우저에서 앱 로그인을 시작해 확인 화면까지 간다. 로그인하지 않았으면 가짜 로그인을 거친다. */
async function startAppLogin(browser: Browser, options: { challenge: string; state?: string; redirect?: string; user?: string }) {
  const state = options.state ?? randomBytes(16).toString('base64url')
  const redirect = options.redirect ?? LINK
  const start = await browser.get(`/auth/app/start?challenge=${options.challenge}&state=${state}&redirect=${encodeURIComponent(redirect)}`)
  expect(start.status).toBe(303)
  const confirmUrl = new URL(start.location!)
  expect(confirmUrl.origin).toBe(h.config.publicOrigin)
  const attempt = confirmUrl.searchParams.get('attempt')!
  let page = await browser.get(confirmUrl.pathname + confirmUrl.search)
  if (page.status === 303) {
    // 로그인하지 않은 브라우저: 보통 로그인을 거쳐 확인 화면으로 돌아온다.
    const login = new URL(page.location!)
    expect(login.pathname).toBe('/auth/login')
    const returnTo = login.searchParams.get('returnTo')!
    const done = await browser.login(options.user ?? 'app-user', returnTo)
    expect(done.location).toBe(`${h.config.publicOrigin}/auth/app/confirm?attempt=${attempt}`)
    page = await browser.get(`/auth/app/confirm?attempt=${attempt}`)
  }
  return { attempt, state, page }
}

function confirm(browser: Browser, attempt: string, decision = 'allow') {
  return browser.request('POST', '/auth/app/confirm', {
    origin: h.config.publicOrigin, body: new URLSearchParams({ attempt, decision }).toString(),
  })
}

/** 끝까지 로그인해 앱 세션 토큰을 받는다. */
async function appLogin(user = 'app-user', browser = new Browser(h), app = new App(h)) {
  const { verifier, challenge } = verifierPair()
  const { attempt, state, page } = await startAppLogin(browser, { challenge, user })
  expect(page.status).toBe(200)
  const allowed = await confirm(browser, attempt)
  expect(allowed.status).toBe(303)
  const back = new URL(allowed.location!)
  expect(`${back.origin}${back.pathname}`).toBe(LINK)
  expect(back.searchParams.get('state')).toBe(state)
  const code = back.searchParams.get('code')!
  const exchanged = await app.request('POST', '/auth/app/token', { json: { code, verifier } })
  expect(exchanged.status).toBe(200)
  app.token = exchanged.data.token
  return { app, browser, exchanged, code, verifier }
}

describe('앱 로그인: 한 번 쓰는 코드를 앱 세션 토큰으로 바꾼다(M5-13 기준 1)', () => {
  it('시스템 브라우저 로그인 → 확인 → 앱 주소로 코드 → 토큰 → 앱 출처에서 Bearer로 로그인 상태', async () => {
    const { app, browser, exchanged } = await appLogin('민지')
    expect(exchanged.data).toMatchObject({ user: { name: '민지' }, expiresAt: h.clock.now + h.config.sessionTtlMs })
    expect((await app.request('GET', '/api/session')).data.user).toMatchObject({ name: '민지' })
    expect((await app.request('GET', '/api/me')).status).toBe(200)
    // 앱 토큰은 브라우저 세션과 다른 값이고 브라우저 세션도 그대로다.
    expect([...browser.cookies.values()]).not.toContain(app.token)
    expect(await browser.me()).toMatchObject({ name: '민지' })
    // 앱 로그인 시도 쿠키는 지워졌다.
    expect(browser.cookies.has('hr_app_login')).toBe(false)
  })

  it('앱 스킴 주소로도 돌려보낼 수 있고, 확인 화면의 양식은 그 주소로만 넘어갈 수 있다', async () => {
    const browser = new Browser(h)
    const { challenge } = verifierPair()
    const { attempt, page } = await startAppLogin(browser, { challenge, redirect: SCHEME })
    expect(page.headers.get('content-security-policy')).toBe("default-src 'none'; form-action 'self' homerenderer:; frame-ancestors 'none'")
    expect(page.text).toContain('app-user')
    const allowed = await confirm(browser, attempt)
    expect(allowed.location).toMatch(/^homerenderer:\/\/auth\/callback\?code=[\w-]{43}&state=/)
  })

  it('브라우저에 세션이 있어도 확인 단계를 거친다', async () => {
    const browser = new Browser(h)
    await browser.login('already')
    const { challenge } = verifierPair()
    const { page } = await startAppLogin(browser, { challenge })
    expect(page.status).toBe(200)
    expect(page.text).toContain('앱에 로그인할까요?')
    expect(page.headers.get('content-security-policy')).toBe("default-src 'none'; form-action 'self' https://home.example; frame-ancestors 'none'")
  })

  it('취소하면 코드 없이 앱 주소로 error를 돌려보내고 시도를 지운다', async () => {
    const browser = new Browser(h)
    const { challenge } = verifierPair()
    const { attempt, state } = await startAppLogin(browser, { challenge })
    const cancelled = await confirm(browser, attempt, 'cancel')
    const back = new URL(cancelled.location!)
    expect(back.searchParams.get('error')).toBe('access_denied')
    expect(back.searchParams.get('state')).toBe(state)
    expect(back.searchParams.has('code')).toBe(false)
    expect((await confirm(browser, attempt)).status).toBe(400)
  })

  it('코드는 한 번만 쓰인다', async () => {
    const { code, verifier } = await appLogin()
    const again = await new App(h).request('POST', '/auth/app/token', { json: { code, verifier } })
    expect(again).toMatchObject({ status: 400, data: { error: 'INVALID_GRANT' } })
  })

  it('검증값이 틀리면 거절하고 코드도 써 버린다(가로챈 코드)', async () => {
    const browser = new Browser(h)
    const { verifier, challenge } = verifierPair()
    const { attempt } = await startAppLogin(browser, { challenge })
    const code = new URL((await confirm(browser, attempt)).location!).searchParams.get('code')!
    const thief = new App(h, ANDROID)
    expect((await thief.request('POST', '/auth/app/token', { json: { code, verifier: verifierPair().verifier } })).data.error).toBe('INVALID_GRANT')
    expect((await new App(h).request('POST', '/auth/app/token', { json: { code, verifier } })).data.error).toBe('INVALID_GRANT')
  })

  it('코드는 60초 뒤 만료된다', async () => {
    const browser = new Browser(h)
    const { verifier, challenge } = verifierPair()
    const { attempt } = await startAppLogin(browser, { challenge })
    const code = new URL((await confirm(browser, attempt)).location!).searchParams.get('code')!
    h.clock.now += 60_000
    expect((await new App(h).request('POST', '/auth/app/token', { json: { code, verifier } })).data.error).toBe('INVALID_GRANT')
  })

  it('확인한 브라우저 세션이 끝나면(로그아웃) 쓰지 않은 코드도 무효다', async () => {
    const browser = new Browser(h)
    const { verifier, challenge } = verifierPair()
    const { attempt } = await startAppLogin(browser, { challenge })
    const code = new URL((await confirm(browser, attempt)).location!).searchParams.get('code')!
    await browser.request('POST', '/auth/logout')
    expect((await new App(h).request('POST', '/auth/app/token', { json: { code, verifier } })).data.error).toBe('INVALID_GRANT')
  })

  it('코드를 받은 뒤 탈퇴했으면 토큰을 주지 않는다', async () => {
    const browser = new Browser(h)
    const { verifier, challenge } = verifierPair()
    const { attempt } = await startAppLogin(browser, { challenge })
    const code = new URL((await confirm(browser, attempt)).location!).searchParams.get('code')!
    expect((await browser.request('DELETE', '/api/me')).status).toBe(200)
    expect((await new App(h).request('POST', '/auth/app/token', { json: { code, verifier } })).data.error).toBe('INVALID_GRANT')
  })

  it('토큰 교환은 앱 출처에서만 받는다', async () => {
    const browser = new Browser(h)
    const { verifier, challenge } = verifierPair()
    const { attempt } = await startAppLogin(browser, { challenge })
    const code = new URL((await confirm(browser, attempt)).location!).searchParams.get('code')!
    for (const origin of [null, ORIGIN, APP_ORIGIN, 'https://evil.example', 'capacitor://evil']) {
      const res = await new App(h).request('POST', '/auth/app/token', { origin, json: { code, verifier } })
      expect(res.status, String(origin)).toBe(403)
    }
    // 거절한 요청은 코드를 쓰지 않았다.
    expect((await new App(h).request('POST', '/auth/app/token', { json: { code, verifier } })).status).toBe(200)
  })

  it('허용 목록에 없는 앱 주소, 잘못된 challenge·state는 시작하지 않는다', async () => {
    const browser = new Browser(h)
    const { challenge } = verifierPair()
    const state = 'abcdefghijklmnop'
    for (const [c, s, r] of [
      [challenge, state, 'https://evil.example/app/callback'], [challenge, state, `${LINK}/`], [challenge, state, `${LINK}?x=1`],
      [challenge, state, 'HTTPS://home.example/app/callback'], [challenge, state, ''], ['short', state, LINK],
      [challenge, 'short', LINK], [challenge, 'a&b=c'.repeat(4), LINK], [`${challenge}x`, state, LINK],
    ] as const) {
      const res = await browser.get(`/auth/app/start?challenge=${encodeURIComponent(c)}&state=${encodeURIComponent(s)}&redirect=${encodeURIComponent(r)}`)
      expect(res.status, `${c} ${s} ${r}`).toBe(400)
    }
    expect(h.store.db.prepare('SELECT count(*) AS n FROM app_login_attempts').get()).toEqual({ n: 0 })
  })

  it('다른 브라우저에서는 시도를 이어 갈 수 없다(공격자가 시작한 시도의 주소를 열게 하기)', async () => {
    const attacker = new Browser(h)
    const { challenge } = verifierPair()
    const start = await attacker.get(`/auth/app/start?challenge=${challenge}&state=abcdefghijklmnop&redirect=${encodeURIComponent(LINK)}`)
    const confirmPath = new URL(start.location!).pathname + new URL(start.location!).search
    const attempt = new URL(start.location!).searchParams.get('attempt')!
    const victim = new Browser(h)
    await victim.login('victim')
    expect((await victim.get(confirmPath)).status).toBe(400)
    expect((await confirm(victim, attempt)).status).toBe(400)
    // 공격자의 쿠키를 가져가도 세션은 피해자 것이 아니므로 공격자 브라우저에서는 공격자로만 확인된다.
    expect(h.store.db.prepare('SELECT count(*) AS n FROM app_login_codes').get()).toEqual({ n: 0 })
  })

  it('피해자가 자기 시도의 묶음 쿠키를 가지고 있어도 공격자가 시작한 시도는 확인할 수 없다', async () => {
    const victim = new Browser(h)
    await victim.login('victim')
    // 피해자가 스스로 앱 로그인을 시작해 이 브라우저에 유효한 묶음 쿠키가 있다.
    const own = await startAppLogin(victim, { challenge: verifierPair().challenge })
    expect(own.page.status).toBe(200)
    const binding = victim.cookies.get('hr_app_login')!
    expect(binding).toBeTruthy()
    const attacker = new Browser(h)
    const start = await attacker.get(`/auth/app/start?challenge=${verifierPair().challenge}&state=abcdefghijklmnop&redirect=${encodeURIComponent(LINK)}`)
    const attempt = new URL(start.location!).searchParams.get('attempt')!
    expect((await victim.get(`/auth/app/confirm?attempt=${attempt}`)).status).toBe(400)
    // 실패 응답이 묶음 쿠키를 지우므로 다시 심어 POST도 본다.
    victim.cookies.set('hr_app_login', binding)
    expect((await confirm(victim, attempt)).status).toBe(400)
    expect(h.store.db.prepare('SELECT count(*) AS n FROM app_login_codes').get()).toEqual({ n: 0 })
    // 피해자 자신의 시도는 그대로 확인할 수 있다(쿠키가 실제로 유효했다).
    victim.cookies.set('hr_app_login', binding)
    expect((await confirm(victim, own.attempt)).status).toBe(303)
  })

  it('확인 POST는 앱 세션(앱 출처와 토큰)으로는 할 수 없다', async () => {
    const browser = new Browser(h)
    const { app } = await appLogin('app-confirm', browser)
    const { challenge } = verifierPair()
    const { attempt } = await startAppLogin(browser, { challenge })
    const binding = browser.cookies.get('hr_app_login')!
    const res = await fetch(`${h.base}/auth/app/confirm`, {
      method: 'POST', redirect: 'manual',
      headers: {
        origin: IOS, authorization: `Bearer ${app.token}`, cookie: `hr_app_login=${binding}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ attempt, decision: 'allow' }).toString(),
    })
    expect(res.status).toBe(400)
    expect(h.store.db.prepare('SELECT count(*) AS n FROM app_login_codes').get()).toEqual({ n: 0 })
  })

  it('확인 POST는 다른 사이트에서 보낼 수 없다', async () => {
    const browser = new Browser(h)
    const { challenge } = verifierPair()
    const { attempt } = await startAppLogin(browser, { challenge })
    for (const origin of ['https://evil.example', IOS, null]) {
      const res = await browser.request('POST', '/auth/app/confirm', { origin, body: new URLSearchParams({ attempt, decision: 'allow' }).toString() })
      expect(res.status, String(origin)).not.toBe(303)
    }
    expect(h.store.db.prepare('SELECT count(*) AS n FROM app_login_codes').get()).toEqual({ n: 0 })
  })

  it('10분이 지난 시도는 확인할 수 없다', async () => {
    const browser = new Browser(h)
    const { challenge } = verifierPair()
    const { attempt } = await startAppLogin(browser, { challenge })
    h.clock.now += h.config.loginTtlMs
    expect((await confirm(browser, attempt)).status).toBe(400)
  })

  it('DB에는 시도·코드·토큰의 해시만 남는다', async () => {
    const { app, code } = await appLogin()
    const dump = JSON.stringify([
      ...h.store.db.prepare('SELECT * FROM sessions').all(), ...h.store.db.prepare('SELECT * FROM app_login_codes').all(),
      ...h.store.db.prepare('SELECT * FROM app_login_attempts').all(),
    ])
    expect(dump).not.toContain(app.token)
    expect(dump).not.toContain(code)
    expect(h.store.db.prepare("SELECT count(*) AS n FROM sessions WHERE kind = 'app' AND token_hash = ?").get(hashToken(app.token!))).toEqual({ n: 1 })
  })

  it('복구로 DB를 놓기 전에 앱 세션과 앱 로그인 시도·코드를 지운다', async () => {
    const { app } = await appLogin()
    const browser = new Browser(h)
    const { challenge } = verifierPair()
    const { attempt } = await startAppLogin(browser, { challenge, user: 'other' })
    await startAppLogin(browser, { challenge })
    await confirm(browser, attempt)
    const count = (table: string) => (h.store.db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n
    expect(count('app_login_codes') + count('app_login_attempts')).toBeGreaterThan(0)
    sealRestoredDatabase(h.store.db, h.clock.now)
    expect([count('app_login_codes'), count('app_login_attempts'), count('sessions')]).toEqual([0, 0, 0])
    expect((await app.request('GET', '/api/me')).status).toBe(401)
  })

  it('앱 출처를 정하지 않으면 앱 로그인 경로가 없다', async () => {
    const plain = await startServer()
    try {
      const res = await new Browser(plain).get(`/auth/app/start?challenge=${verifierPair().challenge}&state=abcdefghijklmnop&redirect=${encodeURIComponent(LINK)}`)
      expect(res.status).toBe(404)
      expect((await new App(plain).request('GET', '/api/session', { token: 'x'.repeat(43) })).status).toBe(403)
    } finally {
      await plain.close()
    }
  })

  it('앱 로그인 경로도 주소마다 횟수를 제한한다', async () => {
    const limited = await startServer({ env: WEBVIEW_ENV, extra: { loginRatePerMinute: 3 } })
    try {
      const b = new Browser(limited)
      const url = `/auth/app/start?challenge=${verifierPair().challenge}&state=abcdefghijklmnop&redirect=${encodeURIComponent(LINK)}`
      const statuses = []
      for (let i = 0; i < 4; i += 1) statuses.push((await b.get(url)).status)
      expect(statuses).toEqual([303, 303, 303, 429])
      expect((await new App(limited).request('POST', '/auth/app/token', { json: { code: 'x'.repeat(43), verifier: 'y'.repeat(43) } })).status).toBe(429)
    } finally {
      await limited.close()
    }
  })
})

describe('앱 토큰은 쿠키 세션과 같은 권한 함수를 거친다(M5-13 기준 2)', () => {
  it('공간 만들기, 보기, 남의 공간은 쿠키 세션과 같은 답', async () => {
    const f = await fixture(h)
    const { app } = await appLogin('outsider', f.outsider)
    const mine = await app.request('POST', '/api/spaces', { json: { name: '앱에서 만든 집' } })
    expect(mine.status).toBe(201)
    expect((await f.outsider.get('/api/spaces')).data.spaces.map((s: { id: string }) => s.id)).toContain(mine.data.id)
    for (const path of [`/api/spaces/${f.spaceId}`, `/api/spaces/${f.spaceId}/members`, '/api/spaces/nope']) {
      const viaApp = await app.request('GET', path)
      const viaCookie = await f.outsider.get(path)
      expect([viaApp.status, viaApp.data], path).toEqual([viaCookie.status, viaCookie.data])
    }
    const { app: reader } = await appLogin('reader', f.reader)
    expect((await reader.request('GET', `/api/spaces/${f.spaceId}`)).data.role).toBe('reader')
    expect((await reader.request('PATCH', `/api/spaces/${f.spaceId}/members/${f.ids.writer}`, { json: { role: 'reader' } })).status).toBe(403)
  })

  it('구성원에서 내보내면 다음 요청부터 막히고 열린 연결도 닫힌다(회수)', async () => {
    const f = await fixture(h)
    const { app } = await appLogin('writer', f.writer)
    const path = `/api/spaces/${f.spaceId}/branches/main/live`
    const opened = await app.connect(path)
    if (!('socket' in opened)) throw new Error(`열리지 않았다 ${opened.status}`)
    expect(opened.socket.protocol).toBe(LIVE_PROTOCOL)
    const closing = closed(opened.socket)
    expect((await f.owner.request('DELETE', `/api/spaces/${f.spaceId}/members/${f.ids.writer}`)).status).toBe(204)
    expect((await closing).code).toBe(4403)
    expect((await app.request('GET', `/api/spaces/${f.spaceId}`)).status).toBe(404)
  })

  it('앱에서 로그아웃하면 그 토큰과 연결만 끝나고 브라우저 세션은 남는다', async () => {
    const f = await fixture(h)
    const { app } = await appLogin('owner', f.owner)
    const path = `/api/spaces/${f.spaceId}/branches/main/live`
    const opened = await app.connect(path)
    if (!('socket' in opened)) throw new Error('열리지 않았다')
    const web = await f.owner.connect(path)
    if (!('socket' in web)) throw new Error('열리지 않았다')
    const closing = closed(opened.socket)
    const token = app.token
    expect((await app.request('POST', '/auth/logout')).status).toBe(204)
    expect((await closing).code).toBe(4403)
    expect((await app.request('GET', '/api/session', { token })).data.user).toBeNull()
    expect((await app.request('GET', '/api/me', { token })).status).toBe(401)
    expect(web.socket.readyState).toBe(WebSocket.OPEN)
    expect(await f.owner.me()).not.toBeNull()
    web.socket.close()
  })

  it('모든 기기에서 로그아웃하면 앱 토큰과 앱 연결도 끝난다', async () => {
    const f = await fixture(h)
    const { app } = await appLogin('owner', f.owner)
    const opened = await app.connect(`/api/spaces/${f.spaceId}/branches/main/live`)
    if (!('socket' in opened)) throw new Error('열리지 않았다')
    const closing = closed(opened.socket)
    expect((await f.owner.request('POST', '/auth/logout-all')).status).toBe(204)
    expect((await closing).code).toBe(4403)
    expect((await app.request('GET', '/api/me')).status).toBe(401)
    // 로그인하지 않은 연결은 업그레이드 전에 거절한다(없는 공간과 같은 404).
    expect((await app.connect(`/api/spaces/${f.spaceId}/branches/main/live`))).toEqual({ status: 404 })
  })

  it('앱에서 모든 기기 로그아웃을 하면 브라우저 세션도 끝난다', async () => {
    const f = await fixture(h)
    const { app } = await appLogin('owner', f.owner)
    expect((await app.request('POST', '/auth/logout-all')).status).toBe(204)
    expect(await f.owner.me()).toBeNull()
    expect((await app.request('GET', '/api/me')).status).toBe(401)
  })

  it('앱에서 탈퇴하면 토큰과 연결이 바로 끝난다', async () => {
    const f = await fixture(h)
    const { app } = await appLogin('owner', f.owner)
    const opened = await app.connect(`/api/spaces/${f.spaceId}/branches/main/live`)
    if (!('socket' in opened)) throw new Error('열리지 않았다')
    const closing = closed(opened.socket)
    expect((await app.request('DELETE', '/api/me')).status).toBe(200)
    expect((await closing).code).toBe(4403)
    expect((await app.request('GET', '/api/me')).status).toBe(401)
    expect(await f.owner.me()).toBeNull()
  })

  it('앱 세션도 30일 뒤 만료된다', async () => {
    const { app } = await appLogin()
    h.clock.now += h.config.sessionTtlMs
    expect((await app.request('GET', '/api/me')).status).toBe(401)
  })
})

describe('허용한 앱 출처만 토큰으로 받는다(M5-13 기준 3)', () => {
  it('앱 토큰은 웹 출처·출처 없음에서 쓸 수 없고, 쿠키로 보내도 쓸 수 없다', async () => {
    const { app } = await appLogin()
    for (const origin of [null, ORIGIN, APP_ORIGIN, 'https://evil.example']) {
      expect((await app.request('GET', '/api/me', { origin })).status, String(origin)).toBe(403)
    }
    const asCookie = new App(h, APP_ORIGIN)
    expect((await asCookie.request('GET', '/api/me', { token: null, cookie: `hr_session=${app.token}` })).status).toBe(401)
  })

  it('브라우저 세션 쿠키 값은 앱 토큰으로 쓸 수 없다', async () => {
    const browser = new Browser(h)
    await browser.login('web')
    const cookie = browser.cookies.get('hr_session')!
    expect((await new App(h).request('GET', '/api/me', { token: cookie })).status).toBe(401)
    expect(await new App(h).connect('/api/spaces/x/branches/main/live', { token: cookie })).toEqual({ status: 404 })
  })

  it('앱 출처의 요청은 쿠키를 보지 않는다(같은 껍데기를 쓰는 다른 앱의 위조 요청)', async () => {
    const f = await fixture(h)
    const cookie = f.owner.cookieHeader
    const other = new App(h, IOS)
    expect((await other.request('GET', '/api/me', { token: null, cookie })).status).toBe(401)
    expect((await other.request('POST', '/api/spaces', { token: null, cookie, json: { name: 'x' } })).status).toBe(401)
    expect((await other.request('DELETE', '/api/me', { token: null, cookie })).status).toBe(401)
    expect(await other.connect(`/api/spaces/${f.spaceId}/branches/main/live`, { token: null, cookie })).toEqual({ status: 404 })
    expect(await f.owner.me()).not.toBeNull()
  })

  it('허용하지 않은 출처의 WebSocket은 토큰이 있어도 거절한다', async () => {
    const f = await fixture(h)
    const { app } = await appLogin('owner', f.owner)
    const path = `/api/spaces/${f.spaceId}/branches/main/live`
    for (const origin of ['https://evil.example', 'capacitor://evil', null]) {
      expect(await app.connect(path, { origin }), String(origin)).toEqual({ status: 403 })
    }
    // 웹 출처에서 하위 프로토콜에 앱 토큰을 실어도 쿠키만 본다.
    expect(await app.connect(path, { origin: APP_ORIGIN })).toEqual({ status: 404 })
    // 토큰 값이 둘이면 받지 않는다.
    expect(await app.connect(path, { protocols: [LIVE_PROTOCOL, LIVE_TOKEN_PREFIX + app.token, `${LIVE_TOKEN_PREFIX}other`] })).toEqual({ status: 404 })
    // 같은 토큰으로 앱 출처에서는 열린다.
    const ok = await app.connect(path)
    if (!('socket' in ok)) throw new Error('열리지 않았다')
    ok.socket.close()
  })

  it('CORS: 앱 출처에만 허용 머리글을 주고 자격 증명은 허용하지 않는다', async () => {
    const pre = await fetch(`${h.base}/api/spaces`, {
      method: 'OPTIONS', headers: { origin: ANDROID, 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization, content-type' },
    })
    expect(pre.status).toBe(204)
    expect(pre.headers.get('access-control-allow-origin')).toBe(ANDROID)
    expect(pre.headers.get('access-control-allow-headers')).toContain('authorization')
    expect(pre.headers.get('access-control-allow-credentials')).toBeNull()
    for (const origin of ['https://evil.example', ORIGIN]) {
      const other = await fetch(`${h.base}/api/spaces`, { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'POST' } })
      expect(other.headers.get('access-control-allow-origin'), origin).toBeNull()
    }
    const res = await new App(h, ANDROID).request('GET', '/api/session')
    expect(res.headers.get('access-control-allow-origin')).toBe(ANDROID)
    expect(res.headers.get('vary')).toBe('Origin')
    expect((await new Browser(h).get('/api/session')).headers.get('access-control-allow-origin')).toBeNull()
  })

  it('웹의 쿠키 로그인은 그대로다', async () => {
    const f = await fixture(h)
    expect((await f.owner.request('POST', '/api/spaces', { json: { name: '웹' } })).status).toBe(201)
    expect((await f.owner.request('POST', '/api/spaces', { origin: 'https://evil.example', json: { name: '웹' } })).status).toBe(403)
    expect((await f.owner.request('POST', '/api/spaces', { origin: null, json: { name: '웹' } })).status).toBe(403)
    expect(await f.owner.connect(`/api/spaces/${f.spaceId}/branches/main/live`, 'https://evil.example')).toEqual({ status: 403 })
  })
})

describe('앱 로그인 설정', () => {
  const base = { HOME_RENDERER_ENV: 'test', HOME_RENDERER_LOGIN: 'fake', HOME_RENDERER_PUBLIC_ORIGIN: ORIGIN, HOME_RENDERER_APP_ORIGIN: APP_ORIGIN }
  const load = (env: Record<string, string>) => loadConfig({ ...base, ...env })

  it('출처와 돌아올 주소를 함께 정해야 켜진다', () => {
    expect(load({}).webviewOrigins).toEqual([])
    expect(() => load({ HOME_RENDERER_WEBVIEW_ORIGINS: IOS })).toThrow(/함께/)
    expect(() => load({ HOME_RENDERER_WEBVIEW_REDIRECTS: LINK })).toThrow(/함께/)
    expect(load(WEBVIEW_ENV)).toMatchObject({ webviewOrigins: [IOS, ANDROID], webviewRedirects: [LINK, SCHEME] })
  })

  it('잘못된 앱 출처를 거절한다', () => {
    for (const bad of ['capacitor://localhost/', 'Capacitor://localhost', 'javascript://x', 'data://x', 'null', '*', 'https://localhost:99999', 'capacitor://user@localhost']) {
      expect(() => load({ ...WEBVIEW_ENV, HOME_RENDERER_WEBVIEW_ORIGINS: bad }), bad).toThrow()
    }
    expect(() => load({ ...WEBVIEW_ENV, HOME_RENDERER_WEBVIEW_ORIGINS: APP_ORIGIN })).toThrow(/함께 둘 수 없다/)
    expect(load({ ...WEBVIEW_ENV, HOME_RENDERER_WEBVIEW_ORIGINS: 'http://127.0.0.1:5352' }).webviewOrigins).toEqual(['http://127.0.0.1:5352'])
  })

  it('잘못된 돌아올 주소를 거절한다', () => {
    for (const bad of [`${LINK}?a=1`, `${LINK}#x`, 'https://u:p@home.example/cb', 'javascript:alert(1)', 'data:text/html,x', 'http://evil.example/cb',
      'https://home.example', 'blob:https://home.example/x', 'file:///tmp/x', 'not a url']) {
      expect(() => load({ ...WEBVIEW_ENV, HOME_RENDERER_WEBVIEW_REDIRECTS: bad }), bad).toThrow()
    }
    expect(load({ ...WEBVIEW_ENV, HOME_RENDERER_WEBVIEW_REDIRECTS: 'http://127.0.0.1:5352/' }).webviewRedirects).toEqual(['http://127.0.0.1:5352/'])
  })

  it('운영에서는 http 앱 출처와 http 돌아올 주소를 받지 않는다', () => {
    const prod = {
      HOME_RENDERER_ENV: 'production', HOME_RENDERER_PUBLIC_ORIGIN: 'https://home.example', HOME_RENDERER_DB: '/tmp/x.sqlite',
      GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret',
    }
    expect(loadConfig({ ...prod, ...WEBVIEW_ENV }).webviewOrigins).toEqual([IOS, ANDROID])
    // 운영에서 앱 스킴을 받으면 시작 기록에 경고한다. https만이면 경고가 없다.
    expect(webviewWarning(loadConfig({ ...prod, ...WEBVIEW_ENV }))).toMatch(/homerenderer:\/\/auth\/callback/)
    expect(webviewWarning(loadConfig({ ...prod, ...WEBVIEW_ENV, HOME_RENDERER_WEBVIEW_REDIRECTS: LINK }))).toBeNull()
    expect(webviewWarning(load(WEBVIEW_ENV))).toBeNull()
    expect(() => loadConfig({ ...prod, ...WEBVIEW_ENV, HOME_RENDERER_WEBVIEW_ORIGINS: 'http://localhost' })).toThrow()
    expect(() => loadConfig({ ...prod, ...WEBVIEW_ENV, HOME_RENDERER_WEBVIEW_REDIRECTS: 'http://127.0.0.1/cb' })).toThrow()
  })
})
