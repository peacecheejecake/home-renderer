import { furnitureCategories, type FurnitureCategory } from '@home-renderer/scene-core'
import { useDeferredValue, useId, useMemo, useState } from 'react'
import { axes, type Axis, type FurnitureItem } from '../model.ts'
import { searchLibrary, type LengthRange, type SearchQuery } from '../search.ts'
import type { LengthUnit } from '../units.ts'
import { completeSelection, evaluate, type Variant } from '../variants.ts'
import { axisLabel } from './draft.ts'
import { Badge, LengthInput, UnitSelect, usePhotoUrl, type PhotoInput } from './fields.tsx'
import { Style, categoryNames, mm } from './style.tsx'

interface Summary {
  size: string
  draft: boolean
  check: boolean
  estimated: boolean
}

/** 목록 한 줄에 보일 치수와 표시. 계산이 실패해도 목록은 보인다. */
function summarize(item: FurnitureItem, variant?: Variant): Summary {
  const check = axes.some((a) => item.size[a]?.source === 'ai')
    || Object.values(item.provenance ?? {}).some((p) => p?.source === 'ai')
  if (variant) {
    return {
      size: axes.map((a) => variant.size[a]).join(' × '), draft: false, check,
      estimated: axes.some((a) => variant.estimated[a]),
    }
  }
  try {
    const e = evaluate(item, completeSelection(item))
    const draft = axes.some((a) => e.axes[a].mm === undefined)
    return {
      size: axes.map((a) => e.axes[a].mm ?? '?').join(' × '), draft, check,
      estimated: axes.some((a) => e.axes[a].estimated),
    }
  } catch {
    return { size: '?', draft: true, check, estimated: false }
  }
}

/**
 * 라이브러리 목록과 검색(FN-6). 이름, 종류, 치수 범위, 색으로 찾는다. 치수와 색은 한 조합이 모두 만족해야 한다(searchLibrary).
 * 적는 동안 결과 계산이 입력을 막지 않게 늦춰서 계산한다.
 */
