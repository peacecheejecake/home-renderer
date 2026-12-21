import {
  CommitForm, MAIN_BRANCH, MergePanel, defaultChoices, type MergeChoice, type MergeConflict, type MergeRequest,
} from '@home-renderer/history'
import { createId, type Issue, type Kind } from '@home-renderer/scene-core'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { UserError } from '../state/errors.ts'
import { isServerError, type MergePreview, type MergePreviewReady, type ServerApi, type ServerRole } from '../state/server/api.ts'
import { commitMine } from '../state/server/history.ts'
import type { LiveControls } from '../state/server/live-session.ts'
import {
  conflictText, holdOwnMerge, mergeErrorText, previewNotices, type MergeDirection,
} from '../state/server/merge.ts'
import { Modal } from './Modal.tsx'
import { notify } from './toasts.tsx'

/** 병합 화면에 열어 둔 것. 미리보기의 장면을 쥐고 그리므로 그 뒤의 편집은 다시 계산할 때까지 화면을 바꾸지 않는다. */
export interface MergeState {
  direction: MergeDirection
  preview: MergePreviewReady
  choices: MergeChoice[]
  /** 지정이 바뀌어 다시 계산하는 중 */
  pending: boolean
}

/** 병합한 뒤 보내는 브랜치를 지울지 묻는다(기준 4). */
interface DeleteQuestion {
  source: MergeDirection['source']
  target: MergeDirection['target']
  /** 보내는 브랜치의 커밋하지 않은 편집 수(알 수 있을 때) */
  uncommitted: number
}

/** 지정이 바뀐 뒤 다시 계산하기까지 기다리는 시간. 연달아 고를 때 요청을 줄인다. */
const RECALC_MS = 250

/**
 * 서버 집의 병합 흐름(M5-8). 미리보기를 읽고, 지정이 바뀌면 다시 계산하고, 병합하고, 409면 새 미리보기로 다시 확인받는다.
 * 그리는 것(2D 강조, 병합 창)은 편집 화면이 이 상태로 한다.
 */
