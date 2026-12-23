import type { LoginOpener } from '@home-renderer/platform'
import { createMemorySecretStore } from '@home-renderer/platform/web'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Account } from '../src/state/server/account.ts'
import { ServerApi } from '../src/state/server/api.ts'
import { AppLoginError, AppSession } from '../src/state/server/app-session.ts'
import { ORIGIN, startTestServer, type TestServer } from './server-support.ts'

/** 웹뷰 앱의 출처. Node의 fetch는 Origin을 붙이지 않으므로 웹뷰가 하듯 붙인다. */
const WEBVIEW = 'capacitor://localhost'
const LINK = 'https://home.example/app/callback'

let server: TestServer
beforeEach(async () => {
  server = await startTestServer({ HOME_RENDERER_WEBVIEW_ORIGINS: WEBVIEW, HOME_RENDERER_WEBVIEW_REDIRECTS: LINK })
})
afterEach(async () => {
  await server.close()
})

/** 웹뷰가 보내는 요청: 앱 출처를 붙이고 쿠키는 없다. 붙인 머리글을 기록한다. */
function webviewFetch(seen: Headers[] = []): typeof fetch {
  return (input, init = {}) => {
    const headers = new Headers(init.headers)
    headers.set('origin', WEBVIEW)
    seen.push(headers)
    expect(init.credentials).toBe('omit')
    return fetch(input, { ...init, headers })
  }
}

/** 시스템 브라우저 대신: 서버 주소를 열어 (로그인한 브라우저로) 확인을 누르고, 돌아온 앱 주소를 준다. */
function systemBrowser(browser: typeof fetch, decision: 'allow' | 'cancel' = 'allow', seen: string[] = []): LoginOpener {
  return {
    launchUrl: async () => null,
    async openLogin(url) {
      seen.push(url)
      const start = await browser(url)
      const confirmUrl = start.headers.get('location')!
      const attempt = new URL(confirmUrl).searchParams.get('attempt')!
      const page = await browser(`${server.base}/auth/app/confirm?attempt=${attempt}`)
      expect(page.status).toBe(200)
      const done = await browser(`${server.base}/auth/app/confirm`, {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: ORIGIN },
        body: new URLSearchParams({ attempt, decision }).toString(),
      })
      expect(done.status).toBe(303)
      return { url: done.headers.get('location')! }
    },
  }
}

async function setUp(decision: 'allow' | 'cancel' = 'allow') {
  const browser = await server.login('민지')
  const secrets = createMemorySecretStore()
  const seen: Headers[] = []
  const app = new AppSession(secrets, { serverOrigin: server.base, redirect: LINK }, { fetch: webviewFetch(seen) })
  const api = new ServerApi({ baseUrl: server.base, fetch: app.fetch })
  const opened: string[] = []
  const account = new Account(api, systemBrowser(browser.fetch, decision, opened), app)
  return { browser, secrets, app, api, account, seen, opened }
}

