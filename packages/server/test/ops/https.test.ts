import { afterEach, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import type { IncomingMessage } from 'node:http'
import { createServerApp, viaHttps, type ServerApp } from '../../src/app.ts'
import { createGoogleLoginProvider } from '../../src/auth/google.ts'
import { loadConfig, proxyWarning } from '../../src/config.ts'
import { directLocal } from '../../src/http/io.ts'
import { createSqliteStore, type SqliteStore } from '../../src/sqlite-store.ts'

/** 운영 설정. Google 제공자는 만들기만 하고 요청을 보내지 않는다(로그인 시작은 주소만 만든다). */
const PROD = {
  HOME_RENDERER_PUBLIC_ORIGIN: 'https://home.example',
  HOME_RENDERER_DB: ':memory:',
  GOOGLE_CLIENT_ID: 'id.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: 'not-a-real-secret',
  HOME_RENDERER_TRUST_PROXY: '1',
}

let app: ServerApp | undefined
let store: SqliteStore | undefined
afterEach(async () => {
  await app?.close()
  await store?.close()
  app = undefined
  store = undefined
})

async function start(env: Record<string, string>) {
  const config = loadConfig(env)
  store = createSqliteStore(':memory:')
  app = createServerApp({
    config, store, provider: createGoogleLoginProvider({ clientId: 'id', clientSecret: 'x' }),
    health: () => ({ release: 'r1', alerts: [] }),
  })
  const address = await app.listen(0, '127.0.0.1')
  return `http://127.0.0.1:${address.port}`
}

const get = (base: string, path: string, headers: Record<string, string> = {}, method = 'GET') =>
  fetch(base + path, { method, headers, redirect: 'manual' })

describe('HTTPS만 받는다(M3-17 기준 5)', () => {
  it('앞단이 HTTP로 받았다고 알린 요청은 HTTPS 주소로 넘기거나(GET) 거절한다', async () => {
    const base = await start(PROD)
    const redirected = await get(base, '/api/spaces?x=1', { 'x-forwarded-proto': 'http', host: 'evil.example' })
    expect(redirected.status).toBe(308)
    // Host 머리글이 아니라 설정의 주소로 보낸다.
    expect(redirected.headers.get('location')).toBe('https://home.example/api/spaces?x=1')
    const chained = await get(base, '/api/health', { 'x-forwarded-proto': 'https, http' })
    expect(chained.status).toBe(308)
    const post = await get(base, '/api/spaces', { 'x-forwarded-proto': 'http', origin: 'https://home.example', 'content-type': 'application/json' }, 'POST')
    expect(post.status).toBe(403)
    expect(await post.json()).toEqual({ error: 'HTTPS_REQUIRED' })
    const mcp = await get(base, '/mcp', { 'x-forwarded-proto': 'http' }, 'POST')
    expect(mcp.status).toBe(403)
  })

  it('HTTPS로 온 요청과 이 기기 안의 건강 확인은 받고, 응답에 HSTS를 붙인다', async () => {
    const base = await start(PROD)
    const viaProxy = await get(base, '/api/health', { 'x-forwarded-proto': 'https', 'x-forwarded-for': '203.0.113.9' })
    expect(viaProxy.status).toBe(200)
    // 바깥에는 살아 있는지만 알린다.
    expect(await viaProxy.json()).toEqual({ ok: true })
    expect(viaProxy.headers.get('strict-transport-security')).toBe('max-age=31536000')
    // 이 기기 안에서 바로 부른 건강 확인(배포)은 release id와 알림을 본다.
    const local = await get(base, '/api/health')
    expect(local.status).toBe(200)
    expect(await local.json()).toEqual({ ok: true, release: 'r1', alerts: [] })
  })

  it('운영 쿠키는 Secure, HttpOnly, __Host- 이름이다', async () => {
    const base = await start(PROD)
    const res = await get(base, '/auth/login', { 'x-forwarded-proto': 'https' })
    expect(res.status).toBe(303)
    const cookie = res.headers.getSetCookie().find((c) => c.startsWith('__Host-hr_login='))
    expect(cookie).toBeDefined()
    expect(cookie).toMatch(/; Secure/)
    expect(cookie).toMatch(/; HttpOnly/)
    expect(cookie).toMatch(/; Path=\//)
    expect(cookie).not.toMatch(/Domain=/i)
  })

  it('HTTP로 온 WebSocket 연결은 받지 않는다', async () => {
    const base = await start(PROD)
    const status = await new Promise<number>((resolve, reject) => {
      const socket = new WebSocket(`${base.replace('http', 'ws')}/api/spaces/s/branches/main/live`, {
        headers: { origin: 'https://home.example', 'x-forwarded-proto': 'http' },
      })
      socket.once('unexpected-response', (_req, res) => {
        resolve(res.statusCode ?? 0)
        res.resume()
        socket.terminate()
      })
      socket.once('open', () => reject(new Error('열렸다')))
      socket.once('error', () => {})
    })
    expect(status).toBe(403)
  })

  it('개발 설정은 HTTP를 그대로 받고 HSTS를 붙이지 않는다', async () => {
    const base = await start({ HOME_RENDERER_ENV: 'development', GOOGLE_CLIENT_ID: 'a', GOOGLE_CLIENT_SECRET: 'b', HOME_RENDERER_DB: ':memory:' })
    const res = await get(base, '/api/health', { 'x-forwarded-proto': 'http' })
    expect(res.status).toBe(200)
    expect(res.headers.get('strict-transport-security')).toBeNull()
  })

  it('앞단을 믿는다고 하지 않으면 X-Forwarded-Proto를 보지 않는다', async () => {
    const { HOME_RENDERER_TRUST_PROXY: _, ...untrusted } = PROD
    const base = await start(untrusted)
    // 루프백에서 온 요청이라 머리글과 관계없이 받는다(같은 기기의 앞단이 직접 HTTP를 넘기는 것으로 본다).
    expect((await get(base, '/api/health', { 'x-forwarded-proto': 'http' })).status).toBe(200)
  })

  it('cloudflare 모드는 Cloudflare가 붙인 CF-Visitor로 판단하고 X-Forwarded-Proto는 보지 않는다', async () => {
    const base = await start({ ...PROD, HOME_RENDERER_TRUST_PROXY: 'cloudflare' })
    expect((await get(base, '/api/spaces', { 'cf-visitor': '{"scheme":"http"}', 'x-forwarded-proto': 'https' })).status).toBe(308)
    const ok = await get(base, '/api/health', { 'cf-visitor': '{"scheme":"https"}', 'x-forwarded-proto': 'http', 'cf-connecting-ip': '203.0.113.9' })
    expect(ok.status).toBe(200)
    expect(await ok.json()).toEqual({ ok: true })
  })
})

/** 소켓 주소와 머리글만 가진 가짜 요청 */
const fakeReq = (remoteAddress: string, headers: Record<string, string> = {}, localAddress = '192.168.0.2') =>
  ({ headers, socket: { remoteAddress, localAddress } }) as unknown as IncomingMessage

describe('HTTPS 판단과 이 기기 안의 요청(M3-17 기준 5)', () => {
  it('믿을 머리글이 없으면 이 기기 안에서 연결한 요청만 HTTPS로 본다', () => {
    for (const trust of [false, 1, 'cloudflare'] as const) {
      expect(viaHttps(fakeReq('192.168.0.10'), trust)).toBe(false)
      expect(viaHttps(fakeReq('203.0.113.9'), trust)).toBe(false)
      expect(viaHttps(fakeReq('127.0.0.1'), trust)).toBe(true)
      expect(viaHttps(fakeReq('::ffff:127.0.0.1'), trust)).toBe(true)
      // 서버를 LAN 주소에 묶고 자기 주소로 부른 경우
      expect(viaHttps(fakeReq('192.168.0.2'), trust)).toBe(true)
    }
  })

  it('앞단을 믿을 때만 그 앞단의 머리글을 본다', () => {
    const lan = '192.168.0.10'
    expect(viaHttps(fakeReq(lan, { 'x-forwarded-proto': 'https' }), false)).toBe(false)
    expect(viaHttps(fakeReq('127.0.0.1', { 'x-forwarded-proto': 'http' }), false)).toBe(true)
    expect(viaHttps(fakeReq(lan, { 'x-forwarded-proto': 'https' }), 1)).toBe(true)
    expect(viaHttps(fakeReq('127.0.0.1', { 'x-forwarded-proto': 'http' }), 1)).toBe(false)
    expect(viaHttps(fakeReq(lan, { 'x-forwarded-proto': 'https' }), 'cloudflare')).toBe(false)
    expect(viaHttps(fakeReq(lan, { 'cf-visitor': '{"scheme":"https"}' }), 'cloudflare')).toBe(true)
    expect(viaHttps(fakeReq('127.0.0.1', { 'cf-visitor': '{"scheme":"http"}' }), 'cloudflare')).toBe(false)
    expect(viaHttps(fakeReq(lan, { 'cf-visitor': 'not json' }), 'cloudflare')).toBe(false)
  })

  it('자세한 건강 상태는 프록시를 거치지 않은 이 기기 안의 요청에만 보인다', () => {
    expect(directLocal(fakeReq('127.0.0.1'))).toBe(true)
    expect(directLocal(fakeReq('::1'))).toBe(true)
    expect(directLocal(fakeReq('127.0.0.1', { 'x-forwarded-for': '203.0.113.9' }))).toBe(false)
    expect(directLocal(fakeReq('127.0.0.1', { 'cf-connecting-ip': '203.0.113.9' }))).toBe(false)
    expect(directLocal(fakeReq('127.0.0.1', { 'x-forwarded-proto': 'https' }))).toBe(false)
    expect(directLocal(fakeReq('192.168.0.10'))).toBe(false)
  })

  it('운영에서 앞단을 믿지 않는데 루프백에 묶여 있으면 HTTPS 검사가 꺼진다고 경고한다', () => {
    const { HOME_RENDERER_TRUST_PROXY: _, ...untrusted } = PROD
    expect(proxyWarning(loadConfig(untrusted))).toMatch(/Caddy면 1, Cloudflare Tunnel이면 cloudflare/)
    expect(proxyWarning(loadConfig({ ...untrusted, HOME_RENDERER_TRUST_PROXY: '0' }))).not.toBeNull()
    expect(proxyWarning(loadConfig(PROD))).toBeNull()
    expect(proxyWarning(loadConfig({ ...PROD, HOME_RENDERER_TRUST_PROXY: 'cloudflare' }))).toBeNull()
    // 루프백이 아닌 주소에 바로 묶은 서버는 앞단 없이 받는 것으로 보고 경고하지 않는다.
    expect(proxyWarning(loadConfig({ ...untrusted, HOME_RENDERER_HOST: '0.0.0.0' }))).toBeNull()
    expect(proxyWarning(loadConfig({ HOME_RENDERER_ENV: 'development', GOOGLE_CLIENT_ID: 'a', GOOGLE_CLIENT_SECRET: 'b', HOME_RENDERER_DB: ':memory:' }))).toBeNull()
  })
})
