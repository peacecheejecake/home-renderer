import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

/** 추측할 수 없는 토큰(세션, state, nonce, PKCE). 256비트 */
export const newToken = () => randomBytes(32).toString('base64url')

/** 행 id. 128비트라 추측할 수 없지만 비밀은 아니다. */
export const newId = () => randomBytes(16).toString('base64url')

/** 토큰은 이 해시로만 저장하고 찾는다. 토큰 자체가 높은 엔트로피라 느린 해시가 필요 없다. */
export const hashToken = (token: string) => createHash('sha256').update(token).digest('base64url')

/** PKCE S256 code_challenge */
export const codeChallenge = (verifier: string) => createHash('sha256').update(verifier).digest('base64url')

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}
