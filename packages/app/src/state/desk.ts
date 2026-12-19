import type { LibraryStore } from '@home-renderer/furniture'
import type { PhotoInput } from '@home-renderer/furniture/ui'
import type { Platform } from '@home-renderer/platform'
import { downloadBackup } from '../browser.ts'
import { Cleanup } from './cleanup.ts'
import { Library } from './library.ts'
import { localMemoStore, memoExtensions, memoryMemoStore } from './local-memos.ts'
import { homeImages } from './homes.ts'
import { ImageUrls, type HomeImages } from './images.ts'
import { sceneImages } from './scene-images.ts'
import { LocalHomeSession, type HomeSession } from './session.ts'
import { Store } from './store.ts'
import { Tab, leavePage, returnToPage, turnsDone, type HomeHold } from './tabs.ts'

export interface OpenHome {
  session: HomeSession
  images: HomeImages
  /** 처음에 쥐고 있을 도구. 평면도로 시작하면 바로 축척부터 맞춘다. */
  tool: 'select' | 'scale'
  /** 이 탭이 열어 두었다는 표시. 새로 만든 집이면 Desk가 표시한다. */
  hold?: HomeHold
  /** 이 집에서 쓰는 가구 라이브러리. 없으면 이 기기의 라이브러리(Workspace.library)다. 서버 집은 서버 라이브러리를 쓴다. */
  library?: HomeLibrary
}

/** 편집 화면과 가구 창이 쓰는 라이브러리. 이 기기의 Library와 서버 라이브러리(server/server-library.ts)가 따른다. */
export interface HomeLibrary {
  store: LibraryStore
  /** 바뀔 때마다 커진다. */
  changes: Store<number>
  changed(): void
  /** 서버 라이브러리의 사진 입력. 있으면 가구 창이 이 기기의 사진 저장소 대신 이것을 쓰고, 이 기기에만 있는 일(파일, 에이전트 기록)은 감춘다. */
  photos?: PhotoInput
}

type Held = Pick<HomeHold, 'release'>

/** 집을 두는 곳 */
export interface Workspace {
  platform: Platform
  cleanup: Cleanup
  /** 저장소가 막혀 메모리에만 둔다. 창을 닫으면 모두 사라진다. */
  temporary: boolean
  /** 가구 라이브러리. 집과 같은 저장소에 둔다. */
  library: Library
}
const workspace = (platform: Platform, temporary: boolean): Workspace => ({
  platform, cleanup: new Cleanup(platform), temporary, library: new Library(platform.documents, !temporary),
})

/** 저장된 집을 이미지까지 쥐고 연다. 없으면 null, 읽을 수 없는 내용이면 예외를 던진다. */
export async function openHome(
  { documents, assets }: Pick<Platform, 'documents' | 'assets'>, id: string, tab = new Tab(),
): Promise<(OpenHome & { session: LocalHomeSession }) | null> {
  const images = new ImageUrls(assets)
  const hold = tab.hold(id)
  try {
    // 순서가 중요하다. 먼저 표시하고, 에이전트가 고치던 것이 저장된 뒤에 읽는다(tabs.ts).
    await hold.ready
    await turnsDone()
    for (;;) {
      const session = await LocalHomeSession.open(documents, id)
      if (!session) break
      const ids = homeImages(session.toHome())
      if (ids.length === 0) return { session, images, tool: 'select', hold }
      await images.keep(ids)
      // 읽고 나서 쥐기 전에 다른 탭이 사진을 빼고 정리했을 수 있다. 쥔 뒤에도 같은 집이면 이미지도 모두 있다.
      if (await session.isCurrent()) return { session, images, tool: 'select', hold }
    }
  } catch (error) {
    discardHome({ images, hold })
    throw error
  }
  discardHome({ images, hold })
  return null
}

