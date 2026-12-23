import { PlatformError, type LoginCallback, type LoginOpener } from '../index.ts'
import { isAbsoluteWebUrl, type NativeDeps } from './deps.ts'

/** Android: 로그인 창(Custom Tab)이 닫힌 뒤 돌아온 주소를 기다리는 시간. 앱으로 돌아오는 주소가 창이 닫힌 뒤에 오기도 한다. */
export const CLOSE_GRACE_MS = 2_000

/** 돌아온 주소가 로그인 뒤 돌아올 앱 주소(쿼리 앞까지 글자까지 같음)인지 */
const isRedirect = (url: string, redirect: string) => url.split('#')[0]!.split('?')[0] === redirect

/**
 * 네이티브 앱의 로그인 창(M5-13 흐름의 앱 쪽).
 * - iOS: ASWebAuthenticationSession(앱 껍데기의 LoginSession 플러그인). 돌아올 주소로 가면 창이 닫히며 그 주소를 준다.
 * - Android: Custom Tab(@capacitor/browser)으로 열고, 돌아올 주소가 앱을 다시 열면(appUrlOpen) 끝낸다.
 *   사용자가 창을 닫으면(browserFinished) 잠깐 기다린 뒤 null로 끝낸다.
 *
 * redirect는 앱 빌드의 로그인 뒤 돌아올 주소다. 없으면 로그인을 열지 않는다.
 */
export function createNativeLoginOpener(deps: NativeDeps, redirect: string | null, graceMs = CLOSE_GRACE_MS): LoginOpener {
  let waiting: { finish(result: LoginCallback | null): void } | null = null

  if (deps.platform === 'android' && redirect) {
    void deps.app.addListener('appUrlOpen', ({ url }) => {
      if (waiting && isRedirect(url, redirect)) waiting.finish({ url })
    })
    void deps.browser.addListener('browserFinished', () => {
      const current = waiting
      if (current) setTimeout(() => { if (waiting === current) current.finish(null) }, graceMs)
    })
  }

  return {
    async openLogin(url) {
      if (!isAbsoluteWebUrl(url)) throw new PlatformError('LINK_REFUSED', '열 수 없는 로그인 주소입니다.')
      if (!redirect) throw new PlatformError('LINK_REFUSED', '로그인 뒤 돌아올 앱 주소가 정해지지 않았습니다.')
      if (deps.platform === 'ios') {
        const result = await deps.loginSession.open({ url, redirect })
        return result.url && isRedirect(result.url, redirect) ? { url: result.url } : null
      }
      // 앞서 연 창의 응답은 더 기다리지 않는다(새 시도가 진행 중인 시도를 덮어쓴다).
      waiting?.finish(null)
      return new Promise<LoginCallback | null>((resolve, reject) => {
        const mine = {
          finish(result: LoginCallback | null) {
            if (waiting === mine) waiting = null
            resolve(result)
          },
        }
        waiting = mine
        deps.browser.open({ url }).catch((error: unknown) => {
          if (waiting === mine) waiting = null
          reject(error)
        })
      })
    },
    launchUrl: async () => (await deps.app.getLaunchUrl())?.url ?? null,
  }
}
