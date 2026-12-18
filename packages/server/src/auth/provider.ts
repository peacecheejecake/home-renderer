import type { LoginIdentity } from '../store.ts'

/**
 * 로그인 제공자(OpenID Connect, 인가 코드 + PKCE). 운영은 Google 하나(계획 6장 확정), 시험은 가짜 제공자다.
 * 서버는 state를 직접 확인하고, 제공자가 돌려준 nonce를 로그인 시도의 nonce와 비교한다.
 */
export interface LoginProvider {
  readonly kind: 'google' | 'fake'
  /** 사용자를 보낼 제공자의 로그인 주소 */
  authorizationUrl(input: AuthorizationRequest): string
  /** 인가 코드를 사람 정보로 바꾼다. 응답이 잘못되었거나 거절되면 LoginError를 던진다. */
  exchange(input: { code: string; codeVerifier: string; redirectUri: string }): Promise<{ identity: LoginIdentity; nonce: string | null }>
}

export interface AuthorizationRequest {
  state: string
  nonce: string
  codeChallenge: string
  redirectUri: string
}

/** 제공자 응답을 믿을 수 없다. 메시지는 기록용이며 사용자에게 그대로 보이지 않는다. */
export class LoginError extends Error {
  override name = 'LoginError'
}
