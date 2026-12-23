import type { Platform } from '../index.ts'
import { createWebPlatform } from '../web/index.ts'
import { createNativeLoginOpener } from './auth.ts'
import type { NativeDeps } from './deps.ts'
import { createNativeLifecycle } from './lifecycle.ts'
import { createNativeLinkOpener } from './links.ts'
import { nativeDeps } from './plugins.ts'
import { createNativeFileSaver } from './saver.ts'
import { createNativeSecretStore } from './secrets.ts'

export type { NativeDeps } from './deps.ts'

export interface NativePlatformOptions {
  /** 로그인 뒤 서버가 돌려보낼 앱 주소(앱 빌드의 HOME_RENDERER_LOGIN_REDIRECT). 없으면 로그인을 열지 않는다. */
  loginRedirect: string | null
  databaseName?: string
  /** 시험용 가짜 플러그인 */
  deps?: NativeDeps
}

/**
 * 웹뷰 앱(M5-14). 저장소(IndexedDB)와 파일 고르기(`<input type=file>`)는 웹 구현을 그대로 쓴다(M5-1b에서 두 웹뷰 모두 동작).
 * 로그인 창, 바깥 링크, 공유·저장, 생명주기, 비밀값은 Capacitor 플러그인으로 한다. 웹 구현처럼 앱마다 한 번만 만든다.
 */
export function createNativePlatform(options: NativePlatformOptions): Platform {
  const deps = options.deps ?? nativeDeps()
  const web = createWebPlatform(options.databaseName)
  return {
    ...web,
    saver: createNativeFileSaver(deps),
    auth: createNativeLoginOpener(deps, options.loginRedirect),
    links: createNativeLinkOpener(deps),
    lifecycle: createNativeLifecycle(deps),
    secrets: createNativeSecretStore(deps.secureStore),
  }
}
