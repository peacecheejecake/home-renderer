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

/** 주소가 가리키는 집의 열쇠. 열린 집의 열쇠(homeKey)와 같으면 이미 열려 있다. 첫 화면이면 null */
export function routeKey(hash = location.hash): string | null {
  const server = serverRoute(hash)
  if (server) return `server:${server.spaceId}/${server.branchId}`
  if (hash.startsWith(PREFIX)) return `home:${hash.slice(PREFIX.length)}`
  return null
}
