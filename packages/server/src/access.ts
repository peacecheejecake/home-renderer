import { allows, linkAllows, weakerRole, type Action, type Role, type ShareOptions } from '@home-renderer/sharing'
import type { ServerStore } from './store.ts'

/**
 * 요청에 붙은 읽기 링크 하나(M3-11). 서버가 요청마다 공유 쿠키의 토큰을 다시 확인해 넣는다.
 * 폐기했거나 만료된 링크, 휴지통에 든 공간의 링크는 들어오지 않는다. 그래서 회수와 만료는 다음 요청부터 걸린다.
 */
export interface LinkPass {
  linkId: string
  spaceId: string
  options: ShareOptions
}

/**
 * 요청한 쪽. 이 값은 서버가 쿠키(뒤에는 토큰)에서 정하며 요청 본문에 적힌 사용자 id는 쓰지 않는다.
 * - anonymous: 로그인하지 않았다. links는 이 브라우저가 연 읽기 링크다(M3-11)
 * - user: 로그인한 사람. scope가 있으면(에이전트 토큰, M3-16) 구성원 역할과 scope 중 약한 쪽이다.
 *   구성원이 아닌 공간은 links의 읽기 링크로 볼 수 있다
 */
export type Principal =
  | { kind: 'anonymous'; links?: readonly LinkPass[] }
  | { kind: 'user'; userId: string; sessionId: string; scope?: Role; links?: readonly LinkPass[]; agent?: AgentPass }

/**
 * 에이전트 토큰으로 들어온 요청(M3-16). 서버가 요청마다 토큰을 다시 찾아 넣으므로 회수·만료는 다음 요청부터 걸린다.
 * homes가 'all'이 아니면 그 집들 밖은 없는 집과 같다. 역할은 principal.scope(토큰의 읽기·쓰기)와 주인의 지금 역할 중 약한 쪽이다.
 * 토큰의 principal에는 links를 붙이지 않는다(scope가 있으면 링크로 넓어지지 않는다).
 */
export interface AgentPass {
  tokenId: string
  homes: 'all' | readonly string[]
  /** 원본 사진(공간 사진, 평면도 배경)을 에이전트에게 줄지 */
  photos: boolean
  library: 'none' | 'read' | 'write'
}

export const ANONYMOUS: Principal = { kind: 'anonymous' }

/** 공간에서의 역할과 그 근거. link가 있으면 읽기 링크로 얻은 역할이며 linkAllows의 제한을 함께 받는다. */
export interface SpaceAccess {
  role: Role
  link: LinkPass | null
}

/**
 * 누가 이 공간에서 어떤 역할인지와 그 근거. 없는 공간과 권한이 없는 공간은 똑같이 null이다.
 * 구성원 역할이 링크보다 먼저다. 에이전트 토큰(scope)은 링크로 넓히지 않는다.
 * 구성원 역할은 매번 저장소에서 다시 읽는다. 그래서 회수하거나 내보낸 사람은 세션이든 토큰이든 다음 요청부터 막힌다.
 */
export async function resolveAccess(store: ServerStore, principal: Principal, spaceId: string): Promise<SpaceAccess | null> {
  if (principal.kind === 'user') {
    if (principal.agent && principal.agent.homes !== 'all' && !principal.agent.homes.includes(spaceId)) return null
    const role = await store.memberRole(spaceId, principal.userId)
    if (role !== null) {
      const scoped = principal.scope === undefined ? role : weakerRole(role, principal.scope)
      return scoped === null ? null : { role: scoped, link: null }
    }
    if (principal.scope !== undefined) return null
  }
  const link = principal.links?.find((l) => l.spaceId === spaceId)
  return link ? { role: 'reader', link } : null
}

/**
 * 역할만. 실시간 연결의 다시 확인처럼 역할 비교만 하는 곳에서 쓴다.
 * 주의: 읽기 링크도 'reader'로 나온다. 링크에 제한이 있는 동작(viewImages, viewMemos 등)을 판정할 때는
 * allows(resolveRole(...))가 아니라 authorize를 써야 한다.
 */
export async function resolveRole(store: ServerStore, principal: Principal, spaceId: string): Promise<Role | null> {
  return (await resolveAccess(store, principal, spaceId))?.role ?? null
}

export type Decision =
  | { ok: true; role: Role; link: LinkPass | null }
  /** 없는 공간, 권한이 하나도 없는 공간. 둘의 응답이 같아야 공간이 있는지 알 수 없다(M3-5 기준 4). */
  | { ok: false; status: 404; error: 'NOT_FOUND' }
  /** 공간을 볼 수는 있지만 이 동작은 할 수 없다. 이미 볼 수 있으므로 있는지 숨길 필요가 없다. */
  | { ok: false; status: 403; error: 'FORBIDDEN' }

export const NOT_FOUND = { ok: false, status: 404, error: 'NOT_FOUND' } as const

/** 모든 공간 경로와 WebSocket이 이 함수로 판정한다. 읽기 링크는 링크가 허용한 동작(linkAllows)으로 판정한다. */
export async function authorize(store: ServerStore, principal: Principal, spaceId: string, action: Action): Promise<Decision> {
  const access = await resolveAccess(store, principal, spaceId)
  if (access === null) return NOT_FOUND
  // 읽기 링크는 역할 표가 아니라 링크가 허용한 동작(linkAllows)만 한다. 메모 읽기처럼 구성원은 쓰기 이상인 동작도
  // 메모를 넣기로 고른 링크에는 열린다(SH-6).
  const permitted = access.link !== null ? linkAllows(access.link.options, action) : allows(access.role, action)
  if (!permitted) {
    return { ok: false, status: 403, error: 'FORBIDDEN' }
  }
  return { ok: true, role: access.role, link: access.link }
}
