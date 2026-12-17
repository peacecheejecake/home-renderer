import type { Platform } from '@home-renderer/platform'
import { downloadBackup } from '../browser.ts'
import { Cleanup } from './cleanup.ts'
import { ImageUrls } from './images.ts'
import { sceneImages } from './scene-images.ts'
import { HomeSession } from './session.ts'
import { Store } from './store.ts'

export interface OpenHome {
  session: HomeSession
  images: ImageUrls
  /** 처음에 쥐고 있을 도구. 평면도로 시작하면 바로 축척부터 맞춘다. */
  tool: 'select' | 'scale'
}

/** 집을 두는 곳 */
export interface Workspace {
  platform: Platform
  cleanup: Cleanup
  /** 저장소가 막혀 메모리에만 둔다. 창을 닫으면 모두 사라진다. */
  temporary: boolean
}
const workspace = (platform: Platform, temporary: boolean): Workspace => ({ platform, cleanup: new Cleanup(platform), temporary })

/** 저장된 집을 이미지까지 쥐고 연다. 없으면 null, 읽을 수 없는 내용이면 예외를 던진다. */
export async function openHome({ documents, assets }: Pick<Platform, 'documents' | 'assets'>, id: string): Promise<OpenHome | null> {
  const images = new ImageUrls(assets)
  try {
    for (;;) {
      const session = await HomeSession.open(documents, id)
      if (!session) break
      const ids = sceneImages(session.getSnapshot().scene).map(({ imageId }) => imageId)
      if (ids.length === 0) return { session, images, tool: 'select' }
      await images.keep(ids)
      // 읽고 나서 쥐기 전에 다른 탭이 사진을 빼고 정리했을 수 있다. 쥔 뒤에도 같은 집이면 이미지도 모두 있다.
      if (await session.isCurrent()) return { session, images, tool: 'select' }
    }
  } catch (error) {
    void images.close()
    throw error
  }
  void images.close()
  return null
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
  readonly workspace: Store<Workspace>

  constructor(platform: Platform) {
    super(null)
    this.workspace = new Store(workspace(platform, false))
  }

  /** 집을 저장하지 않고 memory에만 둔다. 이미 저장된 집은 건드리지 않는다. 되돌리려면 앱을 새로 연다. */
  workWithoutSaving(memory: Platform) {
    this.workspace.set(workspace(memory, true))
  }

  show(next: OpenHome | null) {
    const previous = this.get()
    if (previous && previous !== next) void this.close(previous)
    this.serial += 1
    this.set(next)
    if (next) this.clean()
  }

  private async close({ session, images }: OpenHome) {
    await session.dispose()
    await images.close()
    this.clean()
  }

  /** 쓰지 않는 이미지를 지운다. 기다리지 않아도 되고 실패하지 않는다. */
  clean = () => { void this.workspace.get().cleanup.run() }

  /**
   * 열린 집을 내려받게 하고, 찾지 못해 뺀 이미지의 수를 돌려준다.
   * 이미지를 한 장씩 읽는 동안 집에서 나가면 집이 쥔 것이 풀리므로 따로 쥔다. 그 집의 마지막 사본일 수 있다.
   */
  backup = async (): Promise<number> => {
    const { assets } = this.workspace.get().platform
    const home = this.get()!.session.getSnapshot()
    const hold = assets.hold()
    try {
      // 쥐지 못해도 열려 있는 동안에는 집이 쥐고 있다. 백업을 포기할 까닭은 아니다.
      await hold.add(sceneImages(home.scene).map(({ imageId }) => imageId)).catch(() => {})
      return await downloadBackup(home, assets.get)
    } finally {
      void hold.release().then(this.clean)
    }
  }

  /** 창을 가리거나 닫을 때 남은 편집을 저장하고, 저장하지 못했거나 메모리에만 있으면 떠날지 묻는다. */
  watchLeaving() {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'hidden') return
      commitInput()
      void this.get()?.session.flush()
    })
    // 다른 사이트에 다녀오면 브라우저가 멈춰 둔 화면을 되살리기도 하는데, 그동안 이미지를 쥔 잠금이 풀렸을 수 있다.
    // 저장된 집부터 다시 열어, 이미 지워진 이미지를 실행 취소로 되살리지 않게 한다.
    window.addEventListener('pageshow', (event) => {
      if (event.persisted && this.get() && !this.workspace.get().temporary) location.reload()
    })
    window.addEventListener('beforeunload', (event) => {
      const session = this.get()?.session
      if (session) commitInput()
      const unsaved = session && (session.unsaved || session.busy)
      if (unsaved) void session.flush()
      if (!unsaved && !this.workspace.get().temporary) return
      event.preventDefault()
    })
  }
}