export function FurnitureList({ items, broken = [], photos, selectedId, onOpen, onNew }: {
  items: readonly FurnitureItem[]
  /** 읽지 못한 가구 */
  broken?: readonly { id: string; message: string }[]
  photos?: PhotoInput | undefined
  selectedId?: string | undefined
  onOpen(item: FurnitureItem, variant: Variant | undefined): void
  onNew?: (() => void) | undefined
}) {
  const ids = useId()
  const [text, setText] = useState('')
  const [category, setCategory] = useState<FurnitureCategory | ''>('')
  const [unit, setUnit] = useState<LengthUnit>('mm')
  const [size, setSize] = useState<Partial<Record<Axis, { min?: number | null; max?: number | null }>>>({})
  const [color, setColor] = useState('')
  const url = usePhotoUrl(photos)

  const query = useMemo((): SearchQuery & { invalid: boolean } => {
    let invalid = false
    const ranges: Partial<Record<Axis, LengthRange>> = {}
    for (const axis of axes) {
      const r = size[axis]
      if (!r) continue
      if (r.min === null || r.max === null) invalid = true
      const range: LengthRange = {
        ...(typeof r.min === 'number' && { min: r.min }),
        ...(typeof r.max === 'number' && { max: r.max }),
      }
      if (range.min !== undefined || range.max !== undefined) ranges[axis] = range
    }
    return {
      invalid,
      ...(text.trim() && { text }),
      ...(category && { category }),
      ...(Object.keys(ranges).length > 0 && { size: ranges }),
      ...(color.trim() && { color: color.trim() }),
    }
  }, [text, category, size, color])
  const deferred = useDeferredValue(query)
  const result = useMemo(() => searchLibrary(items, deferred), [items, deferred])
  const summaries = useMemo(() => new Map(result.hits.map((h) => [h.item, summarize(h.item, h.variant)])), [result])
  const filtering = Object.keys(query).some((k) => k !== 'invalid')
  const stale = deferred !== query

  return (
    <section className="hrf hrf-list" aria-labelledby={`${ids}-title`}>
      <Style />
      <div className="hrf-row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
        <h2 id={`${ids}-title`}>가구 라이브러리</h2>
        {onNew && <button type="button" data-main="" onClick={onNew}>새 가구 등록</button>}
      </div>
      <div className="hrf-row" role="search">
        <div className="hrf-field hrf-grow">
          <label htmlFor={`${ids}-text`}>이름으로 찾기</label>
          <input id={`${ids}-text`} type="search" value={text} autoComplete="off" placeholder="예: 소파" onChange={(e) => setText(e.target.value)} />
        </div>
        <div className="hrf-field">
          <label htmlFor={`${ids}-cat`}>종류</label>
          <select id={`${ids}-cat`} value={category} onChange={(e) => setCategory(e.target.value as FurnitureCategory | '')}>
            <option value="">모든 종류</option>
            {furnitureCategories.map((c) => <option key={c} value={c}>{categoryNames[c]}</option>)}
          </select>
        </div>
      </div>
      <details>
        <summary>치수와 색으로 찾기</summary>
        <div className="hrf-row">
          <UnitSelect unit={unit} onChange={setUnit} />
          {axes.map((axis) => (
            <fieldset key={axis} style={{ margin: 0, padding: '4px 8px 8px' }}>
              <legend>{axisLabel[axis]}</legend>
              <div className="hrf-row">
                <LengthInput label="최소" unit={unit} value={size[axis]?.min} onChange={(v) => setSize((s) => ({ ...s, [axis]: { ...s[axis], min: v } }))} />
                <LengthInput label="최대" unit={unit} value={size[axis]?.max} onChange={(v) => setSize((s) => ({ ...s, [axis]: { ...s[axis], max: v } }))} />
              </div>
            </fieldset>
          ))}
          <div className="hrf-field">
            <label htmlFor={`${ids}-color`}>색 (이름 또는 #rrggbb)</label>
            <span className="hrf-row" style={{ gap: 6, flexWrap: 'nowrap' }}>
              <input id={`${ids}-color`} type="text" value={color} autoComplete="off" placeholder="예: 화이트" onChange={(e) => setColor(e.target.value)} />
              <input type="color" aria-label="색 고르기" value={/^#[0-9a-f]{6}$/i.test(color) ? color : '#ffffff'} onChange={(e) => setColor(e.target.value)} />
            </span>
          </div>
        </div>
      </details>
      <p className="hrf-hint" role="status" data-part="count">
        {query.invalid ? '치수를 숫자로 적어 주세요. ' : ''}
        {filtering ? `${result.hits.length}개 찾음 (전체 ${items.length}개)` : `전체 ${items.length}개`}
        {result.incomplete.length > 0 ? ` · 조합이 많아 ${result.incomplete.length}개는 끝까지 보지 못했습니다` : ''}
      </p>
      {items.length === 0 && <p className="hrf-hint">아직 등록한 가구가 없습니다.</p>}
      <ul className="hrf-results" aria-label="찾은 가구" aria-busy={stale} data-stale={stale || undefined}>
        {result.hits.map(({ item, variant }) => {
          const s = summaries.get(item)!
          const photo = item.photos.find((p) => p.imageId === item.primaryPhoto) ?? item.photos[0]
          const src = photo && url(photo.imageId)
          return (
            <li key={item.id}>
              <button type="button" aria-current={item.id === selectedId || undefined} data-item={item.id} onClick={() => onOpen(item, variant)}>
                {src ? <img className="hrf-thumb" src={src} alt="" /> : <span className="hrf-thumb" aria-hidden="true">{categoryNames[item.category].slice(0, 2)}</span>}
                <span className="hrf-item-text">
                  <span className="hrf-item-name">{item.name}</span>
                  <span className="hrf-item-meta">
                    {categoryNames[item.category]} · {s.size}mm{variant && variant.name ? ` · ${variant.name}` : ''}
                  </span>
                  <span className="hrf-row" style={{ gap: 4 }}>
                    {s.draft && <Badge tone="draft">초안</Badge>}
                    {s.check && <Badge tone="check">확인 필요</Badge>}
                    {s.estimated && <Badge tone="estimated">추정 치수</Badge>}
                  </span>
                </span>
              </button>
            </li>
          )
        })}
      </ul>
      {broken.length > 0 && (
        <div className="hrf-notice" data-tone="error" role="alert">
          <p>읽지 못한 가구가 {broken.length}개 있습니다.</p>
          <ul>{broken.map((b) => <li key={b.id}>{b.message}</li>)}</ul>
        </div>
      )}
    </section>
  )
}

