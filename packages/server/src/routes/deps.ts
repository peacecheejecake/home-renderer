import type { LoginProvider } from '../auth/provider.ts'
import type { ServerConfig } from '../config.ts'
import type { LiveConnections } from '../live.ts'
import type { SharingHooks } from '../sharing/hooks.ts'
import type { ServerStore } from '../store.ts'

/** 경로 처리기들이 함께 쓰는 것 */
export interface AppDeps {
  config: ServerConfig
  store: ServerStore
  provider: LoginProvider
  connections: LiveConnections
  now: () => number
  cookies: CookieNames
  /** 공유 링크(M3-11). 없으면 링크 없이 구성원만 본다 */
  sharing?: SharingHooks
}

export interface CookieNames {
  session: string
  /** 로그인을 시작한 브라우저를 묶는 쿠키 */
  login: string
  /** 이 브라우저가 연 공유 링크(M3-11) */
  share: string
}

/** Secure 쿠키에는 __Host- 접두어를 붙여 하위 도메인이나 다른 경로가 덮어쓰지 못하게 한다. */
export const cookieNames = (secure: boolean): CookieNames => secure
  ? { session: '__Host-hr_session', login: '__Host-hr_login', share: '__Host-hr_share' }
  : { session: 'hr_session', login: 'hr_login', share: 'hr_share' }
