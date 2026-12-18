import { useEffect, useState } from 'react'
import type { Branch, Commit, HistoryStore } from '../model.ts'
import { isInHistory } from '../operations.ts'
import { BranchPicker, CommitDetail, CommitForm, CommitList } from './components.tsx'
import { useCommitPages } from './useCommitPages.ts'

export interface HistoryPanelProps {
  /** 목록을 쪽 단위로 읽고, 고른 커밋을 읽고, 그 커밋이 지금 브랜치의 이력에 있는지 확인하는 데만 쓴다 */
  store: Pick<HistoryStore, 'listCommits' | 'getCommit'>
  branches: readonly Branch[]
  /** 지금 편집 중인 브랜치 */
  currentBranchId: string
  /** 목록에 보일 브랜치. 다른 브랜치의 커밋도 둘러볼 수 있다 */
  listedBranchId: string
  onListedBranchChange(id: string): void
  selectedCommitId: string | null
  onSelectCommit(commit: Commit | null): void
  /** 화면에 열어 둔 과거 시점 */
  viewingCommitId: string | null
  onView(commit: Commit | null): void
  /** 편집 중인 브랜치를 바꾼다 */
  onSwitchBranch(id: string): void
  /** 커밋, 브랜치 만들기, 되돌리기를 막는 이유. 읽기 링크면 이 자리에 이유를 준다 */
  blockedReason?: string | null
  onCommit(message: string): Promise<void>
  onCreateBranch(name: string, from: Commit): Promise<void>
  previewRevert(commit: Commit, onCurrentBranch: boolean): Promise<string[]>
  onRevert(commit: Commit): Promise<void>
  pageSize?: number
}

/** 이력 화면: 브랜치 고르기와 전환, 커밋, 커밋 목록, 고른 커밋의 동작. 상태는 모두 속성으로 받는다. */
export function HistoryPanel(props: HistoryPanelProps) {
  const { store, branches, currentBranchId, listedBranchId, selectedCommitId, viewingCommitId, blockedReason } = props
  const current = branches.find((branch) => branch.id === currentBranchId)
  const listed = branches.find((branch) => branch.id === listedBranchId) ?? current
  const pages = useCommitPages(store, listed?.head ?? null, props.pageSize)
  // 새 커밋이 생기면 목록을 처음부터 다시 부르므로, 고른 커밋이 아직 불러오지 않은 쪽에 있을 수 있다. 그때는 따로 읽는다.
  const inPages = pages.commits.find((commit) => commit.id === selectedCommitId)
  const [fetched, setFetched] = useState<Commit | null>(null)
  useEffect(() => {
    if (!selectedCommitId || inPages) return
    let alive = true
    store.getCommit(selectedCommitId).then((commit) => { if (alive) setFetched(commit ?? null) }, () => {})
    return () => { alive = false }
  }, [store, selectedCommitId, inPages])
  const selected = inPages ?? (fetched?.id === selectedCommitId ? fetched : null)

  // 고른 커밋이 지금 브랜치의 이력에 있는지에 따라 "되돌리기"와 "바꾸기"가 갈린다.
  const [onCurrent, setOnCurrent] = useState<{ id: string; head: string | null; value: boolean } | null>(null)
  const head = current?.head ?? null
  useEffect(() => {
    if (!selected) return
    let alive = true
    isInHistory(store, selected.id, head).then((value) => {
      if (alive) setOnCurrent({ id: selected.id, head, value })
    }, () => {})
    return () => { alive = false }
  }, [store, selected, head])
  const known = selected && onCurrent?.id === selected.id && onCurrent.head === head ? onCurrent.value : null

  if (!current || !listed) return <p role="alert">브랜치를 찾을 수 없습니다.</p>

  return (
    <div style={{ display: 'grid', gap: 12, alignContent: 'start' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
        <BranchPicker label="편집 중인 브랜치" branches={branches} value={current.id} onChange={props.onSwitchBranch} />
      </div>
      <CommitForm blockedReason={blockedReason ?? null} onCommit={props.onCommit} />
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
        <BranchPicker label="목록" branches={branches} value={listed.id} onChange={props.onListedBranchChange} />
      </div>
      {selected && (
        <CommitDetail key={selected.id} commit={selected} branch={listed} currentBranch={current} branches={branches}
          onCurrentBranch={known ?? true} blockedReason={blockedReason ?? (known === null ? '확인하는 중…' : null)}
          viewing={viewingCommitId === selected.id} onView={props.onView} onCreateBranch={props.onCreateBranch}
          previewRevert={(commit) => props.previewRevert(commit, known ?? true)} onRevert={props.onRevert} />
      )}
      <CommitList commits={pages.commits} hasMore={pages.hasMore} loading={pages.loading} error={pages.error}
        onLoadMore={pages.loadMore} selectedId={selectedCommitId} headId={listed.head} viewingId={viewingCommitId}
        onSelect={(commit) => props.onSelectCommit(commit.id === selectedCommitId ? null : commit)} />
    </div>
  )
}
