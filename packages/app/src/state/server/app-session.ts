import type { SecretStore } from '@home-renderer/platform'

/**
 * 웹뷰 앱의 서버 로그인(M5-13, 계획 2.9·결정 9). 웹은 같은 출처의 쿠키로 로그인하므로 이것을 쓰지 않는다.
 *
 * 1. begin: 검증값(verifier)과 state를 만들어 비밀값 저장소에 두고(시스템 브라우저에 있는 동안 OS가 앱을 끝내도 남게),
 *    서버의 /auth/app/start 주소를 돌려준다. 앱은 그 주소를 시스템 브라우저로 연다(platform.auth.openLogin).
 * 2. finish: 서버가 앱 주소로 돌려준 code와 state를 받아, state가 맞으면 검증값과 함께 /auth/app/token으로 보내
 *    앱 세션 토큰을 받는다. 진행 중인 시도는 한 번 쓰고 지운다.
 * 3. 서버 요청에는 토큰을 Authorization: Bearer로, WebSocket에는 하위 프로토콜로 붙인다. 쿠키는 보내지 않는다.
 *    토큰은 주소(쿼리)에 싣지 않는다.
 */

/** 서버 app.ts의 LIVE_PROTOCOL, LIVE_TOKEN_PREFIX와 같은 값 */
export const LIVE_PROTOCOL = 'home-renderer'
export const LIVE_TOKEN_PREFIX = 'home-renderer.token.'

const TOKEN_KEY = 'app-session'
const PENDING_KEY = 'app-login'
/** 서버의 로그인 시도 유효 시간(10분)과 같다. 그보다 오래된 시도의 응답은 받지 않는다. */
const PENDING_TTL_MS = 10 * 60 * 1000

export interface AppLoginTarget {
  /** 서버 출처(앱 빌드의 HOME_RENDERER_SERVER_ORIGIN) */
  serverOrigin: string
  /** 서버가 로그인 뒤 돌려보낼 앱 주소. 서버의 HOME_RENDERER_WEBVIEW_REDIRECTS에 있어야 한다. */
  redirect: string
}

interface Pending {
  state: string
  verifier: string
  /** 로그인 뒤 돌아갈 앱 안 경로 */
  returnTo: string
  at: number
}

/** 로그인을 끝내지 못했다. 사용자가 다시 시도하면 된다. */
export class AppLoginError extends Error {
  override name = 'AppLoginError'
}

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
const random = (size: number) => base64url(crypto.getRandomValues(new Uint8Array(size)))
const challengeOf = async (verifier: string) =>
  base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))))

function parsePending(value: string | null): Pending | null {
  if (!value) return null
  try {
    const p = JSON.parse(value) as Partial<Pending>
    return typeof p.state === 'string' && typeof p.verifier === 'string' && typeof p.returnTo === 'string' && typeof p.at === 'number'
      ? p as Pending : null
  } catch {
    return null
  }
}

export class AppSession {
  readonly target: AppLoginTarget
  private readonly secrets: SecretStore
  private readonly baseFetch: typeof fetch
  private readonly now: () => number
  /** undefined면 아직 저장소에서 읽지 않았다. */
  private cached: string | null | undefined

  constructor(secrets: SecretStore, target: AppLoginTarget, options: { fetch?: typeof fetch; now?: () => number } = {}) {
    this.secrets = secrets
    this.target = target
    this.baseFetch = options.fetch ?? ((input, init) => fetch(input, init))
    this.now = options.now ?? Date.now
  }

  /** 저장된 앱 세션 토큰. 처음 한 번 저장소에서 읽는다. */
  async token(): Promise<string | null> {
    if (this.cached === undefined) this.cached = await this.secrets.get(TOKEN_KEY)
    return this.cached
  }

  /** 토큰이 있으면 붙이고 쿠키는 보내지 않는 fetch. ServerApi와 서버 라이브러리·메모 클라이언트에 넘긴다. */
  readonly fetch: typeof fetch = async (input, init = {}) => {
    const token = await this.token()
    const headers = new Headers(init.headers)
    if (token) headers.set('authorization', `Bearer ${token}`)
    return this.baseFetch(input, { ...init, headers, credentials: 'omit' })
  }

  /**
   * 토큰을 하위 프로토콜로 붙인 WebSocket. 브라우저 WebSocket은 머리글을 붙일 수 없고 주소에는 토큰을 싣지 않는다.
   * 동기로 만들어야 하므로 이미 읽어 둔 토큰을 쓴다(첫 서버 요청 전에 token()이 끝나 있다).
   */
  socket(url: string): WebSocket {
    const token = this.cached
    return token ? new WebSocket(url, [LIVE_PROTOCOL, LIVE_TOKEN_PREFIX + token]) : new WebSocket(url)
  }

  /** 로그인을 시작할 서버 주소. 진행 중인 시도를 저장한 뒤 돌려준다. 앞서 시작한 시도는 덮어쓴다. */
  async begin(returnTo: string): Promise<string> {
    const verifier = random(32)
    const state = random(16)
    const pending: Pending = { state, verifier, returnTo, at: this.now() }
    await this.secrets.set(PENDING_KEY, JSON.stringify(pending))
    const url = new URL('/auth/app/start', this.target.serverOrigin)
    url.searchParams.set('challenge', await challengeOf(verifier))
    url.searchParams.set('state', state)
    url.searchParams.set('redirect', this.target.redirect)
    return url.href
  }

  /** 서버가 로그인 뒤 돌려보낸 앱 주소인지. 주소만 본다(state 확인은 finish가 한다). */
  isCallback(url: string): boolean {
    const [head, query] = url.split('#')[0]!.split('?')
    if (head !== this.target.redirect || !query) return false
    const params = new URLSearchParams(query)
    return params.has('state') && (params.has('code') || params.has('error'))
  }

  /**
   * 돌아온 주소로 로그인을 끝낸다. 끝내면 로그인 전에 있던 앱 안 경로를 돌려준다.
   * 이 앱이 시작한 시도가 아니거나(state가 다름), 오래되었거나, 사용자가 취소했으면 null이다.
   * 서버가 코드를 받지 않으면 AppLoginError, 서버에 닿지 않으면 fetch의 오류를 던진다. 어느 경우든 시도는 다시 쓰지 않는다.
   */
  async finish(url: string): Promise<{ returnTo: string } | null> {
    if (!this.isCallback(url)) return null
    const params = new URLSearchParams(url.split('#')[0]!.split('?')[1])
    const pending = parsePending(await this.secrets.get(PENDING_KEY))
    // 다른 시도의 응답이나 남이 만든 주소는 진행 중인 시도를 건드리지 않고 버린다.
    if (!pending || params.get('state') !== pending.state) return null
    await this.secrets.delete(PENDING_KEY)
    const code = params.get('code')
    if (!code || params.has('error') || this.now() - pending.at > PENDING_TTL_MS) return null
    const res = await this.baseFetch(new URL('/auth/app/token', this.target.serverOrigin).href, {
      method: 'POST', credentials: 'omit', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code, verifier: pending.verifier }),
    })
    const data = await res.json().catch(() => null) as { token?: unknown } | null
    if (!res.ok || typeof data?.token !== 'string') throw new AppLoginError(`앱 로그인을 끝내지 못했습니다(${res.status})`)
    await this.secrets.set(TOKEN_KEY, data.token)
    this.cached = data.token
    return { returnTo: pending.returnTo }
  }

  /** 이 기기의 토큰을 지운다(로그아웃, 서버가 토큰을 받지 않을 때). */
  async clear(): Promise<void> {
    this.cached = null
    await this.secrets.delete(TOKEN_KEY)
  }
}