export function useMergeFlow({ api, live, role, onOpenBranch, onOpened, onClosed }: {
  /** 이 기기의 집이면 null이다. 이력이 없어 병합하지 않는다(계획 2.8). */
  api: ServerApi | null
  live: LiveControls | null
  role: ServerRole | null
  /** 같은 공간의 다른 브랜치를 연다. 편집 화면을 떠난다. */
  onOpenBranch(branchId: string): void
  /** 병합 화면을 처음 열었다(편집 화면이 시점을 기억하고 창을 닫는다). */
  onOpened(): void
  /** 병합 화면을 닫았다. */
  onClosed(): void
}) {
  const spaceId = live?.spaceId ?? ''
  const branchId = live?.branchId ?? ''
  const [state, setState] = useState<MergeState | null>(null)
  const [question, setQuestion] = useState<DeleteQuestion | null>(null)
  const [committing, setCommitting] = useState(false)
  const current = useRef(state)
  current.current = state
  /** 마지막으로 보낸 미리보기. 늦게 온 응답은 버린다. */
  const ticket = useRef(0)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  /** 같은 병합을 다시 보낼 때 쓰는 requestId. 응답을 잃은 뒤 다시 눌러도 병합은 하나다. 새로 확인받으면 바꾼다. */
  const requestId = useRef<string | null>(null)
  useEffect(() => () => clearTimeout(timer.current), [])

  const close = () => {
    ticket.current++
    clearTimeout(timer.current)
    requestId.current = null
    if (current.current) onClosed()
    setState(null)
    setCommitting(false)
  }

  /** 미리보기 결과가 병합할 것이 없음이면 알리고 닫는다. 병합할 수 있으면 그 미리보기를 돌려준다. */
  const usable = (preview: MergePreview, direction: MergeDirection): MergePreviewReady | null => {
    if (preview.status === 'ready') return preview
    if (preview.status === 'merged') notify(`‘${direction.source.name}’의 마지막 커밋은 이미 ${direction.target.name}에 들어 있습니다. 병합할 것이 없습니다.`)
    else notify('두 브랜치에 공통 조상이 없어 병합할 수 없습니다.', { error: true })
    close()
    return null
  }

  /** 병합 화면을 연다. 이미 열려 있으면 새 방향·새 미리보기로 바꾼다. choices는 이어서 쓸 지정이다. */
  const start = async (direction: MergeDirection, choices: readonly MergeChoice[] = []): Promise<void> => {
    if (!api) return
    const mine = ++ticket.current
    clearTimeout(timer.current)
    try {
      const result = await api.previewMerge(spaceId, direction.target.id, {
        source: { branchId: direction.source.id }, ...(choices.length > 0 && { choices }),
      })
      if (mine !== ticket.current) return
      const preview = usable(result, direction)
      if (!preview) return
      requestId.current = null
      if (!current.current) onOpened()
      setState({
        direction: { target: { id: preview.branch.id, name: preview.branch.name }, source: preview.source },
        preview, choices: choices.length > 0 ? [...choices] : defaultChoices(preview), pending: false,
      })
    } catch (error) {
      if (mine === ticket.current) notify(mergeErrorText(error), { error: true })
    }
  }

  /** 고른 것이 바뀌었다. 같은 보내는 커밋으로 결과를 다시 계산한다. */
  const changeChoices = (choices: MergeChoice[]) => {
    const now = current.current
    if (!now || !api) return
    setState({ ...now, choices, pending: true })
    clearTimeout(timer.current)
    const mine = ++ticket.current
    timer.current = setTimeout(() => {
      const { direction, preview } = now
      api.previewMerge(spaceId, direction.target.id, { source: { branchId: direction.source.id, commitId: preview.sourceHead }, choices }).then(
        (result) => {
          if (mine !== ticket.current) return
          const next = usable(result, direction)
          if (next) setState((s) => s && { ...s, preview: next, pending: false })
        },
        (error: unknown) => {
          if (mine !== ticket.current) return
          setState((s) => s && { ...s, pending: false })
          notify(`결과를 다시 계산하지 못했습니다. ${mergeErrorText(error)}`, { error: true })
        },
      )
    }, RECALC_MS)
  }

  const merge = async (request: MergeRequest): Promise<void> => {
    const now = current.current
    if (!now || !api) return
    const { direction, preview } = now
    requestId.current ??= createId()
    // 계산 중이던 미리보기가 병합 뒤에 와서 화면을 되살리지 않게 한다.
    ticket.current++
    clearTimeout(timer.current)
    const release = holdOwnMerge(spaceId, direction.target.id)
    try {
      const result = await api.merge(spaceId, direction.target.id, {
        source: { branchId: direction.source.id }, sourceHead: preview.sourceHead, expectedHead: preview.branch.head,
        choices: request.choices, requestId: requestId.current,
      })
      requestId.current = null
      close()
      if (result.status === 'merged') return notify(`‘${direction.source.name}’은(는) 이미 ${direction.target.name}에 병합되어 있습니다.`)
      const elsewhere = direction.target.id !== branchId
      notify(
        `‘${direction.source.name}’을(를) ${direction.target.name}에 병합했습니다.${result.replaced ? ' 바뀐 것이 많아 작업본을 통째로 바꿨습니다.' : ''}`,
        elsewhere ? { action: { label: `${direction.target.name} 열기`, run: () => onOpenBranch(direction.target.id) } } : {},
      )
      if (role === 'owner' && direction.source.id !== MAIN_BRANCH) {
        setQuestion({ source: direction.source, target: direction.target, uncommitted: preview.sourceUncommitted ?? 0 })
      }
    } catch (error) {
      if (isServerError(error, 'CONFLICT')) {
        // 다시 확인받는다(기준 3). 새 미리보기의 값으로 고른 것을 맞춰 보고, 바뀐 충돌은 창이 다시 고르게 한다.
        requestId.current = null
        const fresh = error.data.preview as MergePreview | undefined
        if (!fresh) {
          await start(direction, request.choices)
        } else {
          const next = usable(fresh, direction)
          if (!next) return
          setState((s) => s && { ...s, preview: next, choices: [...request.choices], pending: false })
        }
        throw new UserError(conflictText(error.data.reason, direction.target.name))
      }
      throw new UserError(mergeErrorText(error))
    } finally {
      release()
    }
  }

  /** "먼저 브랜치에서 맞추기"(계획 2.5): 받는 쪽을 보내는 브랜치로 먼저 가져와 거기서 고친다. */
  const alignInSource = () => {
    const now = current.current
    if (!now) return
    void start({ target: now.direction.source, source: now.direction.target })
  }

  const commitSource = async (message: string) => {
    const now = current.current
    if (!now || !api || !live) return
    try {
      const outcome = await commitMine(live.client, api, { spaceId, branchId }, message, createId())
      if (outcome.status === 'unchanged') throw new UserError('지난 커밋과 바뀐 것이 없어 커밋하지 않았습니다.')
      notify(`‘${message}’을(를) 커밋했습니다. 그 커밋으로 병합 내용을 다시 계산합니다.`)
      setCommitting(false)
      await start(now.direction, now.choices)
    } catch (error) {
      throw new Error(error instanceof UserError ? error.message : mergeErrorText(error))
    }
  }

  const deleteBranch = async (q: DeleteQuestion) => {
    setQuestion(null)
    if (!api) return
    // 편집 중인 브랜치를 지우면 이 탭도 나가야 하므로 받은 브랜치로 먼저 옮긴다.
    if (q.source.id === branchId) onOpenBranch(q.target.id)
    try {
      await api.deleteBranch(spaceId, q.source.id)
      notify(`브랜치 ‘${q.source.name}’을(를) 지웠습니다. 커밋은 ${q.target.name} 이력에 남습니다.`)
    } catch (error) {
      notify(mergeErrorText(error), { error: true })
    }
  }

  return {
    state, start, close, changeChoices, merge, alignInSource,
    /** 보내는 브랜치가 지금 편집 중인 브랜치일 때만 여기서 커밋한다. 다른 브랜치의 작업본은 그 브랜치에서 커밋한다. */
    canCommitSource: state !== null && state.direction.source.id === branchId,
    committing, setCommitting, commitSource,
    question, keepBranch: () => setQuestion(null), deleteBranch,
  }
}

