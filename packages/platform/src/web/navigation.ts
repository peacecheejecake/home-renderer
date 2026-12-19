import { PlatformError, type LinkOpener, type LoginOpener } from '../index.ts'

/**
 * http·https 주소인지. 상대 주소는 이 페이지의 스킴을 따르므로 받는다. 빈 주소는 이 페이지 자신이 되므로 받지 않는다.
 * 브라우저와 같은 규칙으로 읽어야 앞의 공백·제어 문자나 대소문자로 감춘 `javascript:`도 잡는다.
 */
export function isWebUrl(url: string): boolean {
  if (!url.trim()) return false
  try {
    const { protocol } = new URL(url, 'https://base.invalid/')
    return protocol === 'https:' || protocol === 'http:'
  } catch {
    return false
  }
}

/** assign은 시험에서 바꿔 넣는다. */
export function createWebLoginOpener(assign: (url: string) => void = (url) => location.assign(url)): LoginOpener {
  return {
    openLogin: (url) => new Promise((_, reject) => {
      if (!isWebUrl(url)) return reject(new PlatformError('LINK_REFUSED', '열 수 없는 로그인 주소입니다.'))
      try {
        assign(url)
      } catch (error) {
        reject(error)
      }
      // 페이지를 떠나므로 끝내지 않는다. 끝내면 부른 쪽이 로그인이 끝난 것으로 보고 다음 일을 시작한다.
    }),
  }
}

/** open은 시험에서 바꿔 넣는다. */
export function createWebLinkOpener(open: (url: string, target: string, features: string) => unknown = (...args) => window.open(...args)): LinkOpener {
  return {
    openExternal(url) {
      if (!isWebUrl(url)) return false
      // noopener: 열린 쪽이 이 창을 조종하지 못하게 한다. noreferrer: 이 앱의 주소(집 id가 든 #경로 등)를 알리지 않는다.
      open(url, '_blank', 'noopener,noreferrer')
      return true
    },
  }
}
