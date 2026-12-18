import { readShareFragment, shareUrl } from '@home-renderer/sharing'

/**
 * 공유 주소(#share=<토큰>)에서 토큰을 꺼내고 주소에서 지운다(M3-11). 토큰은 서버에 POST 본문으로만 보낸다.
 * 주소에 남기면 방문 기록, 북마크, 화면 공유로 새고 새로 고칠 때 다시 열린다. 토큰이 없으면 아무것도 하지 않는다.
 */
export function takeShareToken(
  where: Pick<Location, 'hash' | 'pathname' | 'search'> = location,
  replace: (url: string) => void = (url) => history.replaceState(null, '', url),
): string | null {
  const token = readShareFragment(where.hash)
  if (!token) return null
  replace(`${where.pathname}${where.search}#/`)
  return token
}

/** 원래 공유 주소. 기본 브라우저로 다시 열 때 쓴다(쿠키는 브라우저마다 따로라 토큰이 다시 필요하다). */
export const originalShareUrl = (origin: string, token: string) => shareUrl(origin, token)

export interface InAppBrowser {
  /** 화면에 보일 앱 이름 */
  name: string
  /** 기본 브라우저로 바로 여는 주소. 앱이 그런 방법을 주지 않으면 null(주소를 복사해 직접 연다) */
  openExternal: ((url: string) => string) | null
}

/**
 * 메신저·SNS 앱 안의 브라우저인지 알아본다. 이런 브라우저(웹뷰)에서는 Google이 로그인을 막는다(계획 2.5, OAuth 정책).
 * 알아보지 못한 것은 null이다. 그때도 로그인이 막히면 같은 안내를 볼 수 있게 화면은 안내 링크를 늘 둔다.
 */
export function inAppBrowser(userAgent: string): InAppBrowser | null {
  // 카카오톡은 바깥 브라우저로 여는 주소를 지원한다.
  if (/KAKAOTALK/i.test(userAgent)) return { name: '카카오톡', openExternal: (url) => `kakaotalk://web/openExternal?url=${encodeURIComponent(url)}` }
  // 라인은 주소에 openExternalBrowser=1을 붙이면 기본 브라우저로 연다. 조각(#) 앞에 붙여야 한다.
  if (/\bLine\//.test(userAgent)) return { name: '라인', openExternal: withQuery('openExternalBrowser=1') }
  if (/NAVER\(inapp/i.test(userAgent)) return { name: '네이버 앱', openExternal: null }
  if (/DaumApps/i.test(userAgent)) return { name: '다음 앱', openExternal: null }
  if (/Instagram/i.test(userAgent)) return { name: '인스타그램', openExternal: null }
  if (/FBAN|FBAV|FB_IAB/.test(userAgent)) return { name: '페이스북', openExternal: null }
  if (/everytimeApp/i.test(userAgent)) return { name: '에브리타임', openExternal: null }
  if (/; wv\)/.test(userAgent)) return { name: '앱', openExternal: null }
  return null
}

function withQuery(query: string) {
  return (url: string) => {
    const at = url.indexOf('#')
    const [base, fragment] = at < 0 ? [url, ''] : [url.slice(0, at), url.slice(at)]
    return `${base}${base.includes('?') ? '&' : '?'}${query}${fragment}`
  }
}

/** 휴대폰 종류에 따라 기본 브라우저로 여는 방법 */
export const externalSteps = (userAgent: string) => (/iPhone|iPad|iPod/.test(userAgent)
  ? '오른쪽 아래나 위의 메뉴(… 또는 공유 단추)에서 ‘Safari로 열기’를 누르세요.'
  : '오른쪽 위의 메뉴(⋮)에서 ‘다른 브라우저로 열기’나 ‘Chrome으로 열기’를 누르세요.')
