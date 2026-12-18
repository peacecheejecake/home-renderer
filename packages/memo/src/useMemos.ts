import { useEffect, useState } from 'react'
import type { Memo } from './model.ts'
import type { MemoStore } from './store.ts'

export interface MemosState {
  memos: Memo[]
  /** 처음 읽기 전에는 true */
  loading: boolean
  /** 마지막 읽기가 실패했으면 그 오류. 이전 목록은 그대로 둔다. */
  error: unknown
}

/** 저장소의 메모를 읽고, 다른 탭이나 사람이 바꾸면 다시 읽는다. */
export function useMemos(store: MemoStore, homeId?: string): MemosState {
  const [state, setState] = useState<MemosState>({ memos: [], loading: true, error: undefined })
  useEffect(() => {
    let alive = true
    let latest = 0
    const load = () => {
      // 늦게 끝난 이전 읽기가 새 목록을 덮지 않게 마지막 요청만 반영한다.
      const ticket = ++latest
      store.list(homeId === undefined ? {} : { homeId }).then(
        (memos) => { if (alive && ticket === latest) setState({ memos, loading: false, error: undefined }) },
        (error: unknown) => { if (alive && ticket === latest) setState((old) => ({ ...old, loading: false, error })) },
      )
    }
    setState({ memos: [], loading: true, error: undefined })
    const stop = store.subscribe(load)
    load()
    return () => {
      alive = false
      stop()
    }
  }, [store, homeId])
  return state
}
