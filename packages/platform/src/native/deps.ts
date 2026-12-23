/**
 * 네이티브 앱(Capacitor) 구현이 쓰는 플러그인의 모양. 시험에서 가짜를 넣을 수 있게 형식만 둔다.
 * 실제 플러그인은 plugins.ts가 만든다(불러오기만 해도 Capacitor 다리를 찾으므로 시험은 그 파일을 부르지 않는다).
 */

export interface ListenerHandle {
  remove(): Promise<void>
}

/** 앱 껍데기(packages/mobile)에 직접 만든 플러그인: 기기의 안전한 저장소(iOS Keychain, Android Keystore) */
export interface SecureStorePlugin {
  get(options: { key: string }): Promise<{ value: string | null }>
  set(options: { key: string; value: string }): Promise<void>
  delete(options: { key: string }): Promise<void>
}

/** 앱 껍데기에 직접 만든 iOS 플러그인: ASWebAuthenticationSession으로 로그인 창을 연다. 닫으면 url이 없다. */
export interface LoginSessionPlugin {
  open(options: { url: string; redirect: string }): Promise<{ url?: string | null }>
}

export interface NativeDeps {
  platform: 'ios' | 'android'
  app: {
    getLaunchUrl(): Promise<{ url: string } | undefined>
    addListener(event: 'appUrlOpen', listener: (event: { url: string }) => void): Promise<ListenerHandle>
    addListener(event: 'pause' | 'resume', listener: () => void): Promise<ListenerHandle>
  }
  browser: {
    open(options: { url: string }): Promise<void>
    addListener(event: 'browserFinished', listener: () => void): Promise<ListenerHandle>
  }
  share: {
    share(options: { title?: string; url?: string; files?: string[]; dialogTitle?: string }): Promise<unknown>
  }
  filesystem: {
    writeFile(options: { path: string; data: string; directory: 'CACHE'; recursive?: boolean }): Promise<unknown>
    appendFile(options: { path: string; data: string; directory: 'CACHE' }): Promise<void>
    rmdir(options: { path: string; directory: 'CACHE'; recursive?: boolean }): Promise<void>
    getUri(options: { path: string; directory: 'CACHE' }): Promise<{ uri: string }>
  }
  secureStore: SecureStorePlugin
  loginSession: LoginSessionPlugin
}

/** 절대 주소이고 http·https인지. 네이티브에서는 상대 주소가 앱 안 주소(capacitor://localhost)가 되므로 받지 않는다. */
export function isAbsoluteWebUrl(url: string): boolean {
  try {
    const { protocol } = new URL(url)
    return protocol === 'https:' || protocol === 'http:'
  } catch {
    return false
  }
}
