import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ResumeInfo } from '../src/index.ts'
import { createWebLifecycle } from '../src/web/lifecycle.ts'

afterEach(() => vi.unstubAllGlobals())

/** 문서와 창을 흉내 낸다. 보이는 상태를 바꾸고 이벤트를 보낼 수 있다. */
function stubPage() {
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState })
  const win = new EventTarget()
  vi.stubGlobal('document', doc)
  vi.stubGlobal('window', win)
  return {
    show(state: DocumentVisibilityState) {
      doc.visibilityState = state
      doc.dispatchEvent(new Event('visibilitychange'))
    },
    pageshow(persisted: boolean) { win.dispatchEvent(Object.assign(new Event('pageshow'), { persisted })) },
  }
}

describe('웹 생명주기', () => {
  it('가려지면 멈춤, 다시 보이면 다시 시작을 알린다', () => {
    const page = stubPage()
    const lifecycle = createWebLifecycle()
    const events: string[] = []
    lifecycle.onPause(() => events.push('pause'))
    lifecycle.onResume((info) => events.push(`resume:${info.restored}`))
    page.show('hidden')
    page.show('visible')
    expect(events).toEqual(['pause', 'resume:false'])
  })

  it('뒤로·앞으로 가기 캐시에서 되살리면 restored, 처음 보일 때는 아니다', () => {
    const page = stubPage()
    const seen: ResumeInfo[] = []
    createWebLifecycle().onResume((info) => seen.push(info))
    page.pageshow(true)
    page.pageshow(false)
    expect(seen).toEqual([{ restored: true }, { restored: false }])
  })

  it('등록한 순서대로 부르고, 돌려준 함수를 부르면 더 알리지 않는다', () => {
    const page = stubPage()
    const lifecycle = createWebLifecycle()
    const order: string[] = []
    const stopA = lifecycle.onPause(() => order.push('a'))
    lifecycle.onPause(() => order.push('b'))
    const stopResume = lifecycle.onResume(() => order.push('resume'))
    page.show('hidden')
    stopA()
    stopResume()
    page.show('hidden')
    page.show('visible')
    page.pageshow(true)
    expect(order).toEqual(['a', 'b', 'b'])
  })

  it('문서가 없는 환경에서는 등록해도 실패하지 않는다', () => {
    const lifecycle = createWebLifecycle()
    expect(() => lifecycle.onPause(() => {})()).not.toThrow()
    expect(() => lifecycle.onResume(() => {})()).not.toThrow()
  })
})