describe('앱 로그인(M5-13 기준 1·4)', () => {
  it('시스템 브라우저로 열고 돌아온 주소로 앱 세션 토큰을 받아 로그인한다', async () => {
    const { account, secrets, opened, seen } = await setUp()
    expect(account.get().status).toBe('checking')
    await account.signIn('/#/x')
    expect(account.get()).toMatchObject({ status: 'signedIn', user: { name: '민지' } })
    // 서버에 연 주소에는 challenge만 있고 검증값은 없다.
    const start = new URL(opened[0]!)
    expect(start.pathname).toBe('/auth/app/start')
    expect(start.searchParams.get('challenge')).toMatch(/^[\w-]{43}$/)
    expect(start.searchParams.get('redirect')).toBe(LINK)
    const token = await secrets.get('app-session')
    expect(token).toMatch(/^[\w-]{43}$/)
    expect(opened[0]).not.toContain(token!)
    // 서버 요청에는 Bearer로 붙는다.
    expect(seen.at(-1)!.get('authorization')).toBe(`Bearer ${token}`)
    // 진행 중인 시도는 지웠다.
    expect(await secrets.get('app-login')).toBeNull()
  })

  it('로그인한 뒤 서버의 집을 만들고 목록을 본다(같은 권한 함수)', async () => {
    const { account, api } = await setUp()
    await account.signIn('/')
    const space = await api.call('POST', '/api/spaces', { json: { name: '앱의 집' } })
    expect((await api.spaces()).map((s) => s.id)).toEqual([space.id])
  })

  it('로그아웃하면 이 기기의 토큰을 지우고 서버도 그 토큰을 받지 않는다', async () => {
    const { account, app, secrets } = await setUp()
    await account.signIn('/')
    const token = (await secrets.get('app-session'))!
    await account.signOut()
    expect(account.get().status).toBe('signedOut')
    expect(await app.token()).toBeNull()
    const res = await fetch(`${server.base}/api/me`, { headers: { origin: WEBVIEW, authorization: `Bearer ${token}` } })
    expect(res.status).toBe(401)
  })

  it('다른 기기에서 모두 로그아웃하면 다음 확인에서 이 기기의 토큰도 지운다', async () => {
    const { account, app, browser } = await setUp()
    await account.signIn('/')
    await browser.fetch(`${server.base}/auth/logout-all`, { method: 'POST' })
    await account.refresh()
    expect(account.get().status).toBe('signedOut')
    expect(await app.token()).toBeNull()
  })

  it('취소하면 로그인하지 않은 채로 남는다', async () => {
    const { account, app } = await setUp('cancel')
    await account.signIn('/')
    expect(account.get().status).toBe('signedOut')
    expect(await app.token()).toBeNull()
  })

  it('이 앱이 시작하지 않은 응답(state가 다름)은 버리고 진행 중인 시도는 남긴다', async () => {
    const { app, secrets } = await setUp()
    await app.begin('/')
    const pending = await secrets.get('app-login')
    expect(await app.finish(`${LINK}?code=${'a'.repeat(43)}&state=${'b'.repeat(22)}`)).toBeNull()
    expect(await secrets.get('app-login')).toBe(pending)
    expect(await app.finish(`https://evil.example/app/callback?code=x&state=${JSON.parse(pending!).state}`)).toBeNull()
    expect(await secrets.get('app-login')).toBe(pending)
  })

  it('시도는 한 번만 쓰이고 10분이 지나면 받지 않는다', async () => {
    let now = 0
    const secrets = createMemorySecretStore()
    const app = new AppSession(secrets, { serverOrigin: server.base, redirect: LINK }, { fetch: webviewFetch(), now: () => now })
    await app.begin('/')
    const state = JSON.parse((await secrets.get('app-login'))!).state as string
    now = 10 * 60 * 1000 + 1
    expect(await app.finish(`${LINK}?code=${'a'.repeat(43)}&state=${state}`)).toBeNull()
    expect(await secrets.get('app-login')).toBeNull()
    expect(await app.finish(`${LINK}?code=${'a'.repeat(43)}&state=${state}`)).toBeNull()
  })

  it('서버가 코드를 받지 않으면 AppLoginError이고 토큰을 두지 않는다', async () => {
    const { app } = await setUp()
    await app.begin('/')
    const state = JSON.parse((await (app as unknown as { secrets: { get(k: string): Promise<string> } }).secrets.get('app-login'))).state as string
    await expect(app.finish(`${LINK}?code=${'a'.repeat(43)}&state=${state}`)).rejects.toBeInstanceOf(AppLoginError)
    expect(await app.token()).toBeNull()
  })

  it('돌아온 주소인지는 허용한 앱 주소와 code·state로만 판단한다', async () => {
    const app = new AppSession(createMemorySecretStore(), { serverOrigin: server.base, redirect: 'http://127.0.0.1:5352/' })
    expect(app.isCallback('http://127.0.0.1:5352/?code=a&state=b')).toBe(true)
    expect(app.isCallback('http://127.0.0.1:5352/?error=access_denied&state=b#/x')).toBe(true)
    expect(app.isCallback('http://127.0.0.1:5352/')).toBe(false)
    expect(app.isCallback('http://127.0.0.1:5352/#/x')).toBe(false)
    expect(app.isCallback('http://127.0.0.1:5352/other?code=a&state=b')).toBe(false)
    expect(app.isCallback('http://127.0.0.1:5353/?code=a&state=b')).toBe(false)
  })
})
