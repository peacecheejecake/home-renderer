import { codeChallenge, newToken, safeEqual } from '../tokens.ts'
import { LoginError, type AuthorizationRequest, type LoginProvider } from './provider.ts'

/** 시험과 개발용 가짜 사용자 */
export interface FakeUser {
  sub: string
  name?: string | null
  email?: string | null
}

/**
 * 시험용 가짜 로그인 제공자. 외부에 요청하지 않고 서버 안의 /auth/fake/authorize 화면에서 사람을 고른다.
 * 운영 설정에서는 만들 수 없다(loadConfig와 createServerApp이 막는다).
 */
export interface FakeLoginProvider extends LoginProvider {
  readonly kind: 'fake'
  /**
   * 사용자가 승인한 것처럼 인가 코드를 만든다. 시험이 응답을 조작할 수 있게 nonce를 바꿔 넣을 수 있다.
   * redirectUri가 이 서버의 콜백이 아니면 던진다(가짜 화면이 외부로 보내는 길이 되지 않게).
   */
  approve(request: AuthorizationRequest, user: FakeUser, options?: { nonce?: string | null }): string
}

/** 가짜 인가 코드의 수명(ms) */
const CODE_TTL_MS = 60_000

export function createFakeLoginProvider(options: { publicOrigin: string; now?: () => number }): FakeLoginProvider {
  const now = options.now ?? Date.now
  const callback = `${options.publicOrigin}/auth/callback`
  const codes = new Map<string, {
    user: FakeUser; nonce: string | null; challenge: string; redirectUri: string; expiresAt: number
  }>()

  return {
    kind: 'fake',
    authorizationUrl(request) {
      const url = new URL('/auth/fake/authorize', options.publicOrigin)
      url.searchParams.set('state', request.state)
      url.searchParams.set('nonce', request.nonce)
      url.searchParams.set('code_challenge', request.codeChallenge)
      url.searchParams.set('redirect_uri', request.redirectUri)
      return url.href
    },
    approve(request, user, approveOptions = {}) {
      if (request.redirectUri !== callback) throw new LoginError('가짜 제공자: 이 서버의 콜백이 아니다')
      if (!user.sub) throw new LoginError('가짜 제공자: sub가 없다')
      const code = newToken()
      codes.set(code, {
        user,
        nonce: approveOptions.nonce === undefined ? request.nonce : approveOptions.nonce,
        challenge: request.codeChallenge,
        redirectUri: request.redirectUri,
        expiresAt: now() + CODE_TTL_MS,
      })
      return code
    },
    async exchange({ code, codeVerifier, redirectUri }) {
      const entry = codes.get(code)
      // 실제 제공자처럼 코드는 한 번만 쓴다.
      codes.delete(code)
      if (!entry || entry.expiresAt <= now()) throw new LoginError('가짜 제공자: 없거나 만료된 코드')
      if (entry.redirectUri !== redirectUri) throw new LoginError('가짜 제공자: redirect_uri가 다르다')
      if (!safeEqual(codeChallenge(codeVerifier), entry.challenge)) throw new LoginError('가짜 제공자: PKCE가 맞지 않는다')
      return {
        identity: { provider: 'fake', subject: entry.user.sub, name: entry.user.name ?? null, email: entry.user.email ?? null },
        nonce: entry.nonce,
      }
    },
  }
}

export const isFakeProvider = (provider: LoginProvider): provider is FakeLoginProvider =>
  provider.kind === 'fake' && 'approve' in provider
