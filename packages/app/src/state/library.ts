import { documentLibraryStore, isLibraryError, type LibraryStore } from '@home-renderer/furniture'
import { PlatformError, type DocumentStore } from '@home-renderer/platform'
import { UserError, errorMessage } from './errors.ts'
import { Store } from './store.ts'

const CHANNEL = 'home-renderer/library'

/** 저장소 자체의 오류를 화면에 보여줄 한국어 문구로 바꾼다. 집 저장과 같은 문구다. 라이브러리의 오류(충돌 등)는 그대로 둔다. */
function userFacing<T>(work: () => Promise<T>): Promise<T> {
  return work().catch((error: unknown) => {
    if (isLibraryError(error) || !(error instanceof PlatformError)) throw error
    throw new UserError(errorMessage(error), { cause: error })
  })
}

/**
 * 이 브라우저의 가구 라이브러리(사용자별, M2에서는 브라우저별). 집과 같은 문서 저장소에 'furniture:' 문서로 둔다.
 * 그래서 집을 바꿔도 같은 라이브러리를 쓰고, 사진 정리(cleanup.ts)가 라이브러리 사진을 지우지 않는다.
 *
 * 다른 탭이 라이브러리를 바꾸면 changes가 커진다. 가구 화면은 이것을 reloadKey로 받아 다시 읽는다.
 * 이 탭에서 저장한 것은 저장한 화면이 알아서 반영하고 changed()를 부른다. 저장소 안에서 바로 올리면 양식이
 * 저장을 마무리하기 전에 다시 읽어 자기 저장을 다른 곳의 변경으로 볼 수 있다.
 * 에이전트(M2-14)가 바꿨을 때도 changed()를 부른다.
 */
export class Library {
  readonly store: LibraryStore
  /** 라이브러리를 둔 저장소. 에이전트가 바꾼 내역(library-log.ts)도 여기에 둔다. */
  readonly documents: DocumentStore
  /** 바뀔 때마다 커진다. */
  readonly changes = new Store(0)
  private readonly channel: BroadcastChannel | null

  constructor(documents: DocumentStore, shared: boolean) {
    this.documents = documents
    const inner = documentLibraryStore(documents)
    this.store = {
      list: () => userFacing(() => inner.list()),
      load: (id) => userFacing(() => inner.load(id)),
      save: (item, base) => userFacing(async () => {
        const info = await inner.save(item, base)
        this.tellOthers()
        return info
      }),
      delete: (id) => userFacing(async () => {
        await inner.delete(id)
        this.tellOthers()
      }),
    }
    // 저장소 없이 메모리에서 쓰는 탭은 다른 탭과 라이브러리를 나누지 않는다.
    this.channel = shared && typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL) : null
    if (this.channel) this.channel.onmessage = () => this.bump()
  }

  /** 이 탭에서 라이브러리를 바꿨거나 바뀐 것을 알았다. 떠 있는 가구 화면이 다시 읽는다. */
  changed = () => this.bump()

  private bump() { this.changes.set(this.changes.get() + 1) }
  private tellOthers() { this.channel?.postMessage('changed') }

  close() { this.channel?.close() }
}
