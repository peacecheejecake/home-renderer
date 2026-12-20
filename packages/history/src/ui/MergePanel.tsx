import { diffScenes, type Issue, type Scene } from '@home-renderer/scene-core'
import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { chooseAll, makeChoice, reconcileChoices, type MergeChoice, type MergeCheck } from '../merge-choices.ts'
import type { MergeConflict, MergeSide } from '../merge.ts'
import { CompareList } from './CompareList.tsx'
import {
  autoDecisions, choiceLabel, conflictReason, conflictTitle, describeConflictSide, entityLabel, hiddenReason, issueLabel, type ElementRef,
} from './compare-model.ts'
import { button, card, errorText, mutedText, primary } from './styles.ts'

export interface MergePanelOutcome {
  /** 지금 지정으로 만든 결과 장면 */
  scene: Scene
  /**
   * 결과에서 두 부모 어디에도 없던 문제(checkMerge). 시간 안에 검사하지 못했으면 null이다(서버 미리보기, M5-6).
   * 그때는 "검사하지 못함"을 보이고 병합은 막지 않는다.
   */
  check: MergeCheck | null
}

/** 병합하기를 누른 방식. despiteIssues는 구조 문제가 있는데 "그래도 병합"을 골랐는지다 */
export interface MergeRequest {
  /** 모든 충돌의 지정. 고르지 않은 삭제 충돌은 기본(살리기)으로 채웠다 */
  choices: MergeChoice[]
  despiteIssues: boolean
}

export interface MergePanelProps {
  /** 받는 브랜치 이름(보통 main) */
  targetName: string
  /** 보내는 브랜치 이름 */
  sourceName: string
  /** 받는 쪽 작업본. 자동으로 정한 것의 기준이고 이름을 찾는 데 쓴다 */
  ours: Scene
  /** 보내는 쪽 마지막 커밋의 장면 */
  theirs: Scene
  /** 병합 계획의 충돌(planMerge, previewMerge의 plan.conflicts) */
  conflicts: readonly MergeConflict[]
  /**
   * 지금까지 고른 지정. 처음에는 defaultChoices(plan)를 준다. 계획을 다시 계산해 그 충돌의 값이 바뀌었으면(그사이 편집, 409)
   * 그 지정은 무효로 보고 다시 고르게 한다(reconcileChoices).
   */
  choices: readonly MergeChoice[]
  onChoicesChange(choices: MergeChoice[]): void
  /** 지금 지정으로 만든 결과와 검사. 고를 것이 남았거나 계산 중이면 null */
  outcome: MergePanelOutcome | null
  /** 지정이 바뀌어 결과를 다시 계산하는 중 */
  pending?: boolean
  /** 보내는 브랜치의 커밋하지 않은 편집 수. 병합에 들지 않는다 */
  sourceUncommitted: number
  /** 있으면 "먼저 커밋하기" 단추를 보인다 */
  onCommitSource?(): void
  /** 병합을 막는 이유(끊김, 권한 등) */
  blockedReason?: string | null
  /** 병합 동작 위에 보일 알림(예: 작업본을 통째로 바꾸는 큰 병합) */
  notices?: readonly string[]
  /** 실패하면 던진다. 창은 그대로 남는다 */
  onMerge(request: MergeRequest): Promise<void>
  /** "먼저 브랜치에서 맞추기": 받는 쪽을 보내는 브랜치로 먼저 가져와 거기서 고친다(계획 2.5) */
  onAlignInSource(): void
  /** 병합하지 않기, 취소, Esc */
  onCancel(): void
  /** 충돌 항목이나 자동으로 정한 것을 누르면 그 요소로 간다 */
  onSelectEntity?(ref: ElementRef): void
  /**
   * 충돌의 "자리 보기". 있으면 첫 항목 대신 충돌 전체(기하 묶음의 모든 선·문·창)를 넘긴다.
   * 묶음 안의 벽은 이름("벽 · 길이 …")이 같을 수 있어 부르는 쪽이 2D에서 함께 강조해 보인다(M5-8).
   */
  onShowConflict?(conflict: MergeConflict): void
  /** 새 문제를 누르면 그 자리로 간다 */
  onSelectIssue?(issue: Issue): void
  /** 한 번에 보일 충돌 수 */
  pageSize?: number
}

const sideBox = (checked: boolean, missing: boolean): CSSProperties => ({
  display: 'flex', gap: 8, alignItems: 'flex-start', padding: 8, borderRadius: 6, cursor: 'pointer', minHeight: 40, boxSizing: 'border-box',
  borderWidth: checked ? 2 : 1, borderStyle: 'solid',
  borderColor: checked ? '#4f46e5' : missing ? '#d97706' : '#d1d5db', background: checked ? '#eef2ff' : '#fff',
})

const sectionTitle: CSSProperties = { margin: 0, fontSize: 15 }

