import { diffScenes, type Scene, type SceneDiffEntry } from '@home-renderer/scene-core'
import { useMemo, useState, type CSSProperties } from 'react'
import {
  CHANGE_LABEL, entityLabel, fieldLabel, groupByRoom, hiddenReason, type ElementRef,
} from './compare-model.ts'
import { button, mutedText } from './styles.ts'

type ChangeType = SceneDiffEntry['type']
const TYPES: readonly ChangeType[] = ['added', 'removed', 'moved', 'changed']

/** 2D·3D 강조와 같은 색(editor-2d emphasisTones). 글자로도 종류를 적으므로 색만으로 구별하지 않는다. */
export const CHANGE_COLOR: Record<ChangeType, string> = {
  added: '#15803d', removed: '#b91c1c', moved: '#c2410c', changed: '#c2410c',
}

export interface CompareListProps {
  /** 옛 장면 */
  before: Scene
  /** 새 장면 */
  after: Scene
  /** 보일 항목. 없으면 diffScenes(before, after) */
  entries?: readonly SceneDiffEntry[]
  /** 목록 영역의 이름(화면 읽기 프로그램용) */
  label?: string
  /** 지금 고른 요소. 그 항목을 눌린 상태로 보인다 */
  selected?: ElementRef | null
  /** 항목을 누르면 알린다. 부르는 쪽이 2D·3D에서 그 요소로 간다 */
  onSelect?(entry: SceneDiffEntry): void
  /** 처음에 보일 항목 수. 더 있으면 "더 보기" */
  pageSize?: number
}

const typeBadge = (type: ChangeType): CSSProperties => ({
  flex: 'none', padding: '1px 6px', borderRadius: 4, background: CHANGE_COLOR[type], color: '#fff', fontSize: 12, fontWeight: 600,
})

const formatArea = (value: number | null) => (value === null ? '없음' : `${value.toLocaleString('ko-KR')}㎡`)

/**
 * 두 장면의 차이 목록(VC-5). 방별로 묶고 추가·삭제·이동·변경으로 거른다.
 * 출처만 바뀐 항목과 가구 사본은 기본으로 숨기고 그 수를 보인다(계획 2.6). 누르면 onSelect로 알린다.
 */
