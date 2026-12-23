import { App } from '@capacitor/app'
import { Browser } from '@capacitor/browser'
import { Capacitor, registerPlugin } from '@capacitor/core'
import { Filesystem } from '@capacitor/filesystem'
import { Share } from '@capacitor/share'
import type { LoginSessionPlugin, NativeDeps, SecureStorePlugin } from './deps.ts'

/** 앱 껍데기(packages/mobile)의 네이티브 코드가 같은 이름으로 등록한다. */
const SecureStore = registerPlugin<SecureStorePlugin>('SecureStore')
const LoginSession = registerPlugin<LoginSessionPlugin>('LoginSession')

/** 실제 Capacitor 플러그인. 네이티브 앱 안에서만 부른다. */
export function nativeDeps(): NativeDeps {
  return {
    platform: Capacitor.getPlatform() === 'ios' ? 'ios' : 'android',
    app: App as unknown as NativeDeps['app'],
    browser: Browser as unknown as NativeDeps['browser'],
    share: Share,
    filesystem: Filesystem as unknown as NativeDeps['filesystem'],
    secureStore: SecureStore,
    loginSession: LoginSession,
  }
}