/** 열었지만 쓰지 않는 집을 놓는다. */
export function discardHome({ images, hold }: Pick<OpenHome, 'images' | 'hold'>) {
  void images.close()
  hold?.release()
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
  readonly tab = new Tab()
  /** 열지 않은 집이 바뀔 때마다 커진다. 떠 있는 목록이 다시 읽는다. */
  readonly listed = new Store(0)
  private held: Held | null = null

  constructor(platform: Platform) {
    super(null)
    this.workspace = new Store(workspace(platform, false))
  }

  /** 집을 저장하지 않고 memory에만 둔다. 이미 저장된 집은 건드리지 않는다. 되돌리려면 앱을 새로 연다. */
  workWithoutSaving(memory: Platform) {
    this.workspace.get().library.close()
    this.workspace.set(workspace(memory, true))
  }

  show(next: OpenHome | null) {
    const previous = this.get()
    if (previous && previous !== next) void this.close(previous, this.held!)
    if (next && previous !== next) this.held = this.keepHeld(next)
    this.serial += 1
    this.set(next)
    if (next) this.clean()
  }

  /** 사본으로 남기면 id가 바뀐다. 표시도 저장하기 전에 새 id로 옮긴다. */
  private keepHeld({ session, hold }: OpenHome): Held {
    // 서버 집은 이 기기의 저장소에 없으므로 에이전트 연결과 정리에 알릴 것이 없다.
    if (session.live) return { release() {} }
    let { id } = session.getSnapshot()
    let current = hold ?? this.tab.hold(id)
    const unsubscribe = session.subscribe(() => {
      const now = session.getSnapshot().id
      if (now === id) return
      current.release()
      id = now
      current = this.tab.hold(now)
    })
    return { release() { unsubscribe(); current.release() } }
  }

  private async close({ session, images }: OpenHome, held: Held) {
    await session.dispose()
    await images.close()
    // 마지막 저장까지 끝났다. 이제 에이전트가 저장된 내용을 고쳐도 부딪히지 않는다.
    held.release()
    this.clean()
  }

  /** 쓰지 않는 이미지를 지운다. 기다리지 않아도 되고 실패하지 않는다. */
  clean = () => { void this.workspace.get().cleanup.run() }

  /**
   * 열린 집을 내려받게 하고, 찾지 못해 뺀 이미지의 수를 돌려준다.
   * 이미지를 한 장씩 읽는 동안 집에서 나가면 집이 쥔 것이 풀리므로 따로 쥔다. 그 집의 마지막 사본일 수 있다.
   */
  backup = async (): Promise<number> => {
    const { platform: { assets, saver }, temporary } = this.workspace.get()
    const home = this.get()!.session.getSnapshot()
    // 메모도 함께 넣는다(M3-3 기준 7). 메모를 읽지 못하면 집만이라도 백업하지 않고 멈춘다. 메모를 잃은 백업을 믿게 하지 않으려는 것이다.
    const extensions = await memoExtensions(temporary ? memoryMemoStore() : localMemoStore(), home.id)
    const hold = assets.hold()
    try {
      // 쥐지 못해도 열려 있는 동안에는 집이 쥐고 있다. 백업을 포기할 까닭은 아니다.
      await hold.add(sceneImages(home.scene).map(({ imageId }) => imageId)).catch(() => {})
      return await downloadBackup(saver, home, assets.get, extensions)
    } finally {
      void hold.release().then(this.clean)
    }
  }

  /** 창을 가리거나 닫을 때 남은 편집을 저장하고, 저장하지 못했거나 메모리에만 있으면 떠날지 묻는다. */
  watchLeaving() {
    // 생명주기는 저장소와 상관없으므로 처음 플랫폼의 것을 쓴다. 저장소가 막혀 메모리로 바꿔도 같다.
    const { lifecycle } = this.workspace.get().platform
    lifecycle.onPause(() => {
      commitInput()
      void this.get()?.session.flush()
    })
    // 페이지를 내릴 때(pagehide, beforeunload)는 웹뷰도 같은 웹 이벤트라 platform을 거치지 않는다.
    // 남은 편집의 저장을 먼저 시작하고 놓는다. 이 화면의 코드는 새 화면이 뜬 뒤에도 잠깐 남아 실행될 수 있다(tabs.ts).
    window.addEventListener('pagehide', () => {
      commitInput()
      void this.get()?.session.flush()
      leavePage()
    })
    // 다른 사이트에 다녀오면 브라우저가 멈춰 둔 화면을 되살리기도 하는데, 이 화면이 쥐던 집과 이미지의 잠금은 이미 풀렸다.
    // 저장된 것부터 다시 시작해, 그동안 바뀐 집에 덮어쓰거나 이미 지워진 이미지를 실행 취소로 되살리지 않게 한다.
    lifecycle.onResume(({ restored }) => {
      if (!restored) return
      if (this.workspace.get().temporary) returnToPage()
      else location.reload()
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
