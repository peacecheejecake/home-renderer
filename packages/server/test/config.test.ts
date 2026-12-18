import { describe, expect, it } from 'vitest'
import { createServerApp } from '../src/app.ts'
import { createFakeLoginProvider } from '../src/auth/fake.ts'
import { createGoogleLoginProvider } from '../src/auth/google.ts'
import { LoginError } from '../src/auth/provider.ts'
import { DEFAULT_PORT, loadConfig } from '../src/config.ts'
import { createSqliteStore } from '../src/sqlite-store.ts'

const PROD = {
  HOME_RENDERER_PUBLIC_ORIGIN: 'https://home.example',
  HOME_RENDERER_DB: '/var/lib/home-renderer/db.sqlite',
  GOOGLE_CLIENT_ID: 'id.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: 'secret',
}

describe('설정(M3-5 기준 3)', () => {
  it('환경을 적지 않으면 운영으로 보고 가짜 로그인을 켤 수 없다', () => {
    expect(loadConfig(PROD)).toMatchObject({ env: 'production', port: DEFAULT_PORT, secureCookies: true, login: { provider: 'google' } })
    expect(() => loadConfig({ ...PROD, HOME_RENDERER_LOGIN: 'fake' })).toThrow(/가짜 로그인/)
    expect(() => loadConfig({ ...PROD, HOME_RENDERER_ENV: 'production', HOME_RENDERER_LOGIN: 'fake' })).toThrow(/가짜 로그인/)
  })

  it('운영 설정으로는 가짜 제공자를 붙인 서버를 만들 수 없다', () => {
    const store = createSqliteStore(':memory:')
    const config = loadConfig(PROD)
    const fake = createFakeLoginProvider({ publicOrigin: config.publicOrigin })
    expect(() => createServerApp({ config, store, provider: fake })).toThrow(/가짜 로그인/)
    // 개발 설정이라도 Google로 적어 두고 가짜를 붙이면 막는다.
    const dev = loadConfig({ HOME_RENDERER_ENV: 'development', GOOGLE_CLIENT_ID: 'a', GOOGLE_CLIENT_SECRET: 'b' })
    expect(() => createServerApp({ config: dev, store, provider: fake })).toThrow(/가짜 로그인/)
    void store.close()
  })

  it('운영은 HTTPS 주소, DB 경로, Google 설정이 있어야 한다', () => {
    expect(() => loadConfig({ ...PROD, HOME_RENDERER_PUBLIC_ORIGIN: 'http://home.example' })).toThrow(/HTTPS/)
    expect(() => loadConfig({ ...PROD, HOME_RENDERER_PUBLIC_ORIGIN: undefined })).toThrow(/PUBLIC_ORIGIN/)
    expect(() => loadConfig({ ...PROD, HOME_RENDERER_DB: undefined })).toThrow(/HOME_RENDERER_DB/)
    expect(() => loadConfig({ ...PROD, GOOGLE_CLIENT_SECRET: undefined })).toThrow(/GOOGLE_CLIENT_SECRET/)
    expect(() => loadConfig({ ...PROD, HOME_RENDERER_PUBLIC_ORIGIN: 'https://home.example/' })).toThrow(/형식/)
    expect(() => loadConfig({ ...PROD, HOME_RENDERER_ENV: 'staging' })).toThrow()
  })

  it('개발 설정은 가짜 로그인과 5331번 포트, 앱 주소를 허용 Origin으로 쓴다', () => {
    const config = loadConfig({ HOME_RENDERER_ENV: 'development', HOME_RENDERER_LOGIN: 'fake' })
    expect(config).toMatchObject({
      port: 5331, host: '127.0.0.1', publicOrigin: 'http://localhost:5331', appOrigin: 'http://localhost:5304',
      secureCookies: false, login: { provider: 'fake' },
    })
    expect(config.allowedOrigins).toEqual(['http://localhost:5331', 'http://localhost:5304'])
  })
})

describe('Google 제공자(실제 요청 없이)', () => {
  const now = Date.UTC(2026, 11, 18)
  const idToken = (claims: Record<string, unknown>) =>
    ['e30', Buffer.from(JSON.stringify(claims)).toString('base64url'), 'sig'].join('.')
  const good = {
    iss: 'https://accounts.google.com', aud: 'id', sub: '1234', email: 'a@example.com', email_verified: true,
    name: '민지', nonce: 'n', exp: now / 1000 + 3600,
  }
  const provider = (claims: Record<string, unknown>, status = 200) => {
    const calls: { url: string; body: string }[] = []
    const fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: String(init.body) })
      return new Response(JSON.stringify({ id_token: idToken(claims) }), { status })
    }) as unknown as typeof globalThis.fetch
    return { calls, p: createGoogleLoginProvider({ clientId: 'id', clientSecret: 'secret', fetch, now: () => now }) }
  }
  const exchange = (claims: Record<string, unknown>, status?: number) =>
    provider(claims, status).p.exchange({ code: 'c', codeVerifier: 'v', redirectUri: 'https://home.example/auth/callback' })

  it('인가 주소에 state, nonce, PKCE를 넣는다', () => {
    const url = new URL(provider(good).p.authorizationUrl({ state: 's', nonce: 'n', codeChallenge: 'cc', redirectUri: 'https://home.example/auth/callback' }))
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth')
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: 'id', state: 's', nonce: 'n', code_challenge: 'cc', code_challenge_method: 'S256', scope: 'openid email profile',
    })
    expect(url.href).not.toContain('secret')
  })

  it('맞는 ID 토큰이면 sub로 사람을 돌려준다', async () => {
    const { p, calls } = provider(good)
    const result = await p.exchange({ code: 'c', codeVerifier: 'v', redirectUri: 'https://home.example/auth/callback' })
    expect(result).toEqual({ identity: { provider: 'google', subject: '1234', email: 'a@example.com', name: '민지' }, nonce: 'n' })
    expect(calls[0]!.url).toBe('https://oauth2.googleapis.com/token')
    expect(new URLSearchParams(calls[0]!.body).get('code_verifier')).toBe('v')
  })

  it('확인되지 않은 이메일은 저장하지 않는다', async () => {
    expect((await exchange({ ...good, email_verified: false })).identity.email).toBeNull()
  })

  it('iss, aud, exp, sub가 틀리거나 응답이 실패면 거절한다', async () => {
    for (const claims of [
      { ...good, iss: 'https://evil.example' },
      { ...good, aud: 'other' },
      { ...good, aud: ['id', 'other'] },
      { ...good, exp: now / 1000 - 3600 },
      { ...good, sub: undefined },
    ]) {
      await expect(exchange(claims), JSON.stringify(claims)).rejects.toBeInstanceOf(LoginError)
    }
    await expect(exchange(good, 400)).rejects.toBeInstanceOf(LoginError)
  })
})
