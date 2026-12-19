import type { LoginCallback, LoginOpener } from '@home-renderer/platform'
import { Store } from '../store.ts'
import type { ServerApi, ServerUser } from './api.ts'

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
  private turn = 0

  constructor(api: ServerApi, auth: LoginOpener) {
    super({ status: 'checking' })
    this.api = api
    this.auth = auth
  }

  /** 서버에 다시 묻는다. 실패하지 않는다. 늦게 온 답이 나중 답을 덮지 않는다. */
  refresh = async (): Promise<void> => {
    const mine = ++this.turn
    let next: AccountState
    try {
      const user = await this.api.session()
      next = user ? { status: 'signedIn', user } : { status: 'signedOut' }
    } catch {
      // 끊김이든 서버 오류든 지금은 서버를 쓸 수 없다. 이 기기의 집은 그대로 쓴다.
      next = { status: 'offline' }
    }
    if (mine === this.turn) this.set(next)
  }

  /**
   * 로그인 화면을 연다. 로그인 뒤 returnTo(기본은 지금 화면의 경로와 #)로 돌아온다.
   * 웹은 페이지를 떠나므로 끝나지 않는다. 앱에서 돌아온 주소로 로그인을 끝내는 일은 M5-13이 맡는다.
   */
  signIn(returnTo = location.pathname + location.search + location.hash): Promise<LoginCallback | null> {
    return this.auth.openLogin(this.api.loginUrl(returnTo))
  }

  /** 이 브라우저에서만 로그아웃한다. 이 기기의 집은 그대로다. */
  signOut = async (): Promise<void> => {
    this.turn += 1
    await this.api.logout()
    this.set({ status: 'signedOut' })
  }

  userId(): string | null {
    const state = this.get()
    return state.status === 'signedIn' ? state.user.id : null
  }
}
