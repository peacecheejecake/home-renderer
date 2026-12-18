import { LoginError, type LoginProvider } from './provider.ts'

const AUTHORIZE = 'https://accounts.google.com/o/oauth2/v2/auth'
const TOKEN = 'https://oauth2.googleapis.com/token'
const ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com'])
/** 서버 시계 차이를 얼마나 봐줄지(ms) */
const CLOCK_SKEW_MS = 60_000

export interface GoogleLoginOptions {
  /** 환경 변수로만 받는다. 저장소에 넣지 않는다. */
  clientId: string
  clientSecret: string
  /** 시험에서 바꿔 끼운다. 기본은 전역 fetch */
  fetch?: typeof fetch
  now?: () => number
}

/**
 * Google OpenID Connect(인가 코드 + PKCE). 사용자는 sub로 구분한다(계획 2.5).
 * ID 토큰은 Google 토큰 엔드포인트에서 TLS로 직접 받으므로 서명 대신 iss, aud, exp, nonce를 확인한다.
 * Google 안내서가 이 경우 서명 확인을 생략할 수 있다고 적고 있다(계획 7장 근거 7). 다른 경로로 받은 ID 토큰은 받지 않는다.
 */
export function createGoogleLoginProvider(options: GoogleLoginOptions): LoginProvider {
  if (!options.clientId || !options.clientSecret) throw new Error('Google 클라이언트 id와 비밀값이 필요하다')
  const fetcher = options.fetch ?? fetch
  const now = options.now ?? Date.now
  return {
    kind: 'google',
    authorizationUrl({ state, nonce, codeChallenge, redirectUri }) {
      const url = new URL(AUTHORIZE)
      url.search = new URLSearchParams({
        client_id: options.clientId,
        response_type: 'code',
        scope: 'openid email profile',
        redirect_uri: redirectUri,
        state,
        nonce,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
        prompt: 'select_account',
      }).toString()
      return url.href
    },
    async exchange({ code, codeVerifier, redirectUri }) {
      let response: Response
      try {
        response = await fetcher(TOKEN, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            code,
            client_id: options.clientId,
            client_secret: options.clientSecret,
            redirect_uri: redirectUri,
            grant_type: 'authorization_code',
            code_verifier: codeVerifier,
          }).toString(),
          redirect: 'error',
          signal: AbortSignal.timeout(10_000),
        })
      } catch (error) {
        throw new LoginError(`Google 토큰 요청 실패: ${(error as Error).name}`)
      }
      // 오류 본문에는 코드가 되울려 나올 수 있어 기록에 남기지 않는다.
      if (!response.ok) throw new LoginError(`Google 토큰 응답 ${response.status}`)
      const body = await response.json().catch(() => null) as { id_token?: unknown } | null
      if (typeof body?.id_token !== 'string') throw new LoginError('ID 토큰이 없다')
      const claims = decodeJwtPayload(body.id_token)
      if (!ISSUERS.has(String(claims.iss))) throw new LoginError('iss가 다르다')
      const aud = claims.aud
      if (!(aud === options.clientId || (Array.isArray(aud) && aud.includes(options.clientId)))) throw new LoginError('aud가 다르다')
      if (Array.isArray(aud) && aud.length > 1 && claims.azp !== options.clientId) throw new LoginError('azp가 다르다')
      if (typeof claims.exp !== 'number' || claims.exp * 1000 + CLOCK_SKEW_MS <= now()) throw new LoginError('ID 토큰이 만료되었다')
      if (typeof claims.sub !== 'string' || claims.sub.length === 0 || claims.sub.length > 255) throw new LoginError('sub가 없다')
      const email = typeof claims.email === 'string' && claims.email_verified === true ? claims.email : null
      const name = typeof claims.name === 'string' ? claims.name.slice(0, 200) : null
      return {
        identity: { provider: 'google', subject: claims.sub, email, name },
        nonce: typeof claims.nonce === 'string' ? claims.nonce : null,
      }
    },
  }
}

function decodeJwtPayload(token: string): Record<string, unknown> {
  const parts = token.split('.')
  if (parts.length !== 3) throw new LoginError('ID 토큰 형식이 잘못되었다')
  try {
    const payload: unknown = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8'))
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) throw new Error()
    return payload as Record<string, unknown>
  } catch {
    throw new LoginError('ID 토큰 내용을 읽지 못했다')
  }
}
