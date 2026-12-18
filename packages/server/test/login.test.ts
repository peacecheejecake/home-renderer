import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { safeReturnTo } from '../src/routes/auth.ts'
import { APP_ORIGIN, Browser, startServer, type Harness } from './helpers.ts'

let h: Harness
beforeEach(async () => {
  h = await startServer()
})
afterEach(async () => {
  await h.close()
})

describe('로그인과 로그아웃(M3-5 기준 1)', () => {
  it('가짜 제공자 화면으로 로그인하면 세션 쿠키가 생기고 앱으로 돌아간다', async () => {
    const b = new Browser(h)
    const start = await b.get('/auth/login?returnTo=%2Fspaces%2Fabc%3Fview%3D3d')
    expect(start.status).toBe(303)
    const authorize = new URL(start.location!)
    expect(authorize.origin).toBe(h.config.publicOrigin)
    // 가짜 화면을 그대로 거친다: GET으로 폼을 받고 POST로 승인한다.
    const form = await b.get(authorize.pathname + authorize.search)
    expect(form.status).toBe(200)
    expect(form.text).toContain('가짜 로그인')
    const fields = new URLSearchParams([...authorize.searchParams, ['sub', 'google-sub-1'], ['name', '민지'], ['email', 'm@example.com']])
    const approved = await b.request('POST', '/auth/fake/authorize', { body: fields.toString() })
    expect(approved.status).toBe(303)
    const back = new URL(approved.location!)
    const done = await b.get(back.pathname + back.search)
    expect(done.status).toBe(303)
    expect(done.location).toBe(`${APP_ORIGIN}/spaces/abc?view=3d`)
    expect(await b.me()).toMatchObject({ name: '민지', email: 'm@example.com' })
  })

  it('세션 쿠키는 스크립트가 읽을 수 없고 다른 사이트의 쓰기 요청에 붙지 않는다', async () => {
    const b = new Browser(h)
    await b.login('a')
    const session = b.lastSetCookie.find((c) => c.startsWith('hr_session='))!
    expect(session).toMatch(/; HttpOnly/)
    expect(session).toMatch(/; SameSite=Lax/)
    expect(session).toMatch(/; Path=\//)
  })

  it('HTTPS 주소에서는 Secure와 __Host- 쿠키를 쓴다', async () => {
    const s = await startServer({ env: { HOME_RENDERER_PUBLIC_ORIGIN: 'https://home.example', HOME_RENDERER_APP_ORIGIN: 'https://home.example' } })
    try {
      const b = new Browser(s, 'https://home.example')
      await b.login('a')
      const session = b.lastSetCookie.find((c) => c.startsWith('__Host-hr_session='))!
      expect(session).toMatch(/; Secure/)
      expect(session).toMatch(/; HttpOnly/)
      expect(await b.me()).not.toBeNull()
    } finally {
      await s.close()
    }
  })

  it('같은 sub는 같은 사람이고 이름과 이메일은 새 값으로 바뀐다', async () => {
    const a = new Browser(h)
    await a.login({ sub: 's1', name: '처음', email: 'x@example.com' })
    const first = await a.me()
    const b = new Browser(h)
    await b.login({ sub: 's1', name: '바뀐 이름', email: 'y@example.com' })
    expect(await b.me()).toEqual({ id: first!.id, name: '바뀐 이름', email: 'y@example.com' })
  })

  it('로그아웃하면 그 세션만 끝나고 쿠키를 지운다', async () => {
    const phone = new Browser(h)
    const laptop = new Browser(h)
    await phone.login('a')
    await laptop.login('a')
    const res = await phone.request('POST', '/auth/logout')
    expect(res.status).toBe(204)
    expect(phone.lastSetCookie.some((c) => c.startsWith('hr_session=;') && c.includes('Max-Age=0'))).toBe(true)
    expect(await phone.me()).toBeNull()
    expect(await laptop.me()).not.toBeNull()
  })

  it('로그아웃한 세션 값을 다시 보내도 쓸 수 없다', async () => {
    const b = new Browser(h)
    await b.login('a')
    const copy = new Map(b.cookies)
    await b.request('POST', '/auth/logout')
    for (const [k, v] of copy) b.cookies.set(k, v)
    expect(await b.me()).toBeNull()
  })

  it('모든 기기에서 로그아웃하면 그 사람의 세션이 모두 끝난다', async () => {
    const phone = new Browser(h)
    const laptop = new Browser(h)
    const other = new Browser(h)
    await phone.login('a')
    await laptop.login('a')
    await other.login('b')
    expect((await laptop.request('POST', '/auth/logout-all')).status).toBe(204)
    expect(await phone.me()).toBeNull()
    expect(await laptop.me()).toBeNull()
    expect(await other.me()).not.toBeNull()
  })

  it('세션은 30일 뒤 만료된다', async () => {
    const b = new Browser(h)
    await b.login('a')
    h.clock.now += h.config.sessionTtlMs - 1
    expect(await b.me()).not.toBeNull()
    h.clock.now += 1
    expect(await b.me()).toBeNull()
  })

  it('로그인 전 쿠키가 없는 요청은 401이다', async () => {
    const b = new Browser(h)
    expect((await b.get('/api/me')).status).toBe(401)
    b.cookies.set('hr_session', 'made-up')
    expect((await b.get('/api/me')).status).toBe(401)
  })
})

describe('잘못된 로그인 응답을 거절한다(M3-5 기준 2)', () => {
  it('state가 틀리면 거절한다', async () => {
    const b = new Browser(h)
    const request = await b.startLogin()
    const code = h.fake.approve(request, { sub: 'a' })
    const res = await b.callback(code, 'not-the-state')
    expect(res.status).toBe(400)
    expect(await b.me()).toBeNull()
  })

  it('nonce가 틀리거나 없으면 거절한다', async () => {
    for (const nonce of ['other-nonce', null]) {
      const b = new Browser(h)
      const request = await b.startLogin()
      const code = h.fake.approve(request, { sub: 'a' }, { nonce })
      expect((await b.callback(code, request.state)).status).toBe(400)
      expect(await b.me()).toBeNull()
    }
  })

  it('10분이 지난 로그인 시도는 거절한다', async () => {
    // 코드는 시계를 넘긴 뒤에 만든다. 먼저 만들면 가짜 코드의 수명(60초)에 걸려 시도 만료를 시험하지 못한다.
    const late = new Browser(h)
    const expired = await late.startLogin()
    h.clock.now += h.config.loginTtlMs
    expect((await late.callback(h.fake.approve(expired, { sub: 'a' }), expired.state)).status).toBe(400)
    expect(await late.me()).toBeNull()

    const edge = new Browser(h)
    const request = await edge.startLogin()
    h.clock.now += h.config.loginTtlMs - 1
    expect((await edge.callback(h.fake.approve(request, { sub: 'a' }), request.state)).status).toBe(303)
    expect(await edge.me()).not.toBeNull()
  })

  it('만료된 로그인 시도는 새 로그인을 시작할 때도 지운다', async () => {
    const b = new Browser(h)
    for (let i = 0; i < 5; i++) await b.startLogin()
    const count = () => (h.store.db.prepare('SELECT COUNT(*) AS n FROM login_attempts').get() as { n: number }).n
    expect(count()).toBe(5)
    h.clock.now += h.config.loginTtlMs
    await b.startLogin()
    expect(count()).toBe(1)
  })

  it('같은 로그인 응답을 다시 쓰면 거절한다', async () => {
    const b = new Browser(h)
    const request = await b.startLogin()
    const code = h.fake.approve(request, { sub: 'a' })
    // 로그인 쿠키를 남겨 두어 시도 자체가 한 번만 쓰이는지 본다.
    const binding = new Map(b.cookies)
    expect((await b.callback(code, request.state)).status).toBe(303)
    const replay = new Browser(h)
    for (const [k, v] of binding) replay.cookies.set(k, v)
    expect((await replay.callback(code, request.state)).status).toBe(400)
    expect(await replay.me()).toBeNull()
  })

  it('실패한 응답도 시도를 써 버린다', async () => {
    const b = new Browser(h)
    const request = await b.startLogin()
    const binding = new Map(b.cookies)
    const bad = h.fake.approve(request, { sub: 'a' }, { nonce: 'x' })
    expect((await b.callback(bad, request.state)).status).toBe(400)
    // 실패로 지워진 로그인 쿠키를 되살려, state 자체가 이미 쓰였는지만 본다.
    for (const [k, v] of binding) b.cookies.set(k, v)
    const good = h.fake.approve(request, { sub: 'a' })
    expect((await b.callback(good, request.state)).status).toBe(400)
    expect(await b.me()).toBeNull()
  })

  it('다른 브라우저에서 시작한 로그인 응답은 받지 않는다(로그인 CSRF)', async () => {
    const attacker = new Browser(h)
    const request = await attacker.startLogin()
    const code = h.fake.approve(request, { sub: 'attacker' })
    const victim = new Browser(h)
    expect((await victim.callback(code, request.state)).status).toBe(400)
    expect(await victim.me()).toBeNull()
  })

  it('제공자가 거절하거나 코드가 없으면 거절한다', async () => {
    const b = new Browser(h)
    const request = await b.startLogin()
    expect((await b.get(`/auth/callback?error=access_denied&state=${request.state}`)).status).toBe(400)
    const again = await b.startLogin()
    expect((await b.callback('made-up-code', again.state)).status).toBe(400)
  })

  it('로그인 뒤 외부 주소로 보내지 않는다', async () => {
    const cases: [string, string][] = [
      ['https://evil.example/x', '/'],
      ['//evil.example/x', '/'],
      ['/\\evil.example', '/'],
      ['\\\\evil.example', '/'],
      ['/%5Cevil.example', '/%5Cevil.example'],
      ['javascript:alert(1)', '/'],
      ['/ok\n/x', '/'],
      ['/spaces/a?b=1#c', '/spaces/a?b=1#c'],
    ]
    for (const [input, expected] of cases) {
      expect(safeReturnTo(input), input).toBe(expected)
      const b = new Browser(h)
      const res = await b.login('a', input)
      expect(res.location, input).toBe(APP_ORIGIN + expected)
      expect(new URL(res.location!).origin).toBe(APP_ORIGIN)
    }
  })

  it('가짜 화면은 이 서버의 콜백이 아닌 곳으로 보내지 않는다', async () => {
    const b = new Browser(h)
    const request = await b.startLogin()
    const fields = new URLSearchParams({
      state: request.state, nonce: request.nonce, code_challenge: request.codeChallenge,
      redirect_uri: 'https://evil.example/cb', sub: 'a',
    })
    const res = await b.request('POST', '/auth/fake/authorize', { body: fields.toString() })
    expect(res.status).toBe(400)
    expect(res.location).toBeNull()
  })

  it('로그인 시작과 콜백은 주소마다 횟수를 제한한다', async () => {
    const s = await startServer({ extra: { loginRatePerMinute: 30 } })
    try {
      const b = new Browser(s)
      let limited = 0
      for (let i = 0; i < 35; i++) if ((await b.get('/auth/login')).status === 429) limited++
      expect(limited).toBe(5)
      expect((await b.get('/auth/callback?state=a&code=b')).status).toBe(429)
      s.clock.now += 60_000
      expect((await b.get('/auth/login')).status).toBe(303)
    } finally {
      await s.close()
    }
  })
})
