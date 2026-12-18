import { useEffect, useState } from 'react'
import { isLibraryError, type LibraryStore, type StoredItem } from '../store.ts'

export interface LibraryState {
  /** 처음 읽는 중 */
  loading: boolean
  items: StoredItem[]
  /** 읽지 못한 가구. 목록 전체를 막지 않는다. */
  broken: { id: string; message: string }[]
  /** 목록 자체를 읽지 못한 이유 */
  error: string | null
}

/**
 * 라이브러리를 읽는다. reloadKey가 바뀌면 다시 읽는다(다른 탭이나 에이전트가 바꿨을 때 앱이 바꾼다).
 * revision이 같은 가구는 다시 읽지 않아 300개에서도 가볍다.
 */
export function useLibrary(store: LibraryStore, reloadKey?: unknown): LibraryState {
  const [state, setState] = useState<LibraryState>({ loading: true, items: [], broken: [], error: null })
  useEffect(() => {
    let stopped = false
    void (async () => {
      try {
        const entries = await store.list()
        const known = new Map(state.items.map((s) => [s.id, s]))
        const items: StoredItem[] = []
        const broken: LibraryState['broken'] = []
        await Promise.all(entries.map(async (entry) => {
          const cached = known.get(entry.id)
          if (cached && cached.revision === entry.revision) return void items.push(cached)
          try {
            const loaded = await store.load(entry.id)
            if (loaded) items.push(loaded)
          } catch (error) {
            if (!isLibraryError(error)) throw error
            broken.push({ id: entry.id, message: error.message })
          }
        }))
        items.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
        if (!stopped) setState({ loading: false, items, broken, error: null })
      } catch (error) {
        if (!stopped) setState((old) => ({ ...old, loading: false, error: `라이브러리를 읽지 못했습니다: ${String((error as Error)?.message ?? error)}` }))
      }
    })()
    return () => { stopped = true }
    // state.items는 캐시로만 쓴다. 넣으면 읽을 때마다 다시 읽는다.
  }, [store, reloadKey])
  return state
}
