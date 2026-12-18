import { useCallback, useEffect, useRef, useState } from 'react'
import type { Commit, HistoryStore } from '../model.ts'

export interface CommitPages {
  commits: Commit[]
  hasMore: boolean
  loading: boolean
  error: string | null
  loadMore(): void
}

/**
 * from(보통 브랜치의 마지막 커밋)부터 커밋을 쪽 단위로 불러온다. from이 바뀌면 처음부터 다시 부른다.
 * 늦게 도착한 이전 from의 응답은 버린다.
 */
export function useCommitPages(
  source: Pick<HistoryStore, 'listCommits'>, from: string | null, pageSize = 50,
): CommitPages {
  const [state, setState] = useState<{ key: string | null; commits: Commit[]; next: string | null; loading: boolean; error: string | null }>(
    { key: null, commits: [], next: null, loading: false, error: null },
  )
  // 응답이 어느 요청의 것인지 구분한다. from이 같아도 다시 부를 수 있어 숫자를 쓴다.
  const generation = useRef(0)
  const busy = useRef(false)

  const fetch = useCallback((start: string, append: boolean) => {
    const mine = ++generation.current
    busy.current = true
    setState((old) => ({ ...old, loading: true, error: null }))
    source.listCommits(start, pageSize).then(
      (page) => {
        if (mine !== generation.current) return
        busy.current = false
        setState((old) => ({
          key: from, commits: append ? [...old.commits, ...page.commits] : page.commits, next: page.next, loading: false, error: null,
        }))
      },
      (error: unknown) => {
        if (mine !== generation.current) return
        busy.current = false
        setState((old) => ({ ...old, loading: false, error: error instanceof Error ? error.message : String(error) }))
      },
    )
  }, [source, from, pageSize])

  useEffect(() => {
    if (from === null) {
      generation.current++
      busy.current = false
      setState({ key: null, commits: [], next: null, loading: false, error: null })
      return
    }
    setState({ key: from, commits: [], next: null, loading: true, error: null })
    fetch(from, false)
  }, [from, fetch])

  const loadMore = useCallback(() => {
    if (busy.current) return
    if (state.next !== null) fetch(state.next, true)
    // 첫 쪽을 불러오다 실패했으면 처음부터 다시 부른다.
    else if (state.commits.length === 0 && from !== null) fetch(from, false)
  }, [fetch, state.next, state.commits.length, from])

  const current = state.key === from
  return {
    commits: current ? state.commits : [],
    hasMore: current && state.next !== null,
    loading: state.loading || !current,
    error: state.error,
    loadMore,
  }
}