/**
 * 병합 창(VC-6, VC-7). 충돌을 양쪽 값과 함께 하나씩 고르고, 자동으로 정한 것과 새 문제, 보내는 쪽의 커밋 안 된 편집 수를 보인다.
 * 필드·기하 충돌은 기본 선택이 없어 모두 골라야 병합할 수 있다(사용자 결정 D). 삭제 충돌의 기본은 살리기다.
 * 새 구조 문제가 있으면 기본 단추가 "병합하지 않기"이고, 그래도 병합, 먼저 브랜치에서 맞추기 중에서 고른다(계획 2.5).
 * 계산과 저장은 부르는 쪽이 한다(로컬은 previewMerge·mergeBranch, 서버는 미리보기·적용 경로).
 */
export function MergePanel(props: MergePanelProps) {
  const {
    targetName, sourceName, ours, theirs, conflicts, outcome, pending, sourceUncommitted, blockedReason, pageSize = 50,
  } = props
  const titleId = useId()
  const name = useId()
  const heading = useRef<HTMLHeadingElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [limit, setLimit] = useState(pageSize)
  useEffect(() => { heading.current?.focus() }, [])

  const sideName: Record<MergeSide, string> = { ours: targetName, theirs: sourceName }
  // 문제는 결과 장면의 이름으로, 충돌은 고르는 동안 제목이 바뀌지 않게 받는 쪽 이름으로 부른다.
  const scenes = useMemo(() => [outcome?.scene, ours, theirs], [outcome?.scene, ours, theirs])
  const conflictScenes = useMemo(() => [ours, theirs], [ours, theirs])
  // merge-choices의 함수는 계획 모양(Pick<MergePlan, 'conflicts'>)을 받는다.
  const plan = useMemo(() => ({ conflicts: [...conflicts] }), [conflicts])
  const reconciled = useMemo(() => reconcileChoices(plan, props.choices), [plan, props.choices])
  const staleKeys = new Set(reconciled.stale.map((c) => c.key))
  /** 화면에 보일 선택: 맞는 지정, 없으면 삭제 충돌의 기본 */
  const sideOf = (c: MergeConflict): MergeSide | undefined =>
    reconciled.choices[c.key] ?? (staleKeys.has(c.key) ? undefined : c.defaultSide)
  const remaining = conflicts.filter((c) => sideOf(c) === undefined)
  const auto = useMemo(() => (outcome ? autoDecisions(ours, outcome.scene, conflicts) : null), [ours, outcome, conflicts])
  const changedCount = useMemo(
    () => (outcome ? diffScenes(ours, outcome.scene).filter((e) => e.kind !== 'furnitureVersions').length : null), [ours, outcome],
  )
  const structural = outcome?.check?.structural ?? []
  const review = outcome?.check?.review ?? []
  const unchecked = outcome !== null && outcome.check === null
  const ready = remaining.length === 0 && outcome !== null && !pending
  const disabled = busy || Boolean(blockedReason) || !ready

  const choose = (conflict: MergeConflict, side: MergeSide) => {
    const kept = props.choices.filter((c) => c.key !== conflict.key && reconciled.choices[c.key] !== undefined)
    props.onChoicesChange([...kept, makeChoice(conflict, side)])
  }
  const merge = (despiteIssues: boolean) => {
    if (disabled) return
    const choices = conflicts.map((c) => makeChoice(c, sideOf(c)!))
    setBusy(true)
    setError(null)
    props.onMerge({ choices, despiteIssues }).then(
      () => setBusy(false),
      (reason: unknown) => { setBusy(false); setError(reason instanceof Error ? reason.message : String(reason)) },
    )
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && !busy) { event.stopPropagation(); props.onCancel() }
  }

  return (
    <section role="dialog" aria-labelledby={titleId} onKeyDown={onKeyDown}
      style={{ ...card, gap: 12, maxWidth: 720, boxSizing: 'border-box', width: '100%' }}>
      <h2 id={titleId} ref={heading} tabIndex={-1} style={{ margin: 0, fontSize: 17, overflowWrap: 'anywhere', outline: 'none' }}>
        {sourceName}을(를) {targetName}에 병합
      </h2>
      <p style={{ ...mutedText, fontSize: 13 }} data-testid="merge-summary">
        충돌 {conflicts.length}개{remaining.length > 0 && ` (고를 것 ${remaining.length}개)`}
        {auto && ` · 자동으로 정한 것 ${auto.filter((e) => !hiddenReason(e)).length}개`}
        {changedCount !== null && ` · ${targetName} 작업본에서 바뀌는 요소 ${changedCount}개`}
      </p>

      {sourceUncommitted > 0 && (
        <div role="note" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', padding: 8, background: '#fef3c7', borderRadius: 6 }}>
          <span style={{ flex: '1 1 200px' }}>
            {sourceName} 브랜치에 커밋하지 않은 편집 {sourceUncommitted}개는 병합에 들지 않습니다.
          </span>
          {props.onCommitSource && (
            <button type="button" style={button} onClick={props.onCommitSource} disabled={busy}>먼저 {sourceName} 커밋하기</button>
          )}
        </div>
      )}

      {conflicts.length > 0 && (
        <section aria-label="충돌" style={{ display: 'grid', gap: 8 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
            <h3 style={{ ...sectionTitle, flex: '1 1 100%' }}>충돌 {conflicts.length}개</h3>
            <button type="button" style={button} disabled={busy} onClick={() => props.onChoicesChange(chooseAll(plan, 'ours'))}>
              모두 {targetName} 쪽
            </button>
            <button type="button" style={button} disabled={busy} onClick={() => props.onChoicesChange(chooseAll(plan, 'theirs'))}>
              모두 {sourceName} 쪽
            </button>
          </div>
          <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 8 }}>
            {conflicts.slice(0, limit).map((conflict) => {
              const side = sideOf(conflict)
              const stale = staleKeys.has(conflict.key)
              const first = conflict.items[0]
              return (
                <li key={conflict.key} data-conflict={conflict.key}>
                  <fieldset disabled={busy} style={{
                    margin: 0, padding: 10, display: 'grid', gap: 6, borderRadius: 8, minWidth: 0,
                    border: `1px solid ${side === undefined ? '#d97706' : '#d1d5db'}`,
                  }}>
                    <legend style={{ padding: '0 4px', fontWeight: 600, overflowWrap: 'anywhere' }}>{conflictTitle(conflict, conflictScenes)}</legend>
                    <p style={{ margin: 0, fontSize: 13 }}>
                      {conflictReason(conflict, sideName)}
                      {conflict.defaultSide && ' 기본은 살리기입니다.'}
                    </p>
                    {conflict.issues && conflict.issues.length > 0 && (
                      <p style={{ margin: 0, fontSize: 13, color: '#92400e' }}>
                        따로 합치면: {conflict.issues.map((i) => issueLabel(i, scenes).detail).filter((d, n, all) => all.indexOf(d) === n).join(' ')}
                      </p>
                    )}
                    {stale && <p role="status" style={{ margin: 0, fontSize: 13, color: '#b45309' }}>고른 뒤에 값이 바뀌었습니다. 다시 고르세요.</p>}
                    {side === undefined && !stale && <p style={{ margin: 0, fontSize: 13, color: '#b45309' }}>아직 고르지 않았습니다.</p>}
                    <div style={{ display: 'grid', gap: 6, gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))' }}>
                      {(['ours', 'theirs'] as const).map((s) => (
                        <label key={s} style={sideBox(side === s, side === undefined)}>
                          <input type="radio" name={`${name}-${conflict.key}`} value={s} checked={side === s}
                            onChange={() => choose(conflict, s)} style={{ margin: '3px 0 0', width: 18, height: 18, flex: 'none' }} />
                          <span style={{ display: 'grid', gap: 2, minWidth: 0 }}>
                            <strong style={{ overflowWrap: 'anywhere' }}>{choiceLabel(conflict, s, sideName)}</strong>
                            {conflict.items.map((item, i) => (
                              <span key={i} style={{ fontSize: 13, color: '#374151', overflowWrap: 'anywhere' }}>
                                {conflict.items.length > 1 && `${entityLabel(conflictScenes, item)}: `}
                                {describeConflictSide(item, s, s === 'ours' ? conflictScenes : [theirs, ours])}
                              </span>
                            ))}
                          </span>
                        </label>
                      ))}
                    </div>
                    {(props.onShowConflict || props.onSelectEntity) && first && (
                      <div>
                        <button type="button" style={button}
                          onClick={() => props.onShowConflict
                            ? props.onShowConflict(conflict)
                            : props.onSelectEntity!({ kind: first.kind, id: first.id })}>
                          {props.onShowConflict && conflict.items.length > 1 ? `자리 보기 (${conflict.items.length}곳)` : '자리 보기'}
                        </button>
                      </div>
                    )}
                  </fieldset>
                </li>
              )
            })}
          </ol>
          {conflicts.length > limit && (
            <button type="button" style={button} onClick={() => setLimit(limit + pageSize)}>
              충돌 {Math.min(pageSize, conflicts.length - limit)}개 더 보기 (남은 {conflicts.length - limit}개)
            </button>
          )}
        </section>
      )}

      {!outcome && (
        <p role="status" style={mutedText}>
          {pending ? '결과를 계산하는 중…' : '충돌을 모두 고르면 자동으로 정한 것과 새 문제를 보입니다.'}
        </p>
      )}

      {outcome && (
        <section aria-label="새 문제" style={{ display: 'grid', gap: 6 }}>
          <h3 style={sectionTitle}>새 문제</h3>
          {unchecked && (
            <p role="status" style={{ margin: 0, padding: 8, background: '#fef3c7', borderRadius: 6 }}>
              집이 커서 정해진 시간 안에 새 문제를 검사하지 못했습니다(검사하지 못함). 병합한 뒤 ‘확인할 곳’에서 확인해 주세요.
            </p>
          )}
          {!unchecked && structural.length === 0 && review.length === 0 && <p style={mutedText}>병합해도 새로 생기는 문제가 없습니다.</p>}
          <IssueList title="구조 문제" issues={structural} scenes={scenes} tone="#b91c1c" onSelect={props.onSelectIssue} />
          <IssueList title="확인할 것" issues={review} scenes={scenes} tone="#b45309" onSelect={props.onSelectIssue} />
        </section>
      )}

      {outcome && auto && (
        <div style={{ display: 'grid', gap: 6 }}>
          <h3 style={sectionTitle}>자동으로 정한 것</h3>
          <p style={{ ...mutedText, fontSize: 13 }}>{targetName} 작업본에서 이렇게 바뀝니다(고른 충돌 제외).</p>
          <CompareList label="자동으로 정한 것" before={ours} after={outcome.scene} entries={auto}
            {...(props.onSelectEntity && { onSelect: (e) => props.onSelectEntity!({ kind: e.kind, id: e.id }) })} />
        </div>
      )}

      {props.notices?.map((text) => (
        <p key={text} role="note" style={{ margin: 0, padding: 8, background: '#fef3c7', borderRadius: 6 }}>{text}</p>
      ))}
      {blockedReason && <p role="status" style={mutedText}>{blockedReason}</p>}
      {error && <p role="alert" style={errorText}>병합하지 못했습니다: {error}</p>}
      {structural.length > 0 && ready && (
        <p role="alert" style={{ margin: 0, padding: 8, background: '#fee2e2', borderRadius: 6 }}>
          병합하면 구조 문제가 {structural.length}개 생깁니다. 병합하지 않거나, {targetName} 쪽 변경을 먼저 {sourceName} 브랜치로
          가져와 거기서 고친 뒤 다시 병합하기를 권합니다.
        </p>
      )}
      <div role="group" aria-label="병합 동작" style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {structural.length > 0 ? (
          <>
            <button type="button" style={primary} disabled={busy} onClick={props.onCancel}>병합하지 않기</button>
            <button type="button" style={button} disabled={busy || Boolean(blockedReason)} onClick={props.onAlignInSource}>
              먼저 {sourceName}에서 맞추기
            </button>
            <button type="button" style={{ ...button, color: '#b91c1c', borderColor: '#b91c1c' }} disabled={disabled} onClick={() => merge(true)}>
              {busy ? '병합하는 중…' : '그래도 병합'}
            </button>
          </>
        ) : (
          <>
            <button type="button" style={primary} disabled={disabled} onClick={() => merge(false)}>
              {busy ? '병합하는 중…' : '병합'}
            </button>
            <button type="button" style={button} disabled={busy} onClick={props.onCancel}>취소</button>
          </>
        )}
      </div>
    </section>
  )
}

