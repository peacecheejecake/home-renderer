import type { Lifecycle, ResumeInfo } from '../index.ts'

/**
 * 화면이 가려지면(visibilitychange → hidden) 멈춤, 다시 보이면(visibilitychange → visible) 다시 시작이다.
 * 뒤로·앞으로 가기 캐시에서 되살린 페이지(pageshow, persisted)는 restored로 알린다. 처음 보일 때의 pageshow도 다시 시작으로 알린다.
 *
 * 문서가 없는 환경(Node의 시험)에서는 아무것도 알리지 않는다. 그래서 문서는 등록할 때 찾는다.
 */
export function createWebLifecycle(): Lifecycle {
  return {
    onPause(listener) {
      const doc = globalThis.document as Document | undefined
      if (!doc) return () => {}
      const onVisibility = () => { if (doc.visibilityState === 'hidden') listener() }
      doc.addEventListener('visibilitychange', onVisibility)
      return () => doc.removeEventListener('visibilitychange', onVisibility)
    },
    onResume(listener: (info: ResumeInfo) => void) {
      const doc = globalThis.document as Document | undefined
      const win = globalThis.window as Window | undefined
      if (!doc || !win) return () => {}
      const onVisibility = () => { if (doc.visibilityState === 'visible') listener({ restored: false }) }
      const onPageShow = (event: PageTransitionEvent) => listener({ restored: event.persisted })
      doc.addEventListener('visibilitychange', onVisibility)
      win.addEventListener('pageshow', onPageShow)
      return () => {
        doc.removeEventListener('visibilitychange', onVisibility)
        win.removeEventListener('pageshow', onPageShow)
      }
    },
  }
}
