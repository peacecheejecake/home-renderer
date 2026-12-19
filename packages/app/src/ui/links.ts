import type { LinkOpener } from '@home-renderer/platform'
import { createContext, useContext } from 'react'

/** 앱 밖으로 여는 링크(상품 링크, 메모 속 주소). 웹은 새 탭, 웹뷰 앱은 시스템 브라우저다(platform). */
export const Links = createContext<LinkOpener | null>(null)

/** 기능 모듈의 onOpenLink에 넘길 함수. 제공자가 없으면(시험 등) undefined라서 모듈이 브라우저에 맡긴다. */
export function useOpenLink(): ((url: string) => void) | undefined {
  const links = useContext(Links)
  return links ? (url) => { links.openExternal(url) } : undefined
}
