import type { LoginCallback, LoginOpener } from '@home-renderer/platform'
import { Store } from '../store.ts'
import type { ServerApi, ServerUser } from './api.ts'
import type { AppSession } from './app-session.ts'

/**
 * 로그인 상태. 로그인하지 않았거나 서버에 닿지 않아도 이 기기의 집은 그대로 쓴다(M3-13 기준 5).
 * - checking: 처음 확인하는 중
 * - offline: 서버에 닿지 않는다(꺼짐, 끊김). 다시 확인할 수 있다
 * - signedOut: 로그인하지 않았다
 * - signedIn: 로그인했다
 */
export type AccountState =
  | { status: 'checking' }
  | { status: 'offline' }
  | { status: 'signedOut' }
  | { status: 'signedIn'; user: ServerUser }

/** 서버 지역의 기본값. 배포할 때 VITE_SERVER_REGION으로 바꾼다(계획 6장 1번: Lightsail 서울). */
export const DEFAULT_REGION = '서울'
export const serverRegion = (): string => (import.meta.env?.VITE_SERVER_REGION as string | undefined)?.trim() || DEFAULT_REGION

export class Account extends Store<AccountState> {
  readonly api: ServerApi
  private readonly auth: LoginOpener
  /** 웹뷰 앱이면 앱 세션 토큰(M5-13). 웹은 쿠키로 로그인하므로 없다. */
  private readonly app: AppSession | null
  private turn = 0

  constructor(api: ServerApi, auth: LoginOpener, app: AppSession | null = null) {
    super({ status: 'checking' })
    this.api = api
    this.auth = auth
    this.app = app
  }

  /** 서버에 다시 묻는다. 실패하지 않는다. 늦게 온 답이 나중 답을 덮지 않는다. */
  refresh = async (): Promise<void> => {
    const mine = ++this.turn
    let next: AccountState
    try {
      const sent = await this.app?.token() ?? null
      const user = await this.api.session()
      // 서버가 앱 토큰을 받지 않으면(로그아웃, 다른 기기에서 모두 로그아웃, 만료, 탈퇴) 이 기기에서도 지운다.
      // 묻는 사이에 새로 로그인해 토큰이 바뀌었으면 새 토큰은 그대로 둔다.
      if (!user && this.app && sent !== null && await this.app.token() === sent) await this.app.clear()
      next = user ? { status: 'signedIn', user } : { status: 'signedOut' }
    } catch {
      // 끊김이든 서버 오류든 지금은 서버를 쓸 수 없다. 이 기기의 집은 그대로 쓴다.
      next = { status: 'offline' }
    }
    if (mine === this.turn) this.set(next)
  }

  /**
   * 로그인 화면을 연다. 로그인 뒤 returnTo(기본은 지금 화면의 경로와 #)로 돌아온다.
   * 웹은 페이지를 떠나므로 끝나지 않는다. 앱은 시스템 브라우저에서 로그인하고 돌아온 주소로 로그인을 끝낸다(finishLogin).
   */
  async signIn(returnTo = location.pathname + location.search + location.hash): Promise<LoginCallback | null> {
    if (!this.app) return this.auth.openLogin(this.api.loginUrl(returnTo))
    const back = await this.auth.openLogin(await this.app.begin(returnTo))
    if (!back) return null
    // 끝내지 못하면(서버가 코드를 받지 않음, 끊김) 로그인하지 않은 상태로 남고 사용자가 다시 시도한다. 상태는 finishLogin이 다시 묻는다.
    const target = await this.finishLogin(back.url).catch(() => null)
    // 앱은 페이지를 떠나지 않았으므로 로그인 전에 가려던 앱 안 경로(#)로 옮긴다(공유 링크로 들어가기 등).
    if (target !== null && typeof location !== 'undefined') {
      const hash = new URL(target, 'app://return.invalid/').hash
      if (hash && hash !== location.hash) location.hash = hash
    }
    return back
  }

  /**
   * 앱: 서버가 돌려보낸 주소로 로그인을 끝내고 상태를 다시 묻는다. 끝냈으면 로그인 전의 앱 안 경로를 돌려준다.
   * 이 앱이 시작한 로그인의 응답이 아니거나 취소했으면 null이다. 앱을 다시 시작하며 그 주소로 열린 경우에도 쓴다.
   */
  finishLogin = async (url: string): Promise<string | null> => {
    if (!this.app) return null
    let done: { returnTo: string } | null = null
    try {
      done = await this.app.finish(url)
    } finally {
      await this.refresh()
    }
    return done?.returnTo ?? null
  }

  /** 이 브라우저(앱이면 이 기기)에서만 로그아웃한다. 이 기기의 집은 그대로다. */
  signOut = async (): Promise<void> => {
    this.turn += 1
    await this.api.logout()
    await this.app?.clear()
    this.set({ status: 'signedOut' })
  }

  userId(): string | null {
    const state = this.get()
    return state.status === 'signedIn' ? state.user.id : null
  }
}
