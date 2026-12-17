import type { Platform } from '@home-renderer/platform'
import { downloadBackup } from '../browser.ts'
import { ImageUrls } from './images.ts'
import { HomeSession } from './session.ts'
import { Store } from './store.ts'

export interface OpenHome {
  session: HomeSession
  images: ImageUrls
  /** 처음에 쥐고 있을 도구. 평면도로 시작하면 바로 축척부터 맞춘다. */
  tool: 'select' | 'scale'
}

/** 적던 입력란을 확정한다. 화면을 떠날 때 마지막으로 적은 값을 잃지 않게 한다. */
export const commitInput = () => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur() }

/**
 * 지금 열린 집을 쥔다. 화면이 통째로 잘못되어 사라져도 편집과 저장이 이어지도록 React 밖에 하나만 둔다.
 * 컴포넌트가 사라지는 것으로는 집을 닫지 않는다. show로 다른 것을 열거나 null을 줄 때만 닫는다.
 */
export class Desk extends Store<OpenHome | null> {
  /** 주소가 잇따라 바뀌면 마지막 것만 따른다. */
  turn = 0
  /** 집을 새로 열 때마다 커진다. 편집 화면을 처음 상태로 만드는 데 쓴다. 사본으로 남기면 id는 바뀌어도 화면은 이어진다. */
  serial = 0
  private readonly platform: Platform

  constructor(platform: Platform) {
    super(null)
    this.platform = platform
  }

  show(next: OpenHome | null) {
    const previous = this.get()
    if (previous && previous !== next) {
      previous.session.dispose()
      previous.images.close()
    }
    this.serial += 1
    this.set(next)
  }

  /** 열린 집을 내려받게 하고, 찾지 못해 뺀 이미지의 수를 돌려준다. */
  backup = (): Promise<number> => downloadBackup(this.get()!.session.getSnapshot(), this.platform.assets.get)

  /** 창을 가리거나 닫을 때 남은 편집을 저장하고, 저장하지 못했으면 떠날지 묻는다. */
  watchLeaving() {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'hidden') return
      commitInput()
      void this.get()?.session.flush()
    })
    window.addEventListener('beforeunload', (event) => {
      const session = this.get()?.session
      if (!session) return
      commitInput()
      if (!session.unsaved && !session.busy) return
      void session.flush()
      event.preventDefault()
    })
  }
}
