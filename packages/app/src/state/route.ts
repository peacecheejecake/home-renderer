// 주소에 집의 id를 남겨 새로 고침과 뒤로 가기가 그대로 통하게 한다.
const PREFIX = '#/home/'
export const routeId = () => (location.hash.startsWith(PREFIX) ? location.hash.slice(PREFIX.length) : null)
export const routeOf = (id: string | null) => (id === null ? '#/' : PREFIX + id)