interface IssueListProps {
  title: string
  issues: readonly Issue[]
  scenes: readonly (Scene | null | undefined)[]
  tone: string
  onSelect?: ((issue: Issue) => void) | undefined
}

const MAX_ISSUES = 100

function IssueList({ title, issues, scenes, tone, onSelect }: IssueListProps) {
  if (issues.length === 0) return null
  return (
    <section aria-label={title} style={{ display: 'grid', gap: 4 }}>
      <h4 style={{ margin: 0, fontSize: 14, color: tone }}>{title} {issues.length}개</h4>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 4 }}>
        {issues.slice(0, MAX_ISSUES).map((issue, i) => {
          const { title: where, detail } = issueLabel(issue, scenes)
          const content = (
            <span style={{ display: 'grid', gap: 2, textAlign: 'left' }}>
              <span style={{ overflowWrap: 'anywhere' }}>{where}</span>
              <span style={{ fontSize: 12, color: '#4b5563' }}>{detail}</span>
            </span>
          )
          const row: CSSProperties = { width: '100%', padding: '6px 10px', borderLeft: `4px solid ${tone}` }
          return (
            <li key={i}>
              {onSelect
                ? <button type="button" style={{ ...button, ...row }} onClick={() => onSelect(issue)}>{content}</button>
                : <div style={{ ...row, boxSizing: 'border-box' }}>{content}</div>}
            </li>
          )
        })}
      </ul>
      {issues.length > MAX_ISSUES && <p style={mutedText}>이 밖에 {issues.length - MAX_ISSUES}개가 더 있습니다.</p>}
    </section>
  )
}
