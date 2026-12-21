import { useCallback, useMemo, useSyncExternalStore } from 'react'

/** 나란히 보려면 두 화면이 모두 쓸 만한 폭이어야 한다. CSS의 경계와 같다. */
export const WIDE = '(min-width: 1100px)'
/**
 * 평면도 둘을 나란히 놓을 수 있는 화면(계획 2.7). 넓은 화면과 눕힌 휴대폰이다(app.css의 '휴대폰을 눕혔을 때'와 같은 조건).
 * 평면도는 SVG라 둘을 띄워도 그래픽 문맥이 늘지 않는다. 3D 둘은 WIDE에서만 띄운다.
 */
export const PAIR_PLAN = `${WIDE}, (max-height: 480px) and (min-width: 561px)`

export function useMatch(query: string) {
  const list = useMemo(() => matchMedia(query), [query])
  return useSyncExternalStore(
    useCallback((notify) => {
      list.addEventListener('change', notify)
      return () => list.removeEventListener('change', notify)
    }, [list]),
    () => list.matches,
  )
}
