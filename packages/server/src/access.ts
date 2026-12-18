import { allows, weakerRole, type Action, type Role } from '@home-renderer/sharing'
import type { ServerStore } from './store.ts'

/**
 * 요청한 쪽. 이 값은 서버가 쿠키(뒤에는 링크, 토큰)에서 정하며 요청 본문에 적힌 사용자 id는 쓰지 않는다.
 * - anonymous: 로그인하지 않았다. 읽기 링크(M3-11)는 이 위에 link를 더한다
 * - user: 로그인한 사람. scope가 있으면(에이전트 토큰, M3-16) 구성원 역할과 scope 중 약한 쪽이다
 */
export type Principal =
  | { kind: 'anonymous' }
  | { kind: 'user'; userId: string; sessionId: string; scope?: Role }

export const ANONYMOUS: Principal = { kind: 'anonymous' }

/**
 * 서버의 권한 함수: 누가 이 공간에서 어떤 역할인지 정한다. 없는 공간과 구성원이 아닌 공간은 똑같이 null이다.
 * 뒤 task가 늘리는 자리: 읽기 링크(M3-11, roleFromLink), 회수(M3-11), 에이전트 토큰(M3-16, scope).
 */
export async function resolveRole(store: ServerStore, principal: Principal, spaceId: string): Promise<Role | null> {
  if (principal.kind !== 'user') return null
  const role = await store.memberRole(spaceId, principal.userId)
  if (role === null) return null
  return principal.scope === undefined ? role : weakerRole(role, principal.scope)
}

export type Decision =
  | { ok: true; role: Role }
  /** 없는 공간, 권한이 하나도 없는 공간. 둘의 응답이 같아야 공간이 있는지 알 수 없다(M3-5 기준 4). */
  | { ok: false; status: 404; error: 'NOT_FOUND' }
  /** 공간을 볼 수는 있지만 이 동작은 할 수 없다. 이미 볼 수 있으므로 있는지 숨길 필요가 없다. */
  | { ok: false; status: 403; error: 'FORBIDDEN' }

export const NOT_FOUND = { ok: false, status: 404, error: 'NOT_FOUND' } as const

/** 모든 공간 경로와 WebSocket이 이 함수로 판정한다. */
export async function authorize(store: ServerStore, principal: Principal, spaceId: string, action: Action): Promise<Decision> {
  const role = await resolveRole(store, principal, spaceId)
  if (role === null) return NOT_FOUND
  if (!allows(role, action)) return { ok: false, status: 403, error: 'FORBIDDEN' }
  return { ok: true, role }
}
