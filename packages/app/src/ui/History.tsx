import {
  CommitDetail, CommitForm, CommitList, MAIN_BRANCH, formatCommitTime, isInHistory, readStoredScene, useCommitPages,
  type Branch, type Commit,
} from '@home-renderer/history'
import { createId, type Scene } from '@home-renderer/scene-core'
import { useEffect, useEffectEvent, useId, useMemo, useRef, useState } from 'react'
import { UserError } from '../state/errors.ts'
import { isServerError, type ServerApi, type ServerRole } from '../state/server/api.ts'
import { commitBlockedReason, commitMine, commitSource, groupBranches } from '../state/server/history.ts'
import { mergeChoices, type MergeDirection } from '../state/server/merge.ts'
import type { LiveControls, LiveSnapshot } from '../state/server/live-session.ts'
import { serverMessage } from '../state/server/server-library.ts'
import { Modal } from './Modal.tsx'
import { notify } from './toasts.tsx'

/** 화면에 열어 둔 과거 시점(읽기 전용) */
export interface PastView {
  commit: Commit
  scene: Scene
  /** 그 커밋을 고른 브랜치의 이름 */
  branchName: string
}

/** 다른 사람의 커밋을 목록에 반영하려고 열려 있는 동안 브랜치를 다시 읽는 간격 */
const BRANCH_REFRESH_MS = 15_000

const COMPARING = '비교하는 동안에는 되돌리기와 브랜치 만들기를 할 수 없습니다. 비교를 닫은 뒤에 해 주세요.'
const MERGING = '병합을 확인하는 동안에는 되돌리기와 브랜치 만들기를 할 수 없습니다. 병합 화면을 닫은 뒤에 해 주세요.'

/** 서버 오류를 화면 문구의 오류로 바꾼다. history 화면 부품은 message를 그대로 보여준다. */
const shown = (error: unknown) => new Error(error instanceof UserError ? error.message : serverMessage(error))

/**
 * 커밋의 장면을 읽는다. 옛 스키마는 읽을 때만 바꾸고, 더 새 버전이거나 깨진 커밋은 이유를 알린다.
 * 읽기 링크로 보면 서버가 사진 등을 뺀 장면을 준다.
 */
export async function loadCommitScene(api: ServerApi, spaceId: string, commitId: string) {
  const view = await api.commit(spaceId, commitId)
  const reading = readStoredScene(view.scene)
  if (reading.status === 'newer') throw new UserError('더 새로운 버전의 앱이 만든 커밋이라 열 수 없습니다. 앱을 새로 고쳐 주세요.')
  if (reading.status === 'broken') throw new UserError('이 커밋의 장면을 읽을 수 없습니다.')
  return { ...view, scene: reading.scene }
}

/**
 * 브랜치 고르기. 되돌리기가 남긴 '되돌리기 전 …' 브랜치는 숨기지 않고 따로 묶는다.
 */
