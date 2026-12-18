import type { LoginProvider } from '../auth/provider.ts'
import type { ServerConfig } from '../config.ts'
import type { LiveConnections } from '../live.ts'
import type { ServerStore } from '../store.ts'

/** 경로 처리기들이 함께 쓰는 것 */
export interface AppDeps {
  config: ServerConfig
  store: ServerStore
  provider: LoginProvider
  connections: LiveConnections
  now: () => number
  cookies: CookieNames
}

export interface CookieNames {
  session: string
  /** 로그인을 시작한 브라우저를 묶는 쿠키 */
  login: string
}

/** Secure 쿠키에는 __Host- 접두어를 붙여 하위 도메인이나 다른 경로가 덮어쓰지 못하게 한다. */
export const cookieNames = (secure: boolean): CookieNames => secure
  ? { session: '__Host-hr_session', login: '__Host-hr_login' }
  : { session: 'hr_session', login: 'hr_login' }
