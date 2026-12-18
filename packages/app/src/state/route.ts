// 주소에 집의 id를 남겨 새로 고침과 뒤로 가기가 그대로 통하게 한다.
const PREFIX = '#/home/'
/** 서버 집(M3-14): #/server/<공간 id>/<브랜치 id> */
const SERVER = '#/server/'

export const routeId = () => (location.hash.startsWith(PREFIX) ? location.hash.slice(PREFIX.length) : null)
export const routeOf = (id: string | null) => (id === null ? '#/' : PREFIX + id)

export interface ServerRoute { spaceId: string; branchId: string }

/** 주소가 서버 집이면 그 공간과 브랜치. 브랜치를 적지 않았으면 main이다. */
export function serverRoute(hash = location.hash): ServerRoute | null {
  if (!hash.startsWith(SERVER)) return null
  const [space, branch] = hash.slice(SERVER.length).split('/')
  try {
    const spaceId = decodeURIComponent(space ?? '')
    const branchId = branch ? decodeURIComponent(branch) : 'main'
    return spaceId && branchId ? { spaceId, branchId } : null
  } catch {
    return null
  }
}

export const serverRouteOf = (spaceId: string, branchId = 'main') =>
  `${SERVER}${encodeURIComponent(spaceId)}/${encodeURIComponent(branchId)}`

/**
 * 집을 열지 않는 화면(M3-15).
 * - view: 서버 집의 마지막 커밋 보기(읽기 링크로 연 사람, 읽기 권한자). #/view/<공간 id>
 * - memos: 모든 집의 메모. #/memos
 * - join: 로그인 전에 연 쓰기 링크로 들어오기. 로그인 뒤 여기로 돌아온다. 토큰은 주소에 없다(서버의 공유 쿠키에 있다). #/join
 */
export type PageRoute = { type: 'view'; spaceId: string } | { type: 'memos' } | { type: 'join' }

const VIEW = '#/view/'

export function pageRoute(hash = location.hash): PageRoute | null {
  if (hash === '#/memos') return { type: 'memos' }
  if (hash === '#/join') return { type: 'join' }
  if (!hash.startsWith(VIEW)) return null
  try {
    const spaceId = decodeURIComponent(hash.slice(VIEW.length).split('/')[0] ?? '')
    return spaceId ? { type: 'view', spaceId } : null
  } catch {
    return null
  }
}

export const viewRouteOf = (spaceId: string) => `${VIEW}${encodeURIComponent(spaceId)}`
export const MEMOS_ROUTE = '#/memos'
export const JOIN_ROUTE = '#/join'

/** 주소가 가리키는 집의 열쇠. 열린 집의 열쇠(homeKey)와 같으면 이미 열려 있다. 첫 화면이면 null, 집을 열지 않는 화면이면 page:로 시작한다 */
export function routeKey(hash = location.hash): string | null {
  const page = pageRoute(hash)
  if (page) return `page:${hash}`
  const server = serverRoute(hash)
  if (server) return `server:${server.spaceId}/${server.branchId}`
  if (hash.startsWith(PREFIX)) return `home:${hash.slice(PREFIX.length)}`
  return null
}