export function BranchSelect({ branches, value, label, onChange, disabled }: {
  branches: readonly Branch[]
  value: string
  label: string
  onChange(id: string): void
  disabled?: boolean
}) {
  const id = useId()
  const { made, auto } = groupBranches(branches)
  return (
    <div className="field branch-select">
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
        <optgroup label="브랜치">
          {made.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </optgroup>
        {auto.length > 0 && (
          <optgroup label="되돌리기 전 자동 브랜치">
            {auto.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </optgroup>
        )}
      </select>
    </div>
  )
}

/**
 * 서버 집의 이력 창(M3-15 기준 1, VC-1~4): 커밋, 브랜치 만들기·전환·삭제, 과거 보기, 되돌리기와 바꾸기.
 * 끊겼거나 고칠 수 없는 상태면 커밋·브랜치 만들기·되돌리기를 이유와 함께 막는다. 과거 보기와 목록은 그대로 된다.
 */
export function HistoryDialog({ api, live, liveState, role, viewing, comparing = false, merging = false, mergeBlocked = null, onMerge, onView, onSwitchBranch, onClose }: {
  api: ServerApi
  live: LiveControls
  liveState: LiveSnapshot
  role: ServerRole | null
  /** 지금 화면에 열어 둔 과거 시점의 커밋 */
  viewing: string | null
  /** 비교 중(M5-7). 작업본을 바꾸는 되돌리기와 거기서 이어지는 브랜치 만들기를 막는다. 커밋과 과거 보기는 된다. */
  comparing?: boolean
  /** 병합 화면을 보는 중(M5-8). 비교 중과 같은 이유로 되돌리기와 브랜치 만들기를 막는다. */
  merging?: boolean
  /** 병합을 막는 이유(M5-8: 읽기 권한, 끊김, 비교 중). 없으면 null */
  mergeBlocked?: string | null
  /** 병합 화면을 연다(M5-8 기준 1). 없으면 병합 단추를 보이지 않는다. */
  onMerge?: ((direction: MergeDirection) => void) | undefined
  onView(past: PastView | null): void
  onSwitchBranch(branchId: string): void
  onClose(): void
}) {
  const { spaceId, branchId } = live
  const source = useMemo(() => commitSource(api, spaceId), [api, spaceId])
  const [branches, setBranches] = useState<Branch[] | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [listed, setListed] = useState(branchId)
  const [selected, setSelected] = useState<Commit | null>(null)
  const [deleting, setDeleting] = useState<Branch | null>(null)
  /** 되돌리기 확인 때 본 마지막 커밋. 실행할 때 서버가 이것과 같은지 확인한다(M3-10 기준 5). */
  const expected = useRef(new Map<string, string | null>())

  const refresh = useEffectEvent(async () => {
    try {
      const list = await api.branches(spaceId)
      setBranches(list)
      setProblem(null)
      return list
    } catch (error) {
      setProblem(serverMessage(error))
      return null
    }
  })
  useEffect(() => {
    void refresh()
    const timer = setInterval(() => void refresh(), BRANCH_REFRESH_MS)
    // 되돌리기는 실시간 연결로 사건이 온다. 다른 사람의 커밋은 사건이 없어 위의 간격으로 다시 읽는다.
    const stop = live.client.on((event) => { if (event.type === 'reset') void refresh() })
    return () => {
      clearInterval(timer)
      stop()
    }
  }, [live])

  const current = branches?.find((b) => b.id === branchId)
  const listedBranch = branches?.find((b) => b.id === listed) ?? current
  const pages = useCommitPages(source, listedBranch?.head ?? null)
  const blocked = commitBlockedReason({ status: liveState.status, canEdit: liveState.canEdit })
  const canWrite = role !== 'reader'
  const blockedReason = !canWrite ? '읽기 권한으로는 커밋, 브랜치 만들기, 되돌리기를 할 수 없습니다.' : blocked

  // 고른 커밋이 지금 브랜치의 이력에 있는지에 따라 '되돌리기'와 '바꾸기'가 갈린다.
  const [onCurrent, setOnCurrent] = useState<{ id: string; head: string | null; value: boolean } | null>(null)
  const head = current?.head ?? null
  useEffect(() => {
    if (!selected) return
    let alive = true
    isInHistory(source, selected.id, head).then((value) => { if (alive) setOnCurrent({ id: selected.id, head, value }) }, () => {})
    return () => { alive = false }
  }, [source, selected, head])
  const known = selected && onCurrent?.id === selected.id && onCurrent.head === head ? onCurrent.value : null

  const commit = async (message: string) => {
    try {
      const outcome = await commitMine(live.client, api, { spaceId, branchId }, message, createId())
      if (outcome.status === 'unchanged') throw new UserError('지난 커밋과 바뀐 것이 없어 커밋하지 않았습니다.')
      notify(outcome.missed
        ? '커밋했지만 그사이 되돌리기가 있어 내 편집 일부가 이 커밋에 들지 않았습니다. 목록에서 확인해 주세요.'
        : `‘${message}’을(를) 커밋했습니다.`, { error: outcome.missed })
      await refresh()
    } catch (error) {
      throw shown(error)
    }
  }

  const preview = async (target: Commit): Promise<string[]> => {
    try {
      const result = await api.previewRevert(spaceId, branchId, { commitId: target.id, branchId: listedBranch?.id ?? branchId })
      expected.current.set(target.id, result.branch.head)
      return result.lines
    } catch (error) {
      throw shown(error)
    }
  }

  const revert = async (target: Commit) => {
    if (comparing) throw new Error(COMPARING)
    if (merging) throw new Error(MERGING)
    if (!expected.current.has(target.id)) throw new Error('먼저 확인해 주세요.')
    try {
      const result = await api.revert(spaceId, branchId, { commitId: target.id, branchId: listedBranch?.id ?? branchId },
        expected.current.get(target.id)!, createId())
      expected.current.delete(target.id)
      await refresh()
      if (result.status === 'unchanged') return notify('작업본이 이미 그 시점과 같아 바꾼 것이 없습니다.')
      setListed(branchId)
      setSelected(null)
      onView(null)
      const auto = result.autoCommitBranch
      notify(
        `${result.type === 'revert' ? '되돌렸습니다.' : '다른 브랜치의 커밋으로 바꿨습니다.'}${auto ? ' 커밋하지 않았던 변경은 ‘되돌리기 전’ 브랜치에 남겼습니다.' : ''}`,
        auto ? { action: { label: '그 브랜치 열기', run: () => onSwitchBranch(auto) } } : {},
      )
    } catch (error) {
      if (isServerError(error, 'CONFLICT')) {
        // 다른 사람이 먼저 커밋하거나 되돌렸다. 바뀐 상태로 다시 확인받는다(M3-10 기준 5).
        await refresh()
        const lines = await preview(target)
        throw new Error(`확인한 뒤 다른 커밋이나 되돌리기가 있었습니다. 바뀐 상태로 다시 확인했습니다: ${lines.join(' ')} 이대로 하려면 ‘실행’을 다시 눌러 주세요.`)
      }
      throw shown(error)
    }
  }

  const createBranch = async (name: string, from: Commit) => {
    try {
      const branch = await api.createBranch(spaceId, name, from.id, createId())
      await refresh()
      notify(`브랜치 ‘${branch.name}’을(를) 만들었습니다.`, { action: { label: '전환', run: () => onSwitchBranch(branch.id) } })
    } catch (error) {
      throw shown(error)
    }
  }

  const view = async (target: Commit | null) => {
    if (!target) return onView(null)
    try {
      const { scene } = await loadCommitScene(api, spaceId, target.id)
      onView({ commit: target, scene, branchName: listedBranch?.name ?? '' })
    } catch (error) {
      notify(error instanceof UserError ? error.message : serverMessage(error), { error: true })
    }
  }

  const removeBranch = async (branch: Branch) => {
    try {
      await api.deleteBranch(spaceId, branch.id)
      notify(`브랜치 ‘${branch.name}’을(를) 지웠습니다. 커밋은 남습니다.`)
      if (listed === branch.id) setListed(branchId)
      await refresh()
    } catch (error) {
      notify(serverMessage(error), { error: true })
    } finally {
      setDeleting(null)
    }
  }

  return (
    <Modal title="이력" className="panel history" onClose={onClose} actions={<button type="button" onClick={onClose}>닫기</button>}>
      {problem && <p role="alert">{problem} <button type="button" onClick={() => void refresh()}>다시 읽기</button></p>}
      {!branches && !problem && <p role="status">이력을 읽는 중…</p>}
      {branches && current && listedBranch && (
        <div className="history-body">
          <section aria-label="브랜치">
            <BranchSelect branches={branches} value={branchId} label="편집 중인 브랜치" onChange={(id) => { if (id !== branchId) onSwitchBranch(id) }} />
            <details>
              <summary>브랜치 {branches.length}개 관리</summary>
              {(() => {
                const { made, auto } = groupBranches(branches)
                const item = (b: Branch) => (
                  <li key={b.id}>
                    <span><b>{b.name}</b>{b.id === branchId ? ' (편집 중)' : ''}<small>{formatCommitTime(b.createdAt)}{b.createdBy ? ` · ${b.createdBy.name ?? '탈퇴한 사용자'}` : ''}</small></span>
                    {b.id !== branchId && <button type="button" onClick={() => onSwitchBranch(b.id)}>전환</button>}
                    {role === 'owner' && b.id !== MAIN_BRANCH && (
                      deleting?.id === b.id ? (
                        <>
                          <button type="button" className="danger" onClick={() => void removeBranch(b)}>정말 지우기</button>
                          <button type="button" onClick={() => setDeleting(null)}>그만두기</button>
                        </>
                      ) : <button type="button" aria-label={`${b.name} 브랜치 지우기`} onClick={() => setDeleting(b)}>지우기</button>
                    )}
                  </li>
                )
                return (
                  <>
                    <ul className="branch-list" aria-label="브랜치">{made.map(item)}</ul>
                    {auto.length > 0 && (
                      <>
                        <p className="hint">되돌리기 전 자동 브랜치 {auto.length}개: 되돌리기 직전의 상태를 남긴 것입니다.</p>
                        <ul className="branch-list" aria-label="되돌리기 전 자동 브랜치">{auto.map(item)}</ul>
                      </>
                    )}
                  </>
                )
              })()}
              {deleting && <p className="hint" role="status">‘{deleting.name}’을(를) 지우면 그 브랜치를 보던 사람은 알림을 받고 나가게 됩니다. 커밋은 남습니다.</p>}
            </details>
          </section>
          <CommitForm blockedReason={blockedReason} onCommit={commit} />
          {onMerge && <MergeSection branches={branches} current={current} blocked={mergeBlocked} onMerge={onMerge} />}
          {liveState.pending > 0 && !blockedReason && <p className="hint">서버가 아직 확인하지 않은 편집 {liveState.pending}개가 있습니다. 커밋하면 확인을 기다린 뒤 함께 넣습니다.</p>}
          <BranchSelect branches={branches} value={listedBranch.id} label="커밋 목록" onChange={(id) => { setListed(id); setSelected(null) }} />
          {selected && (
            <CommitDetail key={selected.id} commit={selected} branch={listedBranch} currentBranch={current} branches={branches}
              onCurrentBranch={known ?? true}
              blockedReason={blockedReason ?? (comparing ? COMPARING : null) ?? (merging ? MERGING : null) ?? (known === null ? '확인하는 중…' : null)}
              viewing={viewing === selected.id} onView={(c) => void view(c)} onCreateBranch={createBranch}
              previewRevert={preview} onRevert={revert} />
          )}
          <CommitList commits={pages.commits} hasMore={pages.hasMore} loading={pages.loading} error={pages.error}
            onLoadMore={pages.loadMore} selectedId={selected?.id ?? null} headId={listedBranch.head} viewingId={viewing}
            onSelect={(c) => setSelected(c.id === selected?.id ? null : c)} />
        </div>
      )}
    </Modal>
  )
}

/**
 * 병합 시작(M5-8 기준 1). main이 아닌 브랜치에서는 "이 브랜치를 main에 병합"과 "main을 이 브랜치로 가져오기",
 * main에서는 고른 브랜치를 main으로 가져온다. 누르면 병합 화면에서 충돌과 새 문제를 확인한 뒤 병합한다.
 */
function MergeSection({ branches, current, blocked, onMerge }: {
  branches: readonly Branch[]
  current: Branch
  blocked: string | null
  onMerge(direction: MergeDirection): void
}) {
  const choices = mergeChoices(branches, current.id)
  const others = branches.filter((b) => b.id !== current.id)
  const [from, setFrom] = useState(others[0]?.id ?? '')
  const source = others.find((b) => b.id === from) ?? others[0]
  return (
    <section aria-label="병합" className="merge-start">
      <h3>병합</h3>
      {choices.map(({ label, direction }) => (
        <button key={label} type="button" disabled={Boolean(blocked)} onClick={() => onMerge(direction)}>{label}</button>
      ))}
      {choices.length === 0 && source && (
        <>
          <BranchSelect branches={others} value={source.id} label="가져올 브랜치" onChange={setFrom} disabled={Boolean(blocked)} />
          <button type="button" disabled={Boolean(blocked)} onClick={() => onMerge({ target: current, source })}>‘{source.name}’을(를) 이 브랜치로 가져오기</button>
        </>
      )}
      {choices.length === 0 && !source && <p className="hint">병합할 다른 브랜치가 없습니다.</p>}
      {blocked && (choices.length > 0 || source) && <p className="hint" role="status">{blocked}</p>}
      {!blocked && <p className="hint">충돌과 새로 생길 문제를 먼저 보여 주고, 확인한 뒤에 병합합니다.</p>}
    </section>
  )
}

/** 과거 시점을 보는 동안 위쪽에 계속 보이는 안내. 편집은 모두 막힌다. */
export function PastBanner({ past, onClose, onHistory }: { past: PastView; onClose(): void; onHistory?: (() => void) | undefined }) {
  return (
    <div className="notice past" role="status">
      <p><b>과거 시점 (읽기 전용)</b> {past.branchName && `${past.branchName} · `}‘{past.commit.message}’ · {formatCommitTime(past.commit.createdAt)}. 다른 사람의 편집은 이 화면에 나타나지 않습니다.</p>
      <div>
        {onHistory && <button type="button" onClick={onHistory}>이력</button>}
        <button type="button" className="main" onClick={onClose}>과거 보기 닫기</button>
      </div>
    </div>
  )
}