export function CompareList(props: CompareListProps) {
  const { before, after, label = '비교 목록', selected, onSelect, pageSize = 100 } = props
  const entries = useMemo(() => props.entries ?? diffScenes(before, after), [props.entries, before, after])
  const groups = useMemo(() => groupByRoom(before, after, entries), [before, after, entries])
  const [shown, setShown] = useState<ReadonlySet<ChangeType>>(() => new Set(TYPES))
  const [showHidden, setShowHidden] = useState(false)
  const [limit, setLimit] = useState(pageSize)

  const counts = { added: 0, removed: 0, moved: 0, changed: 0 }
  let provenance = 0
  let versions = 0
  for (const entry of entries) {
    const hidden = hiddenReason(entry)
    if (hidden === 'provenance') provenance++
    else if (hidden === 'furnitureVersions') versions++
    if (!hidden || showHidden) counts[entry.type]++
  }
  const visible = (entry: SceneDiffEntry) => shown.has(entry.type) && (showHidden || !hiddenReason(entry))
  const filtered = groups.map((g) => ({ ...g, entries: g.entries.filter(visible) })).filter((g) => g.entries.length > 0)
  const total = filtered.reduce((n, g) => n + g.entries.length, 0)
  const filteredOut = TYPES.filter((t) => !shown.has(t)).reduce((n, t) => n + counts[t], 0)

  const hiddenParts = [
    !showHidden && provenance > 0 && `출처만 바뀜 ${provenance}개`,
    !showHidden && versions > 0 && `가구 정보 ${versions}개`,
    filteredOut > 0 && `거른 종류 ${filteredOut}개`,
  ].filter((part): part is string => Boolean(part))

  let budget = limit
  const scenes = [after, before]
  const toggle = (type: ChangeType) => {
    const next = new Set(shown)
    if (next.has(type)) next.delete(type)
    else next.add(type)
    setShown(next)
  }

  return (
    <section aria-label={label} style={{ display: 'grid', gap: 8 }}>
      <div role="group" aria-label="종류로 거르기" style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {TYPES.map((type) => (
          <button key={type} type="button" aria-pressed={shown.has(type)} onClick={() => toggle(type)}
            style={{
              ...button, display: 'inline-flex', alignItems: 'center', gap: 6,
              background: shown.has(type) ? '#f3f4f6' : '#fff', borderColor: shown.has(type) ? CHANGE_COLOR[type] : '#d1d5db',
              textDecoration: shown.has(type) ? 'none' : 'line-through',
            }}>
            <span aria-hidden="true" style={{ width: 10, height: 10, borderRadius: 2, background: CHANGE_COLOR[type] }} />
            {CHANGE_LABEL[type]} {counts[type]}
          </button>
        ))}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
        <p role="status" style={{ ...mutedText, fontSize: 13 }}>
          {total}개 보임{hiddenParts.length > 0 && ` · 숨긴 항목 ${hiddenParts.join(', ')}`}
        </p>
        {provenance + versions > 0 && (
          <button type="button" aria-pressed={showHidden} onClick={() => setShowHidden(!showHidden)} style={button}>
            {showHidden ? '출처·가구 정보 숨기기' : '출처·가구 정보도 보기'}
          </button>
        )}
      </div>
      {entries.length === 0 && <p style={mutedText}>달라진 것이 없습니다.</p>}
      {entries.length > 0 && total === 0 && <p style={mutedText}>조건에 맞는 항목이 없습니다.</p>}
      {filtered.map((group) => {
        if (budget <= 0) return null
        const items = group.entries.slice(0, budget)
        budget -= items.length
        return (
          <section key={group.key} aria-label={group.label} style={{ display: 'grid', gap: 4 }}>
            <h3 style={{ margin: 0, fontSize: 14, display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'baseline' }}>
              {group.label}
              <span style={{ color: '#6b7280', fontWeight: 400, fontSize: 12 }}>{group.entries.length}개</span>
              {group.area && (
                <span style={{ color: '#4b5563', fontWeight: 400, fontSize: 12 }}>
                  면적 {formatArea(group.area.before)} → {formatArea(group.area.after)}
                </span>
              )}
            </h3>
            <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 4 }}>
              {items.map((entry) => {
                const pressed = selected?.kind === entry.kind && selected.id === entry.id
                const fields = entry.fields.length > 0 ? entry.fields : entry.provenanceOnly
                const detail = entry.type === 'added' || entry.type === 'removed' ? null
                  : `${entry.fields.length === 0 ? '출처만 바뀜: ' : ''}${fields.map(fieldLabel).join(', ')}`
                const content = (
                  <>
                    <span style={typeBadge(entry.type)}>{CHANGE_LABEL[entry.type]}</span>
                    <span style={{ display: 'grid', gap: 2, minWidth: 0 }}>
                      <span style={{ overflowWrap: 'anywhere' }}>{entityLabel(scenes, entry)}</span>
                      {detail && <span style={{ color: '#6b7280', fontSize: 12, overflowWrap: 'anywhere' }}>{detail}</span>}
                    </span>
                  </>
                )
                const row: CSSProperties = {
                  display: 'flex', gap: 8, alignItems: 'center', width: '100%', textAlign: 'left', padding: '6px 10px',
                }
                return (
                  <li key={`${entry.kind}:${entry.id}`} data-entry={`${entry.kind}:${entry.id}`}>
                    {onSelect ? (
                      <button type="button" aria-pressed={pressed} onClick={() => onSelect(entry)}
                        style={{ ...button, ...row, background: pressed ? '#e0e7ff' : '#fff', borderColor: pressed ? '#4f46e5' : '#d1d5db' }}>
                        {content}
                      </button>
                    ) : <div style={{ ...row, minHeight: 40, boxSizing: 'border-box', border: '1px solid #e5e7eb', borderRadius: 6 }}>{content}</div>}
                  </li>
                )
              })}
            </ul>
          </section>
        )
      })}
      {total > limit && (
        <button type="button" style={button} onClick={() => setLimit(limit + pageSize)}>
          {Math.min(pageSize, total - limit)}개 더 보기 (남은 {total - limit}개)
        </button>
      )}
    </section>
  )
}
