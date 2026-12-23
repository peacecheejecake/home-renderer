import { PlatformError, type LinkOpener } from '../index.ts'
import { isAbsoluteWebUrl, type NativeDeps } from './deps.ts'

/** 공유 플러그인이 사용자가 공유 창을 닫았을 때 내는 오류 문구(iOS·Android 같음) */
export const SHARE_CANCELED = 'Share canceled'

export const isShareCancel = (error: unknown) => error instanceof Error && error.message === SHARE_CANCELED
  || (typeof error === 'object' && error !== null && (error as { message?: unknown }).message === SHARE_CANCELED)

/** 바깥 링크는 앱 안 브라우저 창(iOS SFSafariViewController, Android Custom Tab)으로, 공유는 OS 공유 창으로 보낸다. */
export function createNativeLinkOpener(deps: NativeDeps): LinkOpener {
  return {
    openExternal(url) {
      if (!isAbsoluteWebUrl(url)) return false
      deps.browser.open({ url }).catch((error: unknown) => console.error('링크를 열지 못했습니다', error))
      return true
    },
    canShareLink: () => true,
    async shareLink({ url, title }) {
      if (!isAbsoluteWebUrl(url)) throw new PlatformError('LINK_REFUSED', '공유할 수 없는 주소입니다.')
      try {
        await deps.share.share({ url, ...(title && { title, dialogTitle: title }) })
        return 'shared'
      } catch (error) {
        if (isShareCancel(error)) return 'cancelled'
        throw new PlatformError('SHARE_FAILED', '공유하지 못했습니다.', { cause: error })
      }
    },
  }
}