export type MergeFlow = ReturnType<typeof useMergeFlow>

/** 병합 화면을 보는 동안 위쪽에 계속 보이는 안내. 편집은 모두 막힌다. */
export function MergeBanner({ state, onClose, pair }: { state: MergeState; onClose(): void; pair?: ReactNode }) {
  const { source, target } = state.direction
  return (
    <div className="notice past merge" role="status">
      <p>
        <b>병합 확인 중 (읽기 전용)</b> ‘{source.name}’ → {target.name}.{' '}
        {state.preview.scenes.result
          ? `병합한 결과를 그리고 ${target.name} 작업본에서 바뀌는 곳을 색으로 보입니다.`
          : `충돌을 모두 고르면 결과를 그립니다. 지금은 ${target.name} 작업본입니다.`}
      </p>
      <div>
        {pair}
        <button type="button" className="main" onClick={onClose}>병합 그만두기</button>
      </div>
    </div>
  )
}

/** 속성 자리에 두는 병합 창(VC-6, VC-7) */
export function MergeSidePanel({ flow, blockedReason, onShowConflict, onShowIssue, onShowEntity }: {
  flow: MergeFlow
  blockedReason: string | null
  onShowConflict(conflict: MergeConflict): void
  onShowIssue(issue: Issue): void
  onShowEntity(ref: { kind: Kind; id: string }): void
}) {
  const state = flow.state!
  const { preview, direction } = state
  const result = preview.scenes.result
  return (
    <div className="merge-panel">
      {/* 방향이 바뀌면(먼저 브랜치에서 맞추기) 새 창으로 연다. 고른 것, 오류, 펼친 수가 이어지지 않게 한다. */}
      <MergePanel key={`${direction.source.id}>${direction.target.id}`} targetName={direction.target.name} sourceName={direction.source.name}
        ours={preview.scenes.ours} theirs={preview.scenes.theirs} conflicts={preview.conflicts}
        choices={state.choices} onChoicesChange={flow.changeChoices}
        outcome={result && preview.outcome ? { scene: result, check: preview.outcome.check } : null}
        pending={state.pending} sourceUncommitted={preview.sourceUncommitted ?? 0}
        {...(flow.canCommitSource && { onCommitSource: () => flow.setCommitting(true) })}
        blockedReason={blockedReason} notices={previewNotices(preview)}
        onMerge={flow.merge} onAlignInSource={flow.alignInSource} onCancel={flow.close}
        onSelectEntity={onShowEntity} onShowConflict={onShowConflict} onSelectIssue={onShowIssue} />
    </div>
  )
}

/** 병합 창의 "먼저 … 커밋하기". 지금 편집 중인 브랜치를 커밋하고 그 커밋으로 다시 계산한다. */
export function CommitSourceDialog({ flow, blockedReason }: { flow: MergeFlow; blockedReason: string | null }) {
  const source = flow.state?.direction.source.name ?? ''
  return (
    <Modal title={`${source} 커밋하기`} onClose={() => flow.setCommitting(false)}
      actions={<button type="button" onClick={() => flow.setCommitting(false)}>취소</button>}>
      <p className="hint">커밋하지 않은 편집은 병합에 들지 않습니다. 커밋하면 그 커밋까지 병합합니다.</p>
      <CommitForm blockedReason={blockedReason} onCommit={flow.commitSource} />
    </Modal>
  )
}

/** 병합한 브랜치를 지울지 묻는다(기준 4). 기본은 두기다. */
export function DeleteBranchQuestion({ flow, editing }: { flow: MergeFlow; editing: string }) {
  const q = flow.question!
  return (
    <Modal title={`브랜치 ‘${q.source.name}’을(를) 지울까요?`} onClose={flow.keepBranch} actions={(
      <>
        <button type="button" className="main" autoFocus onClick={flow.keepBranch}>브랜치 두기</button>
        <button type="button" className="danger" onClick={() => void flow.deleteBranch(q)}>지우기</button>
      </>
    )}>
      <p>병합했으므로 ‘{q.source.name}’의 커밋은 {q.target.name} 이력에 남습니다. 더 쓰지 않을 브랜치면 지워도 됩니다.</p>
      <p className="hint">
        지우면 그 브랜치를 보던 사람은 알림을 받고 나가게 됩니다.
        {q.uncommitted > 0 && ` 커밋하지 않은 편집 ${q.uncommitted}개는 병합에 들지 않았고 지우면 함께 사라집니다.`}
        {q.source.id === editing && ` 지금 편집 중인 브랜치라 ${q.target.name}으로 옮긴 뒤 지웁니다.`}
      </p>
    </Modal>
  )
}
