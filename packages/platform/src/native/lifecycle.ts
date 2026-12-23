import type { Lifecycle } from '../index.ts'
import type { ListenerHandle, NativeDeps } from './deps.ts'

/** 등록이 끝나기 전에 그만 들어도 지워지게 한다. */
const stopper = (handle: Promise<ListenerHandle>) => () => { void handle.then((h) => h.remove(), () => {}) }

/**
 * 앱이 백그라운드로 가면(pause) 멈춤, 앞으로 오면(resume) 다시 시작이다. 웹뷰는 페이지를 멈춰 두었다 그대로 이어 가므로
 * 뒤로 가기 캐시처럼 되살린 경우(restored)는 없다.
 */
export function createNativeLifecycle(deps: NativeDeps): Lifecycle {
  return {
    onPause: (listener) => stopper(deps.app.addListener('pause', () => listener())),
    onResume: (listener) => stopper(deps.app.addListener('resume', () => listener({ restored: false }))),
  }
}
